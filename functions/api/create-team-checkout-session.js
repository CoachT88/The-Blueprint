// Creates a Stripe Checkout Session for the Complete Coaching Team: The
// Blueprint and Bedroom Athlete, one Price, one payment.
//
// CLOSED UNLESS BOTH SWITCHES ARE ON. COMPLETE_TEAM_ENABLED is this product's
// own; STRIPE_CHECKOUT_OPEN is the owner's emergency switch for every checkout
// on the site, so turning that one off closes this too. Everything else that
// guards the $99 checkout guards this one, by calling the same functions
// rather than copying them. See create-checkout-session.js for what each does.
//
// Variables, beyond the ones that endpoint already needs:
//   COMPLETE_TEAM_ENABLED    - exactly 'true' opens this checkout. DO NOT SET
//                              IT until Bedroom Athlete recognises the bundle
//                              Price: before that, a buyer pays for two
//                              products and receives one
//   STRIPE_TEAM_PRICE_ID     - the bundle's Price object
//   STRIPE_TEAM_PRICE_CENTS  - what that Price charges, e.g. 10900
//   COMPLETE_TEAM_PARTNER_WEBHOOK_URL
//                            - the exact https URL of Bedroom Athlete's own
//                              Stripe webhook endpoint. See partnerCanFulfil

import {
  json, identifyBuyer, fulfilmentConfig, webhookEndpointEnabled, listWebhookEndpoints,
  priceMatchesConfig, openCardOnlySession,
} from './create-checkout-session.js';

const unavailable = (why) => {
  console.error(`Stripe: REFUSING TO OPEN THE TEAM CHECKOUT, ${why}.`);
  return json({ error: 'Checkout is unavailable right now.' }, 503);
};

/* What Bedroom Athlete has to hear about to deliver its half and to take it
   back again. A dispute needs three of them: an inquiry that escalates sends
   only funds_withdrawn and no second created, and a dispute is lifted only by
   its closing. Without them a chargeback on the bundle could leave one half
   unsuspended or a won dispute unrestored. */
const PARTNER_EVENTS = [
  'checkout.session.completed', 'charge.refunded', 'charge.dispute.created',
  'charge.dispute.funds_withdrawn', 'charge.dispute.closed',
];

