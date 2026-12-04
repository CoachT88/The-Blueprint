// One place decides whether this deployment is TEST or LIVE, and refuses to
// run if anything disagrees. The point is that a test key can never be
// serving production, or a live key a test Worker, by a single wrong paste.
//
//   MODE=test   needs sk_test_/rk_test_ key, accepts only livemode:false sessions
//   MODE=live   needs sk_live_/rk_live_ key, accepts only livemode:true sessions
//
// Missing or contradictory settings do not degrade: they return null and the
// router answers 503. The reason goes to the Worker log, never to the client.

const DAY = 86400;
export const ACCESS_COOKIE = 'bnb_access';
export const MAX_DEVICES = 3;
export const ACCESS_TTL = 400 * DAY;   // Chrome caps cookie lifetime at 400 days
export const LINK_TTL = 30 * DAY;

export function loadConfig(env, log = console.error) {
  const bad = (why) => { log(`[bnb] misconfigured: ${why}`); return null; };

  const mode = env.MODE;
  if (mode !== 'test' && mode !== 'live') return bad('MODE must be "test" or "live"');

  const key = env.STRIPE_SECRET_KEY || '';
  const keyMode = /^(sk|rk)_test_/.test(key) ? 'test' : /^(sk|rk)_live_/.test(key) ? 'live' : null;
  if (!keyMode) return bad('STRIPE_SECRET_KEY is missing or not a Stripe secret/restricted key');
  if (keyMode !== mode) return bad(`MODE=${mode} but STRIPE_SECRET_KEY is a ${keyMode} key`);

  const secret = env.SIGNING_SECRET || '';
  if (secret.length < 32) return bad('SIGNING_SECRET must be at least 32 characters');

  let base;
  try { base = new URL(env.PUBLIC_BASE_URL || ''); } catch { return bad('PUBLIC_BASE_URL is missing or not a URL'); }
  const localhost = base.hostname === 'localhost' || base.hostname === '127.0.0.1';
  if (base.protocol !== 'https:' && !(mode === 'test' && localhost && base.protocol === 'http:')) {
    return bad('PUBLIC_BASE_URL must be https (http://localhost is allowed in test mode only)');
  }
  if (mode === 'live' && localhost) return bad('live mode cannot use a localhost PUBLIC_BASE_URL');

  // Test-only escape hatches so the Stripe and Resend calls can be pointed at
  // local stand-ins. They are refused outright in live mode.
  if (mode === 'live' && (env.STRIPE_API_BASE || env.RESEND_API_BASE)) {
    return bad('STRIPE_API_BASE / RESEND_API_BASE must not be set in live mode');
  }

  const priceCents = Number(env.PRICE_CENTS || 2900);
  if (!Number.isInteger(priceCents) || priceCents < 100) return bad('PRICE_CENTS is not a sensible integer');

  return {
    mode,
    live: mode === 'live',
    secret,
    stripeKey: key,
    stripeBase: (mode === 'test' && env.STRIPE_API_BASE) || 'https://api.stripe.com',
    resendBase: (mode === 'test' && env.RESEND_API_BASE) || 'https://api.resend.com',
    resendKey: env.RESEND_API_KEY || '',
    mailFrom: env.MAIL_FROM || '',
    supportEmail: env.SUPPORT_EMAIL || '',
    baseUrl: base.origin,
    secureCookie: base.protocol === 'https:',
    priceCents,
    currency: 'usd',
  };
}
