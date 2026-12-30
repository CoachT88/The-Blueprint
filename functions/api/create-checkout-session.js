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
//   STRIPE_PROMO_CODES  - comma-separated promotion codes this Worker will
//                         apply, e.g. FINISH2026. EMPTY OR UNSET MEANS NO
//                         CODE IS APPLIED, which is today's behaviour. The
//                         buyer never types into Stripe's own code box (it is
//                         not enabled), so a code on the account that is not
//                         listed here, such as another product's, cannot be
//                         redeemed on this checkout. A key that applies codes
//                         also needs Promotion codes: Read.
//   STRIPE_CURRENCY     - defaults to usd
//   STRIPE_API_VERSION  - sent only if set; see priceMatchesConfig below
//   STRIPE_RETURN_URL   - defaults to
//                         https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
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
async function identifyBuyer(request, env) {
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
async function priceMatchesConfig(env) {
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

const CODE_SHAPE = /^[A-Z0-9]{3,32}$/;

/**
 * THE CODE THE BUYER ASKED FOR, or null.
 *
 * The page sends `{ "code": "..." }` only when there is one, and sends no
 * body at all otherwise, which is how it has always called this endpoint. A
 * body that is absent, empty, unreadable or oversized is "no code", never an
 * error, so a client that predates codes keeps working. A code that is
 * present but malformed comes back as the string itself so the caller can
 * refuse it by name instead of silently charging full price.
 */
async function requestedCode(request) {
  let raw = '';
  try { raw = await request.text(); } catch (e) { return null; }
  if (!raw || raw.length > 512) return null;
  let body;
  try { body = JSON.parse(raw); } catch (e) { return null; }
  if (!body || typeof body.code !== 'string') return null;
  const code = body.code.trim().toUpperCase();
  return code === '' ? null : code;
}

/**
 * RESOLVE A CODE TO A STRIPE PROMOTION CODE, FROM AN ALLOW-LIST ONLY.
 *
 * Stripe's own code box accepts every active code on the account, and this
 * account also sells Bedroom Athlete, whose FOUNDING code would then take
 * money off the $99 checkout. So that box is never enabled. The Worker
 * applies a code itself, and only one named in STRIPE_PROMO_CODES.
 *
 * Answers:
 *   { ok: true, id }                 apply this promotion code
 *   { ok: false, reason: 'invalid' } not offered, unknown, expired or used
 *                                    up. One answer for all four, so the
 *                                    response cannot be used to learn which
 *                                    codes exist on the account.
 *   { ok: false, reason: 'unavailable' }  Stripe could not be asked
 *
 * NOTHING HERE DECIDES WHAT THE CODE IS WORTH. The webhook and the return
 * page compare the list price (amount_subtotal), so any discount still
 * fulfils, and a 100% code (payment_status no_payment_required) is refused
 * there. The size and scope of a code are set in the Stripe dashboard.
 */
async function resolvePromotion(env, code) {
  const offered = String(env.STRIPE_PROMO_CODES || '')
    .split(',').map(c => c.trim().toUpperCase()).filter(c => CODE_SHAPE.test(c));
  if (!CODE_SHAPE.test(code) || !offered.includes(code)) {
    return { ok: false, reason: 'invalid' };
  }
  let res;
  try {
    res = await fetch(
      'https://api.stripe.com/v1/promotion_codes?active=true&limit=1&code='
        + encodeURIComponent(code), {
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
        },
      });
  } catch (e) {
    console.error('Stripe: promotion code lookup threw -', e.message);
    return { ok: false, reason: 'unavailable' };
  }
  if (!res.ok) {
    /* 403 here is a restricted key without Promotion codes: Read. It must not
       read as "your code is wrong". */
    console.error('Stripe: promotion code lookup failed, HTTP', res.status);
    return { ok: false, reason: 'unavailable' };
  }
  const list = await res.json().catch(() => null);
  const promo = list && Array.isArray(list.data) ? list.data[0] : null;
  if (!promo || typeof promo.id !== 'string' || promo.active === false) {
    return { ok: false, reason: 'invalid' };
  }
  const now = Math.floor(Date.now() / 1000);
  if (Number.isFinite(promo.expires_at) && promo.expires_at <= now) {
    return { ok: false, reason: 'invalid' };
  }
  if (Number.isFinite(promo.max_redemptions) && Number.isFinite(promo.times_redeemed)
      && promo.times_redeemed >= promo.max_redemptions) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, id: promo.id };
}

