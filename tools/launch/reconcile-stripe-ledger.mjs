#!/usr/bin/env node
/**
 * Compare what Stripe says was paid with what the purchase ledger says.
 *
 * WHY. The ledger (public.purchases) is written from Stripe webhook events and
 * member access follows the ledger. Events can be lost (Stripe stops retrying
 * after about 3 days; an endpoint can sit disabled), so the two can disagree
 * indefinitely. This reads Stripe's side and the exported ledger and says
 * where they differ. It changes nothing anywhere.
 *
 * RUN IT ON YOUR OWN MACHINE with YOUR OWN read-only restricted Stripe key
 * (never the Worker's key). The key is read from the environment only, is
 * sent only to the Stripe API base, and no part of it is ever printed. The
 * tool makes GET requests only and writes no file. It needs no database
 * credentials: export the ledger from the Supabase SQL editor (see
 * README-DEPLOY.md, "Reconciling Stripe with the ledger").
 *
 *   node tools/launch/reconcile-stripe-ledger.mjs ledger.csv \
 *        --price-id price_xxx [--price-id price_yyy ...] [--since-days 90]
 *        [--team-price-id price_yyy]
 *
 * At least one Price is REQUIRED: --price-id (repeat it for each Price sold),
 * or STRIPE_PRICE_ID (a comma-separated list). This Stripe account also sells
 * another product, and without the Price its sales would all be reported as
 * missing from the ledger. A ledger row is explained by a payment of ANY
 * listed Price, so after the Complete Team bundle is sold, list BOTH Prices;
 * otherwise the other Price's ledger rows are reported as unexplained (kind 7).
 *
 * --team-price-id (or STRIPE_TEAM_PRICE_ID) names which listed Price is the
 * bundle. If the exported ledger has a "product" column, each row's label is
 * then checked: blank goes with the standard Price, "complete-team" with the
 * bundle Price. Without the column the check is skipped.
 * --base overrides the API base (tests only; or STRIPE_API_BASE).
 *
 * Exit 0 = ledger and Stripe agree, 1 = mismatches found, 2 = cannot run.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY_RE = /^(rk|sk)_(live|test)_\S+$/;

/* ---------- Stripe: GET only ---------- */

export function makeStripe({ base, key, fetchImpl = fetch }) {
  /* The only function that touches the network. Anything but GET is refused
     before a request exists, so this tool cannot write to Stripe. */
  async function send(method, pathAndQuery) {
    if (method !== 'GET') throw new Error(`refusing to send ${method}: this tool is read-only`);
    const res = await fetchImpl(base.replace(/\/+$/, '') + pathAndQuery,
      { method: 'GET', headers: { Authorization: `Bearer ${key}` } });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      /* Stripe's error text can quote part of a key, so only the status and
         the error type are ever surfaced. */
      const e = new Error(`Stripe answered ${res.status}${body && body.error && body.error.type ? ` (${body.error.type})` : ''}`);
      e.status = res.status;
      throw e;
    }
    return body;
  }
  const get = (p) => send('GET', p);

  async function listAll(path, params) {
    const out = [];
    let after = null;
    for (let page = 0; page < 2000; page++) {
      const q = new URLSearchParams(params);
      q.set('limit', '100');
      if (after) q.set('starting_after', after);
      const body = await get(`${path}?${q}`);
      if (!body || !Array.isArray(body.data)) throw new Error('Stripe returned an unreadable list');
      out.push(...body.data);
      if (!body.has_more || !body.data.length) return out;
      after = body.data[body.data.length - 1].id;
    }
    throw new Error('too many pages from Stripe; narrow --since-days');
  }
  return { send, get, listAll };
}

