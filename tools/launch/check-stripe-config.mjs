#!/usr/bin/env node
// Read-only check that the live Worker is actually configured to take and
// fulfil a Stripe payment. Run it after every deploy and before enabling or
// re-enabling a webhook endpoint in Stripe.
//
// WHY THIS EXISTS. Every Stripe variable on the Worker is read at request
// time and a missing one answers 503, which looks identical to "nothing is
// happening". In December 2026 the live Worker had no SUPABASE_URL and no
// STRIPE_LIVEMODE, so its webhook answered 503 to every delivery, Stripe
// disabled the endpoint, and nothing in the repository or the site said so.
//
// WHAT IT SENDS. Three requests that the handlers reject before doing any
// work, and one GET:
//   GET  /api/stripe-webhook                         health route
//   POST /api/stripe-webhook, no signature           a configured handler
//                                                    answers 401; 503 means a
//                                                    required variable is gone
//   GET  /api/checkout-status?session_id=cs_live_x   a made-up id: Stripe
//   GET  /api/checkout-status?session_id=cs_test_x   answers "not found"
// It NEVER calls /api/create-checkout-session, because that opens a real
// Stripe Checkout Session, and it sends no signature, key or customer data.
//
// USE:   node tools/launch/check-stripe-config.mjs [--base URL] [--mode live|test]
// EXIT:  0 healthy, 1 a check failed, 2 the site could not be reached.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Pure: what each probe answered in, findings out. `null` means the request
 * itself failed (network error or timeout), which is not the same as a 503.
 *
 * @param probes { webhookGet, webhookPost, sameModeStatus, otherModeStatus }
 *   sameModeStatus   checkout-status for a made-up session id of the mode
 *                    this deployment should be in
 *   otherModeStatus  the same for the opposite mode, which a correctly
 *                    configured Worker refuses with 400
 */
export function judge(probes, { mode = 'live' } = {}) {
    const out = [];
    const add = (level, check, detail) => out.push({ level, check, detail });
    const { webhookGet, webhookPost, sameModeStatus, otherModeStatus } = probes;
    const other = mode === 'live' ? 'test' : 'live';

    if (webhookGet === null) add('fail', 'webhook route', 'the request did not complete');
    else if (webhookGet === 200) add('ok', 'webhook route', 'deployed');
    else add('fail', 'webhook route', `GET answered ${webhookGet}, expected 200: is this deployment current?`);

    if (webhookPost === null) add('fail', 'webhook configuration', 'the request did not complete');
    else if (webhookPost === 401) add('ok', 'webhook configuration', 'rejects an unsigned request with 401, so it is configured');
    else if (webhookPost === 503) {
        add('fail', 'webhook configuration',
            '503 on an unsigned request: STRIPE_WEBHOOK_SECRET, SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing. Stripe will get 503 on every delivery and disable the endpoint.');
    } else add('fail', 'webhook configuration', `unexpected ${webhookPost} on an unsigned request, expected 401`);

    if (sameModeStatus === null) add('fail', 'verification configuration', 'the request did not complete');
    else if (sameModeStatus === 404) {
        add('ok', 'verification configuration',
            `a made-up ${mode} session id reached Stripe and came back "not found"`);
    } else if (sameModeStatus === 400) {
        add('fail', 'livemode', mode === 'live'
            ? 'a cs_live_ id was refused as invalid: STRIPE_LIVEMODE is not "true" on this Worker.'
            : 'a cs_test_ id was refused as invalid: STRIPE_LIVEMODE is "true" on a deployment meant for test mode.');
    } else if (sameModeStatus === 503) {
        add('fail', 'verification configuration',
            '503: one of STRIPE_SECRET_KEY, STRIPE_PRICE_ID, STRIPE_PRICE_CENTS, SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing, or the key cannot read Checkout Sessions.');
    } else add('fail', 'verification configuration', `unexpected ${sameModeStatus}, expected 404`);

    if (otherModeStatus === null) add('fail', 'mode separation', 'the request did not complete');
    else if (otherModeStatus === 400) add('ok', 'mode separation', `a ${other}-mode session id is refused, so this Worker is in ${mode} mode`);
    else if (otherModeStatus === 503) add('warn', 'mode separation', 'not testable while configuration is incomplete');
    else add('fail', 'mode separation', `a ${other}-mode id answered ${otherModeStatus}, expected 400: the mode is wrong`);

    return out;
}

export const failed = (findings) => findings.some(f => f.level === 'fail');

async function status(url, init = {}) {
    try {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
        return res.status;
    } catch (e) { return null; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const get = (name, fallback) => {
        const i = args.indexOf(name);
        return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
    };
    const base = get('--base', 'https://theblueprint.site').replace(/\/+$/, '');
    const mode = get('--mode', 'live');
    if (!['live', 'test'].includes(mode)) { console.error('--mode must be live or test'); process.exit(2); }
    const other = mode === 'live' ? 'test' : 'live';
    const probes = {
        webhookGet: await status(`${base}/api/stripe-webhook`),
        webhookPost: await status(`${base}/api/stripe-webhook`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
        sameModeStatus: await status(`${base}/api/checkout-status?session_id=cs_${mode}_configcheck`),
        otherModeStatus: await status(`${base}/api/checkout-status?session_id=cs_${other}_configcheck`),
    };
    if (Object.values(probes).every(v => v === null)) {
        console.error(`Could not reach ${base}`); process.exit(2);
    }
    const findings = judge(probes, { mode });
    for (const f of findings) {
        console.log(`${{ ok: 'PASS', warn: 'WARN', fail: 'FAIL' }[f.level]}  ${f.check}: ${f.detail}`);
    }
    process.exit(failed(findings) ? 1 : 0);
}
