import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { onRequestPost as createSession, __test } from '../functions/api/create-checkout-session.js';

/**
 * THE BLUEPRINT'S CHECKOUT TAKES IMMEDIATE CARD PAYMENTS ONLY.
 *
 * The webhook grants access only when the session is already paid at
 * checkout.session.completed, and it does not handle
 * checkout.session.async_payment_succeeded. A delayed method (a bank debit,
 * Pay by Bank) completes as unpaid, so the buyer would be charged days later
 * and granted nothing. The account's default payment methods include such
 * methods and the account also sells Bedroom Athlete, so the fix is made per
 * session, on the sessions this endpoint creates, and nothing account-wide is
 * changed.
 */

const ENV = {
    STRIPE_SECRET_KEY: 'sk_live_value',
    STRIPE_PRICE_ID: 'price_test_value',
    STRIPE_PRICE_CENTS: '9900',
    STRIPE_CURRENCY: 'usd',
    STRIPE_WEBHOOK_SECRET: 'whsec_value',
    SUPABASE_URL: 'https://stub.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    STRIPE_LIVEMODE: 'true',
    STRIPE_CHECKOUT_OPEN: 'true',
};

const realFetch = globalThis.fetch;
beforeEach(() => { __test.forgetEndpointCheck?.(); });
afterEach(() => { globalThis.fetch = realFetch; });

const ok = (json, status = 200) => new Response(JSON.stringify(json), {
    status, headers: { 'content-type': 'application/json' },
});

/**
 * @param acceptNew  does this API version know allowed_payment_method_types?
 * @param acceptOld  does it still know payment_method_types? (current versions
 *                   reject it outright)
 * @param reportsTypes  what Stripe says the created session will offer
 */
function stripe({ acceptNew = true, acceptOld = false, reportsTypes = undefined } = {}) {
    const calls = [];
    globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, method: opts.method || 'GET', body: opts.body });
        if (u.includes('/v1/webhook_endpoints')) {
            return ok({ object: 'list', data: [{ status: 'enabled',
                url: 'https://theblueprint.site/api/stripe-webhook',
                enabled_events: ['checkout.session.completed'] }] });
        }
        if (u.includes('/v1/prices/')) {
            return ok({ active: true, type: 'one_time', unit_amount: 9900, currency: 'usd' });
        }
        if (u.includes('/v1/checkout/sessions')) {
            const f = new URLSearchParams(opts.body);
            const hasNew = f.has('allowed_payment_method_types[0]');
            const hasOld = f.has('payment_method_types[0]');
            if (hasNew && !acceptNew) return ok({ error: { type: 'invalid_request_error', param: 'allowed_payment_method_types[0]',
                message: 'Received unknown parameter: allowed_payment_method_types' } }, 400);
            if (hasOld && !acceptOld) return ok({ error: { type: 'invalid_request_error', param: 'payment_method_types',
                message: 'The `payment_method_types` parameter is no longer supported' } }, 400);
            const types = reportsTypes ?? (hasNew || hasOld ? ['card'] : ['card', 'klarna', 'link', 'affirm', 'cashapp']);
            return ok({ client_secret: 'cs_secret_value', payment_method_types: types });
        }
        throw new Error('unexpected request: ' + u);
    };
    const sessionPosts = () => calls.filter(c => c.url.includes('/v1/checkout/sessions'));
    return { calls, sessionPosts, form: (n = 0) => new URLSearchParams(sessionPosts()[n].body) };
}

const open = () => createSession({
    request: new Request('https://theblueprint.site/api/create-checkout-session', { method: 'POST' }),
    env: ENV,
});

describe('card payments only, on this checkout only', () => {
    test('THE SESSION IS RESTRICTED TO CARD, WITH THE PARAMETER CURRENT API VERSIONS ACCEPT', async () => {
        const s = stripe();
        expect((await open()).status).toBe(200);
        expect(s.sessionPosts()).toHaveLength(1);
        const f = s.form();
        const restricted = [...f.entries()].filter(([k]) => /payment_method_types/.test(k));
        expect(restricted).toEqual([['allowed_payment_method_types[0]', 'card']]);
        /* The old name is rejected outright by current versions ("no longer
           supported"), which would have made EVERY checkout fail. */
        expect(f.has('payment_method_types[0]')).toBe(false);
    });

    test('LINK IS SWITCHED OFF FOR THE SESSION, because its bank and Klarna options ride along with card', async () => {
        /* Observed in Stripe's real embedded checkout: a session limited to
           card still showed "Pay with Link", a Link-funded Bank option and
           Klarna. A bank-funded payment is not instant. */
        const s = stripe();
        await open();
        expect(s.form().get('wallet_options[link][display]')).toBe('never');
    });

    test('an API version that only knows the old name still gets a card-only session', async () => {
        const s = stripe({ acceptNew: false, acceptOld: true });
        const res = await open();
        expect(res.status).toBe(200);
        expect(s.sessionPosts()).toHaveLength(2);
        expect(s.form(1).get('payment_method_types[0]')).toBe('card');
        expect(s.form(1).has('allowed_payment_method_types[0]')).toBe(false);
        expect(s.form(1).get('wallet_options[link][display]')).toBe('never');
    });

    test('if Stripe accepts neither name, checkout CLOSES; it never opens unrestricted', async () => {
        const s = stripe({ acceptNew: false, acceptOld: false });
        expect((await open()).status).toBe(502);
        for (let i = 0; i < s.sessionPosts().length; i++) {
            const f = s.form(i);
            expect(f.has('allowed_payment_method_types[0]') || f.has('payment_method_types[0]'),
                'a session was attempted without a card restriction').toBe(true);
        }
    });

    test('a session Stripe says would offer anything but card is never handed to the browser', async () => {
        stripe({ reportsTypes: ['card', 'us_bank_account'] });
        const res = await open();
        expect(res.status).toBe(502);
        expect(JSON.stringify(await res.json())).not.toContain('cs_secret_value');
    });

    test('a session reported as card only is accepted', async () => {
        stripe({ reportsTypes: ['card'] });
        expect((await open()).status).toBe(200);
    });

    test('NOTHING ACCOUNT-WIDE IS TOUCHED: the only writes are Checkout Sessions', async () => {
        const s = stripe();
        await open();
        const writes = s.calls.filter(c => c.method !== 'GET');
        expect(writes.every(c => c.url === 'https://api.stripe.com/v1/checkout/sessions')).toBe(true);
    });

    test('the rest of the session is as before: one Price, one-time, product tag only', async () => {
        const s = stripe();
        await open();
        const f = s.form();
        expect(f.get('mode')).toBe('payment');
        expect(f.get('line_items[0][price]')).toBe('price_test_value');
        expect(f.get('line_items[0][quantity]')).toBe('1');
        expect([...f.keys()].filter(k => k.startsWith('metadata'))).toEqual(['metadata[product]']);
    });

    test('a failed creation logs Stripe\'s error code and parameter, never a key', async () => {
        stripe({ acceptNew: false, acceptOld: false });
        const errors = [];
        const real = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        try { await open(); } finally { console.error = real; }
        const text = errors.join('\n');
        expect(text).toContain('param=payment_method_types');
        expect(text).not.toContain('sk_live_value');
    });
});
