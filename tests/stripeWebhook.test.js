import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { __test as hook, onRequestPost } from '../functions/api/stripe-webhook.js';
import { onRequestPost as createSession } from '../functions/api/create-checkout-session.js';

/**
 * THE STRIPE WEBHOOK HANDS OUT PAID ACCESS.
 *
 * Anyone on the internet can POST to it. The signature check is the only
 * thing between a real purchase and a stranger with curl, so it gets tested
 * against a real HMAC rather than a stubbed one: every signature below is
 * computed here with Web Crypto, the same primitive the handler uses, so a
 * passing test means the handler would accept what Stripe actually sends.
 *
 * The ledger behaviour (multiple purchases, refunds, revocation) needs a
 * database and lives in tests/live/purchaseLedger.test.js, which runs
 * against staging under the production-write gate. This file is the pure
 * half: signatures, product identity, and the helpers that must not leak.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

const SECRET = 'whsec_test_blueprint_0123456789abcdef';

/* Checkout opens only when fulfilment is in place (see fulfilmentConfig in
   create-checkout-session.js), so every session-endpoint test needs the
   webhook-side variables and a Stripe account that holds an enabled endpoint. */
const FULFILMENT_ENV = {
    STRIPE_WEBHOOK_SECRET: SECRET,
    SUPABASE_URL: 'https://stub.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    STRIPE_LIVEMODE: 'false',
    STRIPE_CHECKOUT_OPEN: 'true',
};
const ENDPOINT_LIST = { object: 'list', data: [{
    status: 'enabled', url: 'https://theblueprint.site/api/stripe-webhook',
    enabled_events: ['checkout.session.completed'] }] };
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)]
    .map(b => b.toString(16).padStart(2, '0')).join('');

/** Sign a body the way Stripe does, so the tests exercise the real path. */
async function sign(body, { secret = SECRET, ts = Math.floor(Date.now() / 1000) } = {}) {
    const key = await crypto.subtle.importKey(
        'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${body}`));
    return { header: `t=${ts},v1=${hex(mac)}`, ts, sig: hex(mac) };
}

const ENV = {
    STRIPE_PRICE_CENTS: '9900',
    STRIPE_CURRENCY: 'usd',
};

const paidSession = (over = {}) => ({
    id: 'cs_test_1',
    mode: 'payment',
    payment_status: 'paid',
    amount_subtotal: 9900,
    amount_total: 9900,
    currency: 'usd',
    payment_intent: 'pi_test_1',
    customer_details: { email: 'buyer@example.com' },
    ...over,
});

describe('signature verification, against a real HMAC', () => {
    test('A CORRECTLY SIGNED BODY IS ACCEPTED', async () => {
        const body = JSON.stringify({ id: 'evt_1' });
        const { header } = await sign(body);
        expect(await hook.verifySignature(body, header, SECRET)).toEqual({ ok: true });
    });

    test('THE WRONG SECRET IS REJECTED', async () => {
        const body = JSON.stringify({ id: 'evt_1' });
        const { header } = await sign(body, { secret: 'whsec_someone_elses_secret_xxxx' });
        const r = await hook.verifySignature(body, header, SECRET);
        expect(r.ok).toBe(false);
        expect(r.reason).toMatch(/no signature matched/);
    });

    test('A TAMPERED BODY IS REJECTED', async () => {
        /* The attack this exists for: take a real signed purchase, change
           the email to your own, replay it. */
        const original = JSON.stringify({ id: 'evt_1', email: 'buyer@example.com' });
        const { header } = await sign(original);
        const tampered = JSON.stringify({ id: 'evt_1', email: 'attacker@example.com' });
        const r = await hook.verifySignature(tampered, header, SECRET);
        expect(r.ok).toBe(false);
    });

    test('A STALE TIMESTAMP IS REJECTED, WHICH IS WHAT STOPS A LATER REPLAY', async () => {
        const body = JSON.stringify({ id: 'evt_1' });
        const old = Math.floor(Date.now() / 1000) - 3600;
        const { header } = await sign(body, { ts: old });
        const r = await hook.verifySignature(body, header, SECRET);
        expect(r.ok).toBe(false);
        expect(r.reason).toMatch(/outside tolerance/);
    });

    test('a future timestamp beyond tolerance is rejected too', async () => {
        const body = JSON.stringify({ id: 'evt_1' });
        const { header } = await sign(body, { ts: Math.floor(Date.now() / 1000) + 3600 });
        expect((await hook.verifySignature(body, header, SECRET)).ok).toBe(false);
    });

    test('a signature within tolerance is accepted', async () => {
        const body = JSON.stringify({ id: 'evt_1' });
        const { header } = await sign(body, { ts: Math.floor(Date.now() / 1000) - 60 });
        expect((await hook.verifySignature(body, header, SECRET)).ok).toBe(true);
    });

    test('ROTATION: several v1 signatures, one matching, is accepted', async () => {
        /* During a secret rotation Stripe signs with both. Checking only the
           first would drop events for the length of the rotation. */
        const body = JSON.stringify({ id: 'evt_1' });
        const ts = Math.floor(Date.now() / 1000);
        const good = await sign(body, { ts });
        const bad = await sign(body, { secret: 'whsec_old_rotated_out_secret_x', ts });
        const header = `t=${ts},v1=${bad.sig},v1=${good.sig}`;
        expect((await hook.verifySignature(body, header, SECRET)).ok).toBe(true);
    });

    test('a missing or malformed header is rejected, never waved through', async () => {
        const body = '{}';
        for (const header of [null, undefined, '', 'garbage', 't=123', 'v1=abc',
            't=notanumber,v1=abc']) {
            const r = await hook.verifySignature(body, header, SECRET);
            expect(r.ok, `accepted header: ${String(header)}`).toBe(false);
        }
    });

    test('the comparison is length-safe and rejects a prefix', () => {
        expect(hook.constantTimeEqual('abcdef', 'abcdef')).toBe(true);
        expect(hook.constantTimeEqual('abcdef', 'abcde')).toBe(false);
        expect(hook.constantTimeEqual('abcdef', 'abcdeg')).toBe(false);
        expect(hook.constantTimeEqual('', '')).toBe(true);
        expect(hook.constantTimeEqual(null, 'abc')).toBe(false);
        expect(hook.constantTimeEqual('abc', undefined)).toBe(false);
    });
});

describe('product identity: no verified product, no access', () => {
    test('A PAID SESSION AT THE RIGHT PRICE IS A PURCHASE', () => {
        expect(hook.notAPurchase(paidSession(), ENV)).toBeNull();
    });

    test('A SUBSCRIPTION IS NOT THIS PRODUCT', () => {
        expect(hook.notAPurchase(paidSession({ mode: 'subscription' }), ENV))
            .toMatch(/mode was subscription/);
    });

    test('AN UNPAID OR PENDING SESSION IS NOT A PURCHASE', () => {
        for (const status of ['unpaid', 'no_payment_required', undefined]) {
            expect(hook.notAPurchase(paidSession({ payment_status: status }), ENV))
                .toMatch(/payment_status/);
        }
    });

    test('THE WRONG AMOUNT IS REFUSED, WHICH IS WHAT STOPS A $1 UNLOCK', () => {
        expect(hook.notAPurchase(paidSession({ amount_subtotal: 100, amount_total: 100 }), ENV))
            .toMatch(/amount was 100/);
        expect(hook.notAPurchase(paidSession({ amount_subtotal: 9800, amount_total: 9800 }), ENV))
            .toMatch(/amount was 9800/);
    });

    test('TAX ON TOP DOES NOT BREAK IT: subtotal is compared, not total', () => {
        /* With Stripe Tax enabled amount_total exceeds the price. Comparing
           the total would refuse every taxed purchase. */
        expect(hook.notAPurchase(
            paidSession({ amount_subtotal: 9900, amount_total: 10692 }), ENV)).toBeNull();
    });

    test('and the total is used when no subtotal is present', () => {
        const s = paidSession({ amount_total: 9900 });
        delete s.amount_subtotal;
        expect(hook.notAPurchase(s, ENV)).toBeNull();
    });

    test('the wrong currency is refused', () => {
        expect(hook.notAPurchase(paidSession({ currency: 'eur' }), ENV))
            .toMatch(/currency was eur/);
    });

    test('MISSING PRICE CONFIG IS A REFUSAL, NOT A FREE PASS', () => {
        /* The lesson the Ko-fi handler already learned: a check that only
           runs when its config happens to be set is a lock that unlocks
           itself when you lose the key. */
        for (const env of [{}, { STRIPE_PRICE_CENTS: '' },
            { STRIPE_PRICE_CENTS: 'abc' }, { STRIPE_PRICE_CENTS: '0' },
            { STRIPE_PRICE_CENTS: '-9900' }]) {
            expect(hook.notAPurchase(paidSession(), env), JSON.stringify(env))
                .toMatch(/STRIPE_PRICE_CENTS is not configured/);
        }
    });

    test('a non-object session is refused rather than throwing', () => {
        for (const s of [null, undefined, 'string', 42]) {
            expect(hook.notAPurchase(s, ENV)).toBeTruthy();
        }
    });
});

describe('the email that becomes the entitlement key', () => {
    test('customer_details wins, with customer_email as the fallback', () => {
        expect(hook.sessionEmail(paidSession())).toBe('buyer@example.com');
        const s = paidSession({ customer_details: null, customer_email: 'alt@example.com' });
        expect(hook.sessionEmail(s)).toBe('alt@example.com');
        const none = paidSession({ customer_details: null });
        delete none.customer_email;
        expect(hook.sessionEmail(none)).toBeNull();
    });

    test('junk is refused before it can be written to members', () => {
        for (const bad of [null, undefined, '', 'a@b', 'no-at-sign', '@example.com',
            'spaces in@example.com', 'x'.repeat(300) + '@example.com', 42]) {
            expect(hook.isPlausibleEmail(bad), `accepted: ${String(bad)}`).toBe(false);
        }
        for (const good of ['buyer@example.com', 'a.b+tag@sub.example.co.uk']) {
            expect(hook.isPlausibleEmail(good), `rejected: ${good}`).toBe(true);
        }
    });
});

describe('nothing private reaches a log', () => {
    test('AN EMAIL IS NEVER LOGGED IN FULL', () => {
        const r = hook.redactEmail('christopher.taylor@gmail.com');
        expect(r).toBe('ch***@gmail.com');
        expect(r).not.toContain('christopher');
        expect(hook.redactEmail(null)).toBe('<none>');
        expect(hook.redactEmail('nonsense')).toBe('<none>');
    });

    test('the handler logs no raw body, event or email', () => {
        const src = read('functions/api/stripe-webhook.js');
        const logs = [...src.matchAll(/console\.(log|error|warn)\(([^;]*)\);/g)]
            .map(m => m[2]);
        expect(logs.length).toBeGreaterThan(5);
        /* The word "email" inside a message literal is not a leak. Only an
           email-bearing EXPRESSION is, so string literals come out first. */
        const code = (line) => line
            .replace(/'(?:[^'\\]|\\.)*'/g, "''")
            .replace(/"(?:[^"\\]|\\.)*"/g, '""')
            .replace(/`(?:[^`\\$]|\\.|\$(?!\{))*`/g, '``');
        for (const line of logs) {
            const expr = code(line);
            expect(expr, `log may leak a body: ${line}`).not.toMatch(/\brawBody\b/);
            expect(expr, `log may leak the event: ${line}`)
                .not.toMatch(/JSON\.stringify\(\s*event/);
            if (/\bemail\b/.test(expr)) {
                expect(expr, `log uses a bare email: ${line}`).toMatch(/redactEmail\(/);
            }
        }
    });

    test('NO HEALTH DATA IS SENT TO STRIPE', () => {
        /* The hard privacy line for this product. Checked as text because
           the failure mode is somebody adding a field for analytics. */
        const src = read('functions/api/create-checkout-session.js');
        for (const term of ['progress_checkins', 'photo', 'assessment', 'measurement',
            'erection', 'sessionLog', 'persisted']) {
            expect(src, `checkout session may send ${term} to Stripe`)
                .not.toMatch(new RegExp(`metadata\\[[^\\]]*${term}`, 'i'));
        }
        /* The only metadata is a product tag. */
        const meta = [...src.matchAll(/metadata\[([^\]]+)\]/g)].map(m => m[1]);
        expect(meta).toEqual(['product']);
    });
});

describe('the handler is configured to fail closed', () => {
    const src = () => read('functions/api/stripe-webhook.js');

    test('MISSING SECRETS REFUSE THE REQUEST', () => {
        expect(src()).toMatch(/if \(!env\.STRIPE_WEBHOOK_SECRET\)/);
        expect(src()).toMatch(/if \(!env\.SUPABASE_URL \|\| !env\.SUPABASE_SERVICE_ROLE_KEY\)/);
        expect(src()).toMatch(/Service unavailable/);
    });

    test('THE BODY IS READ ONCE AND VERIFIED BEFORE IT IS PARSED', () => {
        /* Measured inside onRequestPost. Searching the whole file would
           find the verifySignature DEFINITION, which sits above the handler,
           and the ordering assertion would pass for the wrong reason. */
        const whole = src();
        const handler = whole.slice(whole.indexOf('export async function onRequestPost'));
        const readAt = handler.indexOf('await request.text()');
        const verifyAt = handler.indexOf('await verifySignature(');
        const parseAt = handler.indexOf('JSON.parse(rawBody)');
        expect(readAt, 'the handler never reads the raw body').toBeGreaterThan(-1);
        expect(verifyAt, 'the handler never verifies a signature').toBeGreaterThan(-1);
        expect(parseAt, 'the handler never parses the raw body').toBeGreaterThan(-1);
        expect(verifyAt, 'the signature is checked before the body is read')
            .toBeGreaterThan(readAt);
        expect(parseAt, 'the body is parsed before the signature is checked')
            .toBeGreaterThan(verifyAt);
    });

    test('LIVEMODE IS CHECKED, SO A TEST EVENT CANNOT GRANT LIVE ACCESS', () => {
        expect(src()).toMatch(/event\.livemode/);
        expect(src()).toMatch(/STRIPE_LIVEMODE/);
        expect(src()).toMatch(/livemode mismatch/);
    });

    test('AN EVENT IS MARKED DONE ONLY AFTER THE WORK FINISHES', () => {
        /* The bug this guards. The first version inserted the event id and
           treated that as handled, so a later failure left the event marked
           seen: Stripe retried, the handler read a duplicate, answered 200,
           and the purchase was dropped with the money taken. */
        const whole = src();
        expect(whole).toMatch(/async function claimEvent/);
        expect(whole).toMatch(/async function completeEvent/);
        expect(whole).toMatch(/async function failEvent/);
        expect(whole, 'the old insert-means-handled gate is back')
            .not.toMatch(/firstSight/);

        /* completeEvent must be reachable only through finish(), so there is
           one place an event becomes done. */
        const handler = whole.slice(whole.indexOf('export async function onRequestPost'));
        const calls = [...handler.matchAll(/completeEvent\(/g)].length;
        expect(calls, 'completeEvent is called from more than one place').toBe(1);
        expect(handler).toMatch(/const finish = async \(reason\) => \{/);
    });

    test('A COMPLETED EVENT IS SKIPPED, AN UNFINISHED ONE IS RETRIED', () => {
        const whole = src();
        expect(whole).toMatch(/if \(claim === 'done'\)/);
        expect(whole).toMatch(/if \(claim === 'retry'\)/);
        expect(whole).toMatch(/already completed/);
        /* The retry path is logged at error level, because it means an
           earlier attempt took the money and did not finish. */
        expect(whole).toMatch(/console\.error\(`Stripe: RETRYING/);
    });

    test('A FAILURE LEAVES THE EVENT RETRYABLE AND RETURNS 500', () => {
        const whole = src();
        const tail = whole.slice(whole.lastIndexOf('} catch (e) {'));
        expect(tail).toMatch(/failEvent\(env, event\.id/);
        expect(tail).toMatch(/Internal error/);
        /* failEvent must not flip the row to done. */
        const fn = whole.slice(whole.indexOf('async function failEvent'),
            whole.indexOf('/* ── Supabase'));
        expect(fn, 'failEvent marks the event done').not.toMatch(/status: 'done'/);
    });

    test('and the idempotency the retry relies on is written down', () => {
        /* A retry proceeding is only safe because every write is idempotent.
           If that audit is deleted, the next person has no way to know the
           retry is safe, so the comment is load bearing. */
        const whole = src();
        expect(whole).toMatch(/every write this handler\s*\n \* makes is idempotent/);
        for (const op of ['purchases insert', 'members upsert', 'attachUid PATCH',
            'revoke_if_unpaid', 'restore_if_paid']) {
            expect(whole, `the idempotency audit does not cover ${op}`).toContain(op);
        }
    });

    test('USER_ID IS NEVER SENT ON THE MEMBERS UPSERT', () => {
        /* The rule the Ko-fi handler documents: merge-duplicates would
           overwrite an identity a claim had already attached, and a repeat
           purchase would move a live entitlement to another account. */
        const s = src();
        /* Slice to the function's own closing brace. Slicing to the next
           function name swallowed attachUid's doc comment, which mentions
           user_id, and the test failed on a comment rather than on code. */
        const from = s.indexOf('async function upsertMember');
        const fn = s.slice(from, s.indexOf('\n}', from) + 2);
        expect(fn).toMatch(/resolution=merge-duplicates/);
        expect(fn, 'the upsert body mentions user_id').not.toMatch(/user_id/);
    });

    test('THE ATTACH CANNOT STEAL AN OWNED OR REVOKED ENTITLEMENT', () => {
        const s = src();
        const fn = s.slice(s.indexOf('async function attachUid'),
            s.indexOf('async function findSoleAuthUser'));
        expect(fn).toMatch(/user_id=is\.null/);
        expect(fn).toMatch(/revoked_at=is\.null/);
    });

    test('auto-attach by address requires exactly one CONFIRMED user', () => {
        const s = src();
        const fn = s.slice(s.indexOf('async function findSoleAuthUser'),
            s.indexOf('async function resolvePurchase'));
        expect(fn).toMatch(/email_confirmed_at \|\| u\.confirmed_at/);
        expect(fn).toMatch(/exact\.length === 1/);
    });

    test('A PARTIAL REFUND DOES NOT REVOKE ACCESS', () => {
        /* A goodwill refund of part of the price must not cut someone off,
           and guessing a threshold in a webhook is how that goes wrong. */
        expect(src()).toMatch(/obj\.amount_refunded !== obj\.amount/);
        expect(src()).toMatch(/PARTIAL refund, access left in place/);
    });

    test('REVOCATION GOES THROUGH revoke_if_unpaid, NEVER A DIRECT UPDATE', () => {
        /* The multiple-purchase rule lives in one place. A handler that
           cleared user_id itself would revoke a man who bought twice and
           refunded once. */
        const s = src();
        expect(s).toMatch(/revoke_if_unpaid/);
        expect(s, 'the handler clears user_id directly somewhere')
            .not.toMatch(/user_id:\s*null/);
    });

    test('a won dispute restores through restore_if_paid and re-claims', () => {
        expect(src()).toMatch(/restore_if_paid/);
        expect(src()).toMatch(/dispute won/);
    });

    test('an unhandled event type is accepted and ignored', () => {
        expect(src()).toMatch(/default:/);
        expect(src()).toMatch(/not handled/);
    });

    test('GET does nothing', () => {
        expect(src()).toMatch(/export async function onRequestGet/);
        const fn = src().slice(src().indexOf('export async function onRequestGet'));
        expect(fn).not.toMatch(/fetch\(/);
    });
});