/** The configured partner endpoint, or null unless it is an https URL. */
function partnerWebhookUrl(env) {
  const url = String(env.COMPLETE_TEAM_PARTNER_WEBHOOK_URL ?? '').trim();
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/* A cache of its own. The $99 checkout's remembers that The Blueprint's
   endpoint passed, which says nothing about this one. As there, a pass is kept
   for a minute and a refusal never is. It belongs to the URL that passed. */
const PARTNER_OK_MS = 60 * 1000;
let partnerOk = { url: null, until: 0 };

/** Runs `fn` the first time it is called and gives every later call the same promise. */
const once = (fn) => { let p; return () => (p ??= fn()); };

/**
 * CAN BEDROOM ATHLETE DELIVER ITS HALF?
 *
 * webhookEndpointEnabled vouches for The Blueprint only. The other product is
 * unlocked by another Worker, on its own endpoint on the same Stripe account,
 * and if that endpoint is missing or disabled a buyer pays for two products
 * and receives one. So Stripe must hold an ENABLED endpoint at exactly the
 * configured URL that receives every event in PARTNER_EVENTS.
 */
async function partnerCanFulfil(env, url, listing = () => listWebhookEndpoints(env)) {
  if (partnerOk.url === url && Date.now() < partnerOk.until) return { ok: true };
  const got = await listing();
  if (got.failed === 'network') return { ok: false, why: `could not read Stripe's webhook endpoints for the partner check (${got.message})` };
  if (got.failed === 'status') return { ok: false, why: `Stripe answered ${got.status} when listing webhook endpoints for the partner check` };
  if (got.failed) return { ok: false, why: 'Stripe returned an unreadable webhook endpoint list for the partner check' };
  const endpoints = got.endpoints;

  const here = endpoints.filter(ep => ep && ep.url === url);
  if (!here.length) return { ok: false, why: 'Stripe has no webhook endpoint at COMPLETE_TEAM_PARTNER_WEBHOOK_URL' };
  const enabled = here.filter(ep => ep.status === 'enabled');
  if (!enabled.length) return { ok: false, why: 'the webhook endpoint at COMPLETE_TEAM_PARTNER_WEBHOOK_URL is not enabled' };
  /* One endpoint has to receive them all. */
  const unheard = enabled.map((ep) => {
    const events = Array.isArray(ep.enabled_events) ? ep.enabled_events : [];
    return events.includes('*') ? [] : PARTNER_EVENTS.filter(e => !events.includes(e));
  });
  if (unheard.every(missing => missing.length)) {
    return { ok: false, why: `the webhook endpoint at COMPLETE_TEAM_PARTNER_WEBHOOK_URL does not receive ${unheard[0].join(', ')}` };
  }
  partnerOk = { url, until: Date.now() + PARTNER_OK_MS };
  return { ok: true };
}

export async function onRequestPost({ request, env }) {
  if (env.COMPLETE_TEAM_ENABLED !== 'true') return unavailable('COMPLETE_TEAM_ENABLED is not "true"');
  /* STRIPE_PRICE_ID as well: the webhook cannot settle whose refund it is
     holding without it. */
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_PRICE_ID', 'STRIPE_TEAM_PRICE_ID', 'STRIPE_TEAM_PRICE_CENTS']) {
    if (!env[name]) return unavailable(`${name} is not configured`);
  }
  if (env.STRIPE_TEAM_PRICE_ID === env.STRIPE_PRICE_ID) {
    return unavailable('STRIPE_TEAM_PRICE_ID is the standalone Price');
  }

  const partnerUrl = partnerWebhookUrl(env);
  if (!partnerUrl) return unavailable('COMPLETE_TEAM_PARTNER_WEBHOOK_URL is not set to an https URL');

  const config = fulfilmentConfig(env);
  if (!config.ok) return unavailable(config.why);

  /* THE READS THAT DECIDE WHETHER TO OPEN ARE INDEPENDENT, SO THEY RUN TOGETHER: this Worker's webhook endpoint, Bedroom
     Athlete's, the Price, and who the buyer is. Both endpoint checks read the same list from Stripe, so it is read once and
     only if one of them has no remembered pass. Nothing is created until every one has answered, and the answers are judged
     in the order they always were, so the refusal that is logged is the same. The buyer lookup only prefills the form. */
  const listing = once(() => listWebhookEndpoints(env));
  const [endpoint, partner, priced, { uid, email }] = await Promise.all([
    webhookEndpointEnabled(env, request, listing),
    partnerCanFulfil(env, partnerUrl, listing),
    /* The standalone's own pre-flight, pointed at this Price. */
    priceMatchesConfig({
      ...env, STRIPE_PRICE_ID: env.STRIPE_TEAM_PRICE_ID, STRIPE_PRICE_CENTS: env.STRIPE_TEAM_PRICE_CENTS,
    }).then((price) => ({ price }), (error) => ({ error })),
    identifyBuyer(request, env),
  ]);
  if (!endpoint.ok) return unavailable(endpoint.why);
  if (!partner.ok) return unavailable(partner.why);
  if (priced.error) return unavailable(`could not reach Stripe to check the Price (${priced.error.message})`);
  if (!priced.price.ok) return unavailable(priced.price.why.replace('STRIPE_PRICE_CENTS', 'STRIPE_TEAM_PRICE_CENTS'));

  /* No promotion-code field: Bedroom Athlete's codes live on the same Stripe
     account and are not meant for this. */
  const form = new URLSearchParams();
  form.set('ui_mode', 'embedded_page');
  form.set('mode', 'payment');
  form.set('line_items[0][price]', env.STRIPE_TEAM_PRICE_ID);
  form.set('line_items[0][quantity]', '1');
  form.set('return_url', env.STRIPE_RETURN_URL
    || 'https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}');
  form.set('customer_creation', 'always');
  /* The words the page tells him to look for on his card statement. */
  form.set('payment_intent_data[statement_descriptor_suffix]', 'COACH TEE');

  if (uid) form.set('client_reference_id', uid);
  if (email) form.set('customer_email', email);

  /* NOTHING ABOUT HIS HEALTH GOES TO STRIPE. A product tag and nothing else. */
  form.set('metadata[product]', 'complete-team');

  return openCardOnlySession(env, form, { uid, email });
}

/* Exported for tests. The handler above is what runs in production. */
export const __test = { forgetPartnerCheck: () => { partnerOk = { url: null, until: 0 }; } };
