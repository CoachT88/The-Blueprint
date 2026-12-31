// Stripe purchase webhook.
//
// Writes a purchase into public.purchases and an entitlement into
// public.members on a verified payment, and revokes on a verified refund or
// dispute. Modelled on functions/api/kofi-webhook.js, which is already
// correct, so the two handlers behave the same way wherever they can.
//
// Required secrets. Cloudflare -> Workers & Pages -> the-blueprint ->
// Settings -> Variables and Secrets, every one of them marked Encrypt.
// THE WORKER, NOT A PAGES PROJECT: wrangler.jsonc sets main to
// src/worker.js, and that is what serves the site and routes to this file.
// README-DEPLOY.md has the full table.
//   SUPABASE_URL                - project URL
//   SUPABASE_SERVICE_ROLE_KEY   - Supabase -> Project Settings -> API
//   STRIPE_WEBHOOK_SECRET       - Stripe -> Developers -> Webhooks -> the
//                                 signing secret for THIS endpoint, whsec_...
//   STRIPE_PRICE_CENTS          - expected pre-tax amount, e.g. 9900
//   STRIPE_TEAM_PRICE_ID,
//   STRIPE_TEAM_PRICE_CENTS     - the same pair for the bundle (The Blueprint
//                                 plus Bedroom Athlete). Unset = there is no
//                                 bundle. See productRegistry
//   STRIPE_CURRENCY             - expected currency, e.g. usd
//   STRIPE_LIVEMODE             - 'true' in production, 'false' in test
//
// This endpoint hands out paid access, so it is only as trustworthy as the
// signature check below. Anyone on the internet can POST here.

/* Never log an email, a raw body, or a parsed event. This webhook carries
   the address of someone who just bought a sexual-health product, and
   request logs are the wrong place for that to live. Same helper, same
   reason, as the Ko-fi handler. */
function redactEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '<none>';
  const [user, domain] = email.split('@');
  return `${user.slice(0, 2)}***@${domain}`;
}

/* Compared in constant time so response latency cannot be used to recover
   the signature a character at a time. Identical in intent to tokensMatch
   in the Ko-fi handler. */
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* Deliberately not a full RFC validator. The job is to stop a verified but
   malformed payload writing junk into the table that grants paid access. */
function isPlausibleEmail(value) {
  return typeof value === 'string'
    && value.length >= 6 && value.length <= 254
    && /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(value);
}

const hex = (buf) => [...new Uint8Array(buf)]
  .map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * Verify Stripe's signature over the EXACT bytes received.
 *
 * Two things make this work and are easy to get wrong:
 *
 *   1. The signed payload is `${timestamp}.${rawBody}` where rawBody is the
 *      request body as sent. Parsing and re-serialising changes the bytes
 *      and the signature will never match, so the body is read once as text
 *      and the same string is used here and for JSON.parse.
 *   2. The header can carry several v1 signatures during a secret rotation.
 *      All of them are checked, so a rotation does not drop events.
 *
 * The timestamp tolerance is what stops a captured request being replayed
 * tomorrow. The payment_events table stops it being replayed within the
 * tolerance window.
 */