describe('the session endpoint keeps the secret key and identity server-side', () => {
    const src = () => read('functions/api/create-checkout-session.js');

    test('THE UID COMES FROM A VERIFIED TOKEN, NEVER FROM THE REQUEST BODY', () => {
        /* client_reference_id decides which account an entitlement attaches
           to. A caller who could name it could attach somebody else's
           purchase to their own account. */
        const s = src();
        expect(s).toMatch(/auth\/v1\/user/);
        expect(s).toMatch(/MUST NEVER SUPPLY THE UID/);
        expect(s, 'the endpoint reads a uid out of the request body')
            .not.toMatch(/request\.json\(\)|body\.uid|body\.user_id/);
    });

    test('the secret key is read from env and never returned to the browser', () => {
        const s = src();
        expect(s).toMatch(/env\.STRIPE_SECRET_KEY/);
        /* Only the client secret for the embedded form goes back. */
        expect(s).toMatch(/clientSecret: data\.client_secret/);
        expect(s, 'the secret key could reach a response')
            .not.toMatch(/json\([^)]*STRIPE_SECRET_KEY/);
    });

    test('an upstream error body is not echoed to the browser', () => {
        expect(src()).toMatch(/Checkout is unavailable right now/);
        expect(src(), 'the upstream body is returned to the caller')
            .not.toMatch(/return json\(data/);
    });

    /* THE API VERSION IS CONFIGURABLE, NEVER A HARDCODED PIN.
     *
     * It was pinned to a literal version. If the account cannot serve that
     * version, every call fails and checkout is dead, so the pin is now
     * optional: the header is sent only when STRIPE_API_VERSION is set, and
     * otherwise the account's own default applies. The fields these handlers
     * read have been stable across versions for years, which is why omitting
     * it is safe.
     *
     * Asserted on the headers Stripe actually receives, not on the source
     * text. A regex over the file passed happily while a second, hardcoded
     * header sat in another call site, which is the whole failure mode here.
     */
    const headersOf = (calls, match) => {
        const call = calls.find(c => c.url.includes(match));
        expect(call, `no request to ${match}`).toBeTruthy();
        return new Headers(call.headers || {});
    };

    const runSession = async (env) => {
        const calls = [];
        const real = globalThis.fetch;
        globalThis.fetch = async (url, opts = {}) => {
            calls.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers });
            const ok = (j) => new Response(JSON.stringify(j),
                { status: 200, headers: { 'content-type': 'application/json' } });
            if (String(url).includes('/v1/webhook_endpoints')) return ok(ENDPOINT_LIST);
            if (String(url).includes('/v1/prices/')) {
                return ok({ unit_amount: 9900, currency: 'usd', active: true, type: 'one_time' });
            }
            return ok({ client_secret: 'cs_secret_value' });
        };
        try {
            await createSession({
                request: new Request('https://theblueprint.site/api/create-checkout-session',
                    { method: 'POST' }),
                env,
            });
            return calls;
        } finally { globalThis.fetch = real; }
    };

    const SESSION_ENV = {
        ...FULFILMENT_ENV,
        STRIPE_SECRET_KEY: 'sk_test_value',
        STRIPE_PRICE_ID: 'price_configured',
        STRIPE_PRICE_CENTS: '9900',
        STRIPE_CURRENCY: 'usd',
    };

    test('NO VERSION IS SENT WHEN NONE IS CONFIGURED', async () => {
        const calls = await runSession(SESSION_ENV);
        for (const match of ['/v1/prices/', '/v1/checkout/sessions']) {
            expect(headersOf(calls, match).get('Stripe-Version'),
                `${match} pinned a version the account may not serve`).toBeNull();
        }
    });

    test('and the configured version is the one sent, verbatim', async () => {
        const calls = await runSession({ ...SESSION_ENV, STRIPE_API_VERSION: '2099-01-01.test' });
        for (const match of ['/v1/prices/', '/v1/checkout/sessions']) {
            expect(headersOf(calls, match).get('Stripe-Version')).toBe('2099-01-01.test');
        }
    });

    const runWebhook = async (env) => {
        const calls = [];
        const real = globalThis.fetch;
        globalThis.fetch = async (url, opts = {}) => {
            const u = String(url);
            calls.push({ url: u, method: opts.method || 'GET', headers: opts.headers });
            const ok = (status, j) => new Response(status === 204 ? null : JSON.stringify(j),
                { status, headers: { 'content-type': 'application/json' } });
            if (u.includes('/line_items')) {
                return ok(200, { data: [{ price: { id: 'price_configured' }, quantity: 1 }] });
            }
            if (u.includes('/rest/v1/payment_events')) {
                return (opts.method || 'GET') === 'POST' ? ok(201, [{ id: 'e' }]) : ok(204);
            }
            if (u.includes('/rest/v1/')) return ok(201, []);
            return ok(200, {});
        };
        const body = JSON.stringify({
            id: 'evt_ver_' + Math.random().toString(36).slice(2),
            type: 'checkout.session.completed', livemode: false,
            data: { object: paidSession({ id: 'cs_ver' }) },
        });
        const { header } = await sign(body);
        try {
            await onRequestPost({
                request: new Request('https://theblueprint.site/api/stripe-webhook', {
                    method: 'POST', headers: { 'Stripe-Signature': header }, body,
                }),
                env,
            });
            return calls;
        } finally { globalThis.fetch = real; }
    };

    const WEBHOOK_ENV = {
        ...SESSION_ENV,
        STRIPE_WEBHOOK_SECRET: SECRET,
        STRIPE_LIVEMODE: 'false',
        SUPABASE_URL: 'https://stub.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    };

    test('and the webhook reads it the same way', async () => {
        const unset = await runWebhook(WEBHOOK_ENV);
        expect(headersOf(unset, '/line_items').get('Stripe-Version'),
            'the webhook pinned a version the account may not serve').toBeNull();

        const set = await runWebhook({ ...WEBHOOK_ENV, STRIPE_API_VERSION: '2099-01-01.test' });
        expect(headersOf(set, '/line_items').get('Stripe-Version')).toBe('2099-01-01.test');
    });
});

describe('secrets stay out of the repository and off the website', () => {
    test('NO STRIPE KEY IS COMMITTED ANYWHERE', () => {
        for (const f of ['functions/api/stripe-webhook.js',
            'functions/api/create-checkout-session.js', 'wrangler.jsonc',
            'index.html', 'app/index.html']) {
            const s = read(f);
            expect(s, `${f} contains a live secret key`).not.toMatch(/sk_live_[A-Za-z0-9]/);
            expect(s, `${f} contains a test secret key`).not.toMatch(/sk_test_[A-Za-z0-9]{10}/);
            expect(s, `${f} contains a webhook signing secret`)
                .not.toMatch(/whsec_[A-Za-z0-9]{16}/);
        }
    });

    test('wrangler.jsonc declares no Stripe vars, since it is committed', () => {
        const w = read('wrangler.jsonc');
        expect(w).not.toMatch(/STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET/);
    });

    test('the handlers are not served as website assets', () => {
        const ignore = read('.assetsignore').split('\n').map(l => l.trim());
        expect(ignore).toContain('functions');
    });
});

/**
 * THE HANDLER ITSELF, DRIVEN.
 *
 * Everything above this point tests the helpers as pure functions. A
 * mutation run proved that is not enough: deleting the signature check from
 * the handler, swapping the constant-time comparison for ===, and deleting
 * the livemode check all left the suite green, because the helpers were
 * still correct and still called. Only their RESULT had stopped mattering.
 *
 * So these tests call onRequestPost with a real signed request and a stubbed
 * fetch, and assert on what reached Supabase. A rejected request must make
 * NO Supabase call at all, which is the property that cannot be faked by a
 * helper that still exists.
 */
describe('onRequestPost, end to end against a stubbed Supabase', () => {
    const ENV_FULL = {
        STRIPE_WEBHOOK_SECRET: SECRET,
        STRIPE_SECRET_KEY: 'sk_test_value',
        STRIPE_PRICE_ID: 'price_test_value',
        SUPABASE_URL: 'https://stub.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
        STRIPE_PRICE_CENTS: '9900',
        STRIPE_CURRENCY: 'usd',
        STRIPE_LIVEMODE: 'false',
    };

    /** Records every outbound call and answers the ones the handler makes. */
    /**
     * @param eventState  what the payment_events row already holds:
     *                    'absent' (first delivery), 'done' (finished before),
     *                    or 'processing' (an earlier attempt did not finish)
     * @param failOn      a substring; the first request whose URL matches it
     *                    fails once, to model a partial failure
     */
    function stubFetch({ eventState = 'absent', purchaseEmail = 'buyer@example.com',
        revokeVerdict = 'revoked', failOn = null,
        /* What the ledger already holds for this reference. null means the
           transaction has never been seen; an object models an event that
           arrived out of order. */
        existingPurchase = null,
        /* What Stripe says the session bought. The default is the configured
           Price, quantity one. */
        lineItems = [{ price: { id: 'price_test_value' }, quantity: 1 }],
        /* What resolvePurchase finds. null models a refund whose completion
           has not arrived. */
        resolveFinds = true,
        /* The Checkout Session(s) Stripe lists for a PaymentIntent. The
           default is one session, whose line items are lineItems above. */
        piSessions = [{ id: 'cs_test_1' }] } = {}) {
        const calls = [];
        const real = globalThis.fetch;
        let failed = false;
        globalThis.fetch = async (url, opts = {}) => {
            const u = String(url);
            const method = opts.method || 'GET';
            calls.push({ url: u, method, body: opts.body });
            /* 204 and 304 must carry a null body or the Response constructor
               throws, which looked like a handler bug the first time. */
            const ok = (status, json) => new Response(
                (status === 204 || status === 304) ? null
                    : (json === undefined ? '' : JSON.stringify(json)),
                { status, headers: { 'content-type': 'application/json' } });

            if (failOn && !failed && u.includes(failOn) && method === 'POST') {
                failed = true;
                return ok(500, { message: 'simulated database failure' });
            }

            if (u.includes('/rest/v1/payment_events')) {
                if (method === 'POST') {
                    return eventState === 'absent'
                        ? ok(201, [{ id: 'evt' }])
                        : ok(409, { code: '23505' });
                }
                if (method === 'GET') {
                    return ok(200, [{ status: eventState === 'done' ? 'done' : 'processing',
                        attempts: 1 }]);
                }
                return ok(204);
            }
            if (u.includes('/rest/v1/purchases') && method === 'PATCH') {
                /* resolvePurchase returns the address it marked, or nothing
                   when the completion has not arrived yet. */
                if (u.includes('provider_ref=eq.')) {
                    return ok(200, resolveFinds ? [{ email: purchaseEmail }] : []);
                }
                return ok(204);                       // the email backfill
            }
            if (u.includes('/rest/v1/purchases') && method === 'GET') {
                return ok(200, existingPurchase ? [existingPurchase] : []);
            }
            if (u.includes('/rest/v1/purchases')) {
                return existingPurchase ? ok(409, { code: '23505' }) : ok(201, []);
            }
            if (u.includes('/rest/v1/members')) return ok(201, []);
            /* Stripe's own API: the line-item read that proves which Price
               was bought. */
            if (u.includes('api.stripe.com') && u.includes('/line_items')) {
                return ok(200, { object: 'list', data: lineItems, has_more: false });
            }
            /* The ownership lookup behind a refund or dispute. Each session
               carries the payment it was asked about, as Stripe's do. */
            if (u.includes('api.stripe.com/v1/checkout/sessions?payment_intent=')) {
                const pi = new URL(u).searchParams.get('payment_intent');
                return ok(200, { object: 'list', has_more: false,
                    data: piSessions.map(s => ({ payment_intent: pi, ...s })) });
            }
            if (u.includes('/rest/v1/rpc/revoke_if_unpaid')) return ok(200, revokeVerdict);
            if (u.includes('/rest/v1/rpc/')) return ok(200, true);
            if (u.includes('/auth/v1/admin/users')) return ok(200, []);
            return ok(200, {});
        };
        return { calls, restore: () => { globalThis.fetch = real; } };
    }

    const post = async (rawBody, header, env = ENV_FULL) => onRequestPost({
        request: new Request('https://theblueprint.site/api/stripe-webhook', {
            method: 'POST',
            headers: header ? { 'Stripe-Signature': header } : {},
            body: rawBody,
        }),
        env,
    });

    const event = (type, object, over = {}) => JSON.stringify({
        id: 'evt_test_' + Math.random().toString(36).slice(2),
        type, livemode: false, data: { object }, ...over,
    });

    const supabaseCalls = (calls) => calls.filter(c => c.url.includes('stub.supabase.co'));

    test('A VALID SIGNED PURCHASE RECORDS A PURCHASE AND AN ENTITLEMENT', async () => {
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            const res = await post(body, header);
            expect(res.status).toBe(200);
            const urls = f.calls.map(c => `${c.method} ${c.url}`);
            expect(urls.some(u => u.includes('payment_events'))).toBe(true);
            expect(urls.some(u => u.includes('POST') && u.includes('/purchases'))).toBe(true);
            expect(urls.some(u => u.includes('POST') && u.includes('/members'))).toBe(true);
        } finally { f.restore(); }
    });

    test('AN INVALID SIGNATURE MAKES NO SUPABASE CALL WHATSOEVER', async () => {
        /* The mutation this exists for: deleting the handler's use of the
           verdict while leaving verifySignature in place. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body, { secret: 'whsec_not_the_real_secret_x' });
        const f = stubFetch();
        try {
            const res = await post(body, header);
            expect(res.status).toBe(401);
            expect(supabaseCalls(f.calls), 'a rejected request still touched Supabase')
                .toEqual([]);
        } finally { f.restore(); }
    });

    test('A TAMPERED BODY MAKES NO SUPABASE CALL', async () => {
        const original = event('checkout.session.completed', paidSession());
        const { header } = await sign(original);
        const tampered = event('checkout.session.completed',
            paidSession({ customer_details: { email: 'attacker@example.com' } }));
        const f = stubFetch();
        try {
            expect((await post(tampered, header)).status).toBe(401);
            expect(supabaseCalls(f.calls)).toEqual([]);
        } finally { f.restore(); }
    });

    test('A STALE SIGNATURE MAKES NO SUPABASE CALL', async () => {
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body, { ts: Math.floor(Date.now() / 1000) - 3600 });
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(401);
            expect(supabaseCalls(f.calls)).toEqual([]);
        } finally { f.restore(); }
    });

    test('A MISSING SIGNATURE HEADER MAKES NO SUPABASE CALL', async () => {
        const body = event('checkout.session.completed', paidSession());
        const f = stubFetch();
        try {
            expect((await post(body, null)).status).toBe(401);
            expect(supabaseCalls(f.calls)).toEqual([]);
        } finally { f.restore(); }
    });

    test('A TEST EVENT AGAINST LIVE CONFIG IS REFUSED AND WRITES NOTHING', async () => {
        /* The mutation this exists for: deleting the livemode comparison.
           The event is correctly signed, so only the livemode check stands
           between a test purchase and a live entitlement. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            const res = await post(body, header, { ...ENV_FULL, STRIPE_LIVEMODE: 'true' });
            expect(res.status).toBe(401);
            expect(supabaseCalls(f.calls), 'a test event reached a live database')
                .toEqual([]);
        } finally { f.restore(); }
    });

    test('and a live event against test config is refused the same way', async () => {
        const body = event('checkout.session.completed', paidSession(), { livemode: true });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(401);
            expect(supabaseCalls(f.calls)).toEqual([]);
        } finally { f.restore(); }
    });

    test('MISSING CONFIG REFUSES AND WRITES NOTHING', async () => {
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        for (const env of [
            { ...ENV_FULL, STRIPE_WEBHOOK_SECRET: undefined },
            { ...ENV_FULL, SUPABASE_URL: undefined },
            { ...ENV_FULL, SUPABASE_SERVICE_ROLE_KEY: undefined },
        ]) {
            const f = stubFetch();
            try {
                expect((await post(body, header, env)).status).toBe(503);
                expect(supabaseCalls(f.calls)).toEqual([]);
            } finally { f.restore(); }
        }
    });

    test('A DUPLICATE EVENT IS 200 AND GRANTS NOTHING A SECOND TIME', async () => {
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch({ eventState: 'done' });
        try {
            const res = await post(body, header);
            expect(res.status).toBe(200);
            const urls = f.calls.map(c => `${c.method} ${c.url}`);
            expect(urls.some(u => u.includes('/members')),
                'a replayed event wrote an entitlement').toBe(false);
            expect(urls.some(u => u.includes('POST') && u.includes('/purchases')),
                'a replayed event wrote a purchase').toBe(false);
        } finally { f.restore(); }
    });

    test('THE WRONG AMOUNT IS 200 AND GRANTS NOTHING', async () => {
        const body = event('checkout.session.completed',
            paidSession({ amount_subtotal: 100, amount_total: 100 }));
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            const res = await post(body, header);
            expect(res.status).toBe(200);
            expect(f.calls.some(c => c.url.includes('/members')),
                'a $1 payment granted access').toBe(false);
        } finally { f.restore(); }
    });

    test('a session with no usable email grants nothing', async () => {
        const s = paidSession({ customer_details: null });
        delete s.customer_email;
        const body = event('checkout.session.completed', s);
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.url.includes('/members'))).toBe(false);
        } finally { f.restore(); }
    });

    test('A PARTIAL REFUND DOES NOT CALL revoke_if_unpaid', async () => {
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 2000,
        });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.url.includes('revoke_if_unpaid')),
                'a partial refund revoked access').toBe(false);
        } finally { f.restore(); }
    });

    test('A FULL REFUND MARKS THE LEDGER AND CALLS revoke_if_unpaid', async () => {
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 9900,
        });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            const urls = f.calls.map(c => `${c.method} ${c.url}`);
            expect(urls.some(u => u.startsWith('PATCH') && u.includes('/purchases'))).toBe(true);
            expect(urls.some(u => u.includes('revoke_if_unpaid'))).toBe(true);
        } finally { f.restore(); }
    });

    test('A WON DISPUTE RESTORES THROUGH restore_if_paid', async () => {
        const body = event('charge.dispute.closed', {
            id: 'dp_1', payment_intent: 'pi_test_1', status: 'won',
        });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.url.includes('restore_if_paid'))).toBe(true);
        } finally { f.restore(); }
    });

    test('a lost dispute restores nothing', async () => {
        const body = event('charge.dispute.closed', {
            id: 'dp_1', payment_intent: 'pi_test_1', status: 'lost',
        });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.url.includes('restore_if_paid'))).toBe(false);
        } finally { f.restore(); }
    });

    test('an expired session writes nothing', async () => {
        const body = event('checkout.session.expired', { id: 'cs_1' });
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            expect((await post(body, header)).status).toBe(200);
            const urls = f.calls.map(c => c.url);
            expect(urls.some(u => u.includes('/members'))).toBe(false);
            expect(urls.some(u => u.includes('/purchases'))).toBe(false);
        } finally { f.restore(); }
    });

    test('PARTIAL FAILURE THEN RETRY: ACCESS IS GRANTED, NOT LOST', async () => {
        /* THE BUG THIS EXISTS FOR.
           The purchase records, the entitlement write fails, the handler
           returns 500. In the first version the event was already marked
           seen, so Stripe's retry read a duplicate, answered 200, and the
           customer was left paid-up with no access and nothing logged.
           Here: attempt one fails and marks nothing done, attempt two
           finishes the job. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);

        // Attempt one. The members upsert fails.
        const first = stubFetch({ failOn: '/rest/v1/members' });
        let firstCalls;
        try {
            const res = await post(body, header);
            expect(res.status, 'a failed entitlement write did not return 500').toBe(500);
            firstCalls = first.calls;
        } finally { first.restore(); }

        const bodies = firstCalls.filter(c => c.url.includes('payment_events'))
            .map(c => String(c.body || ''));
        expect(firstCalls.some(c => c.url.includes('/purchases') && c.method === 'POST'),
            'the purchase was not recorded before the failure').toBe(true);
        expect(bodies.some(b => b.includes('"status":"done"')),
            'THE EVENT WAS MARKED DONE DESPITE FAILING, which drops the purchase')
            .toBe(false);
        expect(firstCalls.some(c => c.url.includes('payment_events') && c.method === 'PATCH'
            && String(c.body || '').includes('last_error')),
            'the failure was not recorded for diagnosis').toBe(true);

        // Attempt two. Stripe retries; the row is still 'processing'.
        const second = stubFetch({ eventState: 'processing' });
        try {
            const res = await post(body, header);
            expect(res.status, 'the retry did not succeed').toBe(200);
            const urls = second.calls.map(c => `${c.method} ${c.url}`);
            expect(urls.some(u => u.includes('POST') && u.includes('/members')),
                'THE RETRY DID NOT GRANT ACCESS').toBe(true);
            expect(second.calls.some(c => c.url.includes('payment_events')
                && String(c.body || '').includes('"status":"done"')),
                'the retry did not mark the event done').toBe(true);
        } finally { second.restore(); }
    });

    test('PARTIAL FAILURE ON THE REFUND PATH ALSO RECOVERS', async () => {
        /* Same shape, the other direction: the ledger is marked refunded and
           the revocation call fails. A retry must finish revoking rather
           than leaving a refunded purchase with live access. */
        const refund = { id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 9900 };
        const body = event('charge.refunded', refund);
        const { header } = await sign(body);

        const first = stubFetch({ failOn: '/rest/v1/rpc/' });
        try {
            expect((await post(body, header)).status).toBe(500);
            expect(first.calls.some(c => c.url.includes('payment_events')
                && String(c.body || '').includes('"status":"done"')),
                'the refund event was marked done despite failing').toBe(false);
        } finally { first.restore(); }

        const second = stubFetch({ eventState: 'processing' });
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(second.calls.some(c => c.url.includes('revoke_if_unpaid')),
                'the retry did not revoke').toBe(true);
        } finally { second.restore(); }
    });

    test('A LEGACY ENTITLEMENT IS NEVER REVOKED BY A REFUND', async () => {
        /* Rule 2 of revoke_if_unpaid. Ko-fi payment history was never
           captured, so the ledger cannot speak for a pre-ledger member and
           does not get to end their access. The outcome is logged at error
           level so a human looks at it. */
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 9900,
        });
        const { header } = await sign(body);
        const f = stubFetch({ revokeVerdict: 'kept_legacy' });
        try {
            const res = await post(body, header);
            expect(res.status, 'a legacy outcome was treated as a failure').toBe(200);
            expect(f.calls.some(c => c.url.includes('payment_events')
                && String(c.body || '').includes('"status":"done"'))).toBe(true);
        } finally { f.restore(); }
    });

    test('another standing purchase keeps access on a refund', async () => {
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 9900,
        });
        const { header } = await sign(body);
        const f = stubFetch({ revokeVerdict: 'kept_paid' });
        try {
            expect((await post(body, header)).status).toBe(200);
        } finally { f.restore(); }
    });

    test('AN UNKNOWN REVOCATION VERDICT RETRIES RATHER THAN SHRUGS', async () => {
        /* If revoke_if_unpaid changes and the handler does not, the event
           goes back in the retry path instead of being marked done on a
           verdict nobody understood. */
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_test_1', amount: 9900, amount_refunded: 9900,
        });
        const { header } = await sign(body);
        const f = stubFetch({ revokeVerdict: 'something_new' });
        try {
            expect((await post(body, header)).status).toBe(500);
            expect(f.calls.some(c => c.url.includes('payment_events')
                && String(c.body || '').includes('"status":"done"'))).toBe(false);
        } finally { f.restore(); }
    });

    test('REPURCHASE AFTER REFUND RESTORES ACCESS', async () => {
        /* The bug: revoke_if_unpaid leaves revoked_at set, and both
           attachUid and claim_membership refuse a revoked row. So without
           clearing it, a man who was refunded and bought again would pay and
           stay locked out of the thing he just bought twice.
           restore_if_paid is used rather than clearing it here, because it
           counts paid rows in the ledger first: the decision rests on
           verified payment state, not on this event's arrival. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            const res = await post(body, header);
            expect(res.status).toBe(200);
            const urls = f.calls.map(c => c.url);
            expect(urls.some(u => u.includes('restore_if_paid')),
                'a new purchase did not clear a previous revocation').toBe(true);
            /* ORDER MATTERS, in four steps, and each boundary is load
               bearing:
                 1. the purchase is recorded, so restore_if_paid has a paid
                    row to count
                 2. the member row is upserted, so there is a row to unmark
                 3. restore_if_paid clears revoked_at
                 4. the attach runs, which filters revoked_at=is.null and
                    would reject the row if it ran before step 3
               My first version of this assertion had 3 before 2 and failed,
               which is the assertion being wrong rather than the code. */
            const idx = (pred) => f.calls.findIndex(pred);
            const purchase = idx(c => c.method === 'POST' && c.url.includes('/purchases'));
            const upsert = idx(c => c.method === 'POST' && c.url.includes('/rest/v1/members'));
            const restore = idx(c => c.url.includes('restore_if_paid'));
            const attach = idx(c => c.method === 'PATCH' && c.url.includes('/rest/v1/members'));

            expect(purchase, 'no purchase recorded').toBeGreaterThan(-1);
            expect(upsert, 'no member upsert').toBeGreaterThan(-1);
            expect(restore, 'no restore_if_paid').toBeGreaterThan(-1);

            expect(purchase).toBeLessThan(restore);
            expect(upsert).toBeLessThan(restore);
            if (attach > -1) {
                expect(restore, 'the attach ran before the revocation was cleared')
                    .toBeLessThan(attach);
            }
        } finally { f.restore(); }
    });

    test('THE MEMBER UPSERT CANNOT CLEAR pre_ledger OR revoked_at', async () => {
        /* The upsert is resolution=merge-duplicates, which updates exactly
           the columns in the payload. Sending only the address is what keeps
           a legacy member's protection and a revoked member's mark intact.
           Adding a field here for convenience would quietly strip both. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch();
        try {
            await post(body, header);
            const upsert = f.calls.find(c => c.method === 'POST'
                && c.url.includes('/rest/v1/members'));
            expect(upsert, 'no member upsert happened').toBeTruthy();
            const payload = JSON.parse(upsert.body);
            expect(Array.isArray(payload)).toBe(true);
            expect(Object.keys(payload[0]), 'the upsert sends more than the address')
                .toEqual(['email']);
        } finally { f.restore(); }
    });

    test('OUT OF ORDER: AN UNMATCHED REFUND IS RECORDED, NOT WAVED THROUGH', async () => {
        /* Stripe does not guarantee ordering. The previous version answered
           200 and forgot, so the completion that followed granted access to
           somebody whose money had already gone back. */
        const body = event('charge.refunded', {
            id: 'ch_1', payment_intent: 'pi_oops', amount: 9900, amount_refunded: 9900,
            billing_details: { email: 'buyer@example.com' }, currency: 'usd',
        });
        const { header } = await sign(body);
        const f = stubFetch({ resolveFinds: false });
        try {
            const res = await post(body, header);
            expect(res.status).toBe(200);
            const insert = f.calls.find(c => c.method === 'POST'
                && c.url.includes('/rest/v1/purchases'));
            expect(insert, 'the unmatched refund was not recorded').toBeTruthy();
            const row = JSON.parse(insert.body)[0];
            expect(row.provider_ref).toBe('pi_oops');
            expect(row.status).toBe('refunded');
            expect(row.resolved_at, 'the refund has no resolution time').toBeTruthy();
            expect(f.calls.some(c => c.url.includes('revoke_if_unpaid')),
                'it tried to revoke an entitlement it has not identified').toBe(false);
        } finally { f.restore(); }
    });

    test('OUT OF ORDER: A STALE COMPLETION AFTER A REFUND GRANTS NOTHING', async () => {
        /* The other half. The ledger already records this reference as
           refunded, so the completion must be refused however valid its
           signature and amount are. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch({
            existingPurchase: { id: 7, status: 'refunded', email: null },
        });
        try {
            const res = await post(body, header);
            expect(res.status, 'a refused completion should still be acknowledged').toBe(200);
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/rest/v1/members')),
                'A STALE COMPLETION GRANTED ACCESS AFTER A REFUND').toBe(false);
            expect(f.calls.some(c => c.url.includes('restore_if_paid')),
                'it cleared a revocation on a refunded transaction').toBe(false);
            /* The address is backfilled onto the refunded row, so
               revoke_if_unpaid can count this transaction for that address
               from now on. */
            expect(f.calls.some(c => c.method === 'PATCH'
                && c.url.includes('/rest/v1/purchases?id=eq.7')),
                'the refunded row was left without an address').toBe(true);
        } finally { f.restore(); }
    });

    test('a disputed transaction refuses a stale completion the same way', async () => {
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch({
            existingPurchase: { id: 9, status: 'disputed', email: 'buyer@example.com' },
        });
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/rest/v1/members')))
                .toBe(false);
        } finally { f.restore(); }
    });

    test('an ordinary replay of a paid completion still grants, idempotently', async () => {
        /* The conflict path must not become a refusal for the common case of
           Stripe delivering the same completion twice. */
        const body = event('checkout.session.completed', paidSession());
        const { header } = await sign(body);
        const f = stubFetch({
            eventState: 'processing',
            existingPurchase: { id: 3, status: 'paid', email: 'buyer@example.com' },
        });
        try {
            expect((await post(body, header)).status).toBe(200);
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/rest/v1/members')),
                'a retried paid completion stopped granting access').toBe(true);
        } finally { f.restore(); }
    });

    test('verifySignature uses the constant-time comparison, not ===', () => {
        /* A mutation swapped it for === and every behavioural test still
           passed, because === is functionally correct and only the timing
           property differs. Timing cannot be asserted reliably in a unit
           test, so the use site is asserted instead. */
        const s = read('functions/api/stripe-webhook.js');
        const fn = s.slice(s.indexOf('async function verifySignature'),
            s.indexOf('/* ── Supabase'));
        expect(fn, 'verifySignature no longer uses constantTimeEqual')
            .toMatch(/constantTimeEqual\(candidate, expected\)/);
        expect(fn, 'verifySignature compares signatures with ===')
            .not.toMatch(/candidate === expected|expected === candidate/);
    });
});

