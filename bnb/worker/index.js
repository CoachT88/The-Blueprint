// Built, Not Bought: access control Worker.
//
// Routes (everything else is the static shell, served by the assets binding):
//   POST /api/checkout            create a Stripe Checkout Session, return its URL
//   GET  /api/checkout/success    Stripe's redirect: verify with Stripe, record, set cookie
//   GET  /api/unlock?t=...        page with a button (scanners GET, people press)
//   POST /api/unlock              redeem a signed link: claim a device slot, set cookie
//   POST /api/restore             email a fresh link to a purchase email
//   GET  /api/book/content        the paid chapters, only with a valid cookie

import { ACCESS_COOKIE, ACCESS_TTL, LINK_TTL, loadConfig } from './config.js';
import { signToken, verifyToken } from './crypto.js';
import { createCheckoutSession, verifyCheckoutSession } from './stripe.js';
import { sendUnlockEmail } from './mail.js';
import { claimDevice, getPurchase, latestPurchaseForEmail, normalizeEmail, recordPurchase, underLimit } from './purchases.js';
import { deviceLimitPage, linkProblemPage, paymentProblemPage, unavailablePage, unlockConfirmPage } from './pages.js';

const now = () => Math.floor(Date.now() / 1000);
const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
  });

function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function cookieHeader(cfg, token) {
  return `${ACCESS_COOKIE}=${token}; Max-Age=${ACCESS_TTL}; Path=/; HttpOnly; SameSite=Lax${cfg.secureCookie ? '; Secure' : ''}`;
}

const accessToken = (cfg, pid, did) =>
  signToken(cfg.secret, { typ: 'access', pid, did, exp: now() + ACCESS_TTL });

/** The purchase and device this request's cookie proves, or null. Revocable: the device must still be on the record. */
async function currentAccess(request, cfg, env) {
  const p = await verifyToken(cfg.secret, readCookie(request, ACCESS_COOKIE), 'access');
  if (!p) return null;
  const record = await getPurchase(env, p.pid);
  if (!record || !record.devices.some((d) => d.id === p.did)) return null;
  return { record, deviceId: p.did };
}

/** Browsers always send Origin on a cross-site POST. Anything not from our own origin is refused. */
const sameOrigin = (request, cfg) => request.headers.get('origin') === cfg.baseUrl;

async function emailLink(cfg, to, pid, opts) {
  const t = await signToken(cfg.secret, { typ: 'link', pid, exp: now() + LINK_TTL });
  await sendUnlockEmail(cfg, to, `${cfg.baseUrl}/api/unlock?t=${encodeURIComponent(t)}`, opts);
}

/** Grant this browser a slot (or reuse the one it has) and answer with the cookie and a redirect. */
async function grant(request, cfg, env, record) {
  const held = await currentAccess(request, cfg, env);
  const sameDevice = held && held.record.pid === record.pid ? held.deviceId : null;
  const slot = await claimDevice(env, record, sameDevice);
  if (!slot.ok) return deviceLimitPage(cfg.baseUrl, cfg.supportEmail);
  return new Response(null, {
    status: 303,
    headers: {
      location: `${cfg.baseUrl}/?unlocked=1`,
      'set-cookie': cookieHeader(cfg, await accessToken(cfg, record.pid, slot.deviceId)),
      'cache-control': 'no-store',
    },
  });
}

async function checkout(request, cfg) {
  if (!sameOrigin(request, cfg)) return json(403, { error: 'forbidden' });
  try {
    return json(200, { url: await createCheckoutSession(cfg) });
  } catch (e) {
    console.error('[bnb] checkout', e.message);
    return json(502, { error: 'checkout_unavailable' });
  }
}

