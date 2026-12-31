import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { onRequestPost as openTeam, __test as teamTest } from '../functions/api/create-team-checkout-session.js';
import { onRequestPost as openBlueprint, __test } from '../functions/api/create-checkout-session.js';

/**
 * THE COMPLETE COACHING TEAM'S CHECKOUT.
 *
 * It takes $109 for two products, and the Bedroom Athlete half is delivered
 * by another Worker. So it stays closed unless its own switch AND the site's
 * emergency switch are on and everything that fulfils a purchase is in place.
 * Every case drives the real handler against a stubbed Stripe and asserts that
 * no Checkout Session was created.
 */

const PARTNER_URL = 'https://partner.example/hooks/stripe';
const OPEN = {
    COMPLETE_TEAM_PARTNER_WEBHOOK_URL: PARTNER_URL,
    COMPLETE_TEAM_ENABLED: 'true',
    STRIPE_CHECKOUT_OPEN: 'true',
    STRIPE_SECRET_KEY: 'sk_live_value',
    STRIPE_PRICE_ID: 'price_blueprint',
    STRIPE_PRICE_CENTS: '9900',
    STRIPE_TEAM_PRICE_ID: 'price_team',
    STRIPE_TEAM_PRICE_CENTS: '10900',
    STRIPE_CURRENCY: 'usd',
    STRIPE_WEBHOOK_SECRET: 'whsec_value',
    SUPABASE_URL: 'https://stub.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-stub',
    SUPABASE_ANON_KEY: 'anon-stub',
    STRIPE_LIVEMODE: 'true',
};
const ENDPOINT = { status: 'enabled', url: 'https://theblueprint.site/api/stripe-webhook',
    enabled_events: ['checkout.session.completed'] };
const PARTNER = { status: 'enabled', url: PARTNER_URL,
    enabled_events: ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created',
        'charge.dispute.funds_withdrawn', 'charge.dispute.closed'] };
const PRICES = {
    price_blueprint: { active: true, type: 'one_time', unit_amount: 9900, currency: 'usd' },
    price_team: { active: true, type: 'one_time', unit_amount: 10900, currency: 'usd' },
};