/**
 * KO-FI DURING THE TRANSITION.
 *
 * Ko-fi stays live while Stripe is tested, so a buyer can arrive after the
 * ledger migration. Until this was fixed they got an entitlement with no
 * ledger row and, because pre_ledger defaults false for new rows, no legacy
 * protection either. A later Stripe refund would then count zero paid
 * purchases and end access they had paid for.
 */
describe('the Ko-fi handler keeps new buyers protected', () => {
    const src = () => read('functions/api/kofi-webhook.js');

    test('IT WRITES A REAL TRANSACTION TO THE LEDGER', () => {
        const s = src();
        expect(s).toMatch(/async function recordKofiPurchase/);
        expect(s).toMatch(/rest\/v1\/purchases/);
        expect(s).toMatch(/provider: 'kofi'/);
        /* The reference is Ko-fi's own, from the payload. */
        expect(s).toMatch(/body\.kofi_transaction_id/);
        expect(s).toMatch(/body\.message_id/);
    });

    test('AND IT INVENTS NOTHING WHEN THE PAYLOAD IS THIN', () => {
        const s = src();
        const fn = s.slice(s.indexOf('async function recordKofiPurchase'),
            s.indexOf('async function markOutsideLedger'));
        /* No reference means no row, rather than a made-up one that would
           collide across purchases. */
        expect(fn).toMatch(/if \(!ref\) return false;/);
        /* An unparseable amount is left null rather than guessed. */
        expect(fn).toMatch(/Number\.isFinite\(parsed\) \? Math\.round\(parsed \* 100\) : null/);
        expect(fn, 'a date is fabricated for the ledger row').not.toMatch(/created_at/);
    });

    test('THE FALLBACK PROTECTS RATHER THAN REVOKES', () => {
        const s = src();
        const fn = s.slice(s.indexOf('async function markOutsideLedger'),
            s.indexOf('/* Compared in constant time'));
        expect(fn).toMatch(/pre_ledger: true/);
        expect(fn).toMatch(/pre_ledger=eq\.false/);
        /* It must not write anything else, least of all to the entitlement
           itself. */
        const payload = fn.match(/JSON\.stringify\(\{([^}]*)\}\)/);
        expect(payload).not.toBeNull();
        expect(payload[1].trim()).toBe('pre_ledger: true');
    });

    test('NEITHER FAILURE CAN MAKE KO-FI RETRY A RECORDED PURCHASE', () => {
        /* The entitlement is already written by the time these run. A throw
           here would return 500 and Ko-fi would redeliver a purchase that
           has in fact been granted. */
        const s = src();
        const block = s.slice(s.indexOf('const recorded = await recordKofiPurchase'));
        const tail = block.slice(0, block.indexOf('\n  }'));
        expect(tail).toMatch(/catch \(e\)/);
        expect(tail).toMatch(/catch \(e2\)/);
        expect(tail, 'a ledger failure rethrows and fails the webhook')
            .not.toMatch(/throw/);
    });

    test('THE KO-FI MEMBER UPSERT STILL SENDS ONLY THE ADDRESS', () => {
        /* resolution=merge-duplicates updates exactly the payload columns.
           Adding a field here would strip pre_ledger from an existing
           member, which is the accidental clearing to guard against. */
        const s = src();
        const fn = s.slice(s.indexOf('async function upsertMember'));
        /* Comments stripped first. The STEP 1 comment explains why user_id
           is deliberately absent, so asserting on the raw text fails on the
           explanation rather than on the code. Third time this pattern has
           caught me in this session. */
        const body = fn.slice(0, fn.indexOf('STEP 2'))
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/[^\n]*/g, '');
        expect(body).toMatch(/resolution=merge-duplicates/);
        expect(body).toMatch(/JSON\.stringify\(\[\{ email \}\]\)/);
        expect(body, 'the Ko-fi upsert sends pre_ledger and would clear it')
            .not.toMatch(/pre_ledger/);
        expect(body, 'the Ko-fi upsert sends user_id').not.toMatch(/user_id/);
    });

    test('and the ledger write happens after the entitlement, not instead of it', () => {
        const s = src();
        const upsertAt = s.indexOf('await upsertMember(email, env.SUPABASE_URL');
        const ledgerAt = s.indexOf('const recorded = await recordKofiPurchase');
        expect(upsertAt).toBeGreaterThan(-1);
        expect(ledgerAt).toBeGreaterThan(upsertAt);
    });
});

/**
 * A PRICE CHANGE MUST NOT WIDEN WHAT COUNTS AS A PAID PURCHASE.
 *
 * Pricing is managed from the Stripe dashboard. Changing a Price there
 * changes neither STRIPE_PRICE_CENTS, nor STRIPE_PRICE_ID, nor the figure on
 * the website. Those are four independent values and every disagreement
 * between them must refuse access rather than grant it.
 */
describe('price changes cannot bypass the paid-purchase check', () => {
    const ENV = {
        STRIPE_WEBHOOK_SECRET: SECRET,
        STRIPE_SECRET_KEY: 'sk_test_value',
        STRIPE_PRICE_ID: 'price_configured',
        STRIPE_PRICE_CENTS: '9900',
        STRIPE_CURRENCY: 'usd',
        STRIPE_LIVEMODE: 'false',
        SUPABASE_URL: 'https://stub.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    };

    const stub = ({ items, failLineItems = false }) => {
        const calls = [];
        const real = globalThis.fetch;
        globalThis.fetch = async (url, opts = {}) => {
            const u = String(url);
            calls.push({ url: u, method: opts.method || 'GET' });
            const ok = (status, json) => new Response(
                status === 204 ? null : JSON.stringify(json),
                { status, headers: { 'content-type': 'application/json' } });
            if (u.includes('api.stripe.com') && u.includes('/line_items')) {
                return failLineItems ? ok(500, {}) : ok(200, { data: items });
            }
            if (u.includes('/rest/v1/payment_events')) {
                if ((opts.method || 'GET') === 'POST') return ok(201, [{ id: 'e' }]);
                return ok(204);
            }
            if (u.includes('/rpc/revoke_if_unpaid')) return ok(200, 'kept_paid');
            if (u.includes('/rest/v1/')) return ok(201, []);
            return ok(200, {});
        };
        return { calls, restore: () => { globalThis.fetch = real; } };
    };

    const send = async (env = ENV) => {
        const body = JSON.stringify({
            id: 'evt_price_' + Math.random().toString(36).slice(2),
            type: 'checkout.session.completed', livemode: false,
            data: { object: paidSession({ id: 'cs_price' }) },
        });
        const { header } = await sign(body);
        return {
            body,
            res: await onRequestPost({
                request: new Request('https://theblueprint.site/api/stripe-webhook', {
                    method: 'POST', headers: { 'Stripe-Signature': header }, body,
                }),
                env,
            }),
        };
    };

    test('THE CONFIGURED PRICE GRANTS ACCESS', async () => {
        const f = stub({ items: [{ price: { id: 'price_configured' }, quantity: 1 }] });
        try {
            const { res } = await send();
            expect(res.status).toBe(200);
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')))
                .toBe(true);
        } finally { f.restore(); }
    });

    test('A DIFFERENT PRICE AT THE SAME AMOUNT GRANTS NOTHING', async () => {
        /* The hole the amount check alone left: any payment to this account
           at 9900 would have unlocked the app, including a dashboard Payment
           Link for something else entirely. */
        const f = stub({ items: [{ price: { id: 'price_something_else' }, quantity: 1 }] });
        try {
            const { res } = await send();
            expect(res.status).toBe(200);
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')),
                'a payment for a different product unlocked the app').toBe(false);
        } finally { f.restore(); }
    });

    test('A DASHBOARD PRICE CHANGE WITHOUT A SECRET UPDATE GRANTS NOTHING', async () => {
        /* The new Price has a new id, so the id check refuses first. */
        const f = stub({ items: [{ price: { id: 'price_new_after_change' }, quantity: 1 }] });
        try {
            await send();
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')))
                .toBe(false);
        } finally { f.restore(); }
    });

    test('and the amount check still refuses if only the id was updated', async () => {
        /* Secrets updated halfway: STRIPE_PRICE_ID points at the new Price
           but STRIPE_PRICE_CENTS still holds the old amount. The session
           charged the new amount, so the amount check refuses. */
        const f = stub({ items: [{ price: { id: 'price_configured' }, quantity: 1 }] });
        try {
            await send({ ...ENV, STRIPE_PRICE_CENTS: '12900' });
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')),
                'a half-updated configuration granted access').toBe(false);
        } finally { f.restore(); }
    });

    test('MISSING STRIPE_PRICE_ID GRANTS NOTHING', async () => {
        const f = stub({ items: [{ price: { id: 'price_configured' }, quantity: 1 }] });
        try {
            await send({ ...ENV, STRIPE_PRICE_ID: undefined });
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')))
                .toBe(false);
        } finally { f.restore(); }
    });

    test('a quantity above one grants nothing', async () => {
        const f = stub({ items: [{ price: { id: 'price_configured' }, quantity: 3 }] });
        try {
            await send();
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')))
                .toBe(false);
        } finally { f.restore(); }
    });

    test('extra line items grant nothing', async () => {
        const f = stub({ items: [
            { price: { id: 'price_configured' }, quantity: 1 },
            { price: { id: 'price_bundled_extra' }, quantity: 1 },
        ] });
        try {
            await send();
            expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/members')))
                .toBe(false);
        } finally { f.restore(); }
    });

    test('A TRANSIENT STRIPE ERROR RETRIES RATHER THAN REFUSING', async () => {
        /* A failed line-item read must not permanently deny a real purchase,
           so it throws and the event stays retryable. */
        const f = stub({ items: [], failLineItems: true });
        try {
            const { res } = await send();
            expect(res.status).toBe(500);
            expect(f.calls.some(c => c.url.includes('payment_events')
                && c.method === 'PATCH'), 'the failure was not recorded').toBe(true);
        } finally { f.restore(); }
    });

    test('THE SESSION ENDPOINT REFUSES A MISMATCHED PRICE, DRIVEN', async () => {
        /* Behavioural, because the textual version of this passed with the
           refusal branch replaced by `if (false)`. The property that matters:
           when the Price disagrees, NO session is created, so a customer is
           never charged an amount the webhook will go on to refuse. */
        const SESSION_ENV = {
            ...FULFILMENT_ENV,
            STRIPE_SECRET_KEY: 'sk_test_value',
            STRIPE_PRICE_ID: 'price_configured',
            STRIPE_PRICE_CENTS: '9900',
            STRIPE_CURRENCY: 'usd',
        };
        const run = async (priceBody, env = SESSION_ENV) => {
            const calls = [];
            const real = globalThis.fetch;
            globalThis.fetch = async (url, opts = {}) => {
                const u = String(url);
                calls.push({ url: u, method: opts.method || 'GET' });
                const ok = (st, j) => new Response(JSON.stringify(j),
                    { status: st, headers: { 'content-type': 'application/json' } });
                if (u.includes('/v1/webhook_endpoints')) return ok(200, ENDPOINT_LIST);
                if (u.includes('/v1/prices/')) return ok(200, priceBody);
                if (u.includes('/v1/checkout/sessions')) {
                    return ok(200, { client_secret: 'cs_secret_value' });
                }
                return ok(200, {});
            };
            try {
                const res = await createSession({
                    request: new Request('https://theblueprint.site/api/create-checkout-session',
                        { method: 'POST' }),
                    env,
                });
                return { res, calls };
            } finally { globalThis.fetch = real; }
        };
        const created = (calls) =>
            calls.some(c => c.url.includes('/v1/checkout/sessions') && c.method === 'POST');

        const good = await run({ unit_amount: 9900, currency: 'usd', active: true, type: 'one_time' });
        expect(good.res.status).toBe(200);
        expect(created(good.calls), 'a correct configuration did not open checkout').toBe(true);

        for (const [why, price] of [
            ['the amount changed', { unit_amount: 12900, currency: 'usd', active: true, type: 'one_time' }],
            ['the currency changed', { unit_amount: 9900, currency: 'eur', active: true, type: 'one_time' }],
            ['the Price was archived', { unit_amount: 9900, currency: 'usd', active: false, type: 'one_time' }],
            ['it became recurring', { unit_amount: 9900, currency: 'usd', active: true, type: 'recurring' }],
        ]) {
            const bad = await run(price);
            expect(bad.res.status, why).toBe(503);
            expect(created(bad.calls), `a session was created when ${why}`).toBe(false);
        }

        const unset = await run({ unit_amount: 9900, currency: 'usd', active: true, type: 'one_time' },
            { ...SESSION_ENV, STRIPE_PRICE_CENTS: undefined });
        expect(unset.res.status).toBe(503);
        expect(created(unset.calls)).toBe(false);
    });

    test('THE SESSION ENDPOINT REFUSES BEFORE A CUSTOMER PAYS', async () => {
        /* Catching the mismatch at session creation means the customer never
           gets charged an amount the webhook will refuse. */
        const src = read('functions/api/create-checkout-session.js');
        expect(src).toMatch(/async function priceMatchesConfig/);
        expect(src).toMatch(/v1\/prices\//);
        expect(src).toMatch(/REFUSING TO OPEN CHECKOUT/);
        /* It runs before the session is created. */
        const i = src.indexOf('priceMatchesConfig(env)');
        const j = src.indexOf('v1/checkout/sessions');
        expect(i).toBeGreaterThan(-1);
        expect(i).toBeLessThan(j);
        /* And it checks every way a Price can disagree. */
        for (const why of ['unit_amount !== expected', "price.active === false",
            "price.type !== 'one_time'", 'STRIPE_PRICE_CENTS is not configured']) {
            expect(src, `the pre-flight does not check: ${why}`).toContain(why);
        }
    });
});

