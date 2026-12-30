#!/usr/bin/env node
/**
 * Can the checkout guard read this Stripe account's webhook configuration, and
 * is there an enabled endpoint for the site?
 *
 * Run it on YOUR OWN machine with the Worker's Stripe key in your own shell.
 * The key is read from the environment only (never an argument, so it is not
 * in your shell history or the process list), is sent only to api.stripe.com,
 * and is never printed. Nothing is written to Stripe: it makes one read-only
 * request, the same one the checkout guard makes.
 *
 *   read -s -p "Stripe key: " STRIPE_SECRET_KEY; export STRIPE_SECRET_KEY; echo
 *   node tools/launch/check-live-webhook.mjs [--host theblueprint.site]
 *
 * It tells three failures apart, because each has a different fix:
 *   - the key cannot read webhook endpoints   -> add "Webhook Endpoints: Read"
 *   - no endpoint exists for this host        -> create it in Stripe
 *   - an endpoint exists but is disabled      -> re-enable it (Gate 2)
 *
 * Exit 0 = the guard would let checkout open on the Stripe side, 1 = it would
 * keep it closed, 2 = the check could not run.
 */
import { __test } from '../../functions/api/create-checkout-session.js';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const host = flag('--host', 'theblueprint.site');
const base = process.env.STRIPE_API_BASE || 'https://api.stripe.com';   // overridden only by tests
const key = process.env.STRIPE_SECRET_KEY;

const line = (tag, text) => console.log(`${tag.padEnd(5)} ${text}`);

if (!key) {
  line('ERROR', 'STRIPE_SECRET_KEY is not set in this shell. See the usage note at the top of this file.');
  process.exit(2);
}
const mode = /^(sk|rk)_live_/.test(key) ? 'live' : /^(sk|rk)_test_/.test(key) ? 'test' : null;
if (!mode) {
  line('ERROR', 'STRIPE_SECRET_KEY does not look like a Stripe secret or restricted key.');
  process.exit(2);
}
console.log(`key mode: ${mode}    site: https://${host}/api/stripe-webhook\n`);

let res;
try {
  res = await fetch(`${base}/v1/webhook_endpoints?limit=100`, { headers: { Authorization: `Bearer ${key}` } });
} catch (e) {
  line('ERROR', `could not reach Stripe (${e.message}).`);
  process.exit(2);
}
const body = await res.json().catch(() => null);

if (res.status === 401) {
  line('FAIL', 'Stripe rejected the key (401): it is wrong, revoked or from another account.');
  process.exit(1);
}
if (res.status === 403 || (body && body.error && /permission/i.test(body.error.message || ''))) {
  line('FAIL', `the key cannot read webhook endpoints (${res.status}). In Stripe: Developers, API keys,`
    + ' edit this key, set "Webhook Endpoints" to Read. Until then the guard keeps checkout closed.');
  process.exit(1);
}
if (!res.ok || !body || !Array.isArray(body.data)) {
  line('FAIL', `Stripe answered ${res.status} with an unreadable list.`);
  process.exit(1);
}

line('PASS', `the key can read webhook endpoints (${body.data.length} listed)`);
for (const ep of body.data) {
  let where = '(unparseable url)';
  try { const u = new URL(ep.url); where = `${u.hostname}${u.pathname}`; } catch { /* keep placeholder */ }
  const events = Array.isArray(ep.enabled_events) ? ep.enabled_events : [];
  const completed = events.includes('*') || events.includes('checkout.session.completed');
  console.log(`        - ${String(ep.status).padEnd(8)} ${where}   api_version=${ep.api_version || 'account default'}`
    + `   checkout.session.completed=${completed ? 'yes' : 'NO'}   events=${events.length}`);
}

if (__test.hasEnabledEndpoint(body.data, host)) {
  line('PASS', `an ENABLED endpoint for https://${host}/api/stripe-webhook receives checkout.session.completed`
    + ': the guard will let checkout open on the Stripe side');
  process.exit(0);
}
const exists = body.data.some((ep) => { try { return new URL(ep.url).pathname === '/api/stripe-webhook'
  && new URL(ep.url).hostname.replace(/^www\./, '') === host.replace(/^www\./, ''); } catch { return false; } });
line('FAIL', exists
  ? `an endpoint for ${host} exists but is disabled or does not receive checkout.session.completed.`
    + ' The guard keeps checkout closed. Re-enable it (Gate 2) only after the configuration check passes.'
  : `no endpoint for https://${host}/api/stripe-webhook exists. The guard keeps checkout closed.`);
process.exit(1);
