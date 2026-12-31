import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeStripe, judgeCharge, maskEmail } from '../tools/launch/reconcile-stripe-ledger.mjs';

/**
 * tools/launch/reconcile-stripe-ledger.mjs compares Stripe with an exported
 * ledger. Every test talks to a local fake Stripe through STRIPE_API_BASE;
 * nothing here reaches api.stripe.com.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'tools/launch/reconcile-stripe-ledger.mjs');
const KEY = 'rk_live_NEVER_PRINT_THIS_0123456789';
const PRICE = 'price_blueprint';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-'));

const nonGet = [];
let server; let port; let requests = []; let sessions = []; let intents = {}; let failWith = null;

/* A payment: cs session + payment intent with a charge. */
function pay(id, { amount = 4900, currency = 'gbp', email = 'jo@gmail.com', price = PRICE, status = 'complete',
  payment_status = 'paid', refunded = 0, dispute = null, inlineItems = true, subtotal } = {}) {
  const items = { data: [{ price: { id: price } }] };
  sessions.push({ id: `cs_${id}`, status, payment_status, payment_intent: `pi_${id}`, amount_total: amount, ...(subtotal === undefined ? {} : { amount_subtotal: subtotal }), currency,
    customer_details: { email }, ...(inlineItems ? { line_items: items } : {}), _items: items });
  intents[`pi_${id}`] = { id: `pi_${id}`, latest_charge: { id: `ch_${id}`, amount, amount_refunded: refunded,
    dispute: dispute ? { id: `dp_${id}`, status: dispute, balance_transactions: /^warning_/.test(dispute) ? [] : [{ id: 'txn' }] } : null } };
}
const row = (id, status = 'paid', amount = 4900, currency = 'gbp', email = 'jo@gmail.com') =>
  ({ provider: 'stripe', provider_ref: `pi_${id}`, email, amount_cents: amount, currency, status });