const codeRefusal = (reason) => reason === 'unavailable'
  ? json({ error: 'Codes are unavailable right now.', code: 'code_unavailable' }, 503)
  : json({ error: 'That code is not active.', code: 'code_invalid' }, 422);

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
 *      receives checkout.session.completed. Stripe disables an endpoint that
 *      keeps failing, and an event created while it is off is never sent.
 *
 * Failing any of them answers 503 "unavailable", the page's existing
 * unavailable state, and the log names what is wrong (variable NAMES only).
 */
function fulfilmentConfig(env) {
  const missing = [];
  if (!env.STRIPE_WEBHOOK_SECRET) missing.push('STRIPE_WEBHOOK_SECRET');
  if (!env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  const flag = String(env.STRIPE_LIVEMODE ?? '').trim().toLowerCase();
  if (flag !== 'true' && flag !== 'false') missing.push('STRIPE_LIVEMODE (must be exactly true or false)');
  if (missing.length) return { ok: false, why: `missing ${missing.join(', ')}` };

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

async function webhookEndpointEnabled(env, request) {
  if (Date.now() < endpointOkUntil) return { ok: true };
  let res;
  try {
    res = await fetch('https://api.stripe.com/v1/webhook_endpoints?limit=100', {
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
      },
    });
  } catch (e) {
    return { ok: false, why: `could not reach Stripe to check the webhook endpoint (${e.message})` };
  }
  if (!res.ok) {
    return { ok: false, why: `Stripe answered ${res.status} when listing webhook endpoints;`
      + ' the key needs Webhook Endpoints: Read' };
  }
  const body = await res.json().catch(() => null);
  const endpoints = body && Array.isArray(body.data) ? body.data : null;
  if (!endpoints) return { ok: false, why: 'Stripe returned an unreadable webhook endpoint list' };

  const here = bareHost(new URL(request.url).hostname);
  const live = endpoints.some((ep) => {
    if (!ep || ep.status !== 'enabled' || typeof ep.url !== 'string') return false;
    let u;
    try { u = new URL(ep.url); } catch { return false; }
    if (u.pathname !== '/api/stripe-webhook' || bareHost(u.hostname) !== here) return false;
    const events = Array.isArray(ep.enabled_events) ? ep.enabled_events : [];
    return events.includes('*') || events.includes('checkout.session.completed');
  });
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

  /* A code is checked AFTER the price and BEFORE a session exists, so a
     refused code costs the buyer nothing and the page can offer the regular
     checkout. Stripe's own code box is deliberately not enabled; see
     resolvePromotion. */
  const wanted = await requestedCode(request);
  let promotionId = null;
  if (wanted) {
    const promo = await resolvePromotion(env, wanted);
    if (!promo.ok) return codeRefusal(promo.reason);
    promotionId = promo.id;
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
  /* Stripe refuses `discounts` together with `allow_promotion_codes`, and
     this endpoint never sets the second. */
  if (promotionId) form.set('discounts[0][promotion_code]', promotionId);

  /* NOTHING ABOUT HIS HEALTH GOES TO STRIPE. No assessment answers, no
     measurements, no erection-quality ratings, no session history, no Coach
     Tee conversation, no photographs. The metadata below is a product tag
     and nothing else, and this comment is here so that stays true when
     somebody wants to add analytics. */
  form.set('metadata[product]', 'blueprint');

  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        /* Pin the API version so a Stripe-side default change cannot alter
           the payload shape the webhook parses. */
        ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
      },
      body: form.toString(),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.client_secret) {
      /* The upstream body can carry account detail, and the browser has no
         use for it either way. */
      console.error('Stripe: session creation failed, status', res.status,
        data && data.error ? data.error.code : '');
      /* With a code applied, a 400 is almost always that code (a coupon
         limited to another product, for one). Say so rather than blaming the
         checkout, and let the page offer the regular price. */
      if (promotionId && res.status === 400) return codeRefusal('invalid');
      return json({ error: 'Checkout is unavailable right now.' }, 502);
    }

    console.log(`Stripe: session created, signedIn=${Boolean(uid)}`
      + `, prefill=${redactEmail(email)}, promo=${Boolean(promotionId)}`);
    return json({ clientSecret: data.client_secret, codeApplied: Boolean(promotionId) });
  } catch (e) {
    console.error('Stripe: session creation threw -', e.message);
    return json({ error: 'Checkout is unavailable right now.' }, 502);
  }
}

export const __test = { identifyBuyer, redactEmail, priceMatchesConfig, requestedCode,
  resolvePromotion, fulfilmentConfig, webhookEndpointEnabled,
  forgetEndpointCheck: () => { endpointOkUntil = 0; } };
