// Creates a Stripe Checkout Session for The Blueprint.
//
// Exists so the secret key never reaches a browser. The page calls this, gets
// back a client secret, and mounts Stripe's embedded Checkout with it.
//
// Required secrets. Cloudflare -> Workers & Pages -> the-blueprint ->
// Settings -> Variables and Secrets, Encrypt. THE WORKER, NOT A PAGES
// PROJECT. README-DEPLOY.md has the full table.
//   STRIPE_SECRET_KEY   - sk_test_... or sk_live_...; a restricted key needs
//                         Checkout Sessions write and Prices read here, and
//                         Checkout Sessions read for the webhook
//   STRIPE_PRICE_ID     - the Price object for the $99 one-time product
//   STRIPE_PRICE_CENTS  - 9900. Checked against the live Price below, so a
//                         dashboard change closes checkout rather than
//                         charging an amount the webhook will refuse
//   STRIPE_CHECKOUT_OPEN - exactly 'true' opens checkout to the public. Unset
//                         keeps it closed. Set last, after a live payment has
//                         been seen to fulfil.
//   STRIPE_WEBHOOK_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//   STRIPE_LIVEMODE     - the webhook's own variables. CHECKOUT REFUSES TO
//                         OPEN WITHOUT THEM (see fulfilmentConfig): a sale
//                         that cannot be fulfilled must not be taken. The key
//                         also needs Webhook Endpoints: Read, so checkout can
//                         confirm Stripe has an enabled endpoint.
//   SUPABASE_URL        - also used to verify a signed-in buyer's token
//   SUPABASE_ANON_KEY   - the public key, used only for the token check.
//                         MISSING IT FAILS QUIETLY: checkout still works but
//                         no client_reference_id is set, so the purchase
//                         binds by email instead of to the account
//
// Optional:
//   STRIPE_CURRENCY     - defaults to usd
//   STRIPE_API_VERSION  - sent only if set; see priceMatchesConfig below
//   STRIPE_RETURN_URL   - defaults to
//                         https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}

export const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

function redactEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '<none>';
  const [user, domain] = email.split('@');
  return `${user.slice(0, 2)}***@${domain}`;
}

/**
 * Who is buying, established from a token rather than from the request body.
 *
 * THE BROWSER MUST NEVER SUPPLY THE UID. client_reference_id ends up as the
 * account an entitlement attaches to, so a caller who could name it could
 * attach somebody else's purchase to their own account. The uid is read from
 * a Supabase access token verified by Supabase itself, and the request body
 * is not consulted for identity at all.
 *
 * No token is the normal case: most buyers have no account yet. That path
 * returns nulls and the webhook falls back to matching on the purchase
 * address.
 */
export async function identifyBuyer(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ') || auth.length < 20) return { uid: null, email: null };
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return { uid: null, email: null };

  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: auth },
    });
    if (!res.ok) return { uid: null, email: null };
    const user = await res.json().catch(() => null);
    if (!user || typeof user.id !== 'string') return { uid: null, email: null };
    /* Only a confirmed address is used to prefill, for the same reason the
       webhook only auto-attaches a confirmed one: an unconfirmed address
       proves nothing and anybody can type it at signup. */
    const confirmed = Boolean(user.email_confirmed_at || user.confirmed_at);
    return { uid: user.id, email: confirmed ? user.email : null };
  } catch (e) {
    return { uid: null, email: null };
  }
}

/**
 * CONFIRM THE PRICE STILL CHARGES WHAT THE WORKER EXPECTS.
 *
 * Pricing is managed from the Stripe dashboard, and changing a Price there
 * changes neither this Worker's STRIPE_PRICE_CENTS nor the figure printed on
 * the website. Those three are independent and must agree.
 *
 * Without this check the failure lands on the customer: they pay the new
 * amount, the webhook compares it to the old STRIPE_PRICE_CENTS, refuses,
 * and they are left charged with no access. Checking here instead means a
 * mismatch makes checkout unavailable BEFORE anyone pays, which is the
 * failure to prefer.
 *
 * It also means a Price change cannot quietly widen what counts as a paid
 * purchase: the amount the webhook enforces and the amount Stripe charges
 * are reconciled every time a session is created.
 */