async function verifySignature(rawBody, header, secret, toleranceSeconds = 300) {
  if (typeof header !== 'string') return { ok: false, reason: 'no signature header' };

  let timestamp = null;
  const candidates = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2);
    if (k === 't') timestamp = v;
    else if (k === 'v1' && v) candidates.push(v);
  }
  if (!timestamp || !candidates.length) return { ok: false, reason: 'malformed signature header' };

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'malformed timestamp' };
  const age = Math.abs(Math.floor(Date.now() / 1000) - ts);
  if (age > toleranceSeconds) return { ok: false, reason: `timestamp outside tolerance (${age}s)` };

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${rawBody}`));
  const expected = hex(mac);

  for (const candidate of candidates) {
    if (constantTimeEqual(candidate, expected)) return { ok: true };
  }
  return { ok: false, reason: 'no signature matched' };
}

/* ── What is sold ─────────────────────────────────────────────────────────── */

/**
 * EVERY PRICE THAT BUYS THE BLUEPRINT, AND WHAT EACH ONE COSTS.
 *
 * Two Prices grant this app: The Blueprint on its own, and the bundle of The
 * Blueprint with Bedroom Athlete. Granting, refund and dispute ownership and
 * the return page all read this one list, so a Price cannot be sellable but
 * not refundable. That split is the failure to avoid: a refund that arrives
 * before its completion is dropped as "another product's" if its Price is
 * missing here, and the late completion then grants access to somebody whose
 * money has gone back.
 *
 * IDENTITY IS THE PRICE ID. The amount is a second check, made against the
 * matched Price's own figure, so $109 paid on the $99 Price is refused and so
 * is $99 paid on the bundle's.
 *
 * THE BUNDLE ENTRY DOES NOT DEPEND ON COMPLETE_TEAM_ENABLED. That flag closes
 * the bundle's checkout. Purchases already made must still be fulfilled,
 * refunded and disputed after it is switched off, so STRIPE_TEAM_PRICE_ID and
 * STRIPE_TEAM_PRICE_CENTS stay set once a bundle has been sold.
 *
 * ledgerProduct is what goes in purchases.product. Null for The Blueprint on
 * its own, whose rows are written exactly as they always were.
 */
export function productRegistry(env) {
  const cents = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const items = [{
    product: 'blueprint', ledgerProduct: null,
    priceId: env.STRIPE_PRICE_ID || null, cents: cents(env.STRIPE_PRICE_CENTS),
  }];
  /* The same id in both variables is a misconfiguration, and the standalone
     rules win: one Price can never have two amounts. */
  if (env.STRIPE_TEAM_PRICE_ID && env.STRIPE_TEAM_PRICE_ID !== env.STRIPE_PRICE_ID) {
    items.push({
      product: 'complete-team', ledgerProduct: 'complete-team',
      priceId: env.STRIPE_TEAM_PRICE_ID, cents: cents(env.STRIPE_TEAM_PRICE_CENTS),
    });
  }
  return items;
}

/** The registry entry for one Price id, or null. */
export const itemForPrice = (env, priceId) =>
  (priceId && productRegistry(env).find(i => i.priceId === priceId)) || null;

/**
 * The bundle's Price is configured and its amount is not, or is not a number.
 * Nothing about a bundle can be checked in that state, and "not this product"
 * would be a final answer to somebody who has paid. sessionBoughtOurPrice
 * throws for a bundle instead, so Stripe keeps resending until it is fixed.
 */
const isUnpricedBundle = (item) => item.ledgerProduct !== null && item.cents === null;

/* ── Supabase, service role ──────────────────────────────────────────────── */

const sbHeaders = (env, extra = {}) => ({
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
  ...extra,
});

/**
 * CLAIM AN EVENT FOR PROCESSING, AND SAY WHAT KIND OF DELIVERY THIS IS.
 *
 * The bug this replaces. The first version inserted the event id and treated
 * the insert as "handled". If a later write failed, the handler returned 500,
 * Stripe retried, the insert conflicted, the retry was read as a duplicate
 * and answered 200. The purchase was silently dropped with the customer's
 * money already taken, and nothing anywhere said so.
 *
 * So the row now carries a status. It is 'processing' until the work
 * finishes and only then 'done'.
 *
 *   'new'     first delivery, nobody has worked on it
 *   'retry'   a row exists and is still 'processing', so either a previous
 *             attempt failed partway or a concurrent delivery is in flight
 *   'done'    finished successfully before; skip and answer 200
 *
 * A 'retry' PROCEEDS. That is only safe because every write this handler
 * makes is idempotent, so here is that audit, operation by operation:
 *
 *   purchases insert    unique on (provider, provider_ref); a repeat is a
 *                       409 that recordPurchase reports rather than throws
 *   members upsert      resolution=merge-duplicates on email, so a repeat
 *                       writes the same row
 *   attachUid PATCH     filtered user_id=is.null and revoked_at=is.null, so
 *                       a repeat matches nothing
 *   purchases PATCH     sets the same status; only resolved_at drifts, and
 *                       only whether it is set is ever read, never its value
 *   revoke_if_unpaid    recomputes the whole decision from the ledger, so
 *                       calling it twice reaches the same verdict
 *   restore_if_paid     filtered revoked_at is not null, so a repeat matches
 *                       nothing
 *
 * Two concurrent deliveries both proceeding therefore converge on the same
 * state. A lease or an advisory lock would serialise them, and would also
 * mean a crashed holder blocks the event until the lease expires. Idempotent
 * writes are the stronger property, so they are the one relied on.
 */
async function claimEvent(env, event) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/payment_events`, {
    method: 'POST',
    headers: sbHeaders(env, { Prefer: 'return=representation' }),
    body: JSON.stringify([{ id: event.id, provider: 'stripe', type: event.type }]),
  });

  if (res.ok) {
    const rows = await res.json().catch(() => []);
    if (Array.isArray(rows) && rows.length === 1) return 'new';
    throw new Error('payment_events insert returned no row');
  }

  if (res.status !== 409) {
    throw new Error(`payment_events insert failed: ${res.status}`);
  }

  /* Conflict. Read the existing row to find out whether the earlier attempt
     finished. */
  const look = await fetch(
    `${env.SUPABASE_URL}/rest/v1/payment_events`
    + `?id=eq.${encodeURIComponent(event.id)}&select=status,attempts`,
    { headers: sbHeaders(env) });
  if (!look.ok) throw new Error(`payment_events read failed: ${look.status}`);
  const rows = await look.json().catch(() => []);
  const row = Array.isArray(rows) && rows.length ? rows[0] : null;
  if (!row) throw new Error('payment_events conflicted but the row is absent');

  if (row.status === 'done') return 'done';

  /* Still 'processing'. Count the attempt and carry on. */
  await fetch(
    `${env.SUPABASE_URL}/rest/v1/payment_events?id=eq.${encodeURIComponent(event.id)}`,
    {
      method: 'PATCH',
      headers: sbHeaders(env, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ attempts: (Number(row.attempts) || 1) + 1 }),
    }).catch(() => { /* a lost counter must not stop the work */ });

  return 'retry';
}

/** The work finished. Nothing will process this event again. */
async function completeEvent(env, id) {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/payment_events?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: sbHeaders(env, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ status: 'done', completed_at: new Date().toISOString() }),
    });
  if (!res.ok) {
    /* The work is done and only the bookkeeping failed. Throwing here would
       turn a success into a 500 and invite a retry that redoes idempotent
       work for no reason, so it is logged and swallowed. The row stays
       'processing', and a retry would re-run harmlessly. */
    console.error(`Stripe: could not mark ${id} done, status ${res.status}`);
  }
}

/**
 * The work failed. Record why, leave the row 'processing' so a retry is
 * allowed to proceed, and let the caller answer 500 so Stripe sends one.
 */