/** Expected payments: complete, paid checkout sessions in the window that bought `priceId`. */
export async function fetchExpected(stripe, { sinceDays, priceIds, now = Date.now() }) {
  const since = Math.floor(now / 1000) - sinceDays * 86400;
  const sessions = await stripe.listAll('/v1/checkout/sessions', {
    status: 'complete', 'created[gte]': String(since), 'expand[]': 'data.line_items',
  });
  const payments = new Map();
  for (const s of sessions) {
    if (s.status !== 'complete' || s.payment_status !== 'paid') continue;
    if (typeof s.payment_intent !== 'string') continue;
    let items = s.line_items && Array.isArray(s.line_items.data) ? s.line_items.data : null;
    if (!items) items = await stripe.listAll(`/v1/checkout/sessions/${encodeURIComponent(s.id)}/line_items`, {});
    const hit = items.map((li) => li.price && li.price.id).find((id) => priceIds.includes(id));
    if (!hit) continue;                                           // a Price we were not asked about
    payments.set(s.payment_intent, {
      id: s.payment_intent,
      price: hit,
      /* Same figure the webhook records: the pre-discount subtotal. */
      amount: Number.isFinite(s.amount_subtotal) ? s.amount_subtotal : s.amount_total,
      currency: String(s.currency || '').toLowerCase(),
      email: (s.customer_details && s.customer_details.email) || s.customer_email || '',
    });
  }
  for (const p of payments.values()) {
    const pi = await stripe.get(`/v1/payment_intents/${encodeURIComponent(p.id)}?`
      + new URLSearchParams([['expand[]', 'latest_charge'], ['expand[]', 'latest_charge.dispute']]));
    const ch = pi && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
    Object.assign(p, judgeCharge(ch));
  }
  return [...payments.values()];
}

/** Pure: a charge (or null) in, Stripe's state and the ledger status it implies out. */
export function judgeCharge(ch) {
  const out = { refund: 'none', dispute: 'none', state: 'paid', expected: 'paid' };
  if (!ch) return out;
  if (ch.amount > 0 && ch.amount_refunded >= ch.amount) out.refund = 'full';
  else if (ch.amount_refunded > 0) out.refund = 'partial';
  const d = ch.dispute && typeof ch.dispute === 'object' ? ch.dispute : null;
  if (d) {
    const st = String(d.status || '');
    if (/^warning_/.test(st)) out.dispute = 'inquiry';          // no money moved
    else if (st === 'won') out.dispute = 'won';
    else out.dispute = 'real';                                   // needs_response, under_review, lost
    out.disputeStatus = st;
  }
  if (out.refund === 'full') out.expected = 'refunded';
  else if (out.dispute === 'real') out.expected = 'disputed';
  const bits = [];
  if (out.refund === 'full') bits.push('fully refunded');
  if (out.refund === 'partial') bits.push('partially refunded');
  if (out.dispute === 'real') bits.push(`dispute ${out.disputeStatus}`);
  if (out.dispute === 'won') bits.push('dispute won');
  if (out.dispute === 'inquiry') bits.push(`inquiry only (${out.disputeStatus})`);
  out.state = bits.length ? bits.join(', ') : 'paid, no refund or dispute';
  return out;
}

/* ---------- ledger file ---------- */

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

