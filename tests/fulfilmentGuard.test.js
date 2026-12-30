import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { onRequestPost as createSession, __test }
    from '../functions/api/create-checkout-session.js';

/**
 * NO CHECKOUT WITHOUT FULFILMENT.
 *
 * Checkout used to need only the Stripe key and Price. The webhook, which is
 * the only thing that grants access, needs four more variables and an enabled
 * endpoint at Stripe. A Worker missing any of them still sold the product and
 * delivered nothing. These tests drive the real handler against a stubbed
 * Stripe and assert that no Checkout Session is ever created unless the whole
 * fulfilment chain is in place.
 */

const FULL = {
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

const ENDPOINT = {
    id: 'we_1', object: 'webhook_endpoint', status: 'enabled',
    url: 'https://theblueprint.site/api/stripe-webhook',
    enabled_events: ['checkout.session.completed', 'charge.refunded'],
};

function stripe({ endpoints = [ENDPOINT], listStatus = 200, listThrows = false } = {}) {
    const calls = [];
    globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, method: opts.method || 'GET' });
        if (u.includes('/v1/webhook_endpoints')) {
            if (listThrows) throw new Error('network down');
            return listStatus === 200 ? ok({ object: 'list', data: endpoints })
                : ok({ error: { message: 'no' } }, listStatus);
        }
        if (u.includes('/v1/prices/')) {
            return ok({ active: true, type: 'one_time', unit_amount: 9900, currency: 'usd' });
        }
        if (u.includes('/v1/checkout/sessions')) return ok({ client_secret: 'cs_secret_value' });
        throw new Error('unexpected request: ' + u);
    };
    return { calls, sessions: () => calls.filter(c => c.url.includes('/v1/checkout/sessions')) };
}

const call = (env = FULL, url = 'https://theblueprint.site/api/create-checkout-session') =>
    createSession({ request: new Request(url, { method: 'POST' }), env });

describe('the whole chain in place', () => {
    test('A COMPLETE CONFIGURATION OPENS CHECKOUT', async () => {
        const s = stripe();
        const res = await call();
        expect(res.status).toBe(200);
        expect((await res.json()).clientSecret).toBe('cs_secret_value');
        expect(s.sessions()).toHaveLength(1);
    });

    test('a test-mode key with the flag false is consistent', async () => {
        const s = stripe();
        const res = await call({ ...FULL, STRIPE_SECRET_KEY: 'sk_test_value', STRIPE_LIVEMODE: 'false' });
        expect(res.status).toBe(200);
        expect(s.sessions()).toHaveLength(1);
    });

    test('a restricted live key and FALSE/TRUE in any case are read correctly', async () => {
        stripe();
        expect((await call({ ...FULL, STRIPE_SECRET_KEY: 'rk_live_value', STRIPE_LIVEMODE: ' TRUE ' })).status).toBe(200);
    });
});

