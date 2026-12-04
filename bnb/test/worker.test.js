import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index.js';
import { loadConfig } from '../worker/config.js';
import { signToken } from '../worker/crypto.js';
import {
  BASE, CHAPTERS, SECRET, TOOLS, baseEnv, cookieFrom, paidSession, req, seedContent, stubNetwork, tokenFromMail,
} from './helpers.js';

const go = (env, request) => worker.fetch(request, env, undefined);
const SID = 'cs_test_a1B2c3D4e5F6g7H8i9';
const success = (sid = SID, opts) => req(`/api/checkout/success?session_id=${sid}`, opts);

let env, net;
beforeEach(() => {
  env = baseEnv();
  seedContent(env);
  net = stubNetwork({ session: paidSession() });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** Buy once; returns the cookie. */
async function buy() {
  const res = await go(env, success());
  expect(res.status).toBe(303);
  return cookieFrom(res);
}
const purchaseOf = () => JSON.parse([...env.BNB.m].find(([k]) => k.startsWith('purchase:'))[1]);

describe('configuration fails closed', () => {
  const silent = () => {};
  it('accepts a coherent test setup', () => expect(loadConfig(baseEnv(), silent)).toBeTruthy());
  it('refuses MODE=live with a test key', () =>
    expect(loadConfig(baseEnv({ MODE: 'live' }), silent)).toBeNull());
  it('refuses MODE=test with a live key', () =>
    expect(loadConfig(baseEnv({ STRIPE_SECRET_KEY: 'sk_live_' + 'a'.repeat(24) }), silent)).toBeNull());
  it('accepts MODE=live with a live key', () =>
    expect(loadConfig(baseEnv({ MODE: 'live', STRIPE_SECRET_KEY: 'rk_live_' + 'a'.repeat(24) }), silent)).toBeTruthy());
  it('refuses a missing or unknown MODE', () => {
    expect(loadConfig(baseEnv({ MODE: undefined }), silent)).toBeNull();
    expect(loadConfig(baseEnv({ MODE: 'staging' }), silent)).toBeNull();
  });
  it('refuses a short signing secret and a non-https live URL', () => {
    expect(loadConfig(baseEnv({ SIGNING_SECRET: 'short' }), silent)).toBeNull();
    expect(loadConfig(baseEnv({ MODE: 'live', STRIPE_SECRET_KEY: 'sk_live_' + 'a'.repeat(24), PUBLIC_BASE_URL: 'http://localhost:8788' }), silent)).toBeNull();
  });
  it('honours the Stripe/Resend base overrides in test mode only', () => {
    expect(loadConfig(baseEnv({ STRIPE_API_BASE: 'http://127.0.0.1:9' }), silent).stripeBase).toBe('http://127.0.0.1:9');
    expect(loadConfig(baseEnv({ MODE: 'live', STRIPE_SECRET_KEY: 'sk_live_' + 'a'.repeat(24), STRIPE_API_BASE: 'http://127.0.0.1:9' }), silent)).toBeNull();
  });
  it('answers 503 and never reaches Stripe when misconfigured', async () => {
    const bad = baseEnv({ MODE: 'live' });   // live mode, test key
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await go(bad, req('/api/checkout', { method: 'POST' }))).status).toBe(503);
    expect((await go(bad, req('/api/book/content'))).status).toBe(503);
    expect(net.stripeCalls).toHaveLength(0);
  });
});