export async function priceMatchesConfig(env) {
  const expected = Number(env.STRIPE_PRICE_CENTS);
  if (!Number.isFinite(expected) || expected <= 0) {
    return { ok: false, why: 'STRIPE_PRICE_CENTS is not configured' };
  }
  const res = await fetch(
    `https://api.stripe.com/v1/prices/${encodeURIComponent(env.STRIPE_PRICE_ID)}`, {
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        /* Omitted unless STRIPE_API_VERSION is set, so the account's own
           default applies. Pinning a version the account cannot serve would
           fail every call, and the fields this code reads (mode,
           payment_status, amount_subtotal, amount_total, currency,
           payment_intent, client_reference_id, customer_details.email) have
           been stable across versions for years. Set the variable only to
           match a webhook endpoint deliberately pinned in the dashboard. */
        ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
      },
    });
  if (!res.ok) return { ok: false, why: `could not read the Price: HTTP ${res.status}` };
  const price = await res.json().catch(() => null);
  if (!price) return { ok: false, why: 'the Price response was not JSON' };

  if (price.active === false) return { ok: false, why: 'the Price is archived' };
  if (price.type !== 'one_time') return { ok: false, why: `the Price type is ${price.type}` };
  if (price.unit_amount !== expected) {
    return {
      ok: false,
      why: `the Price charges ${price.unit_amount} but STRIPE_PRICE_CENTS is ${expected}`,
    };
  }
  const currency = (env.STRIPE_CURRENCY || 'usd').toLowerCase();
  if (String(price.currency || '').toLowerCase() !== currency) {
    return { ok: false, why: `the Price is in ${price.currency}, expected ${currency}` };
  }
  return { ok: true };
}

/**
 * NO CHECKOUT WITHOUT FULFILMENT.
 *
 * This endpoint needs only the Stripe key and Price to open a checkout, but a
 * payment is worth nothing to the buyer unless the webhook can grant access
 * afterwards. The two used to be independent, so a Worker missing the
 * webhook's variables, or a Stripe endpoint that had been disabled, still sold
 * the product and delivered nothing. Checkout now opens only when everything
 * that fulfils the purchase is in place:
 *
 *   1. the webhook's own variables exist (the webhook answers 503 without
 *      them);
 *   2. STRIPE_LIVEMODE is set to exactly 'true' or 'false' and agrees with the
 *      key. Both handlers read anything but 'true' as test mode, so a live
 *      key with the flag unset would take real payments and then refuse every
 *      live event;
 *   3. Stripe itself holds an ENABLED webhook endpoint for this host that
 *      receives checkout.session.completed;
 *   4. STRIPE_CHECKOUT_OPEN is exactly 'true'. This is the owner's explicit,
 *      last switch: it stays unset until a live payment has been seen to
 *      fulfil, so checkout is never opened to the public as a side effect of
 *      the checks above becoming true. Stripe disables an endpoint that
 *      keeps failing, and an event created while it is off is never sent.
 *
 * Failing any of them answers 503 "unavailable", the page's existing
 * unavailable state, and the log names what is wrong (variable NAMES only).
 */