async function checkoutSuccess(request, cfg, env, url) {
  const sessionId = url.searchParams.get('session_id') || '';
  const retry = `${cfg.baseUrl}/api/checkout/success?session_id=${encodeURIComponent(sessionId)}`;
  if (!SESSION_ID.test(sessionId) || !sessionId.startsWith(cfg.live ? 'cs_live_' : 'cs_test_')) {
    return linkProblemPage(cfg.baseUrl);
  }
  let v;
  try {
    v = await verifyCheckoutSession(cfg, sessionId);
  } catch (e) {
    console.error('[bnb] verify', e.message);
    return paymentProblemPage(cfg.baseUrl, retry, 'We could not confirm your payment yet', 'Stripe did not answer. Nothing is lost: try again in a moment.');
  }
  if (v.state === 'unpaid') {
    return paymentProblemPage(cfg.baseUrl, retry, 'Payment not completed', 'Stripe has not marked this payment as paid. If you were charged, try again in a minute.');
  }
  if (v.state !== 'paid') return linkProblemPage(cfg.baseUrl);

  const { record, created } = await recordPurchase(env, { sessionId, email: v.email });
  if (created) {
    try { await emailLink(cfg, record.email, record.pid); }
    catch (e) { console.error('[bnb] unlock email failed', e.message); }   // access is already granted below
  }
  return grant(request, cfg, env, record);
}

async function unlockPage(cfg, url) {
  const t = url.searchParams.get('t') || '';
  return (await verifyToken(cfg.secret, t, 'link')) ? unlockConfirmPage(t) : linkProblemPage(cfg.baseUrl);
}

async function unlockRedeem(request, cfg, env) {
  if (!sameOrigin(request, cfg)) return json(403, { error: 'forbidden' });
  const t = String((await request.formData().catch(() => new FormData())).get('t') || '');
  const p = await verifyToken(cfg.secret, t, 'link');
  const record = p && (await getPurchase(env, p.pid));
  if (!record) return linkProblemPage(cfg.baseUrl);
  return grant(request, cfg, env, record);
}

async function restore(request, cfg, env, ctx) {
  if (!sameOrigin(request, cfg)) return json(403, { error: 'forbidden' });
  const body = await request.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  if (!EMAIL.test(email) || email.length > 254) return json(400, { error: 'invalid_email' });

  // Same answer whether or not the email has a purchase, so this cannot be used to find buyers.
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hour = Math.floor(Date.now() / 3600000);
  const emailOk = await underLimit(env, `rl:restore:e:${email}`, 1, 120);
  const ipOk = await underLimit(env, `rl:restore:i:${ip}:${hour}`, 10, 3600);
  if (!emailOk || !ipOk) return json(429, { error: 'slow_down' });

  const work = (async () => {
    const record = await latestPurchaseForEmail(env, email);
    if (record) await emailLink(cfg, record.email, record.pid, { restored: true });
  })().catch((e) => console.error('[bnb] restore email failed', e.message));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json(200, { ok: true });
}

async function bookContent(request, cfg, env) {
  const access = await currentAccess(request, cfg, env);
  const noStore = { 'cache-control': 'private, no-store', vary: 'Cookie' };
  if (!access) return json(401, { error: 'locked' }, noStore);
  const [html, js] = await Promise.all([env.BNB.get('content:chapters.html'), env.BNB.get('content:tools.js')]);
  if (!html || !js) {
    console.error('[bnb] paid content missing from KV (content:chapters.html / content:tools.js)');
    return json(503, { error: 'content_unavailable' }, noStore);
  }
  return json(200, { html, js }, noStore);
}

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });

  const cfg = loadConfig(env);
  if (!cfg) return url.pathname === '/api/book/content' || request.method === 'POST' ? json(503, { error: 'unavailable' }) : unavailablePage();

  const { pathname: p } = url;
  const m = request.method;
  if (p === '/api/checkout' && m === 'POST') return checkout(request, cfg);
  if (p === '/api/checkout/success' && m === 'GET') return checkoutSuccess(request, cfg, env, url);
  if (p === '/api/unlock' && m === 'GET') return unlockPage(cfg, url);
  if (p === '/api/unlock' && m === 'POST') return unlockRedeem(request, cfg, env);
  if (p === '/api/restore' && m === 'POST') return restore(request, cfg, env, ctx);
  if (p === '/api/book/content' && m === 'GET') return bookContent(request, cfg, env);
  const known = ['/api/checkout', '/api/checkout/success', '/api/unlock', '/api/restore', '/api/book/content'];
  return json(known.includes(p) ? 405 : 404, { error: known.includes(p) ? 'method_not_allowed' : 'not_found' });
}

export default { fetch: handle };