describe('checkout', () => {
  it('creates a one-time $29 session that collects only an email', async () => {
    const res = await go(env, req('/api/checkout', { method: 'POST' }));
    expect(res.status).toBe(200);
    expect((await res.json()).url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const sent = new URLSearchParams(net.stripeCalls[0].init.body.toString());
    expect(sent.get('mode')).toBe('payment');
    expect(sent.get('line_items[0][price_data][unit_amount]')).toBe('2900');
    expect(sent.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(sent.get('success_url')).toBe(`${BASE}/api/checkout/success?session_id={CHECKOUT_SESSION_ID}`);
    expect(sent.get('metadata[product]')).toBe('bnb');
    for (const k of sent.keys()) expect(k).not.toMatch(/shipping|phone|address|customer/i);
    expect(net.stripeCalls[0].init.headers.authorization).toBe('Bearer ' + env.STRIPE_SECRET_KEY);
  });
  it('refuses a POST from another origin, or with none', async () => {
    expect((await go(env, req('/api/checkout', { method: 'POST', origin: 'https://evil.example' }))).status).toBe(403);
    expect((await go(env, req('/api/checkout', { method: 'POST', origin: null }))).status).toBe(403);
    expect(net.stripeCalls).toHaveLength(0);
  });
  it('reports a Stripe failure without leaking it', async () => {
    net.stripeDown = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await go(env, req('/api/checkout', { method: 'POST' }));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toMatch(/boom|stripe/i);
  });
});

describe('success redirect', () => {
  it('verifies with Stripe, records the purchase, sets a hardened cookie, emails a link', async () => {
    const res = await go(env, success());
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${BASE}/?unlocked=1`);
    const sc = res.headers.get('set-cookie');
    expect(sc).toMatch(/^bnb_access=/);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=34560000']) expect(sc).toContain(attr);
    const rec = purchaseOf();
    expect(rec).toMatchObject({ sessionId: SID, email: 'buyer@example.com' });
    expect(rec.devices).toHaveLength(1);
    expect(net.mail).toHaveLength(1);
    expect(net.mail[0].to).toEqual(['buyer@example.com']);
    expect(net.mail[0].text).toContain(`${BASE}/api/unlock?t=`);
    expect(net.mail[0].auth).toBe('Bearer re_test_key');
  });
  it('the cookie opens the paid content; without it the content is refused', async () => {
    const cookie = await buy();
    const ok = await go(env, req('/api/book/content', { cookie }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ html: CHAPTERS, js: TOOLS });
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    const no = await go(env, req('/api/book/content'));
    expect(no.status).toBe(401);
    expect(await no.text()).not.toContain('FIXTURE PAID');
  });
  it('is idempotent: reloading the success URL on the same device spends no slot and sends no second email', async () => {
    const cookie = await buy();
    await go(env, success(SID, { cookie }));
    await go(env, success(SID, { cookie }));
    expect(purchaseOf().devices).toHaveLength(1);
    expect(net.mail).toHaveLength(1);
    expect([...env.BNB.m.keys()].filter((k) => k.startsWith('purchase:'))).toHaveLength(1);
  });
  it.each([
    ['unpaid', { payment_status: 'unpaid' }, 402],
    ['the wrong amount', { amount_total: 100 }, 400],
    ['a live-mode session on a test Worker', { livemode: true }, 400],
    ['a session our checkout did not create', { metadata: {} }, 400],
    ['another currency', { currency: 'eur' }, 400],
    ['subscription mode', { mode: 'subscription' }, 400],
    ['no email', { customer_details: {} }, 400],
  ])('grants nothing for %s', async (_n, over, status) => {
    net.session = paidSession(over);
    const res = await go(env, success());
    expect(res.status).toBe(status);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(env.BNB.keys().filter((k) => !k.startsWith('content:'))).toEqual([]);
    expect(net.mail).toHaveLength(0);
  });
  it('rejects ids that are malformed, unknown to Stripe, or from the other mode', async () => {
    for (const sid of ['nope', 'cs_live_a1B2c3D4e5F6g7H8i9', 'cs_test_unknownunknown1', '../../etc']) {
      const res = await go(env, success(sid));
      expect(res.status).toBe(400);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });
  it('a Stripe outage says "try again" and records nothing', async () => {
    net.stripeDown = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await go(env, success());
    expect(res.status).toBe(402);
    expect(await res.text()).toContain('try again');
    expect(env.BNB.keys().filter((k) => !k.startsWith('content:'))).toEqual([]);
    net.stripeDown = false;
    expect((await go(env, success())).status).toBe(303);   // and it recovers
  });
  it('still grants access when the email provider is down', async () => {
    net.mailDown = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await go(env, success());
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toMatch(/^bnb_access=/);
  });
});

describe('device cap of 3', () => {
  it('allows three browsers and refuses the fourth, on the success URL and on links alike', async () => {
    const first = await buy();
    const second = cookieFrom(await go(env, success()));
    const third = cookieFrom(await go(env, success()));
    expect(new Set([first, second, third]).size).toBe(3);
    expect(purchaseOf().devices).toHaveLength(3);

    const fourth = await go(env, success());
    expect(fourth.status).toBe(403);
    expect(fourth.headers.get('set-cookie')).toBeNull();
    expect(await fourth.text()).toContain('3 devices');

    const link = tokenFromMail(net.mail[0]);
    const viaLink = await go(env, req('/api/unlock', { method: 'POST', form: { t: link } }));
    expect(viaLink.status).toBe(403);
    expect(purchaseOf().devices).toHaveLength(3);

    for (const c of [first, second, third]) {
      expect((await go(env, req('/api/book/content', { cookie: c }))).status).toBe(200);
    }
  });
  it('a device that already has a slot can redeem a link again without using another', async () => {
    const cookie = await buy();
    const link = tokenFromMail(net.mail[0]);
    const res = await go(env, req('/api/unlock', { method: 'POST', form: { t: link }, cookie }));
    expect(res.status).toBe(303);
    expect(purchaseOf().devices).toHaveLength(1);
  });
  it('removing a device from the record revokes its cookie', async () => {
    const cookie = await buy();
    const rec = purchaseOf();
    rec.devices = [];
    env.BNB.m.set(`purchase:${rec.pid}`, JSON.stringify(rec));
    expect((await go(env, req('/api/book/content', { cookie }))).status).toBe(401);
  });
});

describe('unlock links', () => {
  let link;
  beforeEach(async () => { await buy(); link = tokenFromMail(net.mail[0]); });

  it('a GET only shows a button: it spends no slot and sets no cookie (mail scanners GET links)', async () => {
    const res = await go(env, req(`/api/unlock?t=${encodeURIComponent(link)}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(await res.text()).toContain('method="post"');
    expect(purchaseOf().devices).toHaveLength(1);
  });
  it('a POST on another device sets the same kind of cookie and opens the content', async () => {
    const res = await go(env, req('/api/unlock', { method: 'POST', form: { t: link } }));
    expect(res.status).toBe(303);
    const cookie = cookieFrom(res);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect((await go(env, req('/api/book/content', { cookie }))).status).toBe(200);
    expect(purchaseOf().devices).toHaveLength(2);
  });
  it('refuses a cross-origin POST', async () => {
    const res = await go(env, req('/api/unlock', { method: 'POST', form: { t: link }, origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
  });
  it('rejects a tampered token', async () => {
    const [body, sig] = link.split('.');
    const forged = Buffer.from(JSON.stringify({ typ: 'link', pid: 'AAAAAAAAAAAAAAAAAAAAAA', exp: 9e9 })).toString('base64url');
    for (const t of [`${forged}.${sig}`, `${body}.${sig.slice(0, -2)}AA`, 'garbage', '']) {
      expect((await go(env, req('/api/unlock', { method: 'POST', form: { t } }))).status).toBe(400);
    }
  });
  it('rejects an expired link', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31 * 86400 * 1000);
    expect((await go(env, req('/api/unlock', { method: 'POST', form: { t: link } }))).status).toBe(400);
    expect((await go(env, req(`/api/unlock?t=${encodeURIComponent(link)}`))).status).toBe(400);
  });
  it('rejects a token of the wrong type: an access cookie is not an unlock link', async () => {
    const cookie = (await go(env, success())).headers.get('set-cookie').split(';')[0].split('=')[1];
    expect((await go(env, req('/api/unlock', { method: 'POST', form: { t: cookie } }))).status).toBe(400);
  });
  it('rejects a link signed with a different secret', async () => {
    const pid = purchaseOf().pid;
    const t = await signToken('y'.repeat(40), { typ: 'link', pid, exp: 9e9 });
    expect((await go(env, req('/api/unlock', { method: 'POST', form: { t } }))).status).toBe(400);
  });
});

describe('cookie forgery', () => {
  it('rejects cookies signed with another secret, expired cookies, and made-up purchases', async () => {
    await buy();
    const pid = purchaseOf().pid, did = purchaseOf().devices[0].id;
    const exp = Math.floor(Date.now() / 1000) + 1000;
    const other = await signToken('y'.repeat(40), { typ: 'access', pid, did, exp });
    const old = await signToken(SECRET, { typ: 'access', pid, did, exp: 5 });
    const ghost = await signToken(SECRET, { typ: 'access', pid: 'AAAAAAAAAAAAAAAAAAAAAA', did, exp });
    const wrongDevice = await signToken(SECRET, { typ: 'access', pid, did: 'not-a-device', exp });
    for (const t of [other, old, ghost, wrongDevice, 'x.y', 'bogus']) {
      expect((await go(env, req('/api/book/content', { cookie: `bnb_access=${t}` }))).status).toBe(401);
    }
  });
});

describe('restore my access', () => {
  const restore = (email, extra) => go(env, req('/api/restore', { method: 'POST', json: { email }, ...extra }));

  it('emails a fresh working link to a purchase email (case and spacing do not matter)', async () => {
    await buy();
    net.mail.length = 0;
    const res = await restore('  BUYER@example.COM ');
    expect(res.status).toBe(200);
    expect(net.mail).toHaveLength(1);
    expect(net.mail[0].to).toEqual(['buyer@example.com']);
    const t = tokenFromMail(net.mail[0]);
    const redeemed = await go(env, req('/api/unlock', { method: 'POST', form: { t } }));
    expect(redeemed.status).toBe(303);
    expect((await go(env, req('/api/book/content', { cookie: cookieFrom(redeemed) }))).status).toBe(200);
  });
  it('answers an unknown email exactly like a known one and sends nothing', async () => {
    await buy();
    net.mail.length = 0;
    const known = await restore('buyer@example.com');
    const knownBody = await known.text();
    const unknown = await restore('stranger@example.com');
    expect(unknown.status).toBe(known.status);
    expect(await unknown.text()).toBe(knownBody);
    expect(net.mail).toHaveLength(1);
  });
  it('rate-limits repeats for one email, and floods from one address', async () => {
    await buy();
    expect((await restore('buyer@example.com')).status).toBe(200);
    expect((await restore('buyer@example.com')).status).toBe(429);
    const hammer = baseEnv(); hammer.BNB = env.BNB; hammer.ASSETS = env.ASSETS;
    let limited = 0;
    for (let i = 0; i < 14; i++) {
      const r = await go(hammer, new Request(BASE + '/api/restore', { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' }, body: JSON.stringify({ email: `u${i}@example.com` }) }));
      if (r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });
  it('rejects bad input and cross-origin posts', async () => {
    expect((await restore('not-an-email')).status).toBe(400);
    expect((await go(env, req('/api/restore', { method: 'POST', json: {} }))).status).toBe(400);
    expect((await restore('a@b.co', { origin: 'https://evil.example' })).status).toBe(403);
    expect(net.mail).toHaveLength(0);
  });
});

describe('content availability and routing', () => {
  it('says 503, not an empty book, when the paid content was never uploaded', async () => {
    const cookie = await buy();
    env.BNB.m.delete('content:chapters.html');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await go(env, req('/api/book/content', { cookie }))).status).toBe(503);
  });
  it('hands non-API paths to the static shell', async () => {
    expect(await (await go(env, req('/'))).text()).toBe('shell');
  });
  it('405 for a wrong method on a known route, 404 for an unknown one', async () => {
    expect((await go(env, req('/api/book/content', { method: 'POST' }))).status).toBe(405);
    expect((await go(env, req('/api/nope'))).status).toBe(404);
  });
});
