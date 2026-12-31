#!/usr/bin/env node
/**
 * THE GATE for the Complete Coaching Team. Read-only. Run it on YOUR OWN machine; it answers one question:
 * is Stripe set up so that a buyer who pays $109 gets BOTH products, and a refund or dispute ends BOTH?
 *
 * The key is read from the environment only (never an argument, so it is not in your shell history or the process list),
 * is sent only to api.stripe.com, and is never printed. Every request is a GET. No response body is printed, only whether
 * each call was allowed and what the check concluded.
 *
 * Run it three times, once per key, because each Worker has its own restricted key and each key can have a different gap:
 *
 *   read -s -p "Stripe key: " STRIPE_SECRET_KEY; export STRIPE_SECRET_KEY; echo
 *   node tools/launch/check-team-gate.mjs --price-id price_... --partner-url https://bedroomathlete.theblueprint.site/api/stripe-webhook \
 *        --standalone-price-id price_... --probe blueprint      # with THE BLUEPRINT's key
 *   ... --probe ba                                               # with BEDROOM ATHLETE's key
 *   ... (no --probe)                                             # with any key that can read Prices and Webhook Endpoints
 *
 * WHAT IT CHECKS
 *   The account (no --probe, or either probe if the key can read them):
 *     the $109 Price is live-mode, active, one-time, USD, exactly the agreed amount, a single fixed amount, tax not added on top,
 *     and is not the $99 Price; the Blueprint's endpoint is enabled and receives the five events its webhook handles; Bedroom
 *     Athlete's endpoint is enabled at exactly the partner URL and receives the five events the checkout guard requires.
 *   The Worker's own key (--probe blueprint | ba):
 *     the same GET calls that Worker makes in production, so a missing permission shows here and not on a buyer's first payment.
 *
 * EXIT:  0 every check passed (INFO lines are things only you can confirm), 1 a check failed, 2 the check could not run.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The events each side's webhook acts on. The partner list mirrors PARTNER_EVENTS in functions/api/create-team-checkout-session.js; a test pins them together. */
export const BLUEPRINT_EVENTS = ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.funds_withdrawn', 'charge.dispute.closed'];
export const PARTNER_EVENTS = ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.funds_withdrawn', 'charge.dispute.closed'];

const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
const missingFrom = (ep, want) => { const have = Array.isArray(ep.enabled_events) ? ep.enabled_events : []; return have.includes('*') ? [] : want.filter((e) => !have.includes(e)); };