async function failEvent(env, id, message) {
  try {
    await fetch(
      `${env.SUPABASE_URL}/rest/v1/payment_events?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: sbHeaders(env, { Prefer: 'return=minimal' }),
        /* Truncated, and it is an error string from our own code rather than
           an upstream body, so it carries no customer detail. */
        body: JSON.stringify({ last_error: String(message || '').slice(0, 500) }),
      });
  } catch (e) { /* diagnosis is best effort */ }
}

/** The ledger row for one transaction reference, or null. */
async function findPurchase(env, ref, extra = '') {
  const q = `provider=eq.stripe&provider_ref=eq.${encodeURIComponent(ref)}`
    + `&select=id,status,email${extra}`;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/purchases?${q}`,
    { headers: sbHeaders(env) });
  if (!res.ok) throw new Error(`purchases read failed: ${res.status}`);
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

/**
 * Insert one ledger row, tagged with its product when it has a tag.
 *
 * purchases.product arrives in 20261231090000_purchase_product.sql, and code
 * reaches production before a migration does. An insert that names a column
 * the database does not have is refused whole, so a paying customer would get
 * nothing over a label. If the column is missing the row is written without
 * it, loudly: access depends on the address and the status, never on the tag.
 */
async function insertPurchase(env, row, product) {
  const insert = (r) => fetch(`${env.SUPABASE_URL}/rest/v1/purchases`, {
    method: 'POST',
    headers: sbHeaders(env, { Prefer: 'return=minimal' }),
    body: JSON.stringify([r]),
  });
  if (!product) return insert(row);

  const res = await insert({ ...row, product });
  if (res.status !== 400) return res;
  const error = await res.json().catch(() => null);
  /* PostgREST's "no such column in the schema cache", and Postgres's own. */
  if (!error || (error.code !== 'PGRST204' && error.code !== '42703')) return res;
  console.error('Stripe: purchases.product does not exist, so this purchase is'
    + ` recorded WITHOUT its product (${product}). Apply 20261231090000_purchase_product.sql.`);
  return insert(row);
}

/**
 * Record a paid purchase, and say what was already on file.
 *
 * OUT OF ORDER DELIVERY IS THE REASON THIS RETURNS A STATUS RATHER THAN A
 * BOOLEAN. Stripe does not guarantee ordering, so charge.refunded can arrive
 * before the checkout.session.completed that created the charge. When it
 * does, the refund handler records the refund against this reference with a
 * null address, and the completion then arrives for a transaction the ledger
 * already knows was refunded. Granting access on that completion would hand
 * the app to somebody who has their money back.
 *
 *   'inserted'  first time; a paid purchase now exists
 *   'paid'      already recorded as paid, which is an ordinary replay
 *   other       already recorded as refunded or disputed: DO NOT GRANT
 */
async function recordPurchase(env, { ref, email, amountCents, currency, product = null }) {
  const res = await insertPurchase(env, {
    provider: 'stripe', provider_ref: ref, email,
    amount_cents: amountCents, currency, status: 'paid',
  }, product);
  if (res.ok) return 'inserted';
  if (res.status !== 409) throw new Error(`purchases insert failed: ${res.status}`);

  const existing = await findPurchase(env, ref);
  if (!existing) throw new Error('purchases conflicted but the row is absent');

  /* An out-of-order refund recorded this reference without an address,
     because a charge object does not reliably carry one. Fill it in now that
     the completion has supplied it, so revoke_if_unpaid can see this
     transaction when it counts what the address has paid for. */
  if (!existing.email && email) {
    const filled = await fetch(
      `${env.SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(existing.id)}`, {
        method: 'PATCH',
        headers: sbHeaders(env, { Prefer: 'return=minimal' }),
        body: JSON.stringify({ email, amount_cents: amountCents, currency }),
      }).catch(() => null);
    /* Best effort when the status refuses access anyway. A PAID row left
       without its address would count as nothing paid when the grant is
       checked at the end, so that is retried instead. */
    if (existing.status === 'paid' && !(filled && filled.ok)) {
      throw new Error('purchases address update failed on a paid row');
    }
  }

  return existing.status;
}

/**
 * Record a refund or dispute for a transaction the ledger has never seen.
 *
 * This happens when Stripe delivers out of order. The refund is real, so
 * recording it invents nothing; the address is genuinely unknown at this
 * point, which is why purchases.email is nullable. The later completion
 * fills the address in and is refused access by the status recorded here.
 *
 * The alternative, acknowledging the refund and moving on, is what the
 * previous version did, and it ended with a refunded customer holding
 * access and nothing in the system disagreeing.
 */
async function recordUnmatchedResolution(env, { ref, status, email, amountCents, currency, product = null }) {
  const res = await insertPurchase(env, {
    provider: 'stripe', provider_ref: ref, email: email || null,
    amount_cents: amountCents ?? null, currency: currency || null,
    status, resolved_at: new Date().toISOString(),
  }, product);
  if (res.ok) return true;
  if (res.status === 409) return false;   // raced with the completion
  throw new Error(`unmatched ${status} insert failed: ${res.status}`);
}

/**
 * The entitlement, written exactly the way the Ko-fi handler writes it.
 *
 * user_id is NOT sent here even when one is known. The comment in
 * kofi-webhook.js explains why and it applies unchanged: merge-duplicates
 * would overwrite a user_id that a claim had already attached, and a repeat
 * purchase would silently move a live entitlement onto a different account.
 */
async function upsertMember(env, email) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/members`, {
    method: 'POST',
    headers: sbHeaders(env, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify([{ email }]),
  });
  if (!res.ok) throw new Error(`members upsert failed: ${res.status}`);
}

/**
 * Attach identity to a row nobody owns yet.
 *
 * The user_id=is.null filter is what makes this unable to steal: if a claim
 * or an earlier webhook already attached someone, the PATCH matches no rows
 * and changes nothing. revoked_at=is.null so a revoked row is not revived
 * by a stale attach.
 *
 * Best effort. A failure here never fails the webhook, because the purchase
 * is already recorded and claim_membership() still works.
 */
async function attachUid(env, email, uid) {
  try {
    const q = `email=eq.${encodeURIComponent(email)}&user_id=is.null&revoked_at=is.null`;
    await fetch(`${env.SUPABASE_URL}/rest/v1/members?${q}`, {
      method: 'PATCH',
      headers: sbHeaders(env, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ user_id: uid, claimed_at: new Date().toISOString() }),
    });
  } catch (e) {
    /* Swallowed on purpose. Stripe must not retry a recorded purchase
       because an optimisation failed. */
  }
}

/** Exactly one CONFIRMED auth user for this address, or null. */
async function findSoleAuthUser(env, email) {
  try {
    const url = `${env.SUPABASE_URL}/auth/v1/admin/users?per_page=2&filter=`
      + encodeURIComponent(email);
    const res = await fetch(url, { headers: sbHeaders(env) });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    const users = Array.isArray(body) ? body
      : (body && Array.isArray(body.users) ? body.users : null);
    if (!users) return null;
    /* The filter is a server-side search, so re-check the address exactly
       and only accept a CONFIRMED one: an unconfirmed address proves nothing
       and anybody can type it at signup. */
    const exact = users.filter(u => u && typeof u.email === 'string'
      && u.email.toLowerCase() === email.toLowerCase()
      && (u.email_confirmed_at || u.confirmed_at));
    return exact.length === 1 ? exact[0].id : null;
  } catch (e) {
    return null;
  }
}

/**
 * Move a purchase to refunded, disputed, or back to paid.
 *
 * A FULL REFUND IS FINAL FOR ITS PAYMENT. Only a refund may write over any
 * status; a dispute, or a dispute won, moves a row only from paid or
 * disputed. Without that a dispute overwrote 'refunded', and winning it then
 * wrote 'paid' and gave a refunded buyer the app back. The rule is a filter
 * on the update itself, so nothing can change the row between a check and
 * the write. Each filter also admits the status it writes, because a retry
 * of an event that failed halfway finds the row already moved.
 *
 *   email     the address on the row that was moved, or on the refunded row
 *             that was left alone; null when unknown or when nothing matched
 *   refunded  true when the row was left alone because it is refunded
 *   won       true when a late withdrawal left it alone, as below
 *
 * A WITHDRAWAL REPORTED AFTER THE WIN IS OLD NEWS. Stripe can deliver or
 * retry charge.dispute.funds_withdrawn after the dispute it belongs to was
 * won, and marking the row disputed then would lock out a buyer who won, with
 * no later event to let them back in. So with `withdrawal` a paid row moves
 * only if resolved_at is null. A completion leaves it null and only a win
 * writes paid with it set. An opened or lost dispute is not held to this, so
 * a second dispute on the same payment still ends access.
 *
 * A filtered update that matched nothing cannot say why, so the row is read
 * on that path only. Any other row that read finds was written a moment ago
 * and is reported as no match: a dispute's own insert then conflicts and
 * settles it, and a win logs it for review.
 */
async function resolvePurchase(env, ref, status, withdrawal = false) {
  const from = withdrawal
    ? '&or=(status.eq.disputed,and(status.eq.paid,resolved_at.is.null))'
    : '&status=in.(paid,disputed)';
  const q = `provider=eq.stripe&provider_ref=eq.${encodeURIComponent(ref)}`
    + (status === 'refunded' ? '' : from);
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/purchases?${q}`, {
    method: 'PATCH',
    headers: sbHeaders(env, { Prefer: 'return=representation' }),
    body: JSON.stringify({ status, resolved_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`purchases update failed: ${res.status}`);
  const rows = await res.json().catch(() => []);
  if (Array.isArray(rows) && rows.length) return { email: rows[0].email, refunded: false };
  if (status === 'refunded') return { email: null, refunded: false };

  const existing = await findPurchase(env, ref, withdrawal ? ',resolved_at' : '');
  const refunded = Boolean(existing) && existing.status === 'refunded';
  if (refunded) {
    console.log(`Stripe: ${ref} is already fully refunded, so it was not marked ${status}`);
  }
  const won = withdrawal && Boolean(existing) && existing.status === 'paid'
    && Boolean(existing.resolved_at);
  if (won) {
    console.log(`Stripe: the dispute on ${ref} was already won, so a late withdrawal changed nothing`);
  }
  return { email: refunded ? existing.email : null, refunded, won };
}

const rpc = async (env, fn, args) => {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: sbHeaders(env), body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${fn} failed: ${res.status}`);
  return res.json().catch(() => null);
};

/**
 * Call revoke_if_unpaid and say, in the log, which rule decided.
 *
 * The function returns text rather than a boolean so this can tell apart
 * four different outcomes that all look like "nothing exploded":
 *
 *   revoked      no paid purchase remains and the entitlement is from the
 *                ledger era, so access ended
 *   kept_paid    another paid purchase stands. This is the man who bought
 *                twice and refunded once, and he keeps what he paid for.
 *   kept_legacy  the entitlement predates the ledger, so its payment history
 *                is unknown and automation does not get to end it. LOUD,
 *                because it is the one outcome a human should look at.
 *   no_member    no entitlement row for that address at all
 */
async function describeRevocation(env, email, cause, known = null) {
  const verdict = known || await rpc(env, 'revoke_if_unpaid', { p_email: email });
  const who = redactEmail(email);

  if (verdict === 'kept_legacy') {
    console.error(
      `Stripe: ${cause} for ${who} did NOT revoke: this entitlement predates`
      + ' the purchase ledger, so its payment history is unknown. Decide by'
      + ' hand whether access should end.');
    return `${cause}, legacy entitlement kept for review`;
  }
  if (verdict === 'kept_paid') {
    console.log(`Stripe: ${cause} for ${who}, another paid purchase stands,`
      + ' access continues');
    return `${cause}, another purchase stands`;
  }
  if (verdict === 'revoked') {
    console.log(`Stripe: ${cause} for ${who}, access revoked`);
    return `${cause}, access revoked`;
  }
  if (verdict === 'no_member') {
    console.error(`Stripe: ${cause} for ${who} matched no entitlement, needs review`);
    return `${cause}, no entitlement found`;
  }
  /* An unrecognised verdict means the function changed and this did not.
     Throwing puts the event back in the retry path rather than logging a
     shrug and marking it done. */
  throw new Error(`revoke_if_unpaid returned an unknown verdict: ${verdict}`);
}

/**
 * THE LAST STEP OF EVERY GRANT: is this address still owed access?
 *
 * A refund or dispute can land after the grant put the purchase in the ledger
 * and before it wrote the member. That event finds nobody to revoke and
 * finishes, and the member write then hands over the app. Asking once more
 * after the member exists closes it: whichever of the two comes second sees
 * what the other did. A failure throws, so the event is retried.
 *
 * Returns null, and says nothing, when access stands.
 */
async function revokeIfNoLongerPaid(env, email) {
  const verdict = await rpc(env, 'revoke_if_unpaid', { p_email: email });
  if (verdict === 'kept_paid' || verdict === 'no_member') return null;
  return describeRevocation(env, email, 'refund or dispute during the grant', verdict);
}

/**
 * A refund or dispute whose own insert found the row already there.
 *
 * Its first update matched nothing, so the row appeared in between. If the
 * completion wrote it, the row says 'paid' and the buyer is being given
 * access, so the resolution and the revocation are run again now that there
 * is something to match. Returns the outcome, or null when the row carries no
 * address yet: that is an earlier out-of-order event, already noted. A row
 * that turns out to be refunded is left alone.
 *
 * Finding no member here means the completion has recorded the purchase and
 * has not written the member yet. Finishing would let it grant access after
 * this event is done, so it throws and Stripe's retry revokes.
 */
async function resolveRacedCompletion(env, ref, status, cause, withdrawal = false) {
  const { email, refunded, won } = await resolvePurchase(env, ref, status, withdrawal);
  if (refunded) return `${cause} on a refunded purchase, nothing changed`;
  if (won) return 'withdrawal for a dispute already won, nothing changed';
  if (!email) return null;
  const outcome = await describeRevocation(env, email, cause);
  if (outcome === `${cause}, no entitlement found`) {
    throw new Error(`${cause} raced its completion before the member was written`);
  }
  return outcome;
}

/**
 * CONFIRM THE SESSION ACTUALLY BOUGHT ONE OF OUR PRICES, AND SAY WHICH.
 *
 * The amount check alone is a proxy for product identity, and a weak one:
 * any payment to this account at exactly the configured amount would satisfy
 * it, including a Payment Link made in the dashboard for something else.
 *
 * line_items is not in the webhook payload, so it is fetched. The session id
 * comes from a signature-verified body, and the answer comes from Stripe
 * rather than from anything the browser sent.
 *
 * This is what stops a Price change silently widening what counts as a paid
 * purchase. Change the Price in the dashboard and this check fails against
 * the configured STRIPE_PRICE_ID until the Worker secret is updated too; the
 * amount check then fails until STRIPE_PRICE_CENTS is updated as well. Both
 * failures refuse access rather than granting it.
 *
 * A yes carries `item`, the registry entry that matched. The caller holds the
 * session to THAT entry's amount.
 */
const stripeHeaders = (env) => ({
  Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
  /* Omitted unless STRIPE_API_VERSION is set, so the account's own
     default applies. Pinning a version the account cannot serve would
     fail every call, and the fields this code reads (mode,
     payment_status, amount_subtotal, amount_total, currency,
     payment_intent, client_reference_id, customer_details.email) have
     been stable across versions for years. Set the variable only to
     match a webhook endpoint deliberately pinned in the dashboard. */
  ...(env.STRIPE_API_VERSION ? { 'Stripe-Version': env.STRIPE_API_VERSION } : {}),
});

async function sessionBoughtOurPrice(env, sessionId, { strict = false } = {}) {
  if (!env.STRIPE_SECRET_KEY) return { ok: false, why: 'STRIPE_SECRET_KEY is not configured' };
  const known = productRegistry(env).map(i => i.priceId).filter(Boolean);
  if (!known.length) return { ok: false, why: 'STRIPE_PRICE_ID is not configured' };

  const res = await fetch(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/line_items?limit=10`,
    { headers: stripeHeaders(env) });
  if (!res.ok) {
    /* Thrown rather than refused, so the event stays retryable. A transient
       Stripe error must not permanently deny a real purchase. */
    throw new Error(`line_items read failed: ${res.status}`);
  }
  const body = await res.json().catch(() => null);
  const items = body && Array.isArray(body.data) ? body.data : null;
  if (!items) throw new Error('line_items response had no data array');

  /* STRICT, for the ownership check behind refunds and disputes only. There a
     "no" discards the event for good, so only a COMPLETE answer may say no:
     the whole list (has_more false), at least one item, and every item with a
     price id and an integer quantity. Anything less is a failure to check,
     thrown so the event is retried. The purchase path keeps its existing
     behaviour; strict is passed there only to look for an unpriced bundle,
     where a "no" is just as final. */
  if (strict) {
    if (body.has_more !== false) throw new Error('line_items answer was incomplete: has_more was not false');
    if (items.length === 0) throw new Error('line_items answer listed no items');
    if (items.some(it => !it || !it.price || typeof it.price.id !== 'string' || !Number.isInteger(it.quantity))) {
      throw new Error('line_items answer had an item without a price id or an integer quantity');
    }
  }

  if (items.length !== 1) {
    return { ok: false, why: `session had ${items.length} line items, expected 1` };
  }
  const priceId = items[0].price && items[0].price.id;
  const item = itemForPrice(env, priceId);
  if (!item) {
    return { ok: false, why: `line item price was ${priceId}, expected ${known.join(' or ')}` };
  }
  if (items[0].quantity !== 1) {
    return { ok: false, why: `quantity was ${items[0].quantity}, expected 1` };
  }
  if (isUnpricedBundle(item)) {
    throw new Error('STRIPE_TEAM_PRICE_CENTS is not configured, so this bundle payment cannot be checked;'
      + ' set it and Stripe\'s next retry will be processed');
  }
  return { ok: true, item };
}

/**
 * DOES THIS PAYMENT BELONG TO THE BLUEPRINT?
 *
 * Stripe sends every event on the account to every endpoint subscribed to its
 * type. Another product sold on the same account (Bedroom Athlete today) has
 * its refunds and disputes delivered here too, and to this handler they look
 * exactly like an out-of-order Blueprint refund: a reference the ledger has
 * never seen. Recording them wrote another product's customer into this
 * ledger, and a won dispute then flipped that row to 'paid', restored a
 * revoked member with the same address, and made revoke_if_unpaid answer
 * kept_paid for a later genuine Blueprint refund.
 *
 * So before a refund or dispute may write a row the ledger has never seen, or
 * a won dispute may restore anything, ownership is proven the same way a
 * completion proves it: find the Checkout Session that created this
 * PaymentIntent and require it to have bought one of the Prices in
 * productRegistry, quantity one. The bundle is one of them, because it grants
 * The Blueprint and so its refund has to take The Blueprint back.
 *
 *   { ok: true, item }    a purchase that includes The Blueprint
 *   { ok: false, why }    Stripe says it is not: no Checkout Session at all,
 *                         or a session that bought something else
 *   throws                ownership could not be established (Stripe error,
 *                         malformed or incomplete answer, a session for another
 *                         payment, missing configuration). Nothing is
 *                         written and the event stays retryable, because
 *                         guessing in either direction is wrong: a guess of
 *                         "ours" contaminates the ledger, a guess of "not
 *                         ours" drops a genuine out-of-order refund.
 *
 * KNOWN LIMIT, DOCUMENTED RATHER THAN HANDLED: ownership is the CURRENT
 * STRIPE_PRICE_ID and STRIPE_TEAM_PRICE_ID. If a Price is ever changed, a won
 * dispute on a purchase made at the old Price is answered "not ours" and must
 * be restored by hand.
 * See README-DEPLOY.md, STRIPE_PRICE_ID.
 */
async function paymentIntentBoughtOurPrice(env, paymentIntentId) {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) {
    throw new Error('cannot check product ownership: STRIPE_SECRET_KEY or STRIPE_PRICE_ID is not configured');
  }
  const res = await fetch(
    `https://api.stripe.com/v1/checkout/sessions?payment_intent=${encodeURIComponent(paymentIntentId)}&limit=2`,
    { headers: stripeHeaders(env) });
  if (!res.ok) throw new Error(`checkout session lookup failed: ${res.status}`);
  const body = await res.json().catch(() => null);
  /* Only a complete list can say "no session": a list object, its data, and
     has_more false. Anything else is a failure to check. */
  if (!body || body.object !== 'list' || !Array.isArray(body.data) || body.has_more !== false) {
    throw new Error('checkout session lookup answer was incomplete');
  }
  const sessions = body.data;
  if (sessions.length === 0) return { ok: false, why: 'no Checkout Session created this payment' };
  if (sessions.length > 1) {
    throw new Error(`checkout session lookup returned ${sessions.length} sessions for one payment`);
  }
  /* The session must be for THIS payment. Were the filter ever ignored, the
     list would hold some other session, and judging that one could file
     another product's refund as ours. */
  const s = sessions[0];
  const sessionPi = s && (typeof s.payment_intent === 'string' ? s.payment_intent
    : (s.payment_intent && s.payment_intent.id));
  if (!s || typeof s.id !== 'string' || sessionPi !== paymentIntentId) {
    throw new Error('checkout session lookup returned a session for a different or unknown payment');
  }
  return sessionBoughtOurPrice(env, s.id, { strict: true });
}

/* ── Product identity ────────────────────────────────────────────────────── */

/**
 * The rule carried over from the Ko-fi handler: no verified product
 * identity, no access. A payment to this Stripe account for something else
 * must not unlock the app.
 *
 * Three checks, all from Stripe's own numbers rather than from anything the
 * browser sent:
 *
 *   mode            must be a one-time payment, not a subscription
 *   payment_status  must be paid, so an async method still pending is not
 *                   treated as a purchase
 *   amount          must equal the configured price BEFORE tax
 *
 * Called twice. First with no `item`, before Stripe is asked anything: is this
 * the amount of ANY product sold here? That turns most of another product's
 * sales away without a request. Then with the item the line items proved:
 * is it THAT Price's amount? Only the second answer may grant.
 *
 * amount_subtotal is used in preference to amount_total because Stripe Tax
 * adds to the total, so comparing the total would break the moment tax is
 * enabled. Subtotal is absent on some session shapes, in which case the
 * total is the only number available and is used instead.
 *
 * The amount is never enough on its own. sessionBoughtOurPrice establishes
 * which Price was bought.
 */
function notAPurchase(session, env, item = null) {
  if (!session || typeof session !== 'object') return 'session was not an object';
  if (session.mode !== 'payment') return `mode was ${session.mode}`;
  if (session.payment_status !== 'paid') return `payment_status was ${session.payment_status}`;

  const expected = (item ? [item] : productRegistry(env)).map(i => i.cents).filter(c => c !== null);
  if (!expected.length) {
    return `${item && item.ledgerProduct ? 'STRIPE_TEAM_PRICE_CENTS' : 'STRIPE_PRICE_CENTS'} is not configured`;
  }

  const amount = Number.isFinite(session.amount_subtotal)
    ? session.amount_subtotal : session.amount_total;
  if (!expected.includes(amount)) return `amount was ${amount}, expected ${expected.join(' or ')}`;

  const currency = (env.STRIPE_CURRENCY || 'usd').toLowerCase();
  if (String(session.currency || '').toLowerCase() !== currency) {
    return `currency was ${session.currency}, expected ${currency}`;
  }
  return null;
}

/* A charge sometimes carries an address and often does not, which is why an
   out-of-order refund may record a null one. */
const chargeEmail = (c) => (c && c.billing_details && c.billing_details.email)
  || (c && c.receipt_email) || null;

const sessionEmail = (s) =>
  (s.customer_details && s.customer_details.email) || s.customer_email || null;

/**
 * A dispute has taken the money back. Mark the purchase disputed and end
 * access unless another paid purchase stands. Returns the outcome.
 *
 * Shared by the three events that say so: a chargeback opened, its funds
 * withdrawn, and a dispute lost. They describe one fact and may all arrive,
 * so each is a repeat of the others.
 */
async function disputeTookTheMoney(env, obj, ref, withdrawal = false) {
  const { email, refunded, won } = await resolvePurchase(env, ref, 'disputed', withdrawal);
  if (refunded) return 'dispute on a refunded purchase, nothing changed';
  if (won) return 'withdrawal for a dispute already won, nothing changed';
  if (!email) {
    const ours = await paymentIntentBoughtOurPrice(env, ref);
    if (!ours.ok) {
      console.error(`Stripe: dispute for ${ref} is not this product (${ours.why}); nothing written`);
      return 'dispute for another product, nothing written';
    }
    const noted = await recordUnmatchedResolution(env, {
      ref, status: 'disputed', email: chargeEmail(obj),
      amountCents: obj.amount ?? null,
      currency: String(obj.currency || '').toLowerCase() || null,
      product: ours.item.ledgerProduct,
    });
    const raced = noted ? null
      : await resolveRacedCompletion(env, ref, 'disputed', 'dispute', withdrawal);
    if (raced) return raced;
    console.error('Stripe: dispute arrived before its completion;'
      + ` recorded against ${ref} so the completion cannot grant access`
      + ` (newRow=${noted})`);
    return 'dispute recorded ahead of its completion';
  }
  return await describeRevocation(env, email, 'dispute');
}

/* ── Handler ─────────────────────────────────────────────────────────────── */

export async function onRequestPost({ request, env }) {
  /* Missing config is a refusal, not a free pass. The Ko-fi handler learned
     this the hard way: a check that only runs when its secret happens to be
     set is a lock that unlocks itself when you lose the key. */
  if (!env.STRIPE_WEBHOOK_SECRET) {
    console.error('Stripe: STRIPE_WEBHOOK_SECRET is not configured; refusing');
    return new Response('Service unavailable', { status: 503 });
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Stripe: Supabase credentials are not configured; refusing');
    return new Response('Service unavailable', { status: 503 });
  }

  /* Read once. The signature covers these exact bytes. */
  let rawBody;
  try {
    rawBody = await request.text();
  } catch (e) {
    console.error('Stripe: could not read the request body');
    return new Response('Bad Request', { status: 400 });
  }

  const verdict = await verifySignature(
    rawBody, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET);
  if (!verdict.ok) {
    console.error('Stripe: signature rejected -', verdict.reason);
    return new Response('Unauthorized', { status: 401 });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch (e) {
    console.error('Stripe: signed body was not JSON');
    return new Response('Bad Request', { status: 400 });
  }
  if (!event || typeof event !== 'object' || typeof event.id !== 'string') {
    console.error('Stripe: event had no id');
    return new Response('Bad Request', { status: 400 });
  }

  /* A test-mode event must never write a live entitlement, and the reverse
     is just as wrong. Compared explicitly rather than inferred from the key,
     so a misrouted endpoint is refused rather than silently honoured. */
  const expectLive = String(env.STRIPE_LIVEMODE || '').toLowerCase() === 'true';
  if (Boolean(event.livemode) !== expectLive) {
    console.error(`Stripe: livemode mismatch, event=${event.livemode} expected=${expectLive}`);
    return new Response('Unauthorized', { status: 401 });
  }

  let claim;
  try {
    claim = await claimEvent(env, event);
  } catch (e) {
    /* The gate itself failed, so we cannot tell a first delivery from a
       repeat. 500 makes Stripe retry, which is the safe direction: a repeat
       delivery against a working gate beats a purchase silently dropped. */
    console.error('Stripe: could not claim the event -', e.message);
    return new Response('Internal error', { status: 500 });
  }

  if (claim === 'done') {
    /* Finished successfully before. 200 so Stripe stops retrying. */
    console.log(`Stripe: event ${event.id} (${event.type}) already completed`);
    return new Response('OK', { status: 200 });
  }
  if (claim === 'retry') {
    /* Loud, because it means an earlier attempt took the customer's money
       and did not finish granting access. The work below repeats safely. */
    console.error(`Stripe: RETRYING ${event.id} (${event.type}),`
      + ' an earlier attempt did not finish');
  }

  const obj = (event.data && event.data.object) || {};

  /* Every terminal outcome goes through here, so an event is marked done
     exactly once and 'processing' means only "unfinished". A decision not to
     grant access is still a finished decision: re-evaluating it on every
     retry for three days would be noise, not safety. */
  const finish = async (reason) => {
    await completeEvent(env, event.id);
    if (reason) console.log(`Stripe: ${event.type} -> ${reason}`);
    return new Response('OK', { status: 200 });
  };

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const reason = notAPurchase(obj, env);
        if (reason) {
          /* Without the bundle's amount, a paid bundle looks like any other
             product's sale. Ask what was bought: this throws if it was one. */
          if (productRegistry(env).some(isUnpricedBundle)
              && obj.mode === 'payment' && obj.payment_status === 'paid') {
            await sessionBoughtOurPrice(env, obj.id, { strict: true });
          }
          /* Verified as genuinely from Stripe, and not a purchase of this
             product. Logged at error level because if a real purchase ever
             lands here that line is the only thing that will say so. */
          console.error('Stripe: verified session did not grant access -', reason);
          return finish('not this product');
        }

        /* Product identity from Stripe's own record of what was bought,
           not from the amount alone. */
        const bought = await sessionBoughtOurPrice(env, obj.id);
        if (!bought.ok) {
          console.error('Stripe: verified session did not buy this product -', bought.why);
          return finish('wrong price or product');
        }
        const mismatch = notAPurchase(obj, env, bought.item);
        if (mismatch) {
          console.error(`Stripe: verified session bought ${bought.item.product} at the wrong amount -`, mismatch);
          return finish('wrong amount for this price');
        }

        const email = sessionEmail(obj);
        if (!isPlausibleEmail(email)) {
          console.error('Stripe: paid session carried no usable address');
          return finish('no usable address');
        }

        const ref = typeof obj.payment_intent === 'string'
          ? obj.payment_intent : obj.id;

        const recorded = await recordPurchase(env, {
          ref, email,
          amountCents: Number.isFinite(obj.amount_subtotal)
            ? obj.amount_subtotal : obj.amount_total,
          currency: String(obj.currency || '').toLowerCase(),
          product: bought.item.ledgerProduct,
        });

        /* OUT OF ORDER DELIVERY. The ledger already knows this transaction
           was refunded or disputed, because that event arrived first. The
           money is back with the buyer, so a stale completion must not hand
           over the app. */
        if (recorded !== 'inserted' && recorded !== 'paid') {
          console.error(
            `Stripe: completion for ${redactEmail(email)} REFUSED, the ledger`
            + ` already records this transaction as ${recorded}.`
            + ' An out-of-order refund or dispute arrived first.');
          /* An earlier attempt at this event may have written the member and
             then failed before its last check. */
          if (claim === 'retry') await revokeIfNoLongerPaid(env, email);
          return finish(`stale completion, already ${recorded}`);
        }

        await upsertMember(env, email);

        /* REPURCHASE AFTER REFUND. A revoked row keeps revoked_at set, and
           both attachUid and claim_membership refuse a revoked row, so
           without this a man who was refunded and bought again would pay and
           stay locked out. restore_if_paid clears the mark only after
           counting at least one paid purchase in the ledger, so the decision
           rests on verified payment state rather than on this event. */
        const restored = await rpc(env, 'restore_if_paid', { p_email: email });

        /* client_reference_id is the uid of a buyer who was signed in when
           the session was created. When we have it we never had to infer
           identity from the address, so a buyer paying with a different
           address still activates. */
        const uid = typeof obj.client_reference_id === 'string'
          && obj.client_reference_id.length >= 32
          ? obj.client_reference_id
          : await findSoleAuthUser(env, email);
        if (uid) await attachUid(env, email, uid);

        console.log(`Stripe: purchase recorded for ${redactEmail(email)}`
          + `, attached=${Boolean(uid)}, revocationCleared=${restored}`);
        const ended = await revokeIfNoLongerPaid(env, email);
        if (ended) return finish(ended);
        return finish('access granted');
      }

      case 'charge.refunded': {
        /* A PARTIAL refund does not revoke. A goodwill refund of part of the
           price must not cut someone off, and guessing at a threshold inside
           a webhook is how that goes wrong. Flagged for a human instead. */
        if (obj.amount_refunded !== obj.amount) {
          console.error('Stripe: PARTIAL refund, access left in place, needs review'
            + ` - charge ${obj.id} refunded ${obj.amount_refunded} of ${obj.amount}`);
          return finish('partial refund, access kept');
        }
        const ref = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
        if (!ref) {
          console.error('Stripe: refund carried no payment_intent, needs review');
          return finish('refund without a reference');
        }
        const { email } = await resolvePurchase(env, ref, 'refunded');
        if (!email) {
          /* Either another product's refund or an out-of-order Blueprint
             one. Only the second may be recorded. */
          const ours = await paymentIntentBoughtOurPrice(env, ref);
          if (!ours.ok) {
            console.error(`Stripe: refund for ${ref} is not this product (${ours.why}); nothing written`);
            return finish('refund for another product, nothing written');
          }
          /* Out of order: the completion has not arrived yet. Record the
             refund against this reference so the completion, when it
             lands, is refused rather than granting access to someone whose
             money has been returned. */
          const noted = await recordUnmatchedResolution(env, {
            ref, status: 'refunded', email: chargeEmail(obj),
            amountCents: obj.amount ?? null,
            currency: String(obj.currency || '').toLowerCase() || null,
            product: ours.item.ledgerProduct,
          });
          const raced = noted ? null
            : await resolveRacedCompletion(env, ref, 'refunded', 'refund');
          if (raced) return finish(raced);
          console.error('Stripe: refund arrived before its completion;'
            + ` recorded against ${ref} so the completion cannot grant access`
            + ` (newRow=${noted})`);
          return finish('refund recorded ahead of its completion');
        }
        return finish(await describeRevocation(env, email, 'refund'));
      }

      /* funds_withdrawn is what reports an inquiry that became a chargeback,
         since its created event came while it was still an inquiry. It
         arrives only if the endpoint in Stripe is subscribed to it. */
      case 'charge.dispute.funds_withdrawn':
      case 'charge.dispute.created': {
        const ref = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
        /* AN INQUIRY IS NOT A CHARGEBACK. The bank is asking a question and no
           money has moved, so the buyer has still paid. */
        if (event.type === 'charge.dispute.created' && String(obj.status).startsWith('warning_')) {
          console.log(`Stripe: dispute inquiry on ${ref}, status ${obj.status}, no money has moved, access kept`);
          return finish('inquiry, access kept');
        }
        if (!ref) return finish('dispute without a reference');
        return finish(await disputeTookTheMoney(env, obj, ref,
          event.type === 'charge.dispute.funds_withdrawn'));
      }

      case 'charge.dispute.closed': {
        const ref = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
        if (!ref) return finish('dispute close without a reference');
        if (obj.status === 'lost') return finish(await disputeTookTheMoney(env, obj, ref));
        if (obj.status !== 'won') {
          console.log(`Stripe: dispute closed ${obj.status}, nothing changed`);
          return finish(`dispute ${obj.status}`);
        }
        /* Checked BEFORE the ledger is touched. A row for this reference may
           already exist from before ownership was checked, and flipping it
           to 'paid' is what restores access. */
        const ours = await paymentIntentBoughtOurPrice(env, ref);
        if (!ours.ok) {
          console.error(`Stripe: dispute win for ${ref} is not this product (${ours.why}); nothing changed`);
          return finish('dispute win for another product, nothing changed');
        }
        const { email, refunded } = await resolvePurchase(env, ref, 'paid');
        if (refunded) {
          /* As for a refused completion: an earlier attempt may have written
             the member before the refund was seen. */
          if (claim === 'retry' && email) await revokeIfNoLongerPaid(env, email);
          return finish('dispute win on a refunded purchase, nothing changed');
        }
        if (!isPlausibleEmail(email)) {
          console.error(`Stripe: dispute won for ${ref} but the ledger has no usable address, needs review`);
          return finish('dispute win matched nothing');
        }
        /* A dispute that arrived before its completion had that completion
           refused, so no member was ever written and restore_if_paid would
           have nothing to restore. A no-op when the row exists. */
        await upsertMember(env, email);
        /* Clears revoked_at and leaves user_id null on purpose, so the member
           re-attaches through claim_membership(). One attach path. */
        const restored = await rpc(env, 'restore_if_paid', { p_email: email });
        console.log(`Stripe: dispute won for ${redactEmail(email)}, restored=${restored}`);
        const ended = await revokeIfNoLongerPaid(env, email);
        if (ended) return finish(ended);
        return finish('dispute won, access restored');
      }

      case 'checkout.session.expired':
        /* A failed or abandoned payment. No session completed means nothing
           was written, which is already the correct outcome, so there is
           nothing to undo. */
        return finish('session expired, nothing written');

      default:
        return finish('type not handled');
    }
  } catch (e) {
    /* The row stays 'processing', so the retry Stripe sends is allowed to
       proceed and finish the work. This is the path the first version of
       this handler got wrong. */
    console.error(`Stripe: handling ${event.type} failed -`, e.message);
    await failEvent(env, event.id, e.message);
    return new Response('Internal error', { status: 500 });
  }
}

/* A GET here is somebody checking the endpoint exists, including Stripe's
   own dashboard. It must never do anything. */
export async function onRequestGet() {
  return new Response('OK', { status: 200 });
}

/* Exported for tests. The handler above is what runs in production. */
export const __test = {
  verifySignature, constantTimeEqual, notAPurchase, isPlausibleEmail,
  redactEmail, sessionEmail, chargeEmail, claimEvent, describeRevocation,
  recordPurchase, recordUnmatchedResolution, sessionBoughtOurPrice,
  paymentIntentBoughtOurPrice,
};
