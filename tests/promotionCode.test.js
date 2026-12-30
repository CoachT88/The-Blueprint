import { describe, test, expect, afterEach } from 'vitest';
import { onRequestPost as createSession } from '../functions/api/create-checkout-session.js';

/**
 * PROMOTION CODES ON THE $99 CHECKOUT (FINISH2026).
 *
 * Stripe's own code box accepts every active code on the account, and this
 * account also sells Bedroom Athlete, whose FOUNDING code would then take
 * money off The Blueprint. So the box is never enabled. The Worker applies a
 * code itself, and only one named in STRIPE_PROMO_CODES.
 *
 * Every test here drives the real handler against a stubbed Stripe, so what
 * is asserted is the request Stripe would actually receive.
 */

const ENV = {
    STRIPE_WEBHOOK_SECRET: 'whsec_value',
    SUPABASE_URL: 'https://stub.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    STRIPE_LIVEMODE: 'false',
    STRIPE_SECRET_KEY: 'sk_test_value',
    STRIPE_PRICE_ID: 'price_test_value',
    STRIPE_PRICE_CENTS: '9900',
    STRIPE_CURRENCY: 'usd',
    STRIPE_PROMO_CODES: 'FINISH2026',
};

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ok = (json, status = 200) => new Response(JSON.stringify(json), {
    status, headers: { 'content-type': 'application/json' },
});

/**
 * @param promos   what Stripe answers to the promotion-code lookup
 * @param promoStatus  HTTP status of that lookup
 * @param sessionStatus  HTTP status of session creation
 */
function stripe({ promos = [{ id: 'promo_finish', active: true, code: 'FINISH2026' }],
    promoStatus = 200, sessionStatus = 200 } = {}) {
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
        if (u.includes('/v1/promotion_codes')) {
            return promoStatus === 200 ? ok({ object: 'list', data: promos })
                : ok({ error: { message: 'no' } }, promoStatus);
        }
        if (u.includes('/v1/checkout/sessions')) {
            return sessionStatus === 200 ? ok({ client_secret: 'cs_secret_value' })
                : ok({ error: { code: 'coupon_not_applicable', param: 'discounts' } }, sessionStatus);
        }
        throw new Error('unexpected request: ' + u);
    };
    return {
        calls,
        sessions: () => calls.filter(c => c.url.includes('/v1/checkout/sessions')),
        lookups: () => calls.filter(c => c.url.includes('/v1/promotion_codes')),
        form: () => new URLSearchParams(calls.find(c => c.url.includes('/v1/checkout/sessions')).body),
    };
}

const call = (body, env = ENV, headers = {}) => createSession({
    request: new Request('https://theblueprint.site/api/create-checkout-session', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    env,
});

describe('without a code, nothing changes', () => {
    test('NO BODY, NO CODE: A FULL-PRICE SESSION, EXACTLY AS BEFORE', async () => {
        const s = stripe();
        const res = await call(undefined);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ clientSecret: 'cs_secret_value', codeApplied: false });
        expect(s.lookups()).toHaveLength(0);
        expect(s.form().has('discounts[0][promotion_code]')).toBe(false);
        expect(s.form().has('allow_promotion_codes')).toBe(false);
    });

    test('A BODY WITHOUT A CODE, OR JUNK, IS NOT AN ERROR', async () => {
        for (const body of ['', '   ', 'not json', '[]', '{"code":123}', '{"code":""}', '{}',
            JSON.stringify({ code: 'FINISH2026', pad: 'x'.repeat(600) })]) {
            const s = stripe();
            const res = await call(body);
            expect(res.status, `body ${body.slice(0, 20)}`).toBe(200);
            expect(s.lookups(), `body ${body.slice(0, 20)} looked a code up`).toHaveLength(0);
            expect(s.form().has('discounts[0][promotion_code]')).toBe(false);
        }
    });

    test('STRIPE\'S OWN CODE BOX IS NEVER ENABLED', async () => {
        for (const body of [undefined, { code: 'FINISH2026' }]) {
            const s = stripe();
            await call(body);
            expect(s.form().has('allow_promotion_codes')).toBe(false);
        }
    });
});

describe('FINISH2026, applied by the Worker', () => {
    test('AN OFFERED CODE BECOMES A DISCOUNT ON THE SESSION', async () => {
        const s = stripe();
        const res = await call({ code: 'FINISH2026' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ clientSecret: 'cs_secret_value', codeApplied: true });
        expect(s.lookups()).toHaveLength(1);
        expect(s.lookups()[0].url).toContain('code=FINISH2026');
        expect(s.lookups()[0].url).toContain('active=true');
        expect(s.form().get('discounts[0][promotion_code]')).toBe('promo_finish');
        /* Stripe refuses the two together, and the second is the hole. */
        expect(s.form().has('allow_promotion_codes')).toBe(false);
        /* Still exactly one line item at the configured Price. */
        expect(s.form().get('line_items[0][price]')).toBe('price_test_value');
        expect(s.form().get('line_items[0][quantity]')).toBe('1');
        expect(s.form().get('line_items[1][price]')).toBeNull();
    });

    test('case and spacing do not matter', async () => {
        const s = stripe();
        expect((await call({ code: '  finish2026 ' })).status).toBe(200);
        expect(s.lookups()[0].url).toContain('code=FINISH2026');
    });

    test('THE ALLOW-LIST CAN HOLD SEVERAL CODES AND SPACES', async () => {
        const s = stripe();
        const env = { ...ENV, STRIPE_PROMO_CODES: ' LAUNCH10 , finish2026 ' };
        expect((await call({ code: 'FINISH2026' }, env)).status).toBe(200);
        expect(s.form().get('discounts[0][promotion_code]')).toBe('promo_finish');
    });

    test('A CODE DOES NOT CHANGE THE PRODUCT OR ADD HEALTH DATA', async () => {
        const s = stripe();
        await call({ code: 'FINISH2026' });
        const meta = [...s.form().keys()].filter(k => k.startsWith('metadata['));
        expect(meta).toEqual(['metadata[product]']);
        expect(s.form().get('metadata[product]')).toBe('blueprint');
    });
});

