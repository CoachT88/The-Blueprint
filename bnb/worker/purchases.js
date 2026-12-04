// Purchase records in KV. No accounts: a purchase is identified by a random id,
// and "a device" is just a random id that was granted one of three slots.
//
//   session:<stripe session id>  -> pid                 (makes recording idempotent)
//   purchase:<pid>               -> {pid,sessionId,email,createdAt,devices:[{id,addedAt}]}
//   email:<sha256(email)>        -> [pid, ...]          (what "Restore my access" looks up)
//
// KNOWN LIMIT: KV is eventually consistent and has no compare-and-swap, so the
// 3-device cap is enforced by read-modify-write. Two redemptions in the same
// instant, or from far-apart locations within KV's propagation window, can
// both land. That is a soft cap on casual sharing, not a hard guarantee; a
// Durable Object per purchase would make it exact.

import { MAX_DEVICES } from './config.js';
import { randomId, sha256Hex } from './crypto.js';

export const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
const emailKey = async (email) => `email:${await sha256Hex(normalizeEmail(email))}`;

export async function getPurchase(env, pid) {
  if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]{10,64}$/.test(pid)) return null;
  const raw = await env.BNB.get(`purchase:${pid}`);
  return raw ? JSON.parse(raw) : null;
}

const savePurchase = (env, rec) => env.BNB.put(`purchase:${rec.pid}`, JSON.stringify(rec));

/** Idempotent. Returns {record, created}. */
export async function recordPurchase(env, { sessionId, email }) {
  const existing = await env.BNB.get(`session:${sessionId}`);
  if (existing) {
    const record = await getPurchase(env, existing);
    if (record) return { record, created: false };
  }
  const record = {
    pid: randomId(16),
    sessionId,
    email: normalizeEmail(email),
    createdAt: new Date().toISOString(),
    devices: [],
  };
  await savePurchase(env, record);
  await env.BNB.put(`session:${sessionId}`, record.pid);
  const k = await emailKey(email);
  const list = JSON.parse((await env.BNB.get(k)) || '[]');
  if (!list.includes(record.pid)) list.push(record.pid);
  await env.BNB.put(k, JSON.stringify(list));
  return { record, created: true };
}

/** The newest purchase for an email, or null. */
export async function latestPurchaseForEmail(env, email) {
  const list = JSON.parse((await env.BNB.get(await emailKey(email))) || '[]');
  for (let i = list.length - 1; i >= 0; i--) {
    const rec = await getPurchase(env, list[i]);
    if (rec) return rec;
  }
  return null;
}

/**
 * Give this browser a device slot on the purchase.
 * `currentDeviceId` is the device id from a cookie this browser already holds
 * for the SAME purchase, so re-opening a link on the same device spends nothing.
 * Returns {ok:true, deviceId} or {ok:false, reason:'limit'}.
 */
export async function claimDevice(env, record, currentDeviceId) {
  if (currentDeviceId && record.devices.some((d) => d.id === currentDeviceId)) {
    return { ok: true, deviceId: currentDeviceId };
  }
  if (record.devices.length >= MAX_DEVICES) return { ok: false, reason: 'limit' };
  const deviceId = randomId(12);
  record.devices.push({ id: deviceId, addedAt: new Date().toISOString() });
  await savePurchase(env, record);
  return { ok: true, deviceId };
}

/** Fixed-window counter. Returns true while under `limit`. */
export async function underLimit(env, key, limit, ttl) {
  const n = Number(await env.BNB.get(key)) || 0;
  if (n >= limit) return false;
  await env.BNB.put(key, String(n + 1), { expirationTtl: ttl });
  return true;
}