export function parseLedger(text) {
  text = text.replace(/^\uFEFF/, '');
  let recs;
  if (/^\s*[[{]/.test(text)) {
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('the ledger file looks like JSON but does not parse'); }
    if (!Array.isArray(j)) throw new Error('the ledger JSON must be a list of rows');
    recs = j;
  } else {
    const rows = parseCsv(text);
    if (rows.length < 1) throw new Error('the ledger file is empty');
    const head = rows[0].map((h) => h.trim());
    recs = rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  }
  for (const need of ['provider_ref', 'status', 'amount_cents']) {
    if (!recs.length || !(need in (recs[0] || {}))) {
      throw new Error(`the ledger file has no "${need}" column (or no rows). Export the columns listed in README-DEPLOY.md`);
    }
  }
  const out = recs
    .filter((r) => !r.provider || String(r.provider).trim().toLowerCase() === 'stripe')
    .filter((r) => String(r.provider_ref || '').trim())
    .map((r) => ({
      ref: String(r.provider_ref).trim(),
      status: String(r.status || '').trim().toLowerCase(),
      amount: r.amount_cents === '' || r.amount_cents == null ? NaN : Number(r.amount_cents),
      currency: String(r.currency || '').trim().toLowerCase(),
      email: String(r.email || '').trim(),
      product: 'product' in r ? String(r.product ?? '').trim().toLowerCase() : undefined,
    }));
  out.hasProduct = 'product' in (recs[0] || {});
  return out;
}

/* ---------- comparison ---------- */

export function maskEmail(e) {
  const s = String(e || '').trim();
  const at = s.lastIndexOf('@');
  if (at < 1) return '(no email)';
  return `${s[0]}***${s.slice(at)}`;
}

export const KINDS = {
  1: ['Paid at Stripe but missing from the ledger',
    'The webhook event was lost. Resend checkout.session.completed from the endpoint\'s delivery log in Stripe (Developers, Webhooks, the endpoint, the event); do NOT edit rows by hand.'],
  2: ['Ledger not "refunded" but Stripe shows a full refund',
    'Resend the charge.refunded event from the endpoint\'s delivery log in Stripe; do NOT edit rows by hand.'],
  3: ['Ledger "paid" but a real dispute is open or lost',
    'Resend the charge.dispute.created event from the endpoint\'s delivery log in Stripe; do NOT edit rows by hand.'],
  4: ['Ledger "disputed" but the dispute was won, or was only an inquiry',
    'Resend the charge.dispute.closed event from the endpoint\'s delivery log in Stripe; do NOT edit rows by hand.'],
  5: ['Ledger "refunded" but Stripe is not fully refunded',
    'Check the payment in the Stripe dashboard first, then resend the latest event for it from the delivery log; do NOT edit rows by hand.'],
  6: ['Amount or currency differs',
    'Compare the payment in Stripe with the ledger row and report it to the developer; do NOT edit rows by hand.'],
  8: ['Product label in the ledger does not match the Stripe Price (label only, informational severity)',
    'The payment is recorded but under the wrong product label. Tell the developer; do NOT edit rows by hand.'],
  7: ['In the ledger but not found at Stripe in this window (informational)',
    'Usually the purchase predates the window or used another Price; widen --since-days to check. Nothing to fix unless it should be in the window.'],
};

export function compare(expected, ledger, { team = '', labels = false } = {}) {
  const byRef = new Map(ledger.map((r) => [r.ref, r]));
  const found = [];
  const add = (kind, p, ledgerState) => found.push({ kind, id: p.id, stripe: p.state, ledger: ledgerState, email: maskEmail(p.email || (byRef.get(p.id) || {}).email) });
  for (const p of expected) {
    const row = byRef.get(p.id);
    if (!row) { add(1, p, 'no row'); continue; }
    const ls = row.status;
    if (p.expected === 'refunded' && ls !== 'refunded') add(2, p, ls);
    else if (p.expected === 'disputed' && ls === 'paid') add(3, p, ls);
    else if (p.expected === 'paid' && ls === 'disputed') add(4, p, ls);
    else if (p.expected === 'paid' && ls === 'refunded') add(5, p, ls);
    else if (p.expected === 'disputed' && ls === 'refunded') add(5, p, ls);
    if (labels) {
      const want = p.price === team ? 'complete-team' : '';
      if ((row.product || '') !== want) {
        found.push({ kind: 8, id: p.id, stripe: `${p.state}; sold as ${p.price === team ? 'the team bundle' : 'the standard Price'}`,
          ledger: row.product || '(blank)', email: maskEmail(p.email || row.email) });
      }
    }
    if (row.amount !== p.amount || (row.currency && row.currency !== p.currency)) {
      add(6, p, `${row.amount} ${row.currency || '?'} (Stripe ${p.amount} ${p.currency})`);
    }
  }
  const seen = new Set(expected.map((p) => p.id));
  for (const r of ledger) {
    if (!seen.has(r.ref)) found.push({ kind: 7, id: r.ref, stripe: 'not found in window', ledger: r.status, email: maskEmail(r.email) });
  }
  return found;
}

/* ---------- command line ---------- */

export async function main(argv, env, { out = (s) => console.log(s), fetchImpl } = {}) {
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const valued = new Set(['--since-days', '--price-id', '--base', '--team-price-id']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
  const fail = (msg) => { out(`ERROR ${msg}`); return 2; };

  const key = (env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return fail('STRIPE_SECRET_KEY is not set in this shell. See README-DEPLOY.md, "Reconciling Stripe with the ledger".');
  if (!KEY_RE.test(key)) return fail('STRIPE_SECRET_KEY must start with rk_live_, sk_live_, rk_test_ or sk_test_. Use your own read-only restricted key.');
  const mode = key.includes('_live_') ? 'live' : 'test';

  const sinceRaw = flag('--since-days');
  const sinceDays = sinceRaw === undefined ? 90 : Number(sinceRaw);
  if (!Number.isInteger(sinceDays) || sinceDays < 1 || sinceDays > 3650) return fail('--since-days must be a whole number from 1 to 3650.');
  const split = (v) => String(v).split(',').map((x) => x.trim()).filter(Boolean);
  const flagged = argv.flatMap((a, i) => (a === '--price-id' && argv[i + 1] !== undefined ? split(argv[i + 1]) : []));
  const priceIds = [...new Set(flagged.length ? flagged : split(env.STRIPE_PRICE_ID || ''))];
  if (!priceIds.length) return fail('a Price id is required (--price-id price_xxx, or STRIPE_PRICE_ID). This Stripe account also sells another product, and without the Price every sale of it would be reported as missing from the ledger. Find it in Stripe: Product catalog, open the Blueprint product, and copy the Price\'s API ID (starts with price_). List every Price you sell: repeat --price-id, or separate them with commas in STRIPE_PRICE_ID.');
  if (!priceIds.every((x) => /^price_\w+$/.test(x))) return fail('--price-id must look like price_xxx.');
  const team = flag('--team-price-id') || (env.STRIPE_TEAM_PRICE_ID || '').trim() || '';
  if (team && !/^price_\w+$/.test(team)) return fail('--team-price-id must look like price_xxx.');
  if (team && !priceIds.includes(team)) return fail('--team-price-id must also be listed with --price-id: it is one of the Prices being reconciled.');
  if (positional.length !== 1) return fail('give exactly one ledger file path (CSV or JSON). Usage: node tools/launch/reconcile-stripe-ledger.mjs ledger.csv --price-id price_xxx [--since-days N]');

  let ledger;
  try { ledger = parseLedger(fs.readFileSync(positional[0], 'utf8')); } catch (e) {
    return fail(e.code === 'ENOENT' ? `ledger file not found: ${positional[0]}` : e.message.startsWith('the ledger') ? e.message : `could not read the ledger file (${e.code || e.message})`);
  }

  const base = flag('--base') || env.STRIPE_API_BASE || 'https://api.stripe.com';
  out(`key mode: ${mode}    window: last ${sinceDays} days    ${priceIds.length > 1 ? 'prices' : 'price'}: ${priceIds.join(', ')}`);
  out(`ledger rows (stripe): ${ledger.length}`);
  const labels = Boolean(team) && ledger.hasProduct;
  if (team && ledger.hasProduct) out(`product labels: checked against the team Price ${team}`);
  else if (team) out('product labels: no product column in this ledger export (the migration is not applied yet); label check skipped');
  else if (ledger.hasProduct) out('product labels: not checked (name the bundle Price with --team-price-id to check them)');

  let expected;
  try { expected = await fetchExpected(makeStripe({ base, key, fetchImpl }), { sinceDays, priceIds }); } catch (e) {
    const hint = e.status === 401 ? ' The key is wrong, revoked or from another account.'
      : e.status === 403 ? ' The key lacks a read permission: Checkout Sessions, PaymentIntents, Charges and Refunds, Disputes (all Read).' : '';
    return fail(`could not read Stripe: ${e.status ? e.message : 'network or response problem (' + (e.cause && e.cause.code || e.message) + ')'}.${hint}`);
  }
  out(`stripe payments in window: ${expected.length}${priceIds.length > 1 ? '' : '\n'}`);
  if (priceIds.length > 1) {
    const refs = new Set(ledger.map((r) => r.ref));
    for (const pr of priceIds) {
      const mine = expected.filter((p) => p.price === pr);
      out(`  ${pr}   stripe payments: ${mine.length}   ledger rows matched: ${mine.filter((p) => refs.has(p.id)).length}`
        + (mine.length ? '' : '   (no Stripe payments in this window: check the Price id)'));
    }
    out('');
  }

  const found = compare(expected, ledger, { team, labels });
  const real = found.filter((f) => f.kind !== 7);
  for (const k of Object.keys(KINDS).map(Number)) {
    const rows = found.filter((f) => f.kind === k);
    if (!rows.length) continue;
    out(`[${k}] ${KINDS[k][0]}: ${rows.length}`);
    for (const r of rows) out(`      ${r.id}   stripe: ${r.stripe}   ledger: ${r.ledger}   ${r.email}`);
    out(`    Action: ${KINDS[k][1]}\n`);
  }
  if (!real.length) {
    out(`ledger and Stripe agree (${expected.length} payments checked${found.length ? `; ${found.length} ledger row(s) outside the window, informational` : ''}).`);
    return 0;
  }
  out(`${real.length} mismatch(es) found across ${expected.length} Stripe payments.`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main(process.argv.slice(2), process.env));
}