const realFetch = globalThis.fetch;
let errors;
beforeEach(() => {
    __test.forgetEndpointCheck();
    teamTest?.forgetPartnerCheck();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

function stripe({ endpoints = [ENDPOINT, PARTNER], price = {}, types = ['card'], listStatus = 200, priceDown = false } = {}) {
    const calls = [];
    globalThis.fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        calls.push({ path: u.pathname, method: opts.method || 'GET', body: opts.body });
        const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
        if (u.pathname === '/v1/webhook_endpoints') return json({ object: 'list', data: endpoints }, listStatus);
        if (u.pathname.startsWith('/v1/prices/')) {
            if (priceDown) throw new TypeError('network connection lost');
            const id = u.pathname.slice('/v1/prices/'.length);
            return PRICES[id] ? json({ ...PRICES[id], ...(id === 'price_team' ? price : {}) }) : json({}, 404);
        }
        if (u.pathname === '/v1/checkout/sessions') return json({ client_secret: 'cs_secret_value', payment_method_types: types });
        if (u.pathname === '/auth/v1/user') return json({ id: 'u'.repeat(36), email: 'member@example.com', email_confirmed_at: 'x' });
        throw new Error('unexpected request: ' + u);
    };
    return { calls, sessions: () => calls.filter(c => c.path === '/v1/checkout/sessions') };
}
const call = (env = OPEN, init = {}, handler = openTeam) => handler({
    request: new Request('https://theblueprint.site/api/create-team-checkout-session', { method: 'POST', ...init }), env });

const refused = async (env, setup) => {
    const s = stripe(setup);
    const res = await call(env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Checkout is unavailable right now.' });
    expect(s.sessions(), 'a session was created').toHaveLength(0);
    return s;
};

describe('it is closed unless everything is on', () => {
    test('with everything in place it opens', async () => {
        const s = stripe();
        const res = await call();
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ clientSecret: 'cs_secret_value' });
        expect(s.sessions()).toHaveLength(1);
    });

    test.each([undefined, '', 'false', 'TRUE', ' true ', '1', 'yes', true])('COMPLETE_TEAM_ENABLED=%j IS CLOSED, before Stripe is asked anything', async (value) => {
        const s = await refused({ ...OPEN, COMPLETE_TEAM_ENABLED: value });
        expect(s.calls).toHaveLength(0);
        expect(errors.join()).toContain('COMPLETE_TEAM_ENABLED');
    });

    test.each([undefined, '', 'false', '1'])('STRIPE_CHECKOUT_OPEN=%j closes it too, whatever its own flag says', async (value) => {
        await refused({ ...OPEN, STRIPE_CHECKOUT_OPEN: value });
        expect(errors.join()).toContain('STRIPE_CHECKOUT_OPEN');
    });

    test('ONE SWITCH CLOSES BOTH CHECKOUTS', async () => {
        const env = { ...OPEN, STRIPE_CHECKOUT_OPEN: 'false' };
        const s = stripe();
        expect((await call(env)).status).toBe(503);
        expect((await call(env, {}, openBlueprint)).status).toBe(503);
        expect(s.sessions()).toHaveLength(0);
    });

    test.each(['STRIPE_SECRET_KEY', 'STRIPE_PRICE_ID', 'STRIPE_TEAM_PRICE_ID', 'STRIPE_TEAM_PRICE_CENTS',
        'STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_LIVEMODE'])('without %s it is closed, and the log names it', async (name) => {
        await refused({ ...OPEN, [name]: undefined });
        expect(errors.join()).toContain(name);
    });

    test('a key of the wrong mode closes it', async () => {
        await refused({ ...OPEN, STRIPE_LIVEMODE: 'false' });
        await refused({ ...OPEN, STRIPE_SECRET_KEY: 'sk_test_value' });
    });

    test('A DISABLED, MISSING, OTHER-HOST OR UNREADABLE WEBHOOK ENDPOINT CLOSES IT', async () => {
        for (const setup of [{ endpoints: [{ ...ENDPOINT, status: 'disabled' }, PARTNER] }, { endpoints: [PARTNER] }, { listStatus: 403 },
            { endpoints: [{ ...ENDPOINT, url: 'https://bedroomathlete.theblueprint.site/api/stripe-webhook' }, PARTNER] }]) {
            await refused(OPEN, setup);
        }
    });

    test('A NETWORK ERROR WHILE READING THE PRICE IS A CLEAN 503, with a log line', async () => {
        await refused(OPEN, { priceDown: true });
        expect(errors.at(-1)).toContain('could not reach Stripe to check the Price');
    });

    test('A PRICE THAT DISAGREES WITH ITS CONFIGURATION CLOSES IT', async () => {
        for (const price of [{ unit_amount: 9900 }, { unit_amount: 12800 }, { currency: 'eur' }, { active: false }, { type: 'recurring' }]) {
            await refused(OPEN, { price });
        }
        await refused({ ...OPEN, STRIPE_TEAM_PRICE_CENTS: '9900' });
        expect(errors.at(-1)).toContain('STRIPE_TEAM_PRICE_CENTS is 9900');
        await refused({ ...OPEN, STRIPE_TEAM_PRICE_CENTS: 'abc' });
        await refused({ ...OPEN, STRIPE_TEAM_PRICE_ID: 'price_nobody_made' });
    });

    test('THE $99 PRICE CANNOT BE SOLD AS THE BUNDLE', async () => {
        await refused({ ...OPEN, STRIPE_TEAM_PRICE_ID: 'price_blueprint', STRIPE_TEAM_PRICE_CENTS: '9900' });
    });

    test('no refusal logs a secret', async () => {
        await refused({ ...OPEN, SUPABASE_SERVICE_ROLE_KEY: undefined });
        await refused(OPEN, { listStatus: 403 });
        for (const v of ['sk_live_value', 'whsec_value']) expect(errors.join()).not.toContain(v);
    });
});

/**
 * BEDROOM ATHLETE'S HALF IS DELIVERED BY ITS OWN WEBHOOK, so the bundle is not
 * sold unless Stripe holds that endpoint, enabled, at the exact URL configured.
 */