describe('THE LAST SWITCH: checkout opens to the public only when the owner says so', () => {
    test('with every other condition true, an UNSET switch keeps checkout closed', async () => {
        const s = stripe();
        const res = await call({ ...FULL, STRIPE_CHECKOUT_OPEN: undefined });
        expect(res.status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('anything but exactly "true" keeps it closed', async () => {
        const s = stripe();
        for (const v of ['', 'false', 'yes', '1', 'open', 'truee']) {
            expect((await call({ ...FULL, STRIPE_CHECKOUT_OPEN: v })).status, JSON.stringify(v)).toBe(503);
        }
        expect(s.sessions()).toHaveLength(0);
    });

    test('"true" in any case, with spaces, opens it', async () => {
        stripe();
        expect((await call({ ...FULL, STRIPE_CHECKOUT_OPEN: ' TRUE ' })).status).toBe(200);
    });

    test('the log says it is deliberately closed, and names no value', async () => {
        stripe();
        const errors = [];
        const real = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        try { await call({ ...FULL, STRIPE_CHECKOUT_OPEN: undefined }); } finally { console.error = real; }
        expect(errors.join('\n')).toContain('STRIPE_CHECKOUT_OPEN');
        expect(errors.join('\n')).toContain('deliberately closed');
    });

    test('the switch does not make a broken configuration open', async () => {
        const s = stripe();
        expect((await call({ ...FULL, SUPABASE_URL: undefined, STRIPE_CHECKOUT_OPEN: 'true' })).status).toBe(503);
        expect((await call({ ...FULL, STRIPE_LIVEMODE: 'false', STRIPE_CHECKOUT_OPEN: 'true' })).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });
});

describe('MISSING WEBHOOK-SIDE VARIABLES CLOSE CHECKOUT', () => {
    for (const name of ['STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_LIVEMODE']) {
        test(`without ${name}: 503, and no Stripe call that spends anything`, async () => {
            const s = stripe();
            const res = await call({ ...FULL, [name]: undefined });
            expect(res.status).toBe(503);
            expect((await res.json()).error).toMatch(/unavailable/i);
            expect(s.sessions()).toHaveLength(0);
        });
    }

    test('a blank variable is missing, not present', async () => {
        const s = stripe();
        expect((await call({ ...FULL, STRIPE_WEBHOOK_SECRET: '' })).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('the log names the variable and never a value', async () => {
        stripe();
        const errors = [];
        const real = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        try { await call({ ...FULL, SUPABASE_SERVICE_ROLE_KEY: undefined }); }
        finally { console.error = real; }
        const text = errors.join('\n');
        expect(text).toContain('SUPABASE_SERVICE_ROLE_KEY');
        for (const v of ['sk_live_value', 'whsec_value', 'service-role-stub']) expect(text).not.toContain(v);
    });
});

describe('THE MODE FLAG MUST AGREE WITH THE KEY', () => {
    test('a live key with the flag false is refused', async () => {
        const s = stripe();
        expect((await call({ ...FULL, STRIPE_LIVEMODE: 'false' })).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('a test key with the flag true is refused', async () => {
        const s = stripe();
        expect((await call({ ...FULL, STRIPE_SECRET_KEY: 'sk_test_value' })).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('a flag that is neither true nor false is refused, not read as test mode', async () => {
        const s = stripe();
        for (const flag of ['yes', '1', 'live', 'TRUE!']) {
            expect((await call({ ...FULL, STRIPE_LIVEMODE: flag })).status, flag).toBe(503);
        }
        expect(s.sessions()).toHaveLength(0);
    });

    test('a key that is not a Stripe key is refused', async () => {
        const s = stripe();
        expect((await call({ ...FULL, STRIPE_SECRET_KEY: 'whatever' })).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });
});

describe('STRIPE MUST HOLD AN ENABLED ENDPOINT FOR THIS HOST', () => {
    test('a DISABLED endpoint closes checkout', async () => {
        const s = stripe({ endpoints: [{ ...ENDPOINT, status: 'disabled' }] });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('no endpoint at all closes checkout', async () => {
        const s = stripe({ endpoints: [] });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('an enabled endpoint for ANOTHER host does not count', async () => {
        const s = stripe({ endpoints: [{ ...ENDPOINT, url: 'https://bedroomathlete.theblueprint.site/api/stripe-webhook' }] });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('an enabled endpoint on another PATH does not count', async () => {
        const s = stripe({ endpoints: [{ ...ENDPOINT, url: 'https://theblueprint.site/api/other' }] });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('an endpoint that does not receive checkout.session.completed does not count', async () => {
        const s = stripe({ endpoints: [{ ...ENDPOINT, enabled_events: ['charge.refunded'] }] });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('a wildcard subscription counts', async () => {
        stripe({ endpoints: [{ ...ENDPOINT, enabled_events: ['*'] }] });
        expect((await call()).status).toBe(200);
    });

    test('www and the bare domain are the same site', async () => {
        stripe({ endpoints: [{ ...ENDPOINT, url: 'https://www.theblueprint.site/api/stripe-webhook' }] });
        expect((await call()).status).toBe(200);
    });

    test('the right endpoint among several is found', async () => {
        stripe({ endpoints: [{ ...ENDPOINT, status: 'disabled' },
            { ...ENDPOINT, id: 'we_2', url: 'https://bedroomathlete.theblueprint.site/api/stripe-webhook' },
            { ...ENDPOINT, id: 'we_3' }] });
        expect((await call()).status).toBe(200);
    });

    test('a key that cannot list endpoints fails CLOSED, with the permission named', async () => {
        const s = stripe({ listStatus: 403 });
        const errors = [];
        const real = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        let res;
        try { res = await call(); } finally { console.error = real; }
        expect(res.status).toBe(503);
        expect(errors.join('\n')).toContain('Webhook Endpoints: Read');
        expect(s.sessions()).toHaveLength(0);
    });

    test('Stripe being unreachable fails closed', async () => {
        const s = stripe({ listThrows: true });
        expect((await call()).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test('a good answer is remembered briefly; a bad one is not', async () => {
        const s = stripe();
        expect((await call()).status).toBe(200);
        expect((await call()).status).toBe(200);
        expect(s.calls.filter(c => c.url.includes('/v1/webhook_endpoints'))).toHaveLength(1);

        __test.forgetEndpointCheck?.();
        const bad = stripe({ endpoints: [{ ...ENDPOINT, status: 'disabled' }] });
        expect((await call()).status).toBe(503);
        expect((await call()).status).toBe(503);
        expect(bad.calls.filter(c => c.url.includes('/v1/webhook_endpoints'))).toHaveLength(2);
    });

    test('re-enabling takes effect on the next request', async () => {
        stripe({ endpoints: [{ ...ENDPOINT, status: 'disabled' }] });
        expect((await call()).status).toBe(503);
        stripe();
        expect((await call()).status).toBe(200);
    });
});