export function fulfilmentConfig(env) {
  const missing = [];
  if (!env.STRIPE_WEBHOOK_SECRET) missing.push('STRIPE_WEBHOOK_SECRET');
  if (!env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  const flag = String(env.STRIPE_LIVEMODE ?? '').trim().toLowerCase();
  if (flag !== 'true' && flag !== 'false') missing.push('STRIPE_LIVEMODE (must be exactly true or false)');
  if (missing.length) return { ok: false, why: `missing ${missing.join(', ')}` };

  /* THE LAST SWITCH, AND IT IS A DELIBERATE ONE. Everything above can become
     true by accident or in the middle of verifying a launch (re-enabling the
     Stripe endpoint is itself the last condition). Opening checkout to the
     public is a separate act, done by setting this to exactly 'true' once a
     live payment has been seen to fulfil. Unset, blank or anything else keeps
     it closed. */
  if (String(env.STRIPE_CHECKOUT_OPEN ?? '').trim().toLowerCase() !== 'true') {
    return { ok: false, why: 'STRIPE_CHECKOUT_OPEN is not "true": checkout is deliberately closed' };
  }

  const key = String(env.STRIPE_SECRET_KEY);
  const keyIsLive = /^(sk|rk)_live_/.test(key) ? true : /^(sk|rk)_test_/.test(key) ? false : null;
  if (keyIsLive === null) return { ok: false, why: 'STRIPE_SECRET_KEY is not a recognisable Stripe key' };
  if (keyIsLive !== (flag === 'true')) {
    return { ok: false, why: `STRIPE_LIVEMODE is ${flag} but STRIPE_SECRET_KEY is a ${keyIsLive ? 'live' : 'test'} key` };
  }
  return { ok: true };
}

/* A positive answer is remembered briefly so a burst of buyers does not make
   a burst of listing calls. A negative answer is never remembered: the first
   request after the endpoint is re-enabled should succeed. */
const ENDPOINT_OK_MS = 60 * 1000;
let endpointOkUntil = 0;

const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');

/* Does this list hold an ENABLED endpoint for https://<host>/api/stripe-webhook
   that receives checkout.session.completed? Pure, so the owner-run check in
   tools/launch/check-live-webhook.mjs judges by exactly the same rule. */
function hasEnabledEndpoint(endpoints, host) {
  const here = bareHost(host);
  return endpoints.some((ep) => {
    if (!ep || ep.status !== 'enabled' || typeof ep.url !== 'string') return false;
    let u;
    try { u = new URL(ep.url); } catch { return false; }
    if (u.pathname !== '/api/stripe-webhook' || bareHost(u.hostname) !== here) return false;
    const events = Array.isArray(ep.enabled_events) ? ep.enabled_events : [];
    return events.includes('*') || events.includes('checkout.session.completed');
  });
}

/* ONE READ OF STRIPE'S WEBHOOK ENDPOINT LIST, for every check that needs it. It never throws: it answers what went wrong
   and each check words its own refusal. The bundle checkout runs two checks on the same list (this Worker's endpoint, and
   Bedroom Athlete's), so it reads the list once and hands both the same answer. */
export async function listWebhookEndpoints(env) {
  let res;
  try {
    res = await fetch('https://api.stripe.com/v1/webhook_endpoints?limit=100', {
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
      },
    });
  } catch (e) {
    return { failed: 'network', message: e.message };
  }
  if (!res.ok) return { failed: 'status', status: res.status };
  const body = await res.json().catch(() => null);
  const endpoints = body && Array.isArray(body.data) ? body.data : null;
  return endpoints ? { endpoints } : { failed: 'unreadable' };
}

/* `listing` is asked for only when this check's own remembered pass has run out, so a caller that shares one read between
   checks (see create-team-checkout-session.js) pays for it only when some check needs it. Left out, it reads the list itself. */
export async function webhookEndpointEnabled(env, request, listing = () => listWebhookEndpoints(env)) {
  if (Date.now() < endpointOkUntil) return { ok: true };
  const got = await listing();
  if (got.failed === 'network') return { ok: false, why: `could not reach Stripe to check the webhook endpoint (${got.message})` };
  if (got.failed === 'status') {
    return { ok: false, why: `Stripe answered ${got.status} when listing webhook endpoints;`
      + ' the key needs Webhook Endpoints: Read' };
  }
  if (got.failed) return { ok: false, why: 'Stripe returned an unreadable webhook endpoint list' };

  const here = bareHost(new URL(request.url).hostname);
  const live = hasEnabledEndpoint(got.endpoints, here);
  if (!live) {
    return { ok: false, why: `Stripe has no ENABLED webhook endpoint for https://${here}/api/stripe-webhook`
      + ' that receives checkout.session.completed' };
  }
  endpointOkUntil = Date.now() + ENDPOINT_OK_MS;
  return { ok: true };
}

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) {
    console.error('Stripe: checkout session config missing; refusing');
    return json({ error: 'Checkout is unavailable right now.' }, 503);
  }

  /* Nothing is sold that cannot be delivered. See fulfilmentConfig. */
  const config = fulfilmentConfig(env);
  if (!config.ok) {
    console.error(`Stripe: REFUSING TO OPEN CHECKOUT, fulfilment is not configured - ${config.why}.`);
    return json({ error: 'Checkout is unavailable right now.' }, 503);
  }
  const endpoint = await webhookEndpointEnabled(env, request);
  if (!endpoint.ok) {
    console.error(`Stripe: REFUSING TO OPEN CHECKOUT, ${endpoint.why}.`);
    return json({ error: 'Checkout is unavailable right now.' }, 503);
  }

  /* Before anything is created. A mismatch here is a configuration error,
     so it reads as unavailable rather than as a customer problem, and the
     log says exactly which value disagrees. */
  const consistent = await priceMatchesConfig(env);
  if (!consistent.ok) {
    console.error('Stripe: REFUSING TO OPEN CHECKOUT, price configuration is'
      + ` inconsistent - ${consistent.why}.`
      + ' Reconcile the Stripe Price, STRIPE_PRICE_CENTS and the figure shown'
      + ' on the website before activating.');
    return json({ error: 'Checkout is unavailable right now.' }, 503);
  }

  const { uid, email } = await identifyBuyer(request, env);
  const returnUrl = env.STRIPE_RETURN_URL
    || 'https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}';

  /* Form-encoded, because that is what the Stripe API takes and it avoids
     pulling the SDK into a Worker. */
  const form = new URLSearchParams();
  form.set('ui_mode', 'embedded_page');
  form.set('mode', 'payment');
  form.set('line_items[0][price]', env.STRIPE_PRICE_ID);
  form.set('line_items[0][quantity]', '1');
  form.set('return_url', returnUrl);
  /* So a man who abandons and comes back is not charged twice for the same
     session, and so the receipt reaches him. */
  form.set('customer_creation', 'always');

  if (uid) form.set('client_reference_id', uid);
  if (email) form.set('customer_email', email);

  /* NOTHING ABOUT HIS HEALTH GOES TO STRIPE. No assessment answers, no
     measurements, no erection-quality ratings, no session history, no Coach
     Tee conversation, no photographs. The metadata below is a product tag
     and nothing else, and this comment is here so that stays true when
     somebody wants to add analytics. */
  form.set('metadata[product]', 'blueprint');

  return openCardOnlySession(env, form, { uid, email });
}

