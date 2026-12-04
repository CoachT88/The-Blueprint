import { vi } from 'vitest';

export class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, String(v)); }
  async delete(k) { this.m.delete(k); }
  keys() { return [...this.m.keys()]; }
}

export const BASE = 'https://book.example';
export const SECRET = 'x'.repeat(40);

export const baseEnv = (over = {}) => ({
  MODE: 'test',
  STRIPE_SECRET_KEY: 'sk_test_' + 'a'.repeat(24),
  SIGNING_SECRET: SECRET,
  PUBLIC_BASE_URL: BASE,
  RESEND_API_KEY: 're_test_key',
  MAIL_FROM: 'Built, Not Bought <book@example.com>',
  SUPPORT_EMAIL: 'help@example.com',
  BNB: new FakeKV(),
  ASSETS: { fetch: async () => new Response('shell') },
  ...over,
});

export const CHAPTERS = '<section class="s paid" data-ch="2">FIXTURE PAID CHAPTER</section>';
export const TOOLS = 'return {onAudit(){},onScreen(){},onSettle(){}};';
export const seedContent = (env) => {
  env.BNB.m.set('content:chapters.html', CHAPTERS);
  env.BNB.m.set('content:tools.js', TOOLS);
};

/** A Stripe session as the API returns it. */
export const paidSession = (over = {}) => ({
  object: 'checkout.session',
  id: 'cs_test_a1B2c3D4e5F6g7H8i9',
  mode: 'payment',
  livemode: false,
  currency: 'usd',
  amount_total: 2900,
  payment_status: 'paid',
  metadata: { product: 'bnb' },
  customer_details: { email: 'Buyer@Example.com' },
  ...over,
});

/**
 * Stubs global fetch for Stripe and Resend. `state.session` is what Stripe
 * returns for a retrieve; `state.mail` collects what would have been emailed.
 */
export function stubNetwork(state = {}) {
  state.mail ??= [];
  state.stripeCalls ??= [];
  const fn = vi.fn(async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.stripe.com') {
      state.stripeCalls.push({ url: String(url), init });
      if (state.stripeDown) return new Response('boom', { status: 500 });
      if (init.method === 'POST') {
        return Response.json({ id: 'cs_test_new', url: 'https://checkout.stripe.com/c/pay/cs_test_new' });
      }
      const id = decodeURIComponent(u.pathname.split('/').pop());
      if (!state.session || state.session.id !== id) return Response.json({ error: { message: 'No such session' } }, { status: 404 });
      return Response.json(state.session);
    }
    if (u.hostname === 'api.resend.com') {
      if (state.mailDown) return new Response('no', { status: 500 });
      state.mail.push({ ...JSON.parse(init.body), auth: init.headers.authorization });
      return Response.json({ id: 'em_1' });
    }
    throw new Error('unexpected network call to ' + url);
  });
  vi.stubGlobal('fetch', fn);
  return state;
}

export const req = (path, { method = 'GET', cookie, origin = BASE, json, form } = {}) => {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (method === 'POST' && origin) headers.origin = origin;
  let body;
  if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  return new Request(BASE + path, { method, headers, body });
};

/** "bnb_access=..." from a Set-Cookie header, ready to send back. */
export const cookieFrom = (res) => (res.headers.get('set-cookie') || '').split(';')[0] || null;

/** The unlock link's token out of an email body. */
export const tokenFromMail = (mail) => decodeURIComponent(mail.text.match(/unlock\?t=([^\s]+)/)[1]);