beforeAll(async () => {
    server = http.createServer((req, res) => {
        requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
        if (req.method !== 'GET') { nonGet.push(`${req.method} ${req.url}`); res.writeHead(405); return res.end('{}'); }
        const u = new URL(req.url, 'http://x');
        const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (failWith) return send(failWith, { error: { type: 'invalid_request_error', message: `bad key ${KEY}` } });
        if (u.pathname === '/v1/checkout/sessions') {
            const all = sessions.map(({ _items, ...s }) => s);
            const after = u.searchParams.get('starting_after');
            const start = after ? all.findIndex((s) => s.id === after) + 1 : 0;
            const page = all.slice(start, start + 2);                   // tiny pages force pagination
            return send(200, { data: page, has_more: start + 2 < all.length });
        }
        let m = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/);
        if (m) { const s = sessions.find((x) => x.id === m[1]); return send(200, { data: s._items.data, has_more: false }); }
        m = u.pathname.match(/^\/v1\/payment_intents\/([^/]+)$/);
        if (m && intents[m[1]]) return send(200, intents[m[1]]);
        send(404, { error: { type: 'invalid_request_error' } });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
afterAll(() => new Promise((r) => server.close(r)));
/* No Stripe write may ever be attempted by any test in this file. */
afterAll(() => { expect(nonGet).toEqual([]); });

let n = 0;
const ledgerFile = (rows, ext = 'json') => {
    const f = path.join(TMP, `ledger${n++}.${ext}`);
    if (ext === 'json') fs.writeFileSync(f, JSON.stringify(rows));
    else {
        const cols = ['provider', 'provider_ref', 'email', 'amount_cents', 'currency', 'status', ...(rows.some((r) => 'product' in r) ? ['product'] : [])];
        fs.writeFileSync(f, [cols.join(','), ...rows.map((r) => cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(','))].join('\r\n') + '\r\n');
    }
    return f;
};
const run = (args, env = {}, script = SCRIPT) => new Promise((resolve) => {
    requests = [];
    execFile('node', [script, ...args], {
        env: { PATH: process.env.PATH, STRIPE_API_BASE: `http://127.0.0.1:${port}`, STRIPE_SECRET_KEY: KEY, ...env },
        encoding: 'utf8', timeout: 20000,
    }, (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
});
const reset = () => { sessions = []; intents = {}; failWith = null; };
/* Lines of a report for one payment. */
const lineFor = (out, id) => out.split('\n').find((l) => l.includes(id)) || '';
const section = (out, k) => { const m = out.match(new RegExp(`\\[${k}\\][\\s\\S]*?(?=\\n\\[\\d\\]|\\n\\d+ mismatch|$)`)); return m ? m[0] : ''; };

function scenario() {
    reset();
    pay('ok');
    pay('missing', { email: 'jane@gmail.com' });
    pay('refunded', { refunded: 4900 });
    pay('disp_open', { dispute: 'needs_response' });
    pay('disp_lost', { dispute: 'lost' });
    pay('won_wrongly_disputed', { dispute: 'won' });
    pay('inq_wrongly_disputed', { dispute: 'warning_needs_response' });
    pay('not_refunded', {});
    pay('amount', { amount: 4900 });
    pay('currency', {});
    pay('partial', { refunded: 1000 });
    pay('inquiry', { dispute: 'warning_under_review' });
    pay('won', { dispute: 'won' });
    pay('lazy_items', { inlineItems: false });
    pay('other_price', { price: 'price_other' });
    pay('unpaid', { status: 'open', payment_status: 'unpaid' });
    return ledgerFile([row('ok'), row('refunded'), row('disp_open'), row('disp_lost'),
        row('won_wrongly_disputed', 'disputed'), row('inq_wrongly_disputed', 'disputed'), row('not_refunded', 'refunded'),
        row('amount', 'paid', 4000), row('currency', 'paid', 4900, 'usd'), row('partial'), row('inquiry'), row('won'),
        row('lazy_items'), row('old_one')]);
}
const args = (f, more = []) => [f, '--price-id', PRICE, ...more];

describe('what it detects', () => {
    test('every mismatch kind, with the payment, both states and a masked email', async () => {
        const f = scenario();
        const r = await run(args(f));
        expect(r.status).toBe(1);
        expect(section(r.stdout, 1)).toMatch(/pi_missing.*ledger: no row.*j\*\*\*@gmail\.com/);
        expect(section(r.stdout, 2)).toMatch(/pi_refunded.*stripe: fully refunded.*ledger: paid/);
        expect(section(r.stdout, 3)).toContain('pi_disp_open');
        expect(section(r.stdout, 3)).toContain('pi_disp_lost');
        expect(section(r.stdout, 4)).toContain('pi_won_wrongly_disputed');
        expect(section(r.stdout, 4)).toContain('pi_inq_wrongly_disputed');
        expect(section(r.stdout, 5)).toMatch(/pi_not_refunded.*ledger: refunded/);
        expect(section(r.stdout, 6)).toContain('pi_amount');
        expect(section(r.stdout, 6)).toContain('pi_currency');
        expect(section(r.stdout, 7)).toMatch(/pi_old_one/);
        expect(r.stdout).toMatch(/Action: Resend .*delivery log in Stripe; do NOT edit rows by hand/);
    });

    test('no mismatch for: agreeing rows, partial refund, inquiry, won dispute, other Price, unpaid session', async () => {
        const f = scenario();
        const r = await run(args(f));
        for (const id of ['pi_ok', 'pi_partial', 'pi_inquiry', 'pi_won', 'pi_lazy_items', 'pi_other_price', 'pi_unpaid']) {
            expect(r.stdout, id).not.toMatch(new RegExp(`${id}(?![\\w])`));
        }
    });

    test('pagination: payments beyond the first page are compared', async () => {
        const f = scenario();
        const r = await run(args(f));
        expect(r.stdout).toContain('stripe payments in window: 14');
        expect(requests.filter((q) => q.url.startsWith('/v1/checkout/sessions?')).length).toBeGreaterThan(3);
        expect(section(r.stdout, 4)).toContain('pi_inq_wrongly_disputed');   // sits on a later page
    });

    test('a clean run prints counts and "ledger and Stripe agree", exit 0, CSV accepted', async () => {
        reset(); pay('a'); pay('b', { refunded: 4900 }); pay('c', { dispute: 'lost' });
        const f = ledgerFile([row('a'), row('b', 'refunded'), row('c', 'disputed'), { ...row('x'), provider: 'kofi' }], 'csv');
        const r = await run(args(f));
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('stripe payments in window: 3');
        expect(r.stdout).toMatch(/ledger and Stripe agree \(3 payments checked\)/);
    });

    test('a ledger row outside the window is informational: exit stays 0', async () => {
        reset(); pay('a');
        const r = await run(args(ledgerFile([row('a'), row('old')])));
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/ledger and Stripe agree/);
        expect(r.stdout).toContain('pi_old');
    });

    test('judgeCharge and maskEmail', () => {
        expect(judgeCharge({ amount: 100, amount_refunded: 100 }).expected).toBe('refunded');
        expect(judgeCharge({ amount: 100, amount_refunded: 50 }).expected).toBe('paid');
        expect(judgeCharge({ amount: 100, amount_refunded: 0, dispute: { status: 'under_review' } }).expected).toBe('disputed');
        expect(judgeCharge({ amount: 100, amount_refunded: 0, dispute: { status: 'warning_closed' } }).expected).toBe('paid');
        expect(maskEmail('jo@gmail.com')).toBe('j***@gmail.com');
        expect(maskEmail('')).toBe('(no email)');
    });
});

describe('safety', () => {
    test('only GET requests are ever sent, and the key goes only in the header', async () => {
        const f = scenario();
        await run(args(f));
        expect(requests.length).toBeGreaterThan(5);
        expect(requests.every((q) => q.method === 'GET')).toBe(true);
        expect(requests.every((q) => q.auth === `Bearer ${KEY}` && !q.url.includes('NEVER_PRINT'))).toBe(true);
    });

    test('the Stripe client refuses any non-GET method before sending', async () => {
        let called = false;
        const s = makeStripe({ base: 'http://x', key: KEY, fetchImpl: async () => { called = true; return {}; } });
        for (const m of ['POST', 'DELETE', 'PUT', 'PATCH']) {
            await expect(s.send(m, '/v1/refunds')).rejects.toThrow(/read-only/);
        }
        expect(called).toBe(false);
    });

    test('no part of the key appears in any output, on success or on a Stripe error', async () => {
        const f = scenario();
        const ok = await run(args(f));
        failWith = 401;
        const bad = await run(args(f));
        failWith = null;
        for (const r of [ok, bad]) {
            expect(r.stdout + r.stderr).not.toContain('NEVER_PRINT');
            expect(r.stdout + r.stderr).not.toContain('rk_live_N');
        }
        expect(bad.status).toBe(2);
        expect(bad.stdout).toMatch(/401.*wrong, revoked/);
    });

    test('key format: only rk_/sk_ live/test accepted; the mode is printed; whitespace is trimmed', async () => {
        const f = scenario();
        for (const k of ['pk_live_abc', 'whsec_abc', 'rk_prod_abc', 'sk_live_', 'garbage SECRETWORD']) {
            const r = await run(args(f), { STRIPE_SECRET_KEY: k });
            expect(r.status, k).toBe(2);
            expect(r.stdout + r.stderr).not.toContain('SECRETWORD');
        }
        expect(requests.length).toBe(0);
        const t = await run(args(f), { STRIPE_SECRET_KEY: '  sk_test_abc123\n' });
        expect(t.stdout).toContain('key mode: test');
        expect(t.status).toBe(1);
        expect((await run(args(f), { STRIPE_SECRET_KEY: '' })).status).toBe(2);
    });
});

describe('cannot run: exit 2', () => {
    test('missing, empty, malformed or wrong-column ledger files', async () => {
        reset(); pay('a');
        const empty = path.join(TMP, 'empty.csv'); fs.writeFileSync(empty, '');
        const badjson = path.join(TMP, 'bad.json'); fs.writeFileSync(badjson, '[{"a":');
        const cols = path.join(TMP, 'cols.csv'); fs.writeFileSync(cols, 'foo,bar\n1,2\n');
        for (const f of [path.join(TMP, 'nope.csv'), empty, badjson, cols]) {
            const r = await run(args(f));
            expect(r.status, f).toBe(2);
            expect(r.stdout).toMatch(/^ERROR /m);
        }
        expect(requests.length).toBe(0);
    });

    test('bad arguments and a Stripe that cannot be reached', async () => {
        reset(); pay('a');
        const f = ledgerFile([row('a')]);
        expect((await run([f, '--since-days', '0', '--price-id', PRICE])).status).toBe(2);
        expect((await run([f, '--price-id', 'prod_x'])).status).toBe(2);
        expect((await run([])).status).toBe(2);
        expect((await run(args(f), { STRIPE_API_BASE: 'http://127.0.0.1:1' })).status).toBe(2);
        failWith = 403;
        const r = await run(args(f));
        expect(r.status).toBe(2);
        expect(r.stdout).toMatch(/Disputes/);
    });

    test('--since-days defaults to 90 and --price-id can come from STRIPE_PRICE_ID', async () => {
        reset(); pay('a'); pay('b', { price: 'price_other' });
        const f = ledgerFile([row('a')]);
        const r = await run([f], { STRIPE_PRICE_ID: PRICE });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('last 90 days');
        expect(r.stdout).toContain('stripe payments in window: 1');
        const created = requests.find((q) => q.url.startsWith('/v1/checkout/sessions?')).url;
        const gte = Number(new URL(created, 'http://x').searchParams.get('created[gte]'));
        expect(Math.abs(Date.now() / 1000 - 90 * 86400 - gte)).toBeLessThan(120);
    });
});

describe('the Price is mandatory and the amount is the webhook\'s amount', () => {
    test('no Price: exit 2, says why and where to find it, and NO Stripe request is made', async () => {
        reset(); pay('a');
        const f = ledgerFile([row('a')]);
        for (const env of [{}, { STRIPE_PRICE_ID: '  ' }]) {
            const r = await run([f], env);
            expect(r.status).toBe(2);
            expect(r.stdout).toMatch(/another product/);
            expect(r.stdout).toMatch(/Product catalog.*API ID/);
            expect(r.stdout).not.toMatch(/ANY/);
            expect(requests.length).toBe(0);
        }
    });

    test('a paid session for a different Price in the shared account is ignored', async () => {
        reset(); pay('mine'); pay('bedroom', { price: 'price_bedroom_athlete' });
        const r = await run(args(ledgerFile([row('mine')])));
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('stripe payments in window: 1');
        expect(r.stdout).not.toContain('pi_bedroom');
    });

    test('a discounted purchase: the ledger holds the pre-discount subtotal, so no mismatch', async () => {
        reset(); pay('promo', { amount: 9800, subtotal: 9900 });
        const r = await run(args(ledgerFile([row('promo', 'paid', 9900)])));
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/ledger and Stripe agree/);
    });

    test('a ledger amount equal to the discounted total is kind 6', async () => {
        reset(); pay('promo', { amount: 9800, subtotal: 9900 });
        const r = await run(args(ledgerFile([row('promo', 'paid', 9800)])));
        expect(r.status).toBe(1);
        expect(section(r.stdout, 6)).toContain('pi_promo');
    });

    test('without an amount_subtotal the total is used, as in the webhook', async () => {
        reset(); pay('plain', { amount: 4900 });
        expect((await run(args(ledgerFile([row('plain', 'paid', 4900)])))).status).toBe(0);
    });
});

/* ---- several Prices: the $99 Price plus the Complete Team bundle ---- */
const TEAM = 'price_team_bundle';
const prow = (id, product, amount = 4900, currency = 'gbp') => ({ ...row(id, 'paid', amount, currency), product });
const both = (f, more = []) => [f, '--price-id', PRICE, '--price-id', TEAM, ...more];
const stat = (out, price) => (out.split('\n').find((l) => l.trim().startsWith(price + '   stripe payments')) || '').trim().replace(/\s+/g, ' ');

function bundleScenario() {
    reset();
    pay('a');
    pay('t1', { price: TEAM, amount: 10900, currency: 'usd' });
    pay('t_missing', { price: TEAM, amount: 10900, currency: 'usd' });
    pay('bedroom', { price: 'price_bedroom_athlete' });
    return ledgerFile([row('a'), row('t1', 'paid', 10900, 'usd'), row('ghost')]);
}

describe('single Price output is exactly what it was', () => {
    test('the full multi-kind report for one Price is unchanged, byte for byte', async () => {
        const f = scenario();
        const r = await run(args(f));
        expect(r.status).toBe(1);
        expect(r.stdout).toMatchInlineSnapshot(`
          "key mode: live    window: last 90 days    price: price_blueprint
          ledger rows (stripe): 14
          stripe payments in window: 14

          [1] Paid at Stripe but missing from the ledger: 1
                pi_missing   stripe: paid, no refund or dispute   ledger: no row   j***@gmail.com
              Action: The webhook event was lost. Resend checkout.session.completed from the endpoint's delivery log in Stripe (Developers, Webhooks, the endpoint, the event); do NOT edit rows by hand.

          [2] Ledger not "refunded" but Stripe shows a full refund: 1
                pi_refunded   stripe: fully refunded   ledger: paid   j***@gmail.com
              Action: Resend the charge.refunded event from the endpoint's delivery log in Stripe; do NOT edit rows by hand.

          [3] Ledger "paid" but a real dispute is open or lost: 2
                pi_disp_open   stripe: dispute needs_response   ledger: paid   j***@gmail.com
                pi_disp_lost   stripe: dispute lost   ledger: paid   j***@gmail.com
              Action: Resend the charge.dispute.created event from the endpoint's delivery log in Stripe; do NOT edit rows by hand.

          [4] Ledger "disputed" but the dispute was won, or was only an inquiry: 2
                pi_won_wrongly_disputed   stripe: dispute won   ledger: disputed   j***@gmail.com
                pi_inq_wrongly_disputed   stripe: inquiry only (warning_needs_response)   ledger: disputed   j***@gmail.com
              Action: Resend the charge.dispute.closed event from the endpoint's delivery log in Stripe; do NOT edit rows by hand.

          [5] Ledger "refunded" but Stripe is not fully refunded: 1
                pi_not_refunded   stripe: paid, no refund or dispute   ledger: refunded   j***@gmail.com
              Action: Check the payment in the Stripe dashboard first, then resend the latest event for it from the delivery log; do NOT edit rows by hand.

          [6] Amount or currency differs: 2
                pi_amount   stripe: paid, no refund or dispute   ledger: 4000 gbp (Stripe 4900 gbp)   j***@gmail.com
                pi_currency   stripe: paid, no refund or dispute   ledger: 4900 usd (Stripe 4900 gbp)   j***@gmail.com
              Action: Compare the payment in Stripe with the ledger row and report it to the developer; do NOT edit rows by hand.

          [7] In the ledger but not found at Stripe in this window (informational): 1
                pi_old_one   stripe: not found in window   ledger: paid   j***@gmail.com
              Action: Usually the purchase predates the window or used another Price; widen --since-days to check. Nothing to fix unless it should be in the window.

          9 mismatch(es) found across 14 Stripe payments.
          "
        `);
    });
});

describe('several Prices in one run', () => {
    test('bundle + $99 + a ghost row + a missing row: one report, each Price counted', async () => {
        const f = bundleScenario();
        const r = await run(both(f));
        expect(r.status).toBe(1);
        expect(section(r.stdout, 1)).toContain('pi_t_missing');
        expect(section(r.stdout, 1)).not.toMatch(/pi_t1(?!\w)|pi_a(?!\w)/);
        expect(section(r.stdout, 7)).toContain('pi_ghost');
        expect(section(r.stdout, 7)).not.toMatch(/pi_t1(?!\w)|pi_a(?!\w)/);
        expect(r.stdout).toContain('stripe payments in window: 3');
        expect(stat(r.stdout, PRICE)).toBe(`${PRICE} stripe payments: 1 ledger rows matched: 1`);
        expect(stat(r.stdout, TEAM)).toBe(`${TEAM} stripe payments: 2 ledger rows matched: 1`);
        expect(r.stdout).toMatch(new RegExp(`prices: ${PRICE}, ${TEAM}`));
        expect(r.stdout).not.toContain('pi_bedroom');                  // an unlisted Price is still ignored
        expect(requests.every((q) => q.method === 'GET')).toBe(true);
    });

    test('a session is counted once and a Price with no sessions is visible', async () => {
        reset();
        pay('a');
        sessions[0]._items.data.push({ price: { id: TEAM } }); sessions[0].line_items = sessions[0]._items;   // one session, both Prices
        const r = await run([ledgerFile([row('a')]), '--price-id', PRICE, '--price-id', TEAM, '--price-id', 'price_nothing_sold']);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('stripe payments in window: 1');
        expect(stat(r.stdout, 'price_nothing_sold')).toMatch(/^price_nothing_sold stripe payments: 0 ledger rows matched: 0/);
        expect(r.stdout).toMatch(/price_nothing_sold.*no Stripe payments/);
    });

    test('run with only ONE Price, the other Price\'s ledger rows are reported as unexplained (kind 7)', async () => {
        const f = bundleScenario();
        const onlyMain = await run(args(f));
        expect(section(onlyMain.stdout, 7)).toMatch(/pi_t1(?!\w)/);
        expect(section(onlyMain.stdout, 7)).toContain('pi_ghost');
        const onlyTeam = await run([f, '--price-id', TEAM]);
        expect(section(onlyTeam.stdout, 7)).toMatch(/pi_a(?!\w)/);
        expect(section(onlyTeam.stdout, 7)).toContain('pi_ghost');
    });

    test('repeated flag, comma-separated STRIPE_PRICE_ID and spaces all give the same report', async () => {
        const f = bundleScenario();
        const a = await run(both(f));
        const b = await run([f], { STRIPE_PRICE_ID: `${PRICE},${TEAM}` });
        const c = await run([f], { STRIPE_PRICE_ID: ` ${PRICE} , ${TEAM} ,, ` });
        const d = await run([f, '--price-id', PRICE], { STRIPE_PRICE_ID: TEAM });   // a flag wins over the environment, as before
        expect(b.stdout).toBe(a.stdout);
        expect(c.stdout).toBe(a.stdout);
        expect(d.stdout).toContain('stripe payments in window: 1');
        expect(a.status).toBe(1);
    });

    test('an empty list or a bad Price in the list cannot run: exit 2, no request', async () => {
        const f = bundleScenario();
        for (const [argv, env] of [[[f], { STRIPE_PRICE_ID: ' , ,' }], [[f, '--price-id', PRICE, '--price-id', 'prod_x'], {}], [[f], { STRIPE_PRICE_ID: `${PRICE},nonsense` }]]) {
            const r = await run(argv, env);
            expect(r.status).toBe(2);
            expect(requests.length).toBe(0);
        }
    });

    test('the amount rule is unchanged per Price: a discounted bundle compares the subtotal', async () => {
        reset(); pay('t', { price: TEAM, amount: 10800, subtotal: 10900, currency: 'usd' });
        const ok = await run(both(ledgerFile([row('t', 'paid', 10900, 'usd')])));
        expect(ok.status).toBe(0);
        const bad = await run(both(ledgerFile([row('t', 'paid', 10800, 'usd')])));
        expect(section(bad.stdout, 6)).toContain('pi_t');
    });
});

describe('the optional product label check', () => {
    const labelled = (a, t1) => ledgerFile([prow('a', a), prow('t1', t1, 10900, 'usd')]);
    const base = () => { reset(); pay('a'); pay('t1', { price: TEAM, amount: 10900, currency: 'usd' }); };

    test('column present and team Price named: correct labels (blank, null, complete-team) are clean', async () => {
        base();
        const r = await run(both(labelled('', 'complete-team'), ['--team-price-id', TEAM]));
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/product labels: checked/);
        const j = ledgerFile([{ ...row('a'), product: null }, prow('t1', 'complete-team', 10900, 'usd')]);
        expect((await run(both(j, ['--team-price-id', TEAM]))).status).toBe(0);
    });

    test('a bundle row without the label, and a $99 row with it, are label mismatches: exit 1', async () => {
        base();
        const r = await run(both(labelled('complete-team', ''), ['--team-price-id', TEAM]));
        expect(r.status).toBe(1);
        const k = section(r.stdout, 8);
        expect(k).toMatch(/pi_a(?!\w).*ledger: complete-team/);
        expect(k).toMatch(/pi_t1(?!\w).*ledger: \(blank\)/);
        expect(k).toMatch(/label only/);
        expect(r.stdout).toMatch(/2 mismatch/);
    });

    test('the team Price can come from STRIPE_TEAM_PRICE_ID', async () => {
        base();
        const r = await run(both(labelled('', '')), { STRIPE_TEAM_PRICE_ID: TEAM });
        expect(section(r.stdout, 8)).toContain('pi_t1');
    });

    test('team Price not named: labels are not checked, said once, never a failure', async () => {
        base();
        const r = await run(both(labelled('complete-team', '')));
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/product labels: not checked/);
        expect(r.stdout).not.toMatch(/\[8\]/);
    });

    test('column absent: one line says so, the check is skipped, exit 0', async () => {
        base();
        const f = ledgerFile([row('a'), row('t1', 'paid', 10900, 'usd')]);
        const r = await run(both(f, ['--team-price-id', TEAM]));
        expect(r.status).toBe(0);
        expect(r.stdout.match(/no product column/g)).toHaveLength(1);
        expect(r.stdout).not.toMatch(/\[8\]/);
    });

    test('a team Price that is not among the listed Prices cannot run: exit 2', async () => {
        base();
        const r = await run([labelled('', ''), '--price-id', PRICE, '--team-price-id', TEAM]);
        expect(r.status).toBe(2);
        expect(requests.length).toBe(0);
    });
});

/* Mutation checks: each variant breaks one detection; the matching test's
   assertion must fail against it, proving the test can see the defect. */
describe('mutation checks (a broken variant must be caught)', () => {
    const variant = (name, from, to) => {
        const src = fs.readFileSync(SCRIPT, 'utf8');
        expect(src, `mutation target missing: ${name}`).toContain(from);
        const f = path.join(TMP, `${name}.mjs`);
        fs.writeFileSync(f, src.replace(from, to));
        return f;
    };

    test('partial refund treated as full is caught by the partial-refund assertion', async () => {
        const f = scenario();
        const broken = variant('partialAsFull', 'ch.amount_refunded >= ch.amount', 'ch.amount_refunded > 0');
        const r = await run(args(f), {}, broken);
        expect(r.stdout).toMatch(/pi_partial(?!\w)/);           // the real test asserts this is ABSENT
    });

    test('inquiry treated as a real dispute is caught', async () => {
        const f = scenario();
        const broken = variant('inquiryAsReal', "if (/^warning_/.test(st)) out.dispute = 'inquiry';", "if (false) out.dispute = 'inquiry';");
        const r = await run(args(f), {}, broken);
        expect(r.stdout).toMatch(/pi_inquiry(?!\w)/);
    });

    test('a missed real dispute (kind 3) is caught', async () => {
        const f = scenario();
        const broken = variant('missDispute', "else if (p.expected === 'disputed' && ls === 'paid') add(3, p, ls);", '');
        const r = await run(args(f), {}, broken);
        expect(section(r.stdout, 3)).not.toContain('pi_disp_open');
    });

    test('a missed missing-row (kind 1) is caught', async () => {
        const f = scenario();
        const broken = variant('missMissing', "if (!row) { add(1, p, 'no row'); continue; }", 'if (!row) continue;');
        const r = await run(args(f), {}, broken);
        expect(r.stdout).not.toContain('pi_missing');
    });

    test('a client that can POST is caught by the GET-only guard', async () => {
        const broken = variant('allowPost', "if (method !== 'GET') throw", "if (false) throw");
        const mod = await import(broken);
        let called = false;
        const s = mod.makeStripe({ base: 'http://x', key: KEY, fetchImpl: async () => { called = true; return { ok: true, json: async () => ({}) }; } });
        await s.send('POST', '/v1/refunds');
        expect(called).toBe(true);                          // the real test asserts it is false
    });
});
