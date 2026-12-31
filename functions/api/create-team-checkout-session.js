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

import {
  json, identifyBuyer, fulfilmentConfig, webhookEndpointEnabled,
  priceMatchesConfig, openCardOnlySession,
} from './create-checkout-session.js';

const unavailable = (why) => {
  console.error(`Stripe: REFUSING TO OPEN THE TEAM CHECKOUT, ${why}.`);
  return json({ error: 'Checkout is unavailable right now.' }, 503);
};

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

  const config = fulfilmentConfig(env);
  if (!config.ok) return unavailable(config.why);
  const endpoint = await webhookEndpointEnabled(env, request);
  if (!endpoint.ok) return unavailable(endpoint.why);

  /* The standalone's own pre-flight, pointed at this Price. */
  const price = await priceMatchesConfig({
    ...env, STRIPE_PRICE_ID: env.STRIPE_TEAM_PRICE_ID, STRIPE_PRICE_CENTS: env.STRIPE_TEAM_PRICE_CENTS,
  });
  if (!price.ok) return unavailable(price.why.replace('STRIPE_PRICE_CENTS', 'STRIPE_TEAM_PRICE_CENTS'));

  const { uid, email } = await identifyBuyer(request, env);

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
