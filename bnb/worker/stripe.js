// Two Stripe calls, over fetch, no SDK: create a Checkout Session, and read one
// back. The read-back is the proof of payment; a session id arriving in a URL
// proves nothing until Stripe confirms it.

async function stripe(cfg, path, init = {}) {
  const res = await fetch(cfg.stripeBase + path, {
    ...init,
    headers: { authorization: `Bearer ${cfg.stripeKey}`, ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

export async function createCheckoutSession(cfg) {
  const form = new URLSearchParams({
    mode: 'payment',
    success_url: `${cfg.baseUrl}/api/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${cfg.baseUrl}/`,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': cfg.currency,
    'line_items[0][price_data][unit_amount]': String(cfg.priceCents),
    'line_items[0][price_data][product_data][name]': 'Built, Not Bought',
    'line_items[0][price_data][product_data][description]': 'The full playbook: all 11 principles, the built-in tools and the One-Page Playbook.',
    'metadata[product]': 'bnb',
  });
  // Stripe always asks for an email in payment mode. Nothing else is requested:
  // no shipping, no phone, and billing address stays at Stripe's default.
  const r = await stripe(cfg, '/v1/checkout/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  if (!r.ok || !r.body?.url) throw new Error(`stripe create session failed: ${r.status} ${r.body?.error?.message || ''}`);
  return r.body.url;
}

/**
 * Returns {state:'paid', email} | {state:'unpaid'} | {state:'invalid'} |
 * throws on a Stripe outage (so the caller can say "try again", not "refused").
 */
export async function verifyCheckoutSession(cfg, sessionId) {
  const r = await stripe(cfg, `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
  if (r.status === 404 || r.status === 400) return { state: 'invalid' };
  if (!r.ok) throw new Error(`stripe retrieve failed: ${r.status}`);
  const s = r.body;
  const genuine =
    s?.object === 'checkout.session' &&
    s.id === sessionId &&
    s.mode === 'payment' &&
    s.livemode === cfg.live &&
    s.metadata?.product === 'bnb' &&
    s.currency === cfg.currency &&
    s.amount_total === cfg.priceCents;
  if (!genuine) return { state: 'invalid' };
  if (s.payment_status !== 'paid') return { state: 'unpaid' };
  const email = String(s.customer_details?.email || s.customer_email || '').trim();
  if (!email) return { state: 'invalid' };
  return { state: 'paid', email };
}