/** Pure. A Price object in, findings out. */
export function judgePrice(price, { cents, live, standalonePriceId }) {
  const out = []; const add = (level, text) => out.push({ level, text });
  if (!price) return [{ level: 'FAIL', text: 'the Price could not be read' }];
  add(price.livemode === live ? 'PASS' : 'FAIL', `the Price is ${price.livemode ? 'live' : 'test'} mode${price.livemode === live ? '' : `, but this check is for ${live ? 'live' : 'test'} mode`}`);
  add(price.active === true ? 'PASS' : 'FAIL', price.active === true ? 'the Price is active' : 'the Price is archived, so Stripe will not sell it');
  add(price.currency === 'usd' ? 'PASS' : 'FAIL', `currency is ${price.currency}${price.currency === 'usd' ? '' : ', expected usd'}`);
  add(price.unit_amount === cents ? 'PASS' : 'FAIL', `the amount is ${price.unit_amount} cents${price.unit_amount === cents ? '' : `, expected ${cents}: STRIPE_TEAM_PRICE_CENTS and Bedroom Athlete's BUNDLE_PRICE_CENTS must equal the Price`}`);
  add(price.type === 'one_time' && !price.recurring ? 'PASS' : 'FAIL', price.type === 'one_time' && !price.recurring ? 'one-time, not a subscription' : 'the Price is recurring: the bundle is a single payment');
  add(price.billing_scheme === 'per_unit' && !price.custom_unit_amount && !price.transform_quantity ? 'PASS' : 'FAIL', 'a single fixed amount (no tiers, no custom amount, no quantity transform)');
  if (price.tax_behavior === 'exclusive') add('FAIL', 'tax is added ON TOP of the Price: the total would exceed the Price and Bedroom Athlete would ignore the sale. Make it inclusive or turn tax off');
  else if (price.tax_behavior === 'inclusive') add('PASS', 'tax is inclusive in the Price');
  else add('INFO', 'tax_behavior is unspecified: confirm Stripe Tax is OFF for this Price, or the total can exceed the Price');
  if (standalonePriceId) add(price.id === standalonePriceId ? 'FAIL' : 'PASS', price.id === standalonePriceId ? 'this is the $99 Price: the bundle needs its own' : 'it is not the $99 Price');
  return out;
}

/** Pure. The endpoint list in, findings out. */
export function judgeEndpoints(endpoints, { live, blueprintHost, partnerUrl }) {
  const out = []; const add = (level, text) => out.push({ level, text });
  if (!Array.isArray(endpoints)) return [{ level: 'FAIL', text: 'the webhook endpoint list could not be read' }];
  const sameMode = endpoints.filter((e) => e && e.livemode === live);
  const here = sameMode.filter((e) => { try { const u = new URL(e.url); return u.pathname === '/api/stripe-webhook' && bareHost(u.hostname) === bareHost(blueprintHost); } catch { return false; } });
  const enabledHere = here.filter((e) => e.status === 'enabled');
  if (!here.length) add('FAIL', `Stripe has no ${live ? 'live' : 'test'} webhook endpoint for https://${blueprintHost}/api/stripe-webhook`);
  else if (!enabledHere.length) add('FAIL', "the Blueprint's endpoint exists but is disabled");
  else {
    const gaps = enabledHere.map((e) => missingFrom(e, BLUEPRINT_EVENTS));
    if (gaps.every((g) => g.length)) add('FAIL', `the Blueprint's endpoint does not receive ${gaps[0].join(', ')}`);
    else add('PASS', "the Blueprint's endpoint is enabled and receives all five events its webhook handles");
  }
  const partner = sameMode.filter((e) => e.url === partnerUrl);
  const enabledPartner = partner.filter((e) => e.status === 'enabled');
  if (!partner.length) add('FAIL', 'Stripe has no webhook endpoint at exactly the partner URL (COMPLETE_TEAM_PARTNER_WEBHOOK_URL must equal it, character for character)');
  else if (!enabledPartner.length) add('FAIL', "Bedroom Athlete's endpoint exists but is disabled");
  else {
    const gaps = enabledPartner.map((e) => missingFrom(e, PARTNER_EVENTS));
    if (gaps.every((g) => g.length)) add('FAIL', `Bedroom Athlete's endpoint does not receive ${gaps[0].join(', ')}`);
    else add('PASS', "Bedroom Athlete's endpoint is enabled at the partner URL and receives all five events the checkout guard requires");
  }
  if (enabledHere.length && enabledPartner.length && enabledHere.some((e) => enabledPartner.some((p) => p.id === e.id))) add('FAIL', "the Blueprint's endpoint and the partner endpoint are the same object");
  return out;
}

/** The calls each Worker makes with its key, as GETs. `needs` names what a refusal means. */
export function probesFor(role, { priceId, standalonePriceId }, sample) {
  const q = encodeURIComponent;
  const common = [{ label: 'list Checkout Sessions', path: '/v1/checkout/sessions?limit=3', needs: 'Checkout Sessions: Read' }];
  const sid = sample?.id, pi = typeof sample?.payment_intent === 'string' ? sample.payment_intent : null;
  if (role === 'blueprint') {
    return [
      { label: 'read webhook endpoints (the checkout guard)', path: '/v1/webhook_endpoints?limit=100', needs: 'Webhook Endpoints: Read' },
      { label: 'read the $109 Price (the checkout pre-flight)', path: `/v1/prices/${q(priceId)}`, needs: 'Prices: Read' },
      ...(standalonePriceId ? [{ label: 'read the $99 Price (the checkout pre-flight)', path: `/v1/prices/${q(standalonePriceId)}`, needs: 'Prices: Read' }] : []),
      ...common,
      ...(sid ? [{ label: "read a session's line items (the webhook proves the Price)", path: `/v1/checkout/sessions/${q(sid)}/line_items?limit=10`, needs: 'Checkout Sessions: Read' },
        { label: 'read one session (the return page)', path: `/v1/checkout/sessions/${q(sid)}`, needs: 'Checkout Sessions: Read' }] : []),
      ...(pi ? [{ label: 'find the session behind a payment (refunds and disputes)', path: `/v1/checkout/sessions?payment_intent=${q(pi)}&limit=2`, needs: 'Checkout Sessions: Read' }] : []),
    ];
  }
  return [
    ...common,
    ...(sid ? [{ label: 'read one session with its line items and charge (the bundle verification)', path: `/v1/checkout/sessions/${q(sid)}?expand[]=payment_intent.latest_charge&expand[]=line_items`, needs: 'Checkout Sessions: Read, PaymentIntents: Read, Charges: Read, and possibly Prices or Products: Read' }] : []),
    { label: 'list Disputes (a bundle charge already flagged as disputed)', path: `/v1/disputes?${pi ? `payment_intent=${q(pi)}&` : ''}limit=3`, needs: 'Disputes: Read' },
  ];
}

const line = (tag, text) => console.log(`${tag.padEnd(5)} ${text}`);

export async function main(argv, env, { base = 'https://api.stripe.com', fetchImpl = fetch } = {}) {
  const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const key = env.STRIPE_SECRET_KEY;
  if (!key) { line('ERROR', 'STRIPE_SECRET_KEY is not set in this shell. See the usage note at the top of tools/launch/check-team-gate.mjs.'); return 2; }
  const keyMode = /^(sk|rk)_live_/.test(key) ? 'live' : /^(sk|rk)_test_/.test(key) ? 'test' : null;
  if (!keyMode) { line('ERROR', 'STRIPE_SECRET_KEY is not a Stripe secret or restricted key.'); return 2; }
  const want = flag('--mode', 'live');
  if (want !== 'live' && want !== 'test') { line('ERROR', '--mode must be live or test.'); return 2; }
  const priceId = flag('--price-id'), partnerUrl = flag('--partner-url'), role = flag('--probe');
  const cents = Number(flag('--team-cents', '10900')), blueprintHost = flag('--blueprint-host', 'theblueprint.site'), standalonePriceId = flag('--standalone-price-id');
  /* Before the $109 Price exists, the endpoints can still be checked (Bedroom Athlete's must receive charge.dispute.funds_withdrawn
     before its new dispute rule goes live). That run is not the final gate, and says so. */
  if (priceId !== undefined && !/^price_[A-Za-z0-9]+$/.test(priceId)) { line('ERROR', '--price-id must look like price_...'); return 2; }
  if (!/^https:\/\//.test(partnerUrl || '')) { line('ERROR', '--partner-url https://... is required: the exact URL of Bedroom Athlete\'s endpoint.'); return 2; }
  if (role && role !== 'blueprint' && role !== 'ba') { line('ERROR', '--probe must be blueprint or ba.'); return 2; }
  if (!Number.isInteger(cents) || cents < 100) { line('ERROR', '--team-cents must be an integer of 100 or more.'); return 2; }
  if (keyMode !== want) { line('FAIL', `this key is a ${keyMode} key but the check is for ${want} mode${want === 'live' ? ' (pass --mode test to rehearse on test keys)' : ''}`); return 1; }
  const live = want === 'live';
  line('INFO', `key mode: ${keyMode}${role ? `, probing as the ${role === 'ba' ? 'Bedroom Athlete' : 'Blueprint'} key` : ''}`);

  // The base is only ever overridden by the tests, and only to this machine, so the key cannot be sent anywhere else.
  const safeBase = /^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base === 'https://api.stripe.com' ? base : null;
  if (!safeBase) { line('ERROR', 'refusing to send the key to a host other than api.stripe.com.'); return 2; }
  const get = async (p) => {
    try {
      const r = await fetchImpl(safeBase + p, { headers: { Authorization: `Bearer ${key}` } });
      let body = null; try { body = await r.json(); } catch { /* the body is never printed */ }
      return { status: r.status, body, why: r.status === 403 || r.status === 401 ? String(body?.error?.message || '').slice(0, 240) : '' };
    } catch (e) { return { status: 0, body: null, why: `could not reach Stripe (${e.message})` }; }
  };
  let failed = false, unreachable = false;
  const report = (items) => { for (const { level, text } of items) { line(level, text); if (level === 'FAIL') failed = true; } };

  const price = priceId ? await get(`/v1/prices/${encodeURIComponent(priceId)}`) : { status: -1 };
  if (price.status === 0) unreachable = true;
  if (price.status === -1) line('INFO', 'no --price-id: the Price check is skipped, so this run is NOT the final gate');
  else if (price.status === 200) report(judgePrice(price.body, { cents, live, standalonePriceId }));
  else if (price.status === 403) line('SKIP', `this key cannot read Prices (${price.why || 'Prices: Read'}); run the account checks with a key that can`);
  else if (price.status === 404) { line('FAIL', `Stripe has no ${want}-mode Price ${priceId}`); failed = true; }
  else if (price.status !== 0) { line('FAIL', `reading the Price answered ${price.status}`); failed = true; }

  const eps = await get('/v1/webhook_endpoints?limit=100');
  if (eps.status === 0) unreachable = true;
  if (eps.status === 200) report(judgeEndpoints(eps.body?.data, { live, blueprintHost, partnerUrl }));
  else if (eps.status === 403) line('SKIP', `this key cannot read webhook endpoints (${eps.why || 'Webhook Endpoints: Read'}); run the endpoint checks with a key that can`);
  else if (eps.status !== 0) { line('FAIL', `reading webhook endpoints answered ${eps.status}`); failed = true; }

  if (role) {
    const list = await get('/v1/checkout/sessions?limit=3');
    const sample = list.status === 200 && Array.isArray(list.body?.data) ? list.body.data.find((s) => s && typeof s.id === 'string') : null;
    if (list.status === 200 && !sample) line('INFO', 'this account has no Checkout Session to probe with, so the calls that need one are not tried');
    for (const p of probesFor(role, { priceId, standalonePriceId }, sample)) {
      const r = p.path.startsWith('/v1/checkout/sessions?limit=3') ? list : await get(p.path);
      if (r.status === 200) line('PASS', `allowed: ${p.label}`);
      else if (r.status === 0) { unreachable = true; line('ERROR', `${p.label}: ${r.why}`); }
      else { failed = true; line('FAIL', `refused (${r.status}): ${p.label}. This key needs: ${p.needs}.${r.why ? ` Stripe said: ${r.why}` : ''}`); }
    }
  }
  if (unreachable && !failed) { line('ERROR', 'Stripe could not be reached for at least one check.'); return 2; }
  line(failed ? 'FAIL' : 'PASS', failed ? 'THE GATE IS CLOSED: fix the FAIL lines above, then run it again.' : priceId ? 'nothing failed. Confirm the INFO lines yourself, and run the other key.' : 'nothing failed so far, but the Price was not checked: run again with --price-id for the final gate.');
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.argv.slice(2), process.env, { base: process.env.STRIPE_API_BASE || 'https://api.stripe.com' }));
}
