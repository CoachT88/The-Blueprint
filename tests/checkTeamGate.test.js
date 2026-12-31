import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTNER_EVENTS, BLUEPRINT_EVENTS, judgePrice, judgeEndpoints } from '../tools/launch/check-team-gate.mjs';

/**
 * tools/launch/check-team-gate.mjs is run by the owner, on their own machine, once per Stripe key, before the Complete Coaching
 * Team is switched on. It must say whether the $109 Price, both webhook endpoints and each Worker's own key are ready, read
 * only, exit non-zero on any gap, and never print or misdirect the key.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'tools/launch/check-team-gate.mjs');
const KEY = 'sk_live_NEVER_PRINT_THIS_0123456789';
const PARTNER = 'https://bedroomathlete.theblueprint.site/api/stripe-webhook';
const ARGS = ['--price-id', 'price_team', '--standalone-price-id', 'price_99', '--partner-url', PARTNER];

const PRICE = { id: 'price_team', livemode: true, active: true, currency: 'usd', unit_amount: 10900, type: 'one_time', recurring: null, billing_scheme: 'per_unit', tax_behavior: 'inclusive' };
const EP_BP = { id: 'we_bp', livemode: true, status: 'enabled', url: 'https://theblueprint.site/api/stripe-webhook', enabled_events: [...BLUEPRINT_EVENTS, 'checkout.session.expired'] };
const EP_BA = { id: 'we_ba', livemode: true, status: 'enabled', url: PARTNER, enabled_events: [...PARTNER_EVENTS, 'checkout.session.async_payment_succeeded'] };
const GOOD = () => ({
    price_team: { status: 200, body: PRICE },
    price_99: { status: 200, body: { ...PRICE, id: 'price_99', unit_amount: 9900 } },
    webhook_endpoints: { status: 200, body: { data: [EP_BP, EP_BA] } },
    sessions_list: { status: 200, body: { data: [{ id: 'cs_live_a1', payment_intent: 'pi_1' }] } },
    sessions_other: { status: 200, body: {} },
    disputes: { status: 200, body: { data: [] } },
});
const DENIED = (what) => ({ status: 403, body: { error: { type: 'invalid_request_error', message: `The provided key does not have the required permissions. Having the '${what}' permission would allow this request to continue.` } } });

let server, port, routes, seen;
beforeAll(async () => {
    server = http.createServer((req, res) => {
        seen.push(req.method);
        const u = new URL(req.url, 'http://x');
        let r;
        if (u.pathname.startsWith('/v1/prices/')) r = routes[u.pathname.split('/').pop()] || { status: 404, body: { error: { message: 'no such price' } } };
        else if (u.pathname === '/v1/webhook_endpoints') r = routes.webhook_endpoints;
        else if (u.pathname === '/v1/disputes') r = routes.disputes;
        else if (u.pathname === '/v1/checkout/sessions' && !u.searchParams.has('payment_intent')) r = routes.sessions_list;
        else r = u.search.includes('expand') && routes.session_expand ? routes.session_expand : routes.sessions_other;
        res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); port = server.address().port;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { routes = GOOD(); seen = []; });

const run = (args = ARGS, env = {}) => new Promise((resolve) => {
    execFile('node', [SCRIPT, ...args], { env: { PATH: process.env.PATH, STRIPE_API_BASE: `http://127.0.0.1:${port}`, STRIPE_SECRET_KEY: KEY, ...env }, encoding: 'utf8', timeout: 20000 },
        (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
});

describe('the Complete Coaching Team gate: the account', () => {
    test('a correct Price and both endpoints: every check passes, exit 0, nothing but GETs, and the key is never printed', async () => {
        const r = await run();
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/PASS .*is live mode/);
        expect(r.stdout).toMatch(/PASS .*the amount is 10900 cents/);
        expect(r.stdout).toMatch(/PASS .*Blueprint's endpoint is enabled and receives all five/);
        expect(r.stdout).toMatch(/PASS .*Bedroom Athlete's endpoint is enabled at the partner URL/);
        expect(r.stdout + r.stderr).not.toContain(KEY);
        expect(seen.length).toBeGreaterThan(0);
        expect(new Set(seen)).toEqual(new Set(['GET']));
    });

    test.each([
        ['the wrong amount', { unit_amount: 9900 }, /FAIL .*the amount is 9900 cents, expected 10900/],
        ['a subscription', { type: 'recurring', recurring: { interval: 'month' } }, /FAIL .*recurring/],
        ['an archived Price', { active: false }, /FAIL .*archived/],
        ['tax added on top', { tax_behavior: 'exclusive' }, /FAIL .*ON TOP/],
        ['a test-mode Price under a live key', { livemode: false }, /FAIL .*is test mode/],
        ['a Price with tiers', { billing_scheme: 'tiered' }, /FAIL .*single fixed amount/],
        ['another currency', { currency: 'eur' }, /FAIL .*currency is eur/],
    ])('%s closes the gate', async (_n, over, re) => {
        routes.price_team = { status: 200, body: { ...PRICE, ...over } };
        const r = await run();
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(re);
        expect(r.stdout).toMatch(/THE GATE IS CLOSED/);
    });

    test('an unspecified tax setting is a thing only the owner can confirm: INFO, not a failure', async () => {
        routes.price_team = { status: 200, body: { ...PRICE, tax_behavior: 'unspecified' } };
        const r = await run();
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/INFO .*Stripe Tax is OFF/);
    });

    test('before the Price exists the endpoints are still checked, the Price is not asked for, and the run says it is not the final gate', async () => {
        let priceCalls = 0; const orig = routes.price_team; Object.defineProperty(routes, 'price_team', { get() { priceCalls++; return orig; }, configurable: true });
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BP, { ...EP_BA, enabled_events: ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'] }] } };
        let r = await run(['--partner-url', PARTNER]);
        expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*Bedroom Athlete's endpoint does not receive charge\.dispute\.funds_withdrawn/);
        expect(r.stdout).toMatch(/INFO .*NOT the final gate/); expect(priceCalls).toBe(0);
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BP, EP_BA] } };
        r = await run(['--partner-url', PARTNER]);
        expect(r.status).toBe(0); expect(r.stdout).toMatch(/Price was not checked/);
    });

    test('the bundle cannot be the $99 Price', async () => {
        const r = await run(['--price-id', 'price_team', '--standalone-price-id', 'price_team', '--partner-url', PARTNER]);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*this is the \$99 Price/);
    });

    test('a Price Stripe does not have is reported as missing', async () => {
        const r = await run(['--price-id', 'price_nope', '--partner-url', PARTNER]);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*no live-mode Price price_nope/);
    });

    test('the Blueprint endpoint: missing, disabled, or short of an event, each says which', async () => {
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BA] } };
        let r = await run(); expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*no live webhook endpoint for https:\/\/theblueprint.site/);
        routes.webhook_endpoints = { status: 200, body: { data: [{ ...EP_BP, status: 'disabled' }, EP_BA] } };
        r = await run(); expect(r.stdout).toMatch(/FAIL .*Blueprint's endpoint exists but is disabled/);
        routes.webhook_endpoints = { status: 200, body: { data: [{ ...EP_BP, enabled_events: ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'] }, EP_BA] } };
        r = await run(); expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*Blueprint's endpoint does not receive charge\.dispute\.funds_withdrawn/);
    });

    test("Bedroom Athlete's endpoint: no match for the partner URL, disabled, or short of an event; a wildcard passes", async () => {
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BP, { ...EP_BA, url: 'https://bedroomathlete.theblueprint.site/api/stripe-webhook/' }] } };
        let r = await run(); expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*no webhook endpoint at exactly the partner URL/);
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BP, { ...EP_BA, status: 'disabled' }] } };
        r = await run(); expect(r.stdout).toMatch(/FAIL .*Bedroom Athlete's endpoint exists but is disabled/);
        routes.webhook_endpoints = { status: 200, body: { data: [EP_BP, { ...EP_BA, enabled_events: ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'] }] } };
        r = await run(); expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*Bedroom Athlete's endpoint does not receive charge\.dispute\.funds_withdrawn/);
        routes.webhook_endpoints = { status: 200, body: { data: [{ ...EP_BP, enabled_events: ['*'] }, { ...EP_BA, enabled_events: ['*'] }] } };
        r = await run(); expect(r.status).toBe(0);
    });

    test('a test-mode endpoint does not stand in for a live one', async () => {
        routes.webhook_endpoints = { status: 200, body: { data: [{ ...EP_BP, livemode: false }, { ...EP_BA, livemode: false }] } };
        const r = await run(); expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*no live webhook endpoint/);
    });

    test('a key that cannot read Prices or Webhook Endpoints skips those checks and says what to run instead', async () => {
        routes.price_team = DENIED('rak_price_read'); routes.webhook_endpoints = DENIED('rak_webhook_endpoint_read');
        const r = await run();
        expect(r.stdout).toMatch(/SKIP .*cannot read Prices/);
        expect(r.stdout).toMatch(/SKIP .*cannot read webhook endpoints/);
        expect(r.status).toBe(0);
    });
});

describe("the Complete Coaching Team gate: each Worker's own key", () => {
    test("the Blueprint's key: every call its Worker makes is tried, and all allowed passes", async () => {
        const r = await run([...ARGS, '--probe', 'blueprint']);
        expect(r.status).toBe(0);
        for (const re of [/allowed: read webhook endpoints/, /allowed: read the \$109 Price/, /allowed: read the \$99 Price/, /allowed: list Checkout Sessions/, /allowed: read a session's line items/, /allowed: find the session behind a payment/]) expect(r.stdout).toMatch(re);
    });

    test("Bedroom Athlete's key without Disputes: Read fails the gate, names the permission and keeps going", async () => {
        routes.disputes = DENIED('rak_dispute_read');
        const r = await run([...ARGS, '--probe', 'ba']);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*refused \(403\): list Disputes.*needs: Disputes: Read/);
        expect(r.stdout).toMatch(/Having the 'rak_dispute_read' permission/);
        expect(r.stdout).toMatch(/PASS +allowed: list Checkout Sessions/);
        expect(r.stdout + r.stderr).not.toContain(KEY);
    });

    test("Bedroom Athlete's key that cannot expand line items reports it (this is the unverified restricted-key question)", async () => {
        routes.session_expand = DENIED('rak_product_read');
        const r = await run([...ARGS, '--probe', 'ba']);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*refused \(403\): read one session with its line items.*Prices or Products: Read/);
    });

    test("Bedroom Athlete's key, all allowed: passes, and it tried the Disputes list and the bundle read", async () => {
        const r = await run([...ARGS, '--probe', 'ba']);
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/allowed: list Disputes/);
        expect(r.stdout).toMatch(/allowed: read one session with its line items and charge/);
    });

    test('an account with no Checkout Session to probe says so instead of guessing', async () => {
        routes.sessions_list = { status: 200, body: { data: [] } };
        const r = await run([...ARGS, '--probe', 'ba']);
        expect(r.stdout).toMatch(/INFO .*no Checkout Session to probe/);
        expect(r.status).toBe(0);
    });
});

describe('the Complete Coaching Team gate: the tool itself', () => {
    test('no key: exit 2 and a pointer, never a crash', async () => {
        const r = await run(ARGS, { STRIPE_SECRET_KEY: '' });
        expect(r.status).toBe(2);
        expect(r.stdout).toMatch(/STRIPE_SECRET_KEY is not set/);
    });
    test('a test key is refused for a live check, and works for a rehearsal with --mode test', async () => {
        let r = await run(ARGS, { STRIPE_SECRET_KEY: 'sk_test_REHEARSAL_0123456789' });
        expect(r.status).toBe(1); expect(r.stdout).toMatch(/FAIL .*test key but the check is for live/);
        const t = (o) => ({ ...o, livemode: false });
        routes.price_team = { status: 200, body: t(PRICE) }; routes.webhook_endpoints = { status: 200, body: { data: [t(EP_BP), t(EP_BA)] } };
        r = await run([...ARGS, '--mode', 'test'], { STRIPE_SECRET_KEY: 'sk_test_REHEARSAL_0123456789' });
        expect(r.status).toBe(0);
    });
    test('the key is never sent anywhere but api.stripe.com or this machine', async () => {
        const r = await run(ARGS, { STRIPE_API_BASE: 'https://collector.example.com' });
        expect(r.status).toBe(2);
        expect(r.stdout).toMatch(/refusing to send the key/);
    });
    test('Stripe unreachable: exit 2, not a pass', async () => {
        const r = await run(ARGS, { STRIPE_API_BASE: 'http://127.0.0.1:1' });
        expect(r.status).toBe(2);
    });
    test('missing or malformed arguments are refused before any request', async () => {
        for (const args of [[], ['--price-id', 'nope', '--partner-url', PARTNER], ['--price-id', 'price_team'], ['--partner-url', 'http://insecure.example'], [...ARGS, '--team-cents', '5'], [...ARGS, '--probe', 'someone']]) {
            seen = []; const r = await run(args); expect(r.status, args.join(' ')).toBe(2); expect(seen, args.join(' ')).toEqual([]);
        }
    });
    test("THE EVENT LIST IS THE CHECKOUT GUARD'S: the tool and create-team-checkout-session.js name the same five", () => {
        const src = readFileSync(path.join(ROOT, 'functions/api/create-team-checkout-session.js'), 'utf8');
        const body = /const PARTNER_EVENTS = \[([\s\S]*?)\];/.exec(src)[1];
        expect([...body.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]).sort()).toEqual([...PARTNER_EVENTS].sort());
    });
    test("and the Blueprint's list is the events its webhook acts on", () => {
        const src = readFileSync(path.join(ROOT, 'functions/api/stripe-webhook.js'), 'utf8');
        const handled = new Set([...src.matchAll(/case '((?:checkout\.session|charge)\.[a-z_.]+)':/g)].map((m) => m[1]));
        for (const e of BLUEPRINT_EVENTS) expect(handled.has(e), e).toBe(true);
    });
    test('the pure judges refuse nothing silently: an unreadable Price or endpoint list is a failure', () => {
        expect(judgePrice(null, { cents: 10900, live: true }).some((f) => f.level === 'FAIL')).toBe(true);
        expect(judgeEndpoints(null, { live: true, blueprintHost: 'theblueprint.site', partnerUrl: PARTNER }).some((f) => f.level === 'FAIL')).toBe(true);
    });
});