/**
 * Create the session described by `form`, card only, and answer the browser.
 * The last step of every checkout this site opens, shared with
 * create-team-checkout-session.js so the card rule has one implementation.
 */
export async function openCardOnlySession(env, form, { uid, email }) {
  /* IMMEDIATE CARD PAYMENTS ONLY. The account's default payment methods
     include delayed ones (bank debit, Pay by Bank). Those complete as unpaid
     and settle days later, and the webhook grants access only to a session
     that is already paid, so such a buyer would be charged and granted
     nothing. Cards, Apple Pay and Google Pay settle at once. This is a
     property of the sessions this endpoint creates; the account's payment
     method settings, and every other product's checkout, are untouched.

     The parameter is named differently across Stripe API versions: current
     ones accept ONLY allowed_payment_method_types and reject
     payment_method_types outright ("no longer supported"), while the versions
     before that know only the old name. So the new name is tried first and,
     only if Stripe says it does not know it, the old one. Either way the
     session is checked against what Stripe reports it will offer, below. */
  const createSessionWith = (restrictBy) => {
    const body = new URLSearchParams(form);
    body.set(`${restrictBy}[0]`, 'card');
    /* Link rides along with card. Its own funding options (a bank account,
       Klarna "powered by Link") still appear on a card-only session, and a
       bank-funded Link payment is not instant. Link is switched off here, for
       this session only. */
    body.set('wallet_options[link][display]', 'never');
    return fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        /* Pin the API version so a Stripe-side default change cannot alter
           the payload shape the webhook parses. */
        ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
      },
      body: body.toString(),
    });
  };

  try {
    let res = await createSessionWith('allowed_payment_method_types');
    let data = await res.json().catch(() => null);
    if (res.status === 400 && data && data.error
        && String(data.error.param || '').startsWith('allowed_payment_method_types')) {
      res = await createSessionWith('payment_method_types');
      data = await res.json().catch(() => null);
    }
    if (!res.ok || !data || !data.client_secret) {
      /* The upstream body can carry account detail, and the browser has no
         use for it either way. */
      console.error('Stripe: session creation failed, status', res.status,
        data && data.error ? `${data.error.code || ''} param=${data.error.param || ''}` : '');
      return json({ error: 'Checkout is unavailable right now.' }, 502);
    }

    /* Belt and braces: trust Stripe's own record of what this session will
       offer. A session that would take anything but card is never handed to
       the browser; it simply expires unused. */
    const offered = Array.isArray(data.payment_method_types) ? data.payment_method_types : null;
    if (offered && offered.some((t) => t !== 'card')) {
      console.error('Stripe: REFUSING TO OPEN CHECKOUT, the session would offer',
        offered.join(','), 'but only card settles immediately');
      return json({ error: 'Checkout is unavailable right now.' }, 502);
    }

    console.log(`Stripe: session created, signedIn=${Boolean(uid)}`
      + `, prefill=${redactEmail(email)}`);
    return json({ clientSecret: data.client_secret });
  } catch (e) {
    console.error('Stripe: session creation threw -', e.message);
    return json({ error: 'Checkout is unavailable right now.' }, 502);
  }
}

export const __test = { identifyBuyer, redactEmail, priceMatchesConfig, fulfilmentConfig,
  webhookEndpointEnabled, hasEnabledEndpoint, forgetEndpointCheck: () => { endpointOkUntil = 0; } };