describe('it is closed unless the partner can fulfil its half', () => {
    test.each([undefined, '', '   ', 'true', 'partner.example/hooks/stripe', 'http://partner.example/hooks/stripe', 'https://'])(
        'COMPLETE_TEAM_PARTNER_WEBHOOK_URL=%j IS CLOSED, before Stripe is asked anything', async (value) => {
            /* Even when Stripe holds an endpoint at that very text. */
            const s = await refused({ ...OPEN, COMPLETE_TEAM_PARTNER_WEBHOOK_URL: value }, { endpoints: [ENDPOINT, { ...PARTNER, url: value }] });
            expect(s.calls).toHaveLength(0);
            expect(errors.at(-1)).toContain('COMPLETE_TEAM_PARTNER_WEBHOOK_URL');
        });

    test('AN ENDPOINT THAT IS MISSING, DISABLED OR AT ANY OTHER URL CLOSES IT, and the log says which', async () => {
        for (const [endpoints, why] of [
            [[ENDPOINT], 'no webhook endpoint at'],
            [[ENDPOINT, { ...PARTNER, status: 'disabled' }], 'not enabled'],
            ...[PARTNER_URL + '/', PARTNER_URL + '?x=1', 'http://partner.example/hooks/stripe', 'https://www.partner.example/hooks/stripe',
                'https://partner.example/hooks/other', 'https://other.example/hooks/stripe', undefined]
                .map(url => [[ENDPOINT, { ...PARTNER, url }], 'no webhook endpoint at']),
        ]) {
            await refused(OPEN, { endpoints });
            expect(errors.at(-1), JSON.stringify(endpoints)).toContain(why);
        }
    });

    test('IT MUST RECEIVE THE SALE, THE REFUND AND EVERY DISPUTE EVENT', async () => {
        for (const missing of PARTNER.enabled_events) {
            await refused(OPEN, { endpoints: [ENDPOINT, { ...PARTNER, enabled_events: PARTNER.enabled_events.filter(e => e !== missing) }] });
            expect(errors.at(-1)).toContain(missing);
        }
        await refused(OPEN, { endpoints: [ENDPOINT, { ...PARTNER, enabled_events: undefined }] });
        /* The three events it was first subscribed to are not enough: a chargeback that starts as an inquiry arrives as
           funds_withdrawn, and a dispute is only ever lifted by its closing. */
        await refused(OPEN, { endpoints: [ENDPOINT, { ...PARTNER,
            enabled_events: ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created'] }] });
        expect(errors.at(-1)).toContain('charge.dispute.funds_withdrawn');
        expect(errors.at(-1)).toContain('charge.dispute.closed');
        /* Two endpoints that each hear part of it are not one that hears it all. */
        await refused(OPEN, { endpoints: [ENDPOINT, { ...PARTNER, enabled_events: ['checkout.session.completed'] },
            { ...PARTNER, enabled_events: ['charge.refunded', 'charge.dispute.created',
                'charge.dispute.funds_withdrawn', 'charge.dispute.closed'] }] });
    });

    test("an endpoint that receives everything ('*') is accepted, and so is a URL with spaces around it", async () => {
        const s = stripe({ endpoints: [ENDPOINT, { ...PARTNER, enabled_events: ['*'] }] });
        expect((await call({ ...OPEN, COMPLETE_TEAM_PARTNER_WEBHOOK_URL: `  ${PARTNER_URL}\n` })).status).toBe(200);
        expect(s.sessions()).toHaveLength(1);
    });

    test('A REMEMBERED PASS FOR THE BLUEPRINT ENDPOINT DOES NOT STAND IN FOR THE PARTNER', async () => {
        stripe();
        expect((await call(OPEN, {}, openBlueprint)).status).toBe(200);
        await refused(OPEN, { endpoints: [ENDPOINT] });
    });

    test('its own pass is remembered for a minute and no longer, only for that URL, and a refusal never is', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
        await refused(OPEN, { endpoints: [ENDPOINT] });
        const listed = (s) => s.calls.filter(c => c.path === '/v1/webhook_endpoints').length;
        stripe();
        expect((await call()).status, 'a refusal was remembered').toBe(200);
        const again = stripe({ endpoints: [] });
        expect((await call()).status).toBe(200);
        expect(listed(again)).toBe(0);
        await refused({ ...OPEN, COMPLETE_TEAM_PARTNER_WEBHOOK_URL: 'https://partner.example/hooks/new' });
        now.mockReturnValue(1_000_000 + 60_001);
        await refused(OPEN, { endpoints: [ENDPOINT] });
    });

    test('a list that cannot be read closes it, whichever way it fails, and no session is created', async () => {
        for (const [label, answer] of [['the network drops', () => { throw new TypeError('network connection lost'); }],
            ['Stripe answers 500', () => new Response('{}', { status: 500 })], ['not JSON', () => new Response('not json')],
            ['no data array', () => new Response('{}')]]) {
            __test.forgetEndpointCheck(); teamTest.forgetPartnerCheck();
            const s = stripe(); const modelled = globalThis.fetch;
            globalThis.fetch = async (url, opts) => (String(url).includes('/v1/webhook_endpoints') ? answer() : modelled(url, opts));
            expect((await call()).status, label).toBe(503);
            expect(s.sessions(), label).toHaveLength(0);
        }
    });
    test('the $99 checkout does not depend on the partner', async () => {
        const s = stripe({ endpoints: [ENDPOINT] });
        expect((await call({ ...OPEN, COMPLETE_TEAM_PARTNER_WEBHOOK_URL: undefined }, {}, openBlueprint)).status).toBe(200);
        expect(s.calls.map(c => c.path)).toEqual(['/v1/webhook_endpoints', '/v1/prices/price_blueprint', '/v1/checkout/sessions']);
    });

    test('and no source file names the partner\'s endpoint', () => {
        const src = readFileSync(new URL('../functions/api/create-team-checkout-session.js', import.meta.url), 'utf8');
        expect(src).not.toMatch(/bedroomathlete/i);
    });
});

describe('the reads that decide whether to open are made once and together', () => {
    const listed = (s) => s.calls.filter((c) => c.path === '/v1/webhook_endpoints').length;

    test('COLD: ONE LIST SERVES BOTH ENDPOINT CHECKS, and the Price is read as well, before the one session', async () => {
        const s = stripe();
        expect((await call()).status).toBe(200);
        expect(listed(s)).toBe(1);
        expect(s.calls.map((c) => c.path).sort()).toEqual(['/v1/checkout/sessions', '/v1/prices/price_team', '/v1/webhook_endpoints']);
        expect(s.calls.at(-1).path, 'the session is the last thing asked of Stripe').toBe('/v1/checkout/sessions');
    });

    test('WARM: no list at all, only the Price and the session, because both passes are remembered', async () => {
        stripe(); expect((await call()).status).toBe(200);
        const again = stripe({ endpoints: [] });
        expect((await call()).status).toBe(200);
        expect(again.calls.map((c) => c.path).sort()).toEqual(['/v1/checkout/sessions', '/v1/prices/price_team']);
    });

    test("with only the Blueprint's pass remembered (the $99 checkout just ran), the partner check still reads the list, once", async () => {
        stripe(); expect((await call(OPEN, {}, openBlueprint)).status).toBe(200);
        const s = stripe();
        expect((await call()).status).toBe(200);
        expect(listed(s)).toBe(1);
    });

    test('THE READS START TOGETHER AND THE SESSION WAITS FOR ALL OF THEM', async () => {
        const events = []; const gates = {};
        const gate = (name) => new Promise((resolve) => { gates[name] = resolve; });
        const answers = {
            '/v1/webhook_endpoints': { gate: gate('list'), body: { object: 'list', data: [ENDPOINT, PARTNER] } },
            '/v1/prices/price_team': { gate: gate('price'), body: { ...PRICES.price_team } },
            '/auth/v1/user': { gate: gate('buyer'), body: { id: 'u'.repeat(36), email: 'member@example.com', email_confirmed_at: 'x' } },
        };
        globalThis.fetch = async (url) => {
            const path = new URL(String(url)).pathname;
            events.push(`start ${path}`);
            if (path === '/v1/checkout/sessions') return new Response(JSON.stringify({ client_secret: 'cs_secret_value', payment_method_types: ['card'] }));
            const a = answers[path]; await a.gate; events.push(`end ${path}`);
            return new Response(JSON.stringify(a.body));
        };
        const pending = call(OPEN, { headers: { Authorization: 'Bearer ' + 'x'.repeat(40) } });
        await vi.waitFor(() => expect(events).toHaveLength(3));
        expect(events.every((e) => e.startsWith('start ')), 'all three reads are under way before any has finished').toBe(true);
        gates.list(); gates.buyer(); await new Promise((r) => setTimeout(r, 20));
        expect(events.some((e) => e.includes('/v1/checkout/sessions')), 'a session was created while the Price check was still out').toBe(false);
        gates.price();
        expect((await pending).status).toBe(200);
        expect(events.at(-1)).toBe('start /v1/checkout/sessions');
    });

    test('a failure in any one read still closes it: a Price that disagrees, with every other read healthy', async () => {
        const s = await refused(OPEN, { price: { unit_amount: 9900 } });
        expect(errors.join()).toContain('STRIPE_TEAM_PRICE_CENTS');
        expect(s.sessions()).toHaveLength(0);
    });

    test('and when more than one read fails the refusal logged is the first in the old order: this endpoint, then the partner, then the Price', async () => {
        await refused(OPEN, { endpoints: [], price: { unit_amount: 1 } });
        expect(errors.at(-1)).toContain('no ENABLED webhook endpoint for https://theblueprint.site');
        __test.forgetEndpointCheck(); teamTest.forgetPartnerCheck();
        await refused(OPEN, { endpoints: [ENDPOINT], price: { unit_amount: 1 } });
        expect(errors.at(-1)).toContain('no webhook endpoint at COMPLETE_TEAM_PARTNER_WEBHOOK_URL');
    });

    test('the buyer is still identified from a verified token, and prefilled, while the guards run', async () => {
        const s = stripe();
        const res = await call(OPEN, { headers: { Authorization: 'Bearer ' + 'x'.repeat(40) } });
        expect(res.status).toBe(200);
        const form = new URLSearchParams(s.sessions()[0].body);
        expect([form.get('customer_email'), form.get('client_reference_id')]).toEqual(['member@example.com', 'u'.repeat(36)]);
    });
});


describe('what it asks Stripe for', () => {
    const sent = async (init) => {
        const s = stripe();
        await call(OPEN, init);
        return Object.fromEntries(new URLSearchParams(s.sessions()[0].body));
    };

    test('ONE BUNDLE, CARD ONLY, LINK OFF, A PRODUCT TAG, AND NOTHING ELSE', async () => {
        /* The whole form. A promotion-code field, a second item or a health
           detail would each show up here as an extra key. */
        expect(await sent()).toEqual({
            ui_mode: 'embedded_page',
            mode: 'payment',
            'line_items[0][price]': 'price_team',
            'line_items[0][quantity]': '1',
            return_url: 'https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}',
            customer_creation: 'always',
            'payment_intent_data[statement_descriptor_suffix]': 'COACH TEE',
            'metadata[product]': 'complete-team',
            'allowed_payment_method_types[0]': 'card',
            'wallet_options[link][display]': 'never',
        });
    });

    test('a session that would take anything but card is never handed to the browser', async () => {
        stripe({ types: ['card', 'us_bank_account'] });
        const res = await call();
        expect(res.status).toBe(502);
        expect(await res.text()).not.toContain('cs_secret_value');
    });

    test('the account comes from a verified token, never from the request body', async () => {
        const signedIn = await sent({ headers: { Authorization: 'Bearer ' + 'x'.repeat(40) } });
        expect(signedIn.client_reference_id).toBe('u'.repeat(36));
        expect(signedIn.customer_email).toBe('member@example.com');
        const claimed = await sent({ body: JSON.stringify({ client_reference_id: 'someone-else', user_id: 'someone-else' }) });
        expect(JSON.stringify(claimed)).not.toContain('someone-else');
    });
});

describe('the $99 checkout is untouched by the bundle', () => {
    test('it sends the same form whether the bundle is off, configured or open', async () => {
        const { COMPLETE_TEAM_ENABLED, STRIPE_TEAM_PRICE_ID, STRIPE_TEAM_PRICE_CENTS, ...off } = OPEN;
        const bodies = [];
        for (const env of [off, { ...OPEN, COMPLETE_TEAM_ENABLED: 'false' }, OPEN]) {
            const s = stripe();
            expect((await call(env, {}, openBlueprint)).status).toBe(200);
            bodies.push(s.sessions()[0].body);
        }
        expect(new Set(bodies).size).toBe(1);
        expect(Object.fromEntries(new URLSearchParams(bodies[0]))).toEqual({
            ui_mode: 'embedded_page',
            mode: 'payment',
            'line_items[0][price]': 'price_blueprint',
            'line_items[0][quantity]': '1',
            return_url: 'https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}',
            customer_creation: 'always',
            'metadata[product]': 'blueprint',
            'allowed_payment_method_types[0]': 'card',
            'wallet_options[link][display]': 'never',
        });
    });
});