describe('a code the Worker does not offer is refused, whatever Stripe knows', () => {
    test('BEDROOM ATHLETE\'S FOUNDING CODE CANNOT TAKE MONEY OFF THE $99', async () => {
        /* The case this design exists for. Stripe would happily answer: the
           code is real and active on the same account. */
        const s = stripe({ promos: [{ id: 'promo_founding', active: true, code: 'FOUNDING' }] });
        const res = await call({ code: 'FOUNDING' });
        expect(res.status).toBe(422);
        expect((await res.json()).code).toBe('code_invalid');
        expect(s.lookups(), 'an unlisted code reached Stripe').toHaveLength(0);
        expect(s.sessions(), 'a session was created for an unlisted code').toHaveLength(0);
    });

    test('WITH NO ALLOW-LIST AT ALL, EVERY CODE IS REFUSED', async () => {
        for (const env of [{ ...ENV, STRIPE_PROMO_CODES: undefined },
            { ...ENV, STRIPE_PROMO_CODES: '' }, { ...ENV, STRIPE_PROMO_CODES: ' , ' }]) {
            const s = stripe();
            const res = await call({ code: 'FINISH2026' }, env);
            expect(res.status).toBe(422);
            expect(s.sessions()).toHaveLength(0);
        }
    });

    test('a malformed code is refused, not silently charged at full price', async () => {
        for (const code of ['!!', 'a b', 'X'.repeat(40), 'FINISH2026;', '../x']) {
            const s = stripe();
            const res = await call({ code });
            expect(res.status, code).toBe(422);
            expect(s.sessions(), code).toHaveLength(0);
        }
    });

    test('the refusal does not reveal which codes exist', async () => {
        stripe({ promos: [] });
        const unlisted = await call({ code: 'FOUNDING' });
        const unknown = await call({ code: 'FINISH2026' });
        expect(unlisted.status).toBe(unknown.status);
        expect(await unlisted.text()).toBe(await unknown.text());
    });
});

describe('a listed code that Stripe says is not usable', () => {
    const cases = {
        'unknown to Stripe': { promos: [] },
        'inactive': { promos: [{ id: 'promo_finish', active: false }] },
        'expired': { promos: [{ id: 'promo_finish', active: true,
            expires_at: Math.floor(Date.now() / 1000) - 60 }] },
        'used up': { promos: [{ id: 'promo_finish', active: true,
            max_redemptions: 100, times_redeemed: 100 }] },
    };
    for (const [name, answer] of Object.entries(cases)) {
        test(`${name.toUpperCase()}: REFUSED BEFORE A SESSION EXISTS`, async () => {
            const s = stripe(answer);
            const res = await call({ code: 'FINISH2026' });
            expect(res.status).toBe(422);
            expect((await res.json()).code).toBe('code_invalid');
            expect(s.sessions(), 'a session was created for an unusable code').toHaveLength(0);
        });
    }

    test('a code with room left, or an expiry in the future, is fine', async () => {
        const s = stripe({ promos: [{ id: 'promo_finish', active: true,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            max_redemptions: 100, times_redeemed: 99 }] });
        expect((await call({ code: 'FINISH2026' })).status).toBe(200);
        expect(s.form().get('discounts[0][promotion_code]')).toBe('promo_finish');
    });

    test('A KEY THAT CANNOT READ CODES IS "UNAVAILABLE", NOT "YOUR CODE IS WRONG"', async () => {
        const s = stripe({ promoStatus: 403 });
        const res = await call({ code: 'FINISH2026' });
        expect(res.status).toBe(503);
        expect((await res.json()).code).toBe('code_unavailable');
        expect(s.sessions()).toHaveLength(0);
    });

    test('Stripe refusing the session over the discount is reported as the code', async () => {
        const s = stripe({ sessionStatus: 400 });
        const res = await call({ code: 'FINISH2026' });
        expect(res.status).toBe(422);
        expect((await res.json()).code).toBe('code_invalid');
        expect(s.sessions()).toHaveLength(1);
    });

    test('a 400 with NO code is still a checkout failure, as before', async () => {
        stripe({ sessionStatus: 400 });
        const res = await call(undefined);
        expect(res.status).toBe(502);
        expect((await res.json()).code).toBeUndefined();
    });
});

describe('the body is never an identity', () => {
    test('A CODE REQUEST CANNOT NAME THE ACCOUNT THE PURCHASE ATTACHES TO', async () => {
        const s = stripe();
        const res = await call({ code: 'FINISH2026', client_reference_id: 'victim-uid',
            customer_email: 'victim@example.com', uid: 'victim-uid' });
        expect(res.status).toBe(200);
        expect(s.form().has('client_reference_id')).toBe(false);
        expect(s.form().has('customer_email')).toBe(false);
    });
});