/**
 * TWO PRODUCTS, ONE STRIPE ACCOUNT.
 *
 * Bedroom Athlete is sold on the same live Stripe account, and Stripe sends
 * its refunds and disputes to this endpoint too. Before ownership was checked
 * they were recorded as out-of-order Blueprint refunds: another product's
 * buyer was written into this ledger, a won dispute flipped that row to
 * 'paid' and restored a revoked member with the same address, and a later
 * genuine Blueprint refund for that address answered kept_paid.
 *
 * These run the real handler against a working in-memory copy of the ledger,
 * the members table and the two SQL functions (revoke_if_unpaid and
 * restore_if_paid, as written in 20261024090000_purchase_ledger.sql), and a
 * Stripe account holding one session for each product, so a sequence of
 * events can be replayed and the end state asserted.
 */
describe('two products on one Stripe account', () => {
    const ENV_LIVE = {
        STRIPE_WEBHOOK_SECRET: SECRET,
        STRIPE_SECRET_KEY: 'sk_test_value',
        STRIPE_PRICE_ID: 'price_blueprint',
        SUPABASE_URL: 'https://stub.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
        STRIPE_PRICE_CENTS: '9900',
        STRIPE_CURRENCY: 'usd',
        STRIPE_LIVEMODE: 'false',
    };
    const SHARED = 'shared.buyer@example.com';
    /* What Stripe holds: one Blueprint session and one Bedroom Athlete
       session (an inline price, so a price id that is not ours). */
    const SESSIONS = {
        cs_bp: { payment_intent: 'pi_bp', price: 'price_blueprint' },
        cs_ba: { payment_intent: 'pi_ba', price: 'price_ba_inline' },
        /* A second, independent Blueprint purchase. */
        cs_bp2: { payment_intent: 'pi_bp2', price: 'price_blueprint' },
        /* The Blueprint and Bedroom Athlete in one payment. */
        cs_team: { payment_intent: 'pi_team', price: 'price_team' },
        /* A second, independent bundle purchase. */
        cs_team2: { payment_intent: 'pi_team2', price: 'price_team' },
    };

    /* PostgREST's row filters, for the operators the handler uses. Every
       query parameter that is not `select` is a filter and all of them must
       hold. Anything not modelled throws: a filter the fake ignored would let
       a guard in the query pass its tests without existing. As in SQL, NULL
       matches neither eq nor in. */
    const COLUMNS = {
        purchases: ['id', 'provider', 'provider_ref', 'email', 'amount_cents', 'currency', 'status', 'created_at', 'resolved_at'],
        members: ['email', 'user_id', 'claimed_at', 'revoked_at', 'pre_ledger'],
    };
    /* or=(a,b) and a nested and(a,b), whose members are column.operator.value. */
    const splitTop = (text) => {
        const parts = ['']; let depth = 0;
        for (const ch of text) {
            if (ch === ',' && depth === 0) { parts.push(''); continue; }
            if (ch === '(') depth++;
            if (ch === ')' && --depth < 0) break;
            parts[parts.length - 1] += ch;
        }
        if (depth !== 0 || parts.some(x => !x)) throw new Error(`fake PostgREST: malformed logic tree ${text}`);
        return parts;
    };
    const matching = (table, rows, params) => {
        const logic = (kind, text) => {
            const members = splitTop(text).map((part) => {
                const nested = part.match(/^(or|and)\((.*)\)$/s);
                if (nested) return logic(nested[1], nested[2]);
                const [, col, expr] = part.match(/^(\w+)\.(.+)$/s) || [];
                if (!col) throw new Error(`fake PostgREST: malformed condition ${part}`);
                return test(col, expr);
            });
            return (r) => (kind === 'or' ? members.some(t => t(r)) : members.every(t => t(r)));
        };
        const test = (col, expr) => {
            if (!COLUMNS[table].includes(col)) throw new Error(`fake PostgREST: unknown column ${table}.${col}`);
            const present = (r) => r[col] !== null && r[col] !== undefined;
            if (expr === 'is.null') return (r) => !present(r);
            const eq = expr.match(/^eq\.(.*)$/s);
            if (eq) return (r) => present(r) && String(r[col]) === eq[1];
            const list = expr.match(/^in\.\(([\w-]+(?:,[\w-]+)*)\)$/);
            if (list) return (r) => present(r) && list[1].split(',').includes(String(r[col]));
            throw new Error(`fake PostgREST: unmodelled filter ${col}=${expr}`);
        };
        const tests = [...params].filter(([k]) => k !== 'select').map(([col, expr]) => {
            if (col !== 'or') return test(col, expr);
            const tree = expr.match(/^\((.*)\)$/s);
            if (!tree) throw new Error(`fake PostgREST: malformed logic tree ${expr}`);
            return logic('or', tree[1]);
        });
        if (!tests.length) throw new Error(`fake PostgREST: unfiltered request on ${table}`);
        return rows.filter(r => tests.every(t => t(r)));
    };

    /* productColumn false: the database before 20261231090000_purchase_product.sql. */
    function world({ purchases = [], members = [], productColumn = true } = {}) {
        const db = {
            purchases: purchases.map((r, i) => ({ id: i + 1, provider: 'stripe', ...r })),
            members: members.map(m => ({ user_id: null, revoked_at: null, pre_ledger: false, ...m })),
            events: new Map(),
        };
        let nextId = db.purchases.length + 1;
        const stripe = { down: false, calls: [] };
        const rpcCalls = [];
        const norm = (e) => String(e || '').trim().toLowerCase();
        const paidFor = (email) => db.purchases.filter(p => p.email && norm(p.email) === norm(email) && p.status === 'paid').length;
        const fns = {
            revoke_if_unpaid: ({ p_email }) => {
                if (paidFor(p_email) > 0) return 'kept_paid';
                const rows = db.members.filter(m => norm(m.email) === norm(p_email));
                if (!rows.length) return 'no_member';
                if (rows.some(m => m.pre_ledger)) return 'kept_legacy';
                for (const m of rows) { m.user_id = null; m.revoked_at = 'now'; }
                return 'revoked';
            },
            restore_if_paid: ({ p_email }) => {
                if (paidFor(p_email) === 0) return false;
                for (const m of db.members) if (norm(m.email) === norm(p_email) && m.revoked_at) m.revoked_at = null;
                return true;
            },
        };
        const real = globalThis.fetch;
        globalThis.fetch = async (url, opts = {}) => {
            const u = new URL(String(url));
            const method = opts.method || 'GET';
            const body = opts.body ? JSON.parse(opts.body) : null;
            const q = Object.fromEntries(u.searchParams);
            const eq = (k) => (q[k] || '').replace(/^eq\./, '');
            const json = (status, data) => new Response(
                status === 204 ? null : JSON.stringify(data ?? null),
                { status, headers: { 'content-type': 'application/json' } });

            if (u.hostname === 'api.stripe.com') {
                stripe.calls.push(u.pathname + u.search);
                if (stripe.down) return json(500, { error: { message: 'simulated Stripe outage' } });
                if (u.pathname === '/v1/checkout/sessions' && method === 'GET') {
                    const pi = q.payment_intent;
                    return json(200, { object: 'list', has_more: false, data: Object.entries(SESSIONS)
                        .filter(([, s]) => s.payment_intent === pi).map(([id, s]) => ({ id, payment_intent: s.payment_intent })) });
                }
                const li = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/);
                if (li) {
                    const s = SESSIONS[decodeURIComponent(li[1])];
                    return s ? json(200, { object: 'list', has_more: false, data: [{ price: { id: s.price }, quantity: 1 }] })
                        : json(404, {});
                }
                return json(404, {});
            }
            const p = u.pathname;
            if (p === '/rest/v1/payment_events') {
                if (method === 'POST') {
                    const id = body[0].id;
                    if (db.events.has(id)) return json(409, { code: '23505' });
                    db.events.set(id, { status: 'processing', attempts: 1 });
                    return json(201, [{ id }]);
                }
                const row = db.events.get(eq('id'));
                if (method === 'GET') return json(200, row ? [row] : []);
                if (row) Object.assign(row, body);
                return json(204);
            }
            if (p === '/rest/v1/purchases') {
                if (method === 'POST') {
                    const r = body[0];
                    if ('product' in r && !productColumn) return json(400, { code: 'PGRST204' });
                    if (db.purchases.some(x => x.provider === r.provider && x.provider_ref === r.provider_ref)) {
                        return json(409, { code: '23505' });
                    }
                    db.purchases.push({ id: nextId++, ...r });
                    return json(201, []);
                }
                const rows = matching('purchases', db.purchases, u.searchParams);
                if (method === 'GET') return json(200, rows.map(r => ({ ...r })));
                if (method === 'PATCH') {
                    for (const r of rows) Object.assign(r, body);
                    return /return=representation/.test(opts.headers?.Prefer || '')
                        ? json(200, rows.map(r => ({ ...r }))) : json(204);
                }
            }
            if (p === '/rest/v1/members') {
                if (method === 'POST') {
                    const email = body[0].email;
                    if (!db.members.some(m => norm(m.email) === norm(email))) {
                        db.members.push({ email, user_id: null, revoked_at: null, pre_ledger: false });
                    }
                    return json(201, []);
                }
                if (method === 'PATCH') {
                    for (const m of matching('members', db.members, u.searchParams)) Object.assign(m, body);
                    return json(204);
                }
            }
            const rpc = p.match(/^\/rest\/v1\/rpc\/(\w+)$/);
            if (rpc && fns[rpc[1]]) { rpcCalls.push(rpc[1]); return json(200, fns[rpc[1]](body)); }
            if (p.startsWith('/auth/v1/admin/users')) return json(200, []);
            throw new Error(`unmodelled request ${method} ${u}`);
        };
        return { db, stripe, rpcCalls, restore: () => { globalThis.fetch = real; } };
    }

    let seq = 0;
    const deliver = async (type, object, { env = ENV_LIVE, id } = {}) => {
        const body = JSON.stringify({ id: id || `evt_x_${++seq}`, type, livemode: false, data: { object } });
        const { header } = await sign(body);
        return onRequestPost({
            request: new Request('https://theblueprint.site/api/stripe-webhook', {
                method: 'POST', headers: { 'Stripe-Signature': header }, body }),
            env,
        });
    };
    /* Bedroom Athlete's objects: $29, its own PaymentIntent. A dispute, like
       Stripe's, carries no address; a refunded charge does. That is why the
       harmful chain is a refund (which recorded the address) followed by a
       dispute and a win on the same charge. */
    const baRefund = () => ({ id: 'ch_ba', payment_intent: 'pi_ba', amount: 2900, amount_refunded: 2900,
        currency: 'usd', billing_details: { email: SHARED } });
    const baDispute = (status) => ({ id: 'dp_ba', payment_intent: 'pi_ba', charge: 'ch_ba', amount: 2900,
        currency: 'usd', ...(status ? { status } : {}) });
    /* The Blueprint's objects: $99, its own PaymentIntent and session. */
    const bpCompletion = () => paidSession({ id: 'cs_bp', payment_intent: 'pi_bp',
        customer_details: { email: SHARED } });
    const bpRefund = () => ({ id: 'ch_bp', payment_intent: 'pi_bp', amount: 9900, amount_refunded: 9900,
        currency: 'usd', billing_details: { email: SHARED } });
    const bpDispute = (status) => ({ id: 'dp_bp', payment_intent: 'pi_bp', charge: 'ch_bp', amount: 9900,
        currency: 'usd', ...(status ? { status } : {}) });
    const refsIn = (db) => db.purchases.map(r => `${r.provider_ref}:${r.status}`).sort();

    test('A BEDROOM ATHLETE REFUND WRITES NOTHING TO THE LEDGER AND TOUCHES NO ENTITLEMENT', async () => {
        const w = world({
            purchases: [{ provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'paid' }],
            members: [{ email: SHARED, user_id: 'u1' }],
        });
        try {
            expect((await deliver('charge.refunded', baRefund())).status).toBe(200);
            expect(refsIn(w.db), 'another product was written into the ledger').toEqual(['pi_bp:paid']);
            expect(w.rpcCalls).toEqual([]);
            expect(w.db.members[0]).toMatchObject({ user_id: 'u1', revoked_at: null });
        } finally { w.restore(); }
    });

    test('A BEDROOM ATHLETE DISPUTE WRITES NOTHING TO THE LEDGER', async () => {
        const w = world();
        try {
            expect((await deliver('charge.dispute.created', baDispute())).status).toBe(200);
            expect(w.db.purchases, 'a dispute for another product was recorded').toEqual([]);
            expect(w.rpcCalls).toEqual([]);
        } finally { w.restore(); }
    });

    test('A BEDROOM ATHLETE DISPUTE WIN CANNOT RESTORE A REVOKED BLUEPRINT MEMBER', async () => {
        /* The member bought the Blueprint, was refunded and revoked, and also
           bought Bedroom Athlete with the same address. */
        const w = world({
            purchases: [{ provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'refunded' }],
            members: [{ email: SHARED, revoked_at: 'earlier' }],
        });
        try {
            expect((await deliver('charge.refunded', baRefund())).status).toBe(200);
            expect((await deliver('charge.dispute.created', baDispute())).status).toBe(200);
            expect((await deliver('charge.dispute.closed', baDispute('won'))).status).toBe(200);
            expect(w.db.members[0].revoked_at, 'ANOTHER PRODUCT\'S DISPUTE WIN RESTORED BLUEPRINT ACCESS')
                .toBe('earlier');
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            expect(w.rpcCalls).not.toContain('restore_if_paid');
        } finally { w.restore(); }
    });

    test('AFTER A BEDROOM ATHLETE DISPUTE WIN, A LATER BLUEPRINT REFUND STILL REVOKES', async () => {
        const w = world();
        try {
            await deliver('charge.refunded', baRefund());
            await deliver('charge.dispute.created', baDispute());
            await deliver('charge.dispute.closed', baDispute('won'));
            expect((await deliver('checkout.session.completed', bpCompletion())).status).toBe(200);
            expect(w.db.members).toHaveLength(1);
            expect(w.db.members[0].revoked_at).toBe(null);
            expect((await deliver('charge.refunded', bpRefund())).status).toBe(200);
            expect(w.db.members[0].revoked_at,
                'A REFUNDED BLUEPRINT MEMBER KEPT ACCESS on another product\'s paid row').not.toBe(null);
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
        } finally { w.restore(); }
    });

    test('A ROW LEFT BY THE OLD CODE IS NOT FLIPPED TO PAID BY A LATER WIN', async () => {
        /* Contamination recorded before ownership was checked. A won dispute
           must not turn it into a paid purchase or restore anyone. */
        const w = world({
            purchases: [
                { provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'refunded' },
                { provider_ref: 'pi_ba', email: SHARED, amount_cents: 2900, currency: 'usd', status: 'disputed' },
            ],
            members: [{ email: SHARED, revoked_at: 'earlier' }],
        });
        try {
            expect((await deliver('charge.dispute.closed', baDispute('won'))).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_ba:disputed', 'pi_bp:refunded']);
            expect(w.db.members[0].revoked_at).toBe('earlier');
        } finally { w.restore(); }
    });

    test('a Blueprint refund that arrives before its completion is still recorded, and the completion is refused', async () => {
        const w = world();
        try {
            expect((await deliver('charge.refunded', bpRefund())).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            expect((await deliver('checkout.session.completed', bpCompletion())).status).toBe(200);
            expect(w.db.members, 'a refunded buyer was granted access').toEqual([]);
            expect(w.db.purchases[0]).toMatchObject({ status: 'refunded', email: SHARED });
        } finally { w.restore(); }
    });

    test('a Blueprint dispute that arrives before its completion is still recorded', async () => {
        const w = world();
        try {
            expect((await deliver('charge.dispute.created', bpDispute())).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            await deliver('checkout.session.completed', bpCompletion());
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
    });

    test('the Blueprint purchase, dispute and won dispute still revoke and then restore', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            expect(w.db.members[0].revoked_at).toBe(null);
            await deliver('charge.dispute.created', bpDispute());
            expect(w.db.members[0].revoked_at).not.toBe(null);
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
            expect(w.db.members[0].revoked_at).toBe(null);
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
        } finally { w.restore(); }
    });

    test('a Blueprint refund after its completion revokes, with no new call to Stripe', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            const before = w.stripe.calls.length;
            expect((await deliver('charge.refunded', bpRefund())).status).toBe(200);
            expect(w.db.members[0].revoked_at).not.toBe(null);
            expect(w.stripe.calls.slice(before), 'a matched refund now depends on Stripe').toEqual([]);
        } finally { w.restore(); }
    });

    test('WHEN STRIPE CANNOT SAY WHOSE PAYMENT IT IS, NOTHING IS WRITTEN AND STRIPE IS ASKED TO RETRY', async () => {
        const w = world({ members: [{ email: SHARED, revoked_at: 'earlier' }],
            purchases: [{ provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'disputed' }] });
        try {
            w.stripe.down = true;
            const refund = await deliver('charge.refunded', baRefund(), { id: 'evt_retry_1' });
            expect(refund.status).toBe(500);
            expect(w.db.events.get('evt_retry_1').status, 'the event was marked done').toBe('processing');
            const win = await deliver('charge.dispute.closed', bpDispute('won'));
            expect(win.status).toBe(500);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect(w.db.members[0].revoked_at).toBe('earlier');
            expect(w.rpcCalls).toEqual([]);
            /* Stripe recovers and retries: the retry decides correctly. */
            w.stripe.down = false;
            expect((await deliver('charge.refunded', baRefund(), { id: 'evt_retry_1' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
            expect(w.db.members[0].revoked_at).toBe(null);
        } finally { w.restore(); }
    });

    test('a lookup that finds the session but cannot read what it bought writes nothing and is retried', async () => {
        /* The session list answers, the line-item read fails: still unknown. */
        const w = world();
        const modelled = globalThis.fetch;
        globalThis.fetch = async (url, opts) => (String(url).includes('/line_items')
            ? new Response('{}', { status: 503 }) : modelled(url, opts));
        try {
            const res = await deliver('charge.refunded', bpRefund(), { id: 'evt_li_fail' });
            expect(res.status).toBe(500);
            expect(w.db.purchases).toEqual([]);
            expect(w.db.events.get('evt_li_fail').status).toBe('processing');
        } finally { globalThis.fetch = modelled; w.restore(); }
    });

    test('a key without permission (403) is a failure to check, not an answer: nothing written, retried', async () => {
        const w = world({ members: [{ email: SHARED, revoked_at: 'earlier' }],
            purchases: [{ provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'disputed' }] });
        const modelled = globalThis.fetch;
        globalThis.fetch = async (url, opts) => (String(url).includes('api.stripe.com')
            ? new Response('{"error":{"type":"invalid_request_error"}}', { status: 403 }) : modelled(url, opts));
        try {
            expect((await deliver('charge.dispute.created', bpDispute())).status).toBe(200);   // matched: no lookup needed
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(500);
            expect((await deliver('charge.refunded', baRefund())).status).toBe(500);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect(w.db.members[0].revoked_at).not.toBe(null);
        } finally { globalThis.fetch = modelled; w.restore(); }
    });

    test('without the Stripe key or the Price id, an unmatched refund writes nothing and is retried', async () => {
        for (const env of [{ ...ENV_LIVE, STRIPE_SECRET_KEY: undefined }, { ...ENV_LIVE, STRIPE_PRICE_ID: undefined }]) {
            const w = world();
            try {
                expect((await deliver('charge.refunded', bpRefund(), { env })).status).toBe(500);
                expect(w.db.purchases).toEqual([]);
            } finally { w.restore(); }
        }
    });

    test('a refund for a payment no Checkout Session created is acknowledged and writes nothing', async () => {
        const w = world();
        try {
            const res = await deliver('charge.refunded', { ...bpRefund(), payment_intent: 'pi_dashboard_charge' });
            expect(res.status).toBe(200);
            expect(w.db.purchases).toEqual([]);
            expect(w.stripe.calls).toEqual(['/v1/checkout/sessions?payment_intent=pi_dashboard_charge&limit=2']);
        } finally { w.restore(); }
    });

    /* Each case replaces one of Stripe's two answers with an incomplete or
       ambiguous one. pi is the payment asked about; sid the session. */
    const listOf = (pi, extra = {}) => ({ object: 'list', has_more: false,
        data: Object.entries(SESSIONS).filter(([, s]) => s.payment_intent === pi)
            .map(([id, s]) => ({ id, payment_intent: s.payment_intent })), ...extra });
    const itemsOf = (sid, extra = {}) => ({ object: 'list', has_more: false,
        data: [{ price: { id: SESSIONS[sid].price }, quantity: 1 }], ...extra });
    const INCOMPLETE = {
        'session list without has_more': { list: (pi) => { const b = listOf(pi); delete b.has_more; return b; } },
        'session list with has_more true': { list: (pi) => listOf(pi, { has_more: true }) },
        'session list that is not a list object': { list: (pi) => { const b = listOf(pi); delete b.object; return b; } },
        'empty session list that is not complete': { list: () => ({ object: 'list', data: [], has_more: true }) },
        'a session for a different payment (filter ignored)': { list: (pi) => ({ object: 'list', has_more: false,
            data: [{ id: pi === 'pi_bp' ? 'cs_ba' : 'cs_bp', payment_intent: pi === 'pi_bp' ? 'pi_ba' : 'pi_bp' }] }) },
        'a session without its payment': { list: (pi) => ({ object: 'list', has_more: false,
            data: listOf(pi).data.map(({ id }) => ({ id })) }) },
        'line items: empty list': { items: (sid) => itemsOf(sid, { data: [] }) },
        'line items: has_more true': { items: (sid) => itemsOf(sid, { has_more: true }) },
        'line items: without has_more': { items: (sid) => { const b = itemsOf(sid); delete b.has_more; return b; } },
        'line items: an item without a price': { items: (sid) => itemsOf(sid, { data: [{ quantity: 1 }] }) },
        'line items: a price without an id': { items: (sid) => itemsOf(sid, { data: [{ price: {}, quantity: 1 }] }) },
        'line items: an item without a quantity': { items: (sid) => itemsOf(sid, { data: [{ price: { id: SESSIONS[sid].price } }] }) },
    };
    const answering = (w, c) => {
        const modelled = globalThis.fetch;
        globalThis.fetch = async (url, opts) => {
            const u = new URL(String(url));
            const li = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/);
            if (u.hostname === 'api.stripe.com' && u.pathname === '/v1/checkout/sessions' && c.list) {
                return new Response(JSON.stringify(c.list(u.searchParams.get('payment_intent'))), { status: 200 });
            }
            if (u.hostname === 'api.stripe.com' && li && c.items) {
                return new Response(JSON.stringify(c.items(decodeURIComponent(li[1]))), { status: 200 });
            }
            return modelled(url, opts);
        };
        return () => { globalThis.fetch = modelled; w.restore(); };
    };

    test.each(Object.keys(INCOMPLETE))('AN INCOMPLETE OR AMBIGUOUS ANSWER IS NOT AN ANSWER (%s): nothing written, retried', async (name) => {
        const c = INCOMPLETE[name];
        /* A genuine Blueprint refund arriving before its completion. */
        let w = world(); let done = answering(w, c);
        try {
            const res = await deliver('charge.refunded', bpRefund(), { id: 'evt_bp_ooo' });
            expect(res.status, 'an incomplete answer was taken as a definite one').toBe(500);
            expect(w.db.purchases).toEqual([]);
            expect(w.db.events.get('evt_bp_ooo').status).toBe('processing');
        } finally { done(); }
        /* A Bedroom Athlete refund. */
        w = world(); done = answering(w, c);
        try {
            expect((await deliver('charge.refunded', baRefund())).status).toBe(500);
            expect(w.db.purchases, 'another product was recorded on an incomplete answer').toEqual([]);
        } finally { done(); }
        /* A genuine Blueprint dispute won, on a recorded purchase. */
        w = world({ members: [{ email: SHARED, revoked_at: 'earlier' }],
            purchases: [{ provider_ref: 'pi_bp', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'disputed' }] });
        done = answering(w, c);
        try {
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(500);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect(w.db.members[0].revoked_at).toBe('earlier');
            expect(w.rpcCalls).toEqual([]);
        } finally { done(); }
    });

    test('complete answers still decide: another Price, two items or a quantity of two is not ours', async () => {
        for (const data of [
            [{ price: { id: 'price_other' }, quantity: 1 }],
            [{ price: { id: 'price_blueprint' }, quantity: 1 }, { price: { id: 'price_extra' }, quantity: 1 }],
            [{ price: { id: 'price_blueprint' }, quantity: 2 }],
        ]) {
            const w = world(); const done = answering(w, { items: (sid) => itemsOf(sid, { data }) });
            try {
                expect((await deliver('charge.refunded', bpRefund())).status).toBe(200);
                expect(w.db.purchases).toEqual([]);
            } finally { done(); }
        }
    });

    test('the purchase path keeps its existing line-item handling (strict is the ownership check\'s alone)', () => {
        const s = read('functions/api/stripe-webhook.js');
        const calls = (s.match(/sessionBoughtOurPrice\(env, [^)]*\)/g) || [])
            .filter(c => !c.includes('sessionId')).sort();
        /* The strict obj.id call only ever runs while STRIPE_TEAM_PRICE_CENTS is unusable. */
        expect(calls).toEqual(['sessionBoughtOurPrice(env, obj.id)',
            'sessionBoughtOurPrice(env, obj.id, { strict: true })',
            'sessionBoughtOurPrice(env, s.id, { strict: true })'].sort());
    });

    /* A REFUND OR DISPUTE RACING ITS OWN COMPLETION. The refund looks for the
       purchase and finds nothing; the completion then inserts it as paid; the
       refund's own insert hits the unique index. The competing completion is
       the real handler, run at exactly that moment. holdMember stops it
       between its purchase insert and its members upsert until released. */
    const racing = (w, { holdMember = false } = {}) => {
        const modelled = globalThis.fetch;
        const race = { ran: 0, completion: null, release: () => {} };
        const held = new Promise((resolve) => { race.release = resolve; });
        globalThis.fetch = async (url, opts = {}) => {
            const { pathname } = new URL(String(url));
            const row = opts.method === 'POST' && pathname === '/rest/v1/purchases'
                ? JSON.parse(opts.body)[0] : null;
            if (row && row.status !== 'paid' && race.ran++ === 0) {
                let inserted;
                const atMember = new Promise((resolve) => { inserted = resolve; });
                race.reachedMember = inserted;
                race.completion = deliver('checkout.session.completed', bpCompletion());
                await (holdMember ? atMember : race.completion);
                expect(refsIn(w.db), 'the race was not set up').toEqual(['pi_bp:paid']);
            }
            if (holdMember && opts.method === 'POST' && pathname === '/rest/v1/members') {
                race.reachedMember();
                await held;
            }
            return modelled(url, opts);
        };
        race.restore = () => { globalThis.fetch = modelled; w.restore(); };
        return race;
    };
    const RACES = [
        ['refund', 'charge.refunded', () => bpRefund(), 'refunded'],
        ['dispute', 'charge.dispute.created', () => bpDispute(), 'disputed'],
    ];

    test.each(RACES)('A %s RACING ITS OWN COMPLETION STILL ENDS ACCESS, AND A REPLAY CHANGES NOTHING', async (_name, type, object, status) => {
        const w = world(); const race = racing(w);
        try {
            expect((await deliver(type, object(), { id: 'evt_raced' })).status).toBe(200);
            expect((await race.completion).status).toBe(200);
            expect(race.ran).toBe(1);
            expect(refsIn(w.db), 'THE LEDGER STILL SAYS PAID').toEqual([`pi_bp:${status}`]);
            expect(w.db.members).toHaveLength(1);
            expect(w.db.members[0].revoked_at, 'THE BUYER KEPT ACCESS').not.toBe(null);

            /* The same event again, the same fact under a new event id, and
               the completion again. */
            await deliver(type, object(), { id: 'evt_raced' });
            await deliver(type, object());
            await deliver('checkout.session.completed', bpCompletion());
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(w.db.members).toHaveLength(1);
            expect(w.db.members[0].revoked_at).not.toBe(null);
        } finally { race.restore(); }
    });

    test.each(RACES)('a %s that lands before the racing completion has written the member is retried, then ends access', async (_name, type, object, status) => {
        const w = world(); const race = racing(w, { holdMember: true });
        try {
            /* There is nothing to revoke yet and the completion is about to
               grant, so this must not be marked done. */
            const first = await deliver(type, object(), { id: 'evt_raced_early' });
            expect(w.db.members).toEqual([]);
            race.release();
            expect((await race.completion).status).toBe(200);
            expect(w.db.members).toHaveLength(1);
            expect(first.status, 'the event was finished with a grant still in flight').toBe(500);
            expect(w.db.events.get('evt_raced_early').status).toBe('processing');

            expect((await deliver(type, object(), { id: 'evt_raced_early' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(w.db.members[0].revoked_at).not.toBe(null);
            expect(w.db.events.get('evt_raced_early').status).toBe('done');
        } finally { race.release(); race.restore(); }
    });

    test('a conflict with a row that has no address yet is still just noted, not retried', async () => {
        /* Not a race with a completion: an early dispute, then an early refund
           that carries no address either. */
        const w = world();
        try {
            await deliver('charge.dispute.created', bpDispute());
            const res = await deliver('charge.refunded', { ...bpRefund(), billing_details: null });
            expect(res.status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            expect(w.rpcCalls).toEqual([]);
        } finally { w.restore(); }
    });

    test('A DISPUTE THAT ARRIVED BEFORE ITS COMPLETION AND IS THEN WON GIVES THE BUYER ACCESS', async () => {
        const w = world();
        try {
            await deliver('charge.dispute.created', bpDispute());
            await deliver('checkout.session.completed', bpCompletion());
            expect(w.db.members, 'an open dispute granted access').toEqual([]);
            expect((await deliver('charge.dispute.closed', bpDispute('won'), { id: 'evt_won' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(w.db.members, 'THE DISPUTE WAS WON AND THE BUYER HAS NO MEMBERS ROW')
                .toEqual([{ email: SHARED, user_id: null, revoked_at: null, pre_ledger: false }]);

            await deliver('charge.dispute.closed', bpDispute('won'), { id: 'evt_won' });
            await deliver('charge.dispute.closed', bpDispute('won'));
            await deliver('checkout.session.completed', bpCompletion());
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(w.db.members).toEqual([{ email: SHARED, user_id: null, revoked_at: null, pre_ledger: false }]);
        } finally { w.restore(); }
    });

    test('and one that is then lost still grants nothing', async () => {
        const w = world();
        try {
            await deliver('charge.dispute.created', bpDispute());
            await deliver('checkout.session.completed', bpCompletion());
            expect((await deliver('charge.dispute.closed', bpDispute('lost'))).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
    });

    test('A DISPUTE WON WITH NO USABLE ADDRESS INVENTS NO MEMBER AND ASKS FOR REVIEW', async () => {
        for (const email of [null, 'not-an-address']) {
            const w = world({ purchases: [{ provider_ref: 'pi_bp', email, status: 'disputed' }] });
            const errors = []; const realError = console.error;
            console.error = (...a) => errors.push(a.join(' '));
            try {
                expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
                expect(w.db.members).toEqual([]);
                expect(errors.join('\n')).toMatch(/dispute won for pi_bp.*needs review/);
            } finally { console.error = realError; w.restore(); }
        }
    });

    test('THE FAKE DATABASE APPLIES EVERY FILTER, AND REFUSES ONE IT DOES NOT MODEL', async () => {
        const w = world({ purchases: [
            { provider_ref: 'pi_a', email: null, status: 'paid' },
            { provider_ref: 'pi_b', email: SHARED, status: 'refunded' },
            { provider_ref: 'pi_c', email: SHARED, status: 'disputed' },
        ] });
        const at = (query) => `https://stub.supabase.co/rest/v1/purchases?${query}`;
        const refs = async (query) => (await (await fetch(at(query))).json()).map(r => r.provider_ref);
        try {
            expect(await refs('provider=eq.stripe&status=eq.paid')).toEqual(['pi_a']);
            expect(await refs('provider=eq.stripe&status=in.(paid,disputed)&select=id')).toEqual(['pi_a', 'pi_c']);
            expect(await refs('provider_ref=eq.pi_b&status=in.(paid,disputed)')).toEqual([]);
            expect(await refs('email=is.null')).toEqual(['pi_a']);
            expect(await refs('email=in.(null)')).toEqual([]);
            expect(await refs('or=(status.eq.disputed,and(status.eq.paid,email.is.null))')).toEqual(['pi_a', 'pi_c']);
            expect(await refs('or=(status.eq.disputed,and(status.eq.paid,email.eq.x))')).toEqual(['pi_c']);
            expect(await refs('provider_ref=eq.pi_a&or=(status.eq.disputed,status.eq.refunded)')).toEqual([]);
            /* A PATCH is filtered on the values before it, and answers with
               the rows after it. */
            const patched = await (await fetch(at('provider=eq.stripe&status=eq.disputed'), { method: 'PATCH',
                headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: 'paid' }) })).json();
            expect(patched.map(r => `${r.provider_ref}:${r.status}`)).toEqual(['pi_c:paid']);
            for (const bad of ['status=neq.refunded', 'status=not.eq.refunded', 'status=paid', 'status=in.paid',
                'status=in.()', 'status=IN.(paid)', 'state=eq.paid', 'select=id', 'or=status.eq.paid', 'or=()',
                'or=(status.neq.paid)', 'or=(state.eq.paid)', 'or=(status.eq.paid,)', 'or=(and(status.eq.paid)', 'or=(paid)',
                'and=(status.eq.paid)']) {
                await expect(fetch(at(bad)), `silently accepted ${bad}`).rejects.toThrow(/fake PostgREST/);
            }
        } finally { w.restore(); }
    });

    /* A FULL REFUND IS FINAL FOR ITS PAYMENT. A later dispute, won or not,
       must not move the row, or a win hands the app back to a buyer who has
       their money. */
    const bp2Completion = () => paidSession({ id: 'cs_bp2', payment_intent: 'pi_bp2',
        customer_details: { email: SHARED } });
    const bpPartial = () => ({ ...bpRefund(), amount_refunded: 1000 });
    const hasAccess = (db) => db.members.some(m => m.email === SHARED && m.revoked_at === null);
    const logged = async (work) => {
        const lines = []; const real = { log: console.log, error: console.error };
        console.log = console.error = (...a) => lines.push(a.join(' '));
        try { await work(); } finally { Object.assign(console, real); }
        return lines.join('\n');
    };

    test('REFUNDED, THEN DISPUTED, THEN WON: STILL REFUNDED, STILL NO ACCESS', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.refunded', bpRefund());
            const before = w.stripe.calls.length;
            const said = await logged(async () => {
                expect((await deliver('charge.dispute.created', bpDispute())).status).toBe(200);
            });
            expect(refsIn(w.db), 'A DISPUTE OVERWROTE A FULL REFUND').toEqual(['pi_bp:refunded']);
            expect(said).toMatch(/pi_bp is already fully refunded/);
            expect(said, 'a recorded purchase was called an early dispute').not.toMatch(/before its completion/);
            expect(w.stripe.calls.slice(before), 'a recorded purchase now depends on Stripe').toEqual([]);
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            expect(hasAccess(w.db), 'A REFUNDED BUYER REGAINED ACCESS').toBe(false);
        } finally { w.restore(); }
    });

    test('A WIN ON A REFUNDED ROW CHANGES NOTHING, WITH OR WITHOUT AN ADDRESS', async () => {
        for (const email of [SHARED, null]) {
            const w = world({ purchases: [{ provider_ref: 'pi_bp', email, status: 'refunded' }] });
            try {
                const said = await logged(async () => {
                    expect((await deliver('charge.dispute.created', bpDispute())).status).toBe(200);
                    expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
                });
                expect(refsIn(w.db), 'THE REFUND WAS OVERWRITTEN').toEqual(['pi_bp:refunded']);
                expect(w.db.members).toEqual([]);
                expect(w.rpcCalls).toEqual([]);
                expect(said).not.toMatch(/before its completion|needs review/);
            } finally { w.restore(); }
        }
    });

    test('DISPUTED, THEN FULLY REFUNDED, ENDS REFUNDED, AND WINNING THE DISPUTE CHANGES NOTHING', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.dispute.created', bpDispute());
            await deliver('charge.refunded', bpRefund());
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            await deliver('charge.dispute.closed', bpDispute('won'));
            expect(refsIn(w.db), 'A WIN OVERWROTE A FULL REFUND').toEqual(['pi_bp:refunded']);
            expect(hasAccess(w.db)).toBe(false);
        } finally { w.restore(); }
    });

    test.each([['won', 'paid', true], ['lost', 'disputed', false]])(
        'a partial refund keeps access, and a dispute after it that is %s ends %s', async (outcome, status, access) => {
            const w = world();
            try {
                await deliver('checkout.session.completed', bpCompletion());
                await deliver('charge.refunded', bpPartial());
                expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
                expect(hasAccess(w.db)).toBe(true);
                await deliver('charge.dispute.created', bpDispute());
                expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
                expect(hasAccess(w.db)).toBe(false);
                await deliver('charge.dispute.closed', bpDispute(outcome));
                expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
                expect(hasAccess(w.db)).toBe(access);
            } finally { w.restore(); }
        });

    test('A REFUNDED PURCHASE BESIDE A SECOND PAID ONE: ACCESS STAYS, AND ONLY THE SECOND IS PAID', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('checkout.session.completed', bp2Completion());
            for (const step of [['charge.refunded', bpRefund()], ['charge.dispute.created', bpDispute()],
                ['charge.dispute.closed', bpDispute('won')]]) {
                await deliver(...step);
                expect(refsIn(w.db), `after ${step[0]}`).toEqual(['pi_bp2:paid', 'pi_bp:refunded']);
                expect(hasAccess(w.db)).toBe(true);
            }
            /* Were the first row still counted as paid, this would not revoke. */
            await deliver('charge.refunded', { ...bpRefund(), payment_intent: 'pi_bp2' });
            expect(hasAccess(w.db)).toBe(false);
        } finally { w.restore(); }
    });

    test('REFUNDED THEN REPURCHASED REGAINS ACCESS, AND A DISPUTE ON THE OLD PAYMENT DOES NOT TOUCH IT', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.refunded', bpRefund());
            expect(hasAccess(w.db)).toBe(false);
            await deliver('checkout.session.completed', bp2Completion());
            expect(hasAccess(w.db)).toBe(true);
            await deliver('charge.dispute.created', bpDispute());
            expect(refsIn(w.db)).toEqual(['pi_bp2:paid', 'pi_bp:refunded']);
            expect(hasAccess(w.db)).toBe(true);
        } finally { w.restore(); }
    });

    test.each([
        ['refund', 'revoke_if_unpaid', [], 'charge.refunded', () => bpRefund(), 'refunded', false],
        ['dispute', 'revoke_if_unpaid', [], 'charge.dispute.created', () => bpDispute(), 'disputed', false],
        ['dispute win', 'restore_if_paid', [['charge.dispute.created', () => bpDispute()]],
            'charge.dispute.closed', () => bpDispute('won'), 'paid', true],
    ])('a %s that failed after moving the row still finishes the job when retried', async (_n, rpc, before, type, object, status, access) => {
        /* The row is already in its target status on the retry. A guard that
           refused it would leave access in the wrong state for good. */
        const w = world();
        const modelled = globalThis.fetch; let fail = false;
        globalThis.fetch = async (url, opts) => {
            if (fail && String(url).endsWith(`/rpc/${rpc}`)) { fail = false; return new Response('{}', { status: 500 }); }
            return modelled(url, opts);
        };
        try {
            await deliver('checkout.session.completed', bpCompletion());
            for (const [t, o] of before) await deliver(t, o());
            fail = true;
            expect((await deliver(type, object(), { id: 'evt_half' })).status).toBe(500);
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(hasAccess(w.db)).toBe(!access);
            expect((await deliver(type, object(), { id: 'evt_half' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(hasAccess(w.db)).toBe(access);
        } finally { globalThis.fetch = modelled; w.restore(); }
    });

    test.each(['between the update and the read', 'just before the insert'])(
        'a refund that lands inside a dispute with no row yet (%s) is not overwritten', async (when) => {
            const w = world(); const modelled = globalThis.fetch; let ran = 0;
            globalThis.fetch = async (url, opts = {}) => {
                const u = new URL(String(url));
                const now = u.pathname === '/rest/v1/purchases' && (when.startsWith('between')
                    ? (opts.method || 'GET') === 'GET' : opts.method === 'POST');
                if (now && ran++ === 0) {
                    w.db.purchases.push({ id: 90, provider: 'stripe', provider_ref: 'pi_bp', email: SHARED, status: 'refunded' });
                }
                return modelled(url, opts);
            };
            try {
                const said = await logged(async () => {
                    expect((await deliver('charge.dispute.created', bpDispute())).status).toBe(200);
                });
                expect(ran).toBeGreaterThan(0);
                expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
                expect(said).not.toMatch(/before its completion/);
            } finally { globalThis.fetch = modelled; w.restore(); }
        });

    /* AN INQUIRY IS NOT A CHARGEBACK. Payloads as seen in Stripe test mode:
       an inquiry is a charge.dispute.created with a warning_ status and no
       balance transactions; a chargeback is needs_response with the money
       already taken, repeated by charge.dispute.funds_withdrawn. */
    const bpInquiry = () => ({ ...bpDispute('warning_needs_response'), balance_transactions: [] });
    const bpChargeback = () => ({ ...bpDispute('needs_response'),
        balance_transactions: [{ type: 'adjustment', amount: -9900 }] });
    const WITHDRAWN = 'charge.dispute.funds_withdrawn';

    test('AN INQUIRY MOVES NO MONEY, SO IT CHANGES NOTHING, AND NOR DOES CLOSING IT', async () => {
        for (const status of ['warning_needs_response', 'warning_under_review', 'warning_closed']) {
            const w = world();
            try {
                await deliver('checkout.session.completed', bpCompletion());
                const before = [JSON.stringify(w.db.purchases), JSON.stringify(w.db.members), w.stripe.calls.length, w.rpcCalls.length];
                const now = () => [JSON.stringify(w.db.purchases), JSON.stringify(w.db.members), w.stripe.calls.length, w.rpcCalls.length];
                const said = await logged(async () => {
                    expect((await deliver('charge.dispute.created', { ...bpInquiry(), status })).status).toBe(200);
                });
                expect(hasAccess(w.db), 'AN INQUIRY REVOKED A BUYER').toBe(true);
                expect(now()).toEqual(before);
                expect(said).toMatch(/inquiry on pi_bp.*no money has moved, access kept/);
                const closed = await logged(async () => {
                    expect((await deliver('charge.dispute.closed', bpDispute('warning_closed'))).status).toBe(200);
                });
                expect(now()).toEqual(before);
                expect(closed, 'the log says access ended when it did not').not.toMatch(/revoked/);
            } finally { w.restore(); }
        }
    });

    test('an inquiry before its completion does not refuse the completion', async () => {
        const w = world();
        try {
            await deliver('charge.dispute.created', bpInquiry());
            expect(w.db.purchases, 'an inquiry was recorded as a dispute').toEqual([]);
            await deliver('checkout.session.completed', bpCompletion());
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(hasAccess(w.db)).toBe(true);
        } finally { w.restore(); }
    });

    /* Every event that says a dispute has taken the money does the same. */
    const TAKEN = [
        ['a chargeback opened', 'charge.dispute.created', bpChargeback],
        ['funds withdrawn', WITHDRAWN, bpChargeback],
        ['a dispute lost', 'charge.dispute.closed', () => bpDispute('lost')],
    ];
    test.each(TAKEN)('%s: ENDS ACCESS, IS REPLAYABLE, AND NEVER OVERWRITES A REFUND', async (_n, type, object) => {
        let w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.dispute.created', bpInquiry());
            for (let i = 0; i < 2; i++) {
                expect((await deliver(type, object())).status).toBe(200);
                expect(refsIn(w.db), 'THE MONEY WENT BACK AND THE LEDGER STILL SAYS PAID').toEqual(['pi_bp:disputed']);
                expect(hasAccess(w.db)).toBe(false);
            }
        } finally { w.restore(); }
        w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.refunded', bpRefund());
            await deliver(type, object());
            expect(refsIn(w.db)).toEqual(['pi_bp:refunded']);
            expect(hasAccess(w.db)).toBe(false);
        } finally { w.restore(); }
        w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('checkout.session.completed', bp2Completion());
            await deliver(type, object());
            expect(refsIn(w.db)).toEqual(['pi_bp2:paid', 'pi_bp:disputed']);
            expect(hasAccess(w.db), 'a second paid purchase was ignored').toBe(true);
        } finally { w.restore(); }
    });

    test.each(TAKEN)('%s, before the completion: recorded only if it is ours, and the completion is refused', async (_n, type, object) => {
        const w = world();
        try {
            expect((await deliver(type, { ...object(), payment_intent: 'pi_ba' })).status).toBe(200);
            expect(w.db.purchases, 'another product was written into the ledger').toEqual([]);
            w.stripe.down = true;
            expect((await deliver(type, object(), { id: 'evt_taken' })).status).toBe(500);
            expect(w.db.purchases).toEqual([]);
            w.stripe.down = false;
            expect((await deliver(type, object(), { id: 'evt_taken' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            await deliver('checkout.session.completed', bpCompletion());
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
    });

    test('A PARTIAL REFUND, THEN A REAL DISPUTE, THEN LOST: DISPUTED, NO ACCESS', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.refunded', bpPartial());
            expect(hasAccess(w.db)).toBe(true);
            await deliver('charge.dispute.created', bpChargeback());
            await deliver(WITHDRAWN, bpChargeback());
            await deliver('charge.dispute.closed', bpDispute('lost'));
            expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
            expect(hasAccess(w.db)).toBe(false);
        } finally { w.restore(); }
    });

    test('FUNDS WITHDRAWN, DELIVERED AFTER THE DISPUTE WAS WON, DOES NOT LOCK OUT THE BUYER WHO WON', async () => {
        const w = world();
        try {
            await deliver('checkout.session.completed', bpCompletion());
            await deliver('charge.dispute.created', bpChargeback());
            await deliver('charge.dispute.closed', bpDispute('won'));
            const before = JSON.stringify([w.db.purchases, w.db.members]);
            for (let i = 0; i < 2; i++) {
                const said = await logged(async () => {
                    expect((await deliver(WITHDRAWN, bpChargeback())).status).toBe(200);
                });
                expect(refsIn(w.db), 'A LATE WITHDRAWAL UNDID A WIN').toEqual(['pi_bp:paid']);
                expect(hasAccess(w.db), 'A BUYER WHO WON WAS LOCKED OUT').toBe(true);
                expect(JSON.stringify([w.db.purchases, w.db.members])).toBe(before);
                expect(said).toMatch(/pi_bp.*already won/);
                expect(said).not.toMatch(/before its completion|revoked/);
            }
        } finally { w.restore(); }
    });

    test('a withdrawal that failed, and is retried after the win, does not undo it either', async () => {
        const w = world(); const modelled = globalThis.fetch; let fail = true;
        try {
            await deliver('checkout.session.completed', bpCompletion());
            globalThis.fetch = async (url, opts) => {
                if (fail && String(url).endsWith('/rpc/revoke_if_unpaid')) { fail = false; return new Response('{}', { status: 500 }); }
                return modelled(url, opts);
            };
            expect((await deliver(WITHDRAWN, bpChargeback(), { id: 'evt_fw' })).status).toBe(500);
            await deliver('charge.dispute.closed', bpDispute('won'));
            expect((await deliver(WITHDRAWN, bpChargeback(), { id: 'evt_fw' })).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(hasAccess(w.db)).toBe(true);
        } finally { globalThis.fetch = modelled; w.restore(); }
    });

    test('a dispute won before the completion, then a late withdrawal: the completion still grants', async () => {
        /* The row is paid with no address yet. It is a purchase on file, not
           an event that came before its completion. */
        const w = world();
        try {
            await deliver('charge.dispute.created', bpChargeback());
            await deliver('charge.dispute.closed', bpDispute('won'));
            const calls = w.stripe.calls.length;
            const said = await logged(() => deliver(WITHDRAWN, bpChargeback()));
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(said).not.toMatch(/before its completion/);
            expect(w.stripe.calls).toHaveLength(calls);
            await deliver('checkout.session.completed', bpCompletion());
            expect(hasAccess(w.db)).toBe(true);
        } finally { w.restore(); }
    });

    test.each([['opened', 'charge.dispute.created', bpChargeback], ['lost', 'charge.dispute.closed', () => bpDispute('lost')]])(
        'a second dispute %s after a win still ends access', async (_n, type, object) => {
            const w = world();
            try {
                await deliver('checkout.session.completed', bpCompletion());
                await deliver('charge.dispute.created', bpChargeback());
                await deliver('charge.dispute.closed', bpDispute('won'));
                await deliver(type, object());
                expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
                expect(hasAccess(w.db)).toBe(false);
                /* And its own withdrawal, now on a disputed row, agrees. */
                await deliver(WITHDRAWN, bpChargeback());
                expect(refsIn(w.db)).toEqual(['pi_bp:disputed']);
                expect(hasAccess(w.db)).toBe(false);
            } finally { w.restore(); }
        });

    test('ONLY A WIN LEAVES A PAID ROW WITH resolved_at SET, WHICH IS WHAT THE WITHDRAWAL RULE READS', async () => {
        const mark = async (...steps) => {
            const w = world();
            try {
                for (const [t, o] of steps) await deliver(t, o);
                return w.db.purchases.map(p => `${p.status}:${p.resolved_at ? 'set' : 'null'}`);
            } finally { w.restore(); }
        };
        const sale = ['checkout.session.completed', bpCompletion()];
        const opened = ['charge.dispute.created', bpChargeback()];
        const won = ['charge.dispute.closed', bpDispute('won')];
        expect(await mark(sale)).toEqual(['paid:null']);
        expect(await mark(sale, sale)).toEqual(['paid:null']);
        expect(await mark(sale, ['charge.refunded', bpPartial()])).toEqual(['paid:null']);
        expect(await mark(sale, ['charge.dispute.created', bpInquiry()], ['charge.dispute.closed', bpDispute('warning_closed')])).toEqual(['paid:null']);
        expect(await mark(sale, opened, won)).toEqual(['paid:set']);
        expect(await mark(opened, won, sale)).toEqual(['paid:set']);
        expect(await mark(['charge.refunded', bpRefund()], ['checkout.session.completed', bp2Completion()])).toEqual(['refunded:set', 'paid:null']);
    });

    test('a win on a purchase that was never revoked leaves the member as they were', async () => {
        const w = world({ purchases: [{ provider_ref: 'pi_bp', email: SHARED, status: 'paid' }],
            members: [{ email: SHARED, user_id: 'u1' }] });
        try {
            await deliver('charge.dispute.created', bpInquiry());
            expect((await deliver('charge.dispute.closed', bpDispute('won'))).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_bp:paid']);
            expect(w.db.members).toEqual([{ email: SHARED, user_id: 'u1', revoked_at: null, pre_ledger: false }]);
        } finally { w.restore(); }
    });

    /* A REFUND LANDING INSIDE A GRANT. The refund finds no member to revoke
       and finishes; the grant then writes the member. `landing` delivers the
       competing event, whole, just before the chosen request of the grant. */
    const landing = (chosen, work) => {
        const modelled = globalThis.fetch; const seen = []; let inside = false; let ran = false;
        globalThis.fetch = async (url, opts = {}) => {
            if (inside) return modelled(url, opts);
            const at = `${opts.method || 'GET'} ${new URL(String(url)).pathname}`;
            if (!ran && chosen(at, seen.length)) {
                ran = inside = true;
                try { await work(); } finally { inside = false; }
            }
            seen.push(at);
            return modelled(url, opts);
        };
        return { seen, ran: () => ran, restore: () => { globalThis.fetch = modelled; } };
    };
    const signedIn = () => ({ ...bpCompletion(), client_reference_id: 'u'.repeat(36) });
    const GRANTS = {
        completion: { before: [], type: 'checkout.session.completed', object: signedIn },
        'dispute win': { before: [['charge.dispute.created', bpChargeback], ['checkout.session.completed', signedIn]],
            type: 'charge.dispute.closed', object: () => bpDispute('won') },
    };
    const WINDOWS = [
        ['completion', 'refund', 'charge.refunded', bpRefund, 'refunded'],
        ['completion', 'chargeback', 'charge.dispute.created', bpChargeback, 'disputed'],
        ['dispute win', 'refund', 'charge.refunded', bpRefund, 'refunded'],
    ];
    const untilDone = async (type, object, id) => {
        for (let i = 0; i < 4; i++) if ((await deliver(type, object, { id })).status === 200) return;
        throw new Error(`${type} never finished`);
    };

    test.each(WINDOWS)('A GRANT (%s) WITH A %s LANDING JUST BEFORE ITS MEMBER WRITE ENDS WITHOUT ACCESS', async (grant, _n, type, object, status) => {
        const g = GRANTS[grant]; const w = world();
        for (const [t, o] of g.before) await deliver(t, o());
        const l = landing(at => at === 'POST /rest/v1/members', async () => {
            expect((await deliver(type, object())).status).toBe(200);
            expect(w.db.members, 'the window was not set up').toEqual([]);
        });
        try {
            const said = await logged(async () => {
                expect((await deliver(g.type, g.object(), { id: 'evt_grant' })).status).toBe(200);
            });
            expect(l.ran()).toBe(true);
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(hasAccess(w.db), 'A BUYER WITH THEIR MONEY BACK WAS GIVEN ACCESS').toBe(false);
            expect(said, 'the log claims a grant that was taken back').not.toMatch(/access granted|access restored/);
        } finally { l.restore(); w.restore(); }
    });

    test.each(WINDOWS)('a grant (%s) whose last check fails after a %s landed is retried until access is gone', async (grant, _n, type, object, status) => {
        /* The retry finds the row already refunded or disputed and is refused,
           so the refusal has to finish the revocation. */
        const g = GRANTS[grant]; const w = world();
        for (const [t, o] of g.before) await deliver(t, o());
        let landed = false; let fail = false;
        const modelled = globalThis.fetch;
        globalThis.fetch = async (url, opts) => {
            if (fail && String(url).endsWith('/rpc/revoke_if_unpaid')) { fail = false; return new Response('{}', { status: 500 }); }
            return modelled(url, opts);
        };
        const l = landing(at => at === 'POST /rest/v1/members', async () => {
            await deliver(type, object()); landed = fail = true;
        });
        try {
            expect((await deliver(g.type, g.object(), { id: 'evt_grant' })).status, 'the failed check was not retried').toBe(500);
            expect(landed).toBe(true);
            expect(w.db.events.get('evt_grant').status).toBe('processing');
            await untilDone(g.type, g.object(), 'evt_grant');
            expect(refsIn(w.db)).toEqual([`pi_bp:${status}`]);
            expect(hasAccess(w.db)).toBe(false);
        } finally { l.restore(); globalThis.fetch = modelled; w.restore(); }
    });

    test.each(WINDOWS)('and at every other point of the grant (%s), a %s still ends without access', async (grant, _n, type, object, status) => {
        const g = GRANTS[grant]; let points = 0;
        for (let k = 0; ; k++) {
            const w = world();
            for (const [t, o] of g.before) await deliver(t, o());
            const l = landing((_at, i) => i === k, () => untilDone(type, object(), 'evt_other'));
            try {
                await untilDone(g.type, g.object(), 'evt_grant');
                if (!l.ran()) break;
                points++;
                const where = `landing before request ${k}, ${l.seen[k]}`;
                expect(refsIn(w.db), where).toEqual([`pi_bp:${status}`]);
                expect(hasAccess(w.db), where).toBe(false);
            } finally { l.restore(); w.restore(); }
        }
        expect(points).toBeGreaterThan(6);
    });

    test('an ordinary grant is checked once, says nothing about it, and stands', async () => {
        const w = world();
        try {
            const said = await logged(() => deliver('checkout.session.completed', signedIn()));
            expect(w.rpcCalls).toEqual(['restore_if_paid', 'revoke_if_unpaid']);
            expect(w.db.members).toHaveLength(1);
            expect(w.db.members[0]).toMatchObject({ email: SHARED, user_id: 'u'.repeat(36), revoked_at: null });
            expect(said).toMatch(/access granted/);
            expect(said).not.toMatch(/revoked|another paid purchase/);
        } finally { w.restore(); }
    });

    test('A PAID ROW WHOSE ADDRESS COULD NOT BE FILLED IN IS RETRIED, NOT READ AS UNPAID', async () => {
        /* A dispute opened and won before the completion leaves a paid row
           with no address. The completion fills it in; were that lost, the
           last check would count nothing paid and end a paying buyer's
           access. */
        const w = world(); const modelled = globalThis.fetch;
        for (const broken of [() => new Response('{}', { status: 500 }), () => { throw new Error('network down'); }]) {
            w.db.purchases.length = 0; w.db.members.length = 0;
            await deliver('charge.dispute.created', bpChargeback());
            await deliver('charge.dispute.closed', bpDispute('won'));
            let fail = true;
            globalThis.fetch = async (url, opts = {}) => {
                if (fail && opts.method === 'PATCH' && String(url).includes('/purchases?id=eq.')) { fail = false; return broken(); }
                return modelled(url, opts);
            };
            try {
                const id = `evt_fill_${++seq}`;
                expect((await deliver('checkout.session.completed', bpCompletion(), { id })).status).toBe(500);
                expect((await deliver('checkout.session.completed', bpCompletion(), { id })).status).toBe(200);
                expect(w.db.purchases[0]).toMatchObject({ status: 'paid', email: SHARED });
                expect(hasAccess(w.db)).toBe(true);
            } finally { globalThis.fetch = modelled; }
        }
        w.restore();
    });

    /* THE ORACLE. What Stripe finally holds for each payment is worked out
       from what happened in the real world, with no reference to the handler:
       a full refund is a refund whatever a dispute later does; otherwise an
       open or lost dispute has taken the money; otherwise it is paid. An
       inquiry moves no money, so it is not such a dispute, and a withdrawal
       reported after the win is that dispute's own, late. The real handler
       is then given the matching signed events in different delivery orders
       and must finish on the same answer. */
    const HAPPENED = {
        completed: { type: 'checkout.session.completed', object: bpCompletion },
        partial: { type: 'charge.refunded', object: bpPartial },
        refund: { type: 'charge.refunded', object: bpRefund },
        dispute: { type: 'charge.dispute.created', object: bpChargeback },
        withdrawn: { type: WITHDRAWN, object: bpChargeback },
        inquiry: { type: 'charge.dispute.created', object: bpInquiry },
        inquiryClosed: { type: 'charge.dispute.closed', object: () => bpDispute('warning_closed') },
        won: { type: 'charge.dispute.closed', object: () => bpDispute('won') },
        lost: { type: 'charge.dispute.closed', object: () => bpDispute('lost') },
        completed2: { type: 'checkout.session.completed', object: bp2Completion, ref: 'pi_bp2' },
    };
    const oracle = (history) => {
        const payments = {};
        for (const what of history) {
            const p = (payments[HAPPENED[what].ref || 'pi_bp'] ||= { refunded: false, dispute: null });
            if (what === 'refund') p.refunded = true;
            if (what === 'dispute' || (what === 'withdrawn' && p.dispute !== 'won')) p.dispute = 'open';
            if (what === 'won' || what === 'lost') p.dispute = what;
        }
        const ledger = Object.entries(payments).map(([ref, p]) => [ref,
            p.refunded ? 'refunded' : (p.dispute === 'open' || p.dispute === 'lost') ? 'disputed' : 'paid']);
        return { ledger: ledger.map(l => l.join(':')).sort(), access: ledger.some(([, status]) => status === 'paid') };
    };
    const actual = (db) => ({ ledger: refsIn(db), access: hasAccess(db) });
    const HISTORIES = [
        ['completed'],
        ['completed', 'partial'],
        ['completed', 'partial', 'refund'],
        ['completed', 'refund'],
        ['completed', 'dispute'],
        ['completed', 'dispute', 'won'],
        ['completed', 'dispute', 'lost'],
        ['completed', 'dispute', 'refund'],
        ['completed', 'dispute', 'refund', 'won'],
        ['completed', 'dispute', 'refund', 'lost'],
        ['completed', 'refund', 'dispute', 'won'],
        ['completed', 'refund', 'dispute', 'lost'],
        ['completed', 'partial', 'dispute', 'won'],
        ['completed', 'partial', 'dispute', 'lost'],
        ['completed', 'refund', 'completed2'],
        ['completed', 'inquiry'],
        ['completed', 'inquiry', 'inquiryClosed'],
        ['completed', 'inquiry', 'withdrawn'],
        ['completed', 'inquiry', 'withdrawn', 'lost'],
        ['completed', 'inquiry', 'withdrawn', 'won'],
        ['completed', 'inquiry', 'lost'],
        ['completed', 'dispute', 'withdrawn'],
        ['completed', 'dispute', 'withdrawn', 'won'],
        ['completed', 'dispute', 'withdrawn', 'lost'],
        ['completed', 'withdrawn', 'dispute', 'won'],
        ['completed', 'partial', 'inquiry'],
        ['completed', 'partial', 'inquiry', 'inquiryClosed'],
        ['completed', 'partial', 'inquiry', 'withdrawn', 'lost'],
        ['completed', 'partial', 'dispute', 'withdrawn', 'lost'],
        ['completed', 'refund', 'inquiry'],
        ['completed', 'refund', 'inquiry', 'inquiryClosed'],
        ['completed', 'inquiry', 'refund'],
        ['completed', 'dispute', 'withdrawn', 'refund', 'won'],
        ['completed', 'refund', 'completed2', 'inquiry'],
        ['completed', 'dispute', 'won', 'withdrawn'],
        ['completed', 'partial', 'inquiry', 'withdrawn'],
        ['completed', 'partial', 'dispute', 'won', 'withdrawn'],
        ['completed', 'inquiry', 'withdrawn', 'won', 'withdrawn'],
        ['completed', 'dispute', 'won', 'dispute', 'withdrawn'],
        ['completed', 'dispute', 'won', 'dispute', 'withdrawn', 'lost'],
    ];
    /* The completion at its own position, then at every later one. */
    const orders = (history) => history.map((_, i) => {
        const rest = history.slice(1);
        return [...rest.slice(0, i), 'completed', ...rest.slice(i)];
    });
    /* once; every event run twice in a row with the first run's "done" lost,
       so the work really repeats; the whole sequence sent again afterwards. */
    const REPLAYS = ['once', 'each twice', 'all again'];
    const SECOND = { alone: (o) => o, 'second purchase first': (o) => ['completed2', ...o],
        'second purchase last': (o) => [...o, 'completed2'] };
    const CASES = HISTORIES.flatMap(history => orders(history).flatMap((order, late) =>
        Object.entries(SECOND)
            .filter(([second]) => second === 'alone' || !history.includes('completed2'))
            .flatMap(([second, add]) => REPLAYS.map(replay => ({
                name: `${add(order).join(' > ')} (${replay})`, order: add(order), replay, causal: late === 0 })))))
        /* A repurchase and a second purchase delivered last are one case. */
        .filter((c, i, all) => all.findIndex(d => d.name === c.name) === i);

    test('the oracle suite covers what it says it covers', () => {
        expect(HISTORIES).toHaveLength(40);
        expect(CASES).toHaveLength(1257);
    });

    test.each(CASES.map(c => [c.name, c]))('ENDS WHERE STRIPE DOES: %s', async (_name, { order, replay, causal }) => {
        const w = world(); const run = `evt_o_${++seq}`;
        const send = async (what, i) => {
            const id = `${run}_${i}`;
            expect((await deliver(HAPPENED[what].type, HAPPENED[what].object(), { id })).status, what).toBe(200);
            return id;
        };
        try {
            for (const [i, what] of order.entries()) {
                const id = await send(what, i);
                if (replay === 'each twice') {
                    const after = actual(w.db);
                    w.db.events.get(id).status = 'processing';
                    await send(what, i);
                    expect(actual(w.db), `repeating ${what} changed something`).toEqual(after);
                }
                /* In the order it happened, every step is right, not just the last. */
                if (causal) expect(actual(w.db), `after ${what}`).toEqual(oracle(order.slice(0, i + 1)));
            }
            if (replay === 'all again') for (const [i, what] of order.entries()) await send(what, i);
            expect(actual(w.db)).toEqual(oracle(order));
            expect(w.db.members.length).toBeLessThanOrEqual(1);
        } finally { w.restore(); }
    });

    test('paymentIntentBoughtOurPrice refuses to guess on an answer it cannot read', async () => {
        const real = globalThis.fetch;
        const answer = (data) => { globalThis.fetch = async () => new Response(JSON.stringify(data), { status: 200 }); };
        try {
            answer({ object: 'list', has_more: false, data: [{ id: 'cs_a', payment_intent: 'pi_x' }, { id: 'cs_b', payment_intent: 'pi_x' }] });
            await expect(hook.paymentIntentBoughtOurPrice(ENV_LIVE, 'pi_x')).rejects.toThrow(/2 sessions/);
            answer({ object: 'list' });
            await expect(hook.paymentIntentBoughtOurPrice(ENV_LIVE, 'pi_x')).rejects.toThrow(/incomplete/);
            globalThis.fetch = async () => { throw new Error('network down'); };
            await expect(hook.paymentIntentBoughtOurPrice(ENV_LIVE, 'pi_x')).rejects.toThrow(/network down/);
        } finally { globalThis.fetch = real; }
    });

    /* ── THE COMPLETE COACHING TEAM ─────────────────────────────────────────
       A second Price that grants The Blueprint, $109, on the same account. */
    const ENV_TEAM = { ...ENV_LIVE, STRIPE_TEAM_PRICE_ID: 'price_team', STRIPE_TEAM_PRICE_CENTS: '10900' };
    const team = (type, object, over = {}) => deliver(type, object, { env: ENV_TEAM, ...over });
    const teamCompletion = (over = {}) => paidSession({ id: 'cs_team', payment_intent: 'pi_team',
        amount_subtotal: 10900, amount_total: 10900, customer_details: { email: SHARED }, ...over });
    const teamRefund = (over = {}) => ({ id: 'ch_team', payment_intent: 'pi_team', amount: 10900, amount_refunded: 10900,
        currency: 'usd', billing_details: { email: SHARED }, ...over });
    const teamDispute = (status) => ({ id: 'dp_team', payment_intent: 'pi_team', charge: 'ch_team', amount: 10900,
        currency: 'usd', ...(status ? { status } : {}) });
    const bundleHasAccess = (w) => w.db.members.some(m => m.revoked_at === null);

    test('A BUNDLE PURCHASE GRANTS THE BLUEPRINT AND RECORDS WHICH PRODUCT IT WAS', async () => {
        const w = world();
        try {
            expect((await team('checkout.session.completed', teamCompletion())).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(true);
            expect(w.db.purchases).toHaveLength(1);
            expect(w.db.purchases[0]).toMatchObject({ provider_ref: 'pi_team', email: SHARED, status: 'paid',
                amount_cents: 10900, currency: 'usd', product: 'complete-team' });
        } finally { w.restore(); }
    });

    test('a bundle delivered twice, as a replay or as a second event, is one purchase', async () => {
        const w = world();
        try {
            await team('checkout.session.completed', teamCompletion(), { id: 'evt_team_1' });
            const calls = w.stripe.calls.length;
            expect((await team('checkout.session.completed', teamCompletion(), { id: 'evt_team_1' })).status).toBe(200);
            expect(w.stripe.calls, 'a finished event was worked on again').toHaveLength(calls);
            expect((await team('checkout.session.completed', teamCompletion(), { id: 'evt_team_2' })).status).toBe(200);
            expect(w.db.purchases).toHaveLength(1);
            expect(w.db.members).toHaveLength(1);
            expect(bundleHasAccess(w)).toBe(true);
        } finally { w.restore(); }
    });

    test('A BUNDLE IS GRANTED BEFORE ITS MIGRATION RUNS, WITHOUT ITS LABEL', async () => {
        /* Code reaches production before a migration does. A missing label
           column must not cost a paying customer the purchase. */
        const w = world({ productColumn: false });
        try {
            expect((await team('checkout.session.completed', teamCompletion())).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(true);
            expect(w.db.purchases[0]).toMatchObject({ provider_ref: 'pi_team', status: 'paid' });
            expect(w.db.purchases[0]).not.toHaveProperty('product');
            expect((await team('charge.refunded', teamRefund())).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(false);
        } finally { w.restore(); }
    });

    test('any other refused insert is still a failure, retried, and never written twice', async () => {
        const w = world();
        const modelled = globalThis.fetch;
        let inserts = 0;
        globalThis.fetch = async (url, opts = {}) => {
            if (String(url).endsWith('/rest/v1/purchases') && opts.method === 'POST') {
                inserts++;
                return new Response('{"code":"22P02"}', { status: 400 });
            }
            return modelled(url, opts);
        };
        try {
            expect((await team('checkout.session.completed', teamCompletion())).status).toBe(500);
            expect(inserts).toBe(1);
            expect(w.db.members).toEqual([]);
        } finally { globalThis.fetch = modelled; w.restore(); }
    });

    test('EACH PRICE IS HELD TO ITS OWN AMOUNT: neither grants at the other\'s, or at any other', async () => {
        const at = (cents) => ({ amount_subtotal: cents, amount_total: cents });
        for (const [why, session] of [
            ['the bundle Price at $99', teamCompletion(at(9900))],
            ['the $99 Price at $109', { ...bpCompletion(), ...at(10900) }],
            ['the bundle Price at $1', teamCompletion(at(100))],
            ['the bundle Price at $128', teamCompletion(at(12800))],
            ['another product at $109', teamCompletion({ id: 'cs_ba', payment_intent: 'pi_ba' })],
            ['another product at $99', { ...bpCompletion(), id: 'cs_ba', payment_intent: 'pi_ba' }],
        ]) {
            const w = world();
            try {
                expect((await team('checkout.session.completed', session)).status, why).toBe(200);
                expect(w.db.members, `${why} granted access`).toEqual([]);
                expect(w.db.purchases, `${why} was recorded`).toEqual([]);
            } finally { w.restore(); }
        }
    });

    test('a bundle session in the wrong mode, unpaid, in another currency or without an address grants nothing', async () => {
        for (const over of [{ mode: 'subscription' }, { payment_status: 'unpaid' }, { payment_status: 'no_payment_required' },
            { currency: 'eur' }, { customer_details: null }]) {
            const w = world();
            try {
                await team('checkout.session.completed', teamCompletion(over));
                expect(w.db.members, JSON.stringify(over)).toEqual([]);
            } finally { w.restore(); }
        }
    });

    test('two bundles, or a bundle beside another item, grant nothing and are not ours to refund', async () => {
        for (const data of [
            [{ price: { id: 'price_team' }, quantity: 2 }],
            [{ price: { id: 'price_team' }, quantity: 1 }, { price: { id: 'price_blueprint' }, quantity: 1 }],
        ]) {
            const w = world(); const done = answering(w, { items: (sid) => itemsOf(sid, { data }) });
            try {
                await team('checkout.session.completed', teamCompletion());
                await team('charge.refunded', teamRefund());
                expect(w.db.members).toEqual([]);
                expect(w.db.purchases).toEqual([]);
            } finally { done(); }
        }
    });

    test('with no bundle configured, a bundle Price grants nothing, and one id in both variables follows the $99 rules', async () => {
        let w = world();
        try {
            await deliver('checkout.session.completed', teamCompletion());
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
        w = world();
        const env = { ...ENV_TEAM, STRIPE_TEAM_PRICE_ID: 'price_blueprint' };
        try {
            await deliver('checkout.session.completed', { ...bpCompletion(), amount_subtotal: 10900 }, { env });
            expect(w.db.members, 'one Price was given two amounts').toEqual([]);
            await deliver('checkout.session.completed', bpCompletion(), { env });
            expect(bundleHasAccess(w)).toBe(true);
        } finally { w.restore(); }
    });

    test('A FULL REFUND OF THE BUNDLE ENDS BLUEPRINT ACCESS', async () => {
        const w = world();
        try {
            await team('checkout.session.completed', teamCompletion());
            expect(bundleHasAccess(w)).toBe(true);
            expect((await team('charge.refunded', teamRefund())).status).toBe(200);
            expect(bundleHasAccess(w), 'A REFUNDED BUNDLE KEPT THE BLUEPRINT').toBe(false);
            expect(refsIn(w.db)).toEqual(['pi_team:refunded']);
        } finally { w.restore(); }
    });

    test('a partial refund of the bundle keeps access', async () => {
        const w = world();
        try {
            await team('checkout.session.completed', teamCompletion());
            expect((await team('charge.refunded', teamRefund({ amount_refunded: 2900 }))).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(true);
            expect(refsIn(w.db)).toEqual(['pi_team:paid']);
        } finally { w.restore(); }
    });

    test('A BUNDLE REFUND THAT ARRIVES BEFORE ITS COMPLETION IS OURS: recorded, and the completion grants nothing', async () => {
        /* THE FINDING. Ownership used to mean "bought the $99 Price", so this
           refund was dismissed as another product's and written nowhere, and
           the completion then handed the app to somebody already refunded. */
        const w = world();
        try {
            expect((await team('charge.refunded', teamRefund())).status).toBe(200);
            expect(refsIn(w.db), 'A BUNDLE REFUND WAS DISMISSED AS ANOTHER PRODUCT\'S').toEqual(['pi_team:refunded']);
            expect(w.db.purchases[0].product).toBe('complete-team');
            expect((await team('checkout.session.completed', teamCompletion())).status).toBe(200);
            expect(w.db.members, 'A REFUNDED BUNDLE BUYER WAS GRANTED ACCESS').toEqual([]);
        } finally { w.restore(); }
    });

    test('A BUNDLE DISPUTE THAT ARRIVES BEFORE ITS COMPLETION IS OURS TOO', async () => {
        const w = world();
        try {
            expect((await team('charge.dispute.created', teamDispute())).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_team:disputed']);
            await team('checkout.session.completed', teamCompletion());
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
    });

    test('A BUNDLE DISPUTE REVOKES, AND WINNING IT RESTORES', async () => {
        /* The recorded purchase is seeded, so this is the ownership rule
           alone: the win was dismissed as another product's. */
        const w = world({ purchases: [{ provider_ref: 'pi_team', email: SHARED, amount_cents: 10900, currency: 'usd', status: 'paid' }],
            members: [{ email: SHARED, user_id: 'u1' }] });
        try {
            expect((await team('charge.dispute.created', teamDispute())).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(false);
            expect((await team('charge.dispute.closed', teamDispute('lost'))).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(false);
            expect((await team('charge.dispute.closed', teamDispute('won'))).status).toBe(200);
            expect(refsIn(w.db)).toEqual(['pi_team:paid']);
            expect(bundleHasAccess(w), 'A WON BUNDLE DISPUTE DID NOT RESTORE ACCESS').toBe(true);
        } finally { w.restore(); }
    });

    test('someone who also bought The Blueprint on its own keeps it when the bundle is refunded, and the reverse', async () => {
        for (const [refund, left] of [[teamRefund, 'pi_bp:paid'], [bpRefund, 'pi_team:paid']]) {
            const w = world();
            try {
                await team('checkout.session.completed', bpCompletion());
                await team('checkout.session.completed', teamCompletion());
                expect((await team('charge.refunded', refund())).status).toBe(200);
                expect(bundleHasAccess(w), `lost access with ${left} standing`).toBe(true);
                expect(refsIn(w.db)).toContain(left);
            } finally { w.restore(); }
        }
    });

    test('access follows payment status whatever the product says: legacy null, the bundle, or a value nobody knows', async () => {
        for (const product of [null, undefined, 'complete-team', 'something-new']) {
            const w = world({ members: [{ email: SHARED, user_id: 'u1' }], purchases: [
                { provider_ref: 'pi_other', email: SHARED, amount_cents: 9900, currency: 'usd', status: 'paid', product },
                { provider_ref: 'pi_team', email: SHARED, amount_cents: 10900, currency: 'usd', status: 'paid', product: 'complete-team' }] });
            try {
                await team('charge.refunded', teamRefund());
                expect(bundleHasAccess(w), String(product)).toBe(true);
            } finally { w.restore(); }
        }
        /* And the SQL itself: the label column is additive, and no access rule reads it. */
        const code = (f) => read(`supabase/migrations/${f}`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
        expect(code('20261024090000_purchase_ledger.sql')).not.toMatch(/\bproduct\b/);
        const migration = code('20261231090000_purchase_product.sql');
        expect(migration).toMatch(/alter table public\.purchases\s+add column if not exists product text;/);
        expect(migration.match(/\b(alter|create|drop|update|delete|insert|grant|revoke|check)\b/gi)).toEqual(['alter']);
        expect(migration).not.toMatch(/not null|\bdefault\b/i);
    });

    test('a refunded bundle bought again opens again', async () => {
        const w = world();
        try {
            await team('checkout.session.completed', bpCompletion());
            await team('charge.refunded', bpRefund());
            expect(bundleHasAccess(w)).toBe(false);
            await team('checkout.session.completed', teamCompletion());
            expect(bundleHasAccess(w)).toBe(true);
        } finally { w.restore(); }
    });

    test('WITH THE BUNDLE CONFIGURED, BEDROOM ATHLETE\'S EVENTS STILL TOUCH NOTHING BUT THE EVENT LOG', async () => {
        const w = world({ purchases: [{ provider_ref: 'pi_team', email: SHARED, amount_cents: 10900, currency: 'usd', status: 'refunded' }],
            members: [{ email: SHARED, revoked_at: 'earlier' }] });
        const before = JSON.stringify([w.db.purchases, w.db.members]);
        try {
            const sale = paidSession({ id: 'cs_ba', payment_intent: 'pi_ba', amount_subtotal: 2900, amount_total: 2900,
                customer_details: { email: SHARED } });
            for (const [type, object] of [['checkout.session.completed', sale], ['charge.refunded', baRefund()],
                ['charge.dispute.created', baDispute()], ['charge.dispute.closed', baDispute('won')]]) {
                expect((await team(type, object)).status, type).toBe(200);
                expect(JSON.stringify([w.db.purchases, w.db.members]), type).toBe(before);
            }
            expect(w.rpcCalls).toEqual([]);
            expect(w.db.events.size).toBe(4);
        } finally { w.restore(); }
    });

    test('THE $99 PURCHASE IS WRITTEN EXACTLY AS BEFORE, bundle configured or not', async () => {
        for (const env of [ENV_LIVE, ENV_TEAM]) {
            const w = world();
            try {
                await deliver('checkout.session.completed', bpCompletion(), { env });
                expect(w.db.purchases).toEqual([{ id: 1, provider: 'stripe', provider_ref: 'pi_bp', email: SHARED,
                    amount_cents: 9900, currency: 'usd', status: 'paid' }]);
            } finally { w.restore(); }
        }
    });

    /* ── STRIPE_TEAM_PRICE_ID SET, STRIPE_TEAM_PRICE_CENTS NOT USABLE ──────
       A bundle cannot be checked in that state. Answering 200 would tell
       Stripe a paid customer had been dealt with; 500 keeps the event. */
    const UNPRICED = [undefined, '', 'abc', '0', '-1'].map(v => ({ ...ENV_TEAM, STRIPE_TEAM_PRICE_CENTS: v }));
    const loggedErrors = async (work) => {
        const lines = [], real = console.error;
        console.error = (...a) => { lines.push(a.join(' ')); };
        try { await work(); } finally { console.error = real; }
        return lines.join('\n');
    };

    test('A PAID BUNDLE WHOSE AMOUNT IS NOT CONFIGURED IS RETRIED, NOT DROPPED, and the resend grants', async () => {
        for (const env of UNPRICED) {
            const why = `STRIPE_TEAM_PRICE_CENTS=${env.STRIPE_TEAM_PRICE_CENTS}`;
            const w = world(); const id = `evt_unpriced_${++seq}`;
            try {
                const log = await loggedErrors(async () => {
                    expect((await team('checkout.session.completed', teamCompletion(), { env, id })).status, `${why}: A PAID BUNDLE WAS SWALLOWED`).toBe(500);
                });
                expect(log).toContain('STRIPE_TEAM_PRICE_CENTS is not configured');
                expect(w.db.events.get(id).status, why).not.toBe('done');
                expect([w.db.members, w.db.purchases], why).toEqual([[], []]);
                expect((await team('checkout.session.completed', teamCompletion(), { id })).status, why).toBe(200);
                expect(bundleHasAccess(w), `${why}: the resend did not grant`).toBe(true);
                expect(refsIn(w.db)).toEqual(['pi_team:paid']);
            } finally { w.restore(); }
        }
    });

    test('nor is a bundle paid at the $99 amount in that state', async () => {
        const w = world();
        try {
            expect((await team('checkout.session.completed', teamCompletion({ amount_subtotal: 9900, amount_total: 9900 }),
                { env: UNPRICED[0] })).status).toBe(500);
            expect(w.db.members).toEqual([]);
        } finally { w.restore(); }
    });

    test('AN UNRECORDED BUNDLE REFUND OR DISPUTE IS RETRIED IN THAT STATE TOO, and the resend records it', async () => {
        for (const [type, object, status] of [['charge.refunded', teamRefund(), 'refunded'], ['charge.dispute.created', teamDispute(), 'disputed'],
            [WITHDRAWN, teamDispute('needs_response'), 'disputed'], ['charge.dispute.closed', teamDispute('lost'), 'disputed']]) {
            const w = world(); const id = `evt_unpriced_${++seq}`;
            try {
                const log = await loggedErrors(async () => {
                    expect((await team(type, object, { env: UNPRICED[0], id })).status, type).toBe(500);
                });
                expect(log).toContain('STRIPE_TEAM_PRICE_CENTS is not configured');
                expect(w.db.purchases, type).toEqual([]);
                expect((await team(type, object, { id })).status, type).toBe(200);
                expect(refsIn(w.db)).toEqual([`pi_team:${status}`]);
                await team('checkout.session.completed', teamCompletion());
                expect(w.db.members, type).toEqual([]);
            } finally { w.restore(); }
        }
    });

    test('a won bundle dispute waits in that state, and restores on the resend', async () => {
        const w = world({ purchases: [{ provider_ref: 'pi_team', email: SHARED, amount_cents: 10900, currency: 'usd', status: 'disputed' }],
            members: [{ email: SHARED, revoked_at: 'earlier' }] });
        try {
            expect((await team('charge.dispute.closed', teamDispute('won'), { env: UNPRICED[0], id: 'evt_won' })).status).toBe(500);
            expect(refsIn(w.db)).toEqual(['pi_team:disputed']);
            expect((await team('charge.dispute.closed', teamDispute('won'), { id: 'evt_won' })).status).toBe(200);
            expect(bundleHasAccess(w)).toBe(true);
        } finally { w.restore(); }
    });

    test('a RECORDED bundle still loses access at once when refunded or disputed in that state', async () => {
        for (const [type, object] of [['charge.refunded', teamRefund()], ['charge.dispute.created', teamDispute()]]) {
            const w = world();
            try {
                await team('checkout.session.completed', teamCompletion());
                expect((await team(type, object, { env: UNPRICED[0] })).status, type).toBe(200);
                expect(bundleHasAccess(w), type).toBe(false);
            } finally { w.restore(); }
        }
    });

    test('THE $99 PRODUCT IS UNCHANGED IN THAT STATE: same answers, same rows, same Stripe requests', async () => {
        const story = [['checkout.session.completed', bpCompletion()], ['charge.dispute.created', bpDispute()],
            ['charge.dispute.closed', bpDispute('won')], ['charge.refunded', bpRefund()]];
        const run = async (env, events) => {
            const w = world(); const answers = [];
            try {
                for (const [type, object] of events) answers.push((await deliver(type, object, { env })).status);
                const { purchases, members } = w.db;
                return JSON.parse(JSON.stringify({ answers, members, calls: w.stripe.calls, rpc: w.rpcCalls,
                    purchases: purchases.map(({ resolved_at, updated_at, ...r }) => r) }));
            } finally { w.restore(); }
        };
        for (const events of [story, [story[3], story[0]], [story[1], story[0]]]) {
            const alone = await run(ENV_LIVE, events);
            expect(alone.answers.every(a => a === 200)).toBe(true);
            for (const env of [UNPRICED[0], ENV_TEAM]) expect(await run(env, events)).toEqual(alone);
        }
        /* At a wrong amount it is still refused with a 200, after one look at what was bought. */
        const wrong = await run(UNPRICED[0], [['checkout.session.completed', { ...bpCompletion(), amount_subtotal: 5000 }]]);
        expect(wrong).toMatchObject({ answers: [200], members: [], purchases: [] });
        /* And with both variables valid, or no bundle, a wrong amount still costs no request at all. */
        for (const env of [ENV_LIVE, ENV_TEAM]) {
            expect((await run(env, [['checkout.session.completed', { ...bpCompletion(), amount_subtotal: 5000 }]])).calls).toEqual([]);
        }
    });

    test('in that state Bedroom Athlete is still answered 200 and written nowhere, and an unpaid bundle is not looked up', async () => {
        const w = world();
        try {
            const sale = paidSession({ id: 'cs_ba', payment_intent: 'pi_ba', amount_subtotal: 2900, amount_total: 2900 });
            for (const [type, object] of [['checkout.session.completed', sale], ['charge.refunded', baRefund()], ['charge.dispute.created', baDispute()]]) {
                expect((await team(type, object, { env: UNPRICED[0] })).status, type).toBe(200);
            }
            expect([w.db.members, w.db.purchases]).toEqual([[], []]);
            const before = w.stripe.calls.length;
            expect((await team('checkout.session.completed', teamCompletion({ payment_status: 'unpaid' }), { env: UNPRICED[0] })).status).toBe(200);
            expect(w.stripe.calls).toHaveLength(before);
        } finally { w.restore(); }
    });

    test('in that state, a sale Stripe cannot describe is retried rather than guessed at', async () => {
        const w = world(); w.stripe.down = true;
        try {
            expect((await team('checkout.session.completed', teamCompletion(), { env: UNPRICED[0] })).status).toBe(500);
        } finally { w.restore(); }
    });

    /* ── THE ORACLE, FOR THE BUNDLE AND FOR A BUYER WITH BOTH ──────────────
       Every history the $99 product is held to, with the bundle's own signed
       events and Price, judged by the same oracle. The bundle grants The
       Blueprint, so a refund or a lost dispute on it has to take The
       Blueprint back exactly as the $99 one does; and when one buyer holds
       both, each payment is judged alone and either one still paid is access.

       NOT COVERED, a known limit both products share: a win delivered before
       the dispute it closes. The later "created" event then ends the access
       of a buyer who won. No history here delivers a win first. */
    const team2Completion = () => ({ ...teamCompletion(), id: 'cs_team2', payment_intent: 'pi_team2' });
    const teamPartial = () => teamRefund({ amount_refunded: 2900 });
    const teamInquiry = () => ({ ...teamDispute('warning_needs_response'), balance_transactions: [] });
    const teamChargeback = () => ({ ...teamDispute('needs_response'),
        balance_transactions: [{ type: 'adjustment', amount: -10900 }] });
    const TEAM_OBJECT = {
        completed: teamCompletion, partial: teamPartial, refund: teamRefund, dispute: teamChargeback,
        withdrawn: teamChargeback, inquiry: teamInquiry, inquiryClosed: () => teamDispute('warning_closed'),
        won: () => teamDispute('won'), lost: () => teamDispute('lost'), completed2: team2Completion,
    };
    /* An event here is "$99 refund" or "bundle refund": the types are the $99
       oracle's own, and only the payment they describe differs. */
    const eventFor = (step) => {
        const [who, what] = step.split(' ');
        return { type: HAPPENED[what].type, object: who === 'bundle' ? TEAM_OBJECT[what]() : HAPPENED[what].object() };
    };
    const of = (who, names) => names.map(what => `${who} ${what}`);
    const bothOracle = (order) => {
        const ledger = ['$99', 'bundle'].flatMap((who) => {
            const own = order.filter(step => step.startsWith(`${who} `)).map(step => step.split(' ')[1]);
            const rows = own.length ? oracle(own).ledger : [];
            return who === 'bundle' ? rows.map(row => row.replace(/^pi_bp/, 'pi_team')) : rows;
        });
        return { ledger: ledger.sort(), access: ledger.some(row => row.endsWith(':paid')) };
    };
    const TWICE_AT_ONCE = 'each twice at once';
    /* Stripe resends an event until it is answered 200. */
    const teamUntilDone = async (type, object, id) => {
        for (let i = 0; i < 5; i++) if ((await team(type, object, { id })).status === 200) return;
        throw new Error(`${type} never finished`);
    };

    const plays = async ({ order, replay = 'once', causal = false, productColumn = true }) => {
        const w = world({ productColumn }); const run = `evt_b_${++seq}`;
        const send = async (step, i) => {
            const { type, object } = eventFor(step);
            expect((await team(type, object, { id: `${run}_${i}` })).status, step).toBe(200);
        };
        try {
            for (const [i, step] of order.entries()) {
                if (replay === TWICE_AT_ONCE) {
                    /* One event delivered twice together, and a second copy
                       under another id. A conflict may ask for a retry. */
                    const { type, object } = eventFor(step);
                    await Promise.all([`${run}_${i}`, `${run}_${i}`, `${run}_${i}_copy`].map(id => teamUntilDone(type, object, id)));
                } else await send(step, i);
                if (replay === 'each twice') {
                    const after = actual(w.db);
                    w.db.events.get(`${run}_${i}`).status = 'processing';
                    await send(step, i);
                    expect(actual(w.db), `repeating ${step} changed something`).toEqual(after);
                }
                if (causal) expect(actual(w.db), `after ${step}`).toEqual(bothOracle(order.slice(0, i + 1)));
            }
            if (replay === 'all again') for (const [i, step] of order.entries()) await send(step, i);
            expect(actual(w.db)).toEqual(bothOracle(order));
            expect(w.db.members.length).toBeLessThanOrEqual(1);
            /* Whichever event wrote the row, it says which product it was. */
            for (const row of w.db.purchases) {
                const label = row.provider_ref.startsWith('pi_team') && productColumn ? 'complete-team' : undefined;
                expect(row.product, `${row.provider_ref} label`).toBe(label);
            }
        } finally { w.restore(); }
    };
    const unique = (cases) => cases.filter((c, i, all) => all.findIndex(d => d.name === c.name) === i);
    const named = (order, replay, causal) => ({ name: `${order.join(' > ')} (${replay})`, order, replay, causal });

    /* The $99 suite's own grid, event for event, on the bundle's Price. */
    const BUNDLE_CASES = unique(HISTORIES.flatMap(history => orders(history).flatMap((order, late) =>
        Object.entries(SECOND)
            .filter(([second]) => second === 'alone' || !history.includes('completed2'))
            .flatMap(([, add]) => REPLAYS.map(replay => named(of('bundle', add(order)), replay, late === 0))))));
    const BUNDLE_AT_ONCE = unique(HISTORIES.flatMap(history => orders(history)
        .map((order, late) => named(of('bundle', order), TWICE_AT_ONCE, late === 0))));

    /* One buyer, both products. First: every history on one of them, beside an
       untouched purchase of the other. */
    const BESIDE = unique([['$99', 'bundle'], ['bundle', '$99']].flatMap(([troubled, other]) =>
        HISTORIES.filter(h => !h.includes('completed2')).flatMap(history => orders(history).flatMap((order, late) =>
            [[`${other} completed`, ...of(troubled, order)], [...of(troubled, order), `${other} completed`]]
                .flatMap(all => REPLAYS.map(replay => named(all, replay, late === 0)))))));
    /* Then: something happens to both of them. */
    const TROUBLE = [['partial'], ['refund'], ['inquiry', 'inquiryClosed'], ['inquiry', 'withdrawn'], ['dispute'],
        ['dispute', 'won'], ['dispute', 'won', 'withdrawn'], ['partial', 'dispute', 'lost'], ['dispute', 'refund', 'won']];
    const inTurn = (a, b) => Array.from({ length: Math.max(a.length, b.length) })
        .flatMap((_, i) => [a[i], b[i]].filter(Boolean));
    const BOTH = TROUBLE.flatMap(x => TROUBLE.flatMap((y) => {
        const [a, b] = [of('$99', x), of('bundle', y)];
        return [
            [['$99 completed', ...a, 'bundle completed', ...b], true],
            [['bundle completed', ...b, '$99 completed', ...a], true],
            [inTurn(['$99 completed', ...a], ['bundle completed', ...b]), true],
            [[...inTurn(b, a), 'bundle completed', '$99 completed'], false],
        ].flatMap(([order, causal]) => REPLAYS.map(replay => named(order, replay, causal)));
    }));

    test('the bundle and mixed oracle suites cover what they say they cover', () => {
        expect(BUNDLE_CASES).toHaveLength(CASES.length);
        expect(BUNDLE_AT_ONCE).toHaveLength(145);
        expect(BESIDE).toHaveLength(1650);
        expect(BOTH).toHaveLength(972);
        /* Both answers are reached, so neither can pass by always saying yes or no. */
        for (const cases of [BUNDLE_CASES, BUNDLE_AT_ONCE, BOTH]) {
            expect(new Set(cases.map(c => bothOracle(c.order).access)).size).toBe(2);
        }
        expect(BESIDE.every(c => bothOracle(c.order).access)).toBe(true);
    });
    test.each(BUNDLE_CASES.map(c => [c.name, c]))('BUNDLE, ENDS WHERE STRIPE DOES: %s', (_name, c) => plays(c));
    test.each(BUNDLE_AT_ONCE.map(c => [c.name, c]))('BUNDLE, CONCURRENT DUPLICATES: %s', (_name, c) => plays(c));
    test.each(BESIDE.map(c => [c.name, c]))('BOTH BOUGHT, ONE IN TROUBLE: %s', (_name, c) => plays(c));
    test.each(BOTH.map(c => [c.name, c]))('BOTH BOUGHT, BOTH IN TROUBLE: %s', (_name, c) => plays(c));

    test('and before the product column exists, every bundle history ends in the same place', async () => {
        const orderings = HISTORIES.flatMap(history => orders(history));
        await loggedErrors(async () => {
            for (const order of orderings) await plays({ order: of('bundle', order), productColumn: false });
        });
    });

    test('A BUNDLE: PARTIAL REFUND, THEN A CHARGEBACK, THEN LOST: DISPUTED, NO ACCESS', async () => {
        const w = world();
        try {
            await team('checkout.session.completed', teamCompletion());
            await team('charge.refunded', teamPartial());
            expect(hasAccess(w.db), 'a partial refund ended access').toBe(true);
            await team('charge.dispute.created', teamChargeback());
            expect(hasAccess(w.db)).toBe(false);
            await team(WITHDRAWN, teamChargeback());
            await team('charge.dispute.closed', teamDispute('lost'));
            expect(refsIn(w.db)).toEqual(['pi_team:disputed']);
            expect(hasAccess(w.db)).toBe(false);
        } finally { w.restore(); }
    });

    test.each([['a refund', 'charge.refunded', teamRefund, 'refunded'], ['a chargeback', 'charge.dispute.created', teamChargeback, 'disputed'],
        ['withdrawn funds', WITHDRAWN, teamChargeback, 'disputed'], ['a lost dispute', 'charge.dispute.closed', () => teamDispute('lost'), 'disputed']])(
        '%s THAT IS FIRST TO MENTION A BUNDLE RECORDS IT AS A BUNDLE', async (_n, type, object, status) => {
            for (const productColumn of [true, false]) {
                const w = world({ productColumn });
                try {
                    await loggedErrors(() => team(type, object()));
                    expect(w.db.purchases).toHaveLength(1);
                    expect(w.db.purchases[0]).toMatchObject({ provider_ref: 'pi_team', status, amount_cents: 10900 });
                    expect(w.db.purchases[0].product).toBe(productColumn ? 'complete-team' : undefined);
                } finally { w.restore(); }
            }
        });

    /* A BUNDLE'S GRANT AND THE EVENT THAT ENDS IT, INTERLEAVED. Each is run to
       the end at every single request of the other. */
    const ENDS = [
        ['refund', 'charge.refunded', teamRefund, 'refunded'],
        ['chargeback', 'charge.dispute.created', teamChargeback, 'disputed'],
        ['withdrawal', WITHDRAWN, teamChargeback, 'disputed'],
        ['lost dispute', 'charge.dispute.closed', () => teamDispute('lost'), 'disputed'],
    ];
    const atEveryPoint = async (before, main, other, check) => {
        let points = 0;
        for (let k = 0; ; k++) {
            const w = world();
            for (const [type, object] of before) await team(type, object());
            const l = landing((_at, i) => i === k, () => teamUntilDone(other[0], other[1](), 'evt_other'));
            try {
                await teamUntilDone(main[0], main[1](), 'evt_main');
                if (!l.ran()) break;
                points++;
                check(w, `landing before request ${k}, ${l.seen[k]}`);
            } finally { l.restore(); w.restore(); }
        }
        expect(points).toBeGreaterThan(4);
    };
    const teamSignedIn = () => teamCompletion({ client_reference_id: 'u'.repeat(36) });
    const BUYS = ['checkout.session.completed', teamSignedIn];

    test.each(ENDS)('A BUNDLE GRANT AND A %s, AT EVERY POINT OF EACH OTHER, END WITHOUT ACCESS', async (_n, type, object, status) => {
        const gone = (w, where) => {
            expect(refsIn(w.db), where).toEqual([`pi_team:${status}`]);
            expect(hasAccess(w.db), where).toBe(false);
        };
        await atEveryPoint([], BUYS, [type, object], gone);
        await atEveryPoint([], [type, object], BUYS, gone);
    });

    test('a bundle dispute win with a refund landing at any point ends without access', async () => {
        await atEveryPoint([['charge.dispute.created', teamChargeback], BUYS],
            ['charge.dispute.closed', () => teamDispute('won')], ['charge.refunded', teamRefund], (w, where) => {
                expect(refsIn(w.db), where).toEqual(['pi_team:refunded']);
                expect(hasAccess(w.db), where).toBe(false);
            });
    });

    test.each(ENDS)('one product bought while a %s ends the other keeps access, at every point', async (_n, type, object, status) => {
        await atEveryPoint([BUYS], ['checkout.session.completed', signedIn], [type, object], (w, where) => {
            expect(refsIn(w.db), where).toEqual(['pi_bp:paid', `pi_team:${status}`]);
            expect(hasAccess(w.db), where).toBe(true);
        });
    });
});
