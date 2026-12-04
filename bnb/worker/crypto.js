// Signed tokens: base64url(JSON payload) + "." + base64url(HMAC-SHA256).
// The payload carries its own `typ` and `exp`, both covered by the signature,
// so a token minted for one purpose can never be replayed as another.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const keyCache = new Map();
async function hmacKey(secret) {
  if (!keyCache.has(secret)) {
    keyCache.set(
      secret,
      crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
    );
  }
  return keyCache.get(secret);
}

export async function signToken(secret, payload) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body));
  return `${body}.${b64u(new Uint8Array(sig))}`;
}

/** Returns the payload, or null for anything wrong: shape, signature, type, expiry. */
export async function verifyToken(secret, token, typ, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let sig;
  try { sig = unb64u(parts[1]); } catch { return null; }
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig, enc.encode(parts[0]));
  if (!ok) return null;
  let payload;
  try { payload = JSON.parse(dec.decode(unb64u(parts[0]))); } catch { return null; }
  if (!payload || payload.typ !== typ) return null;
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  return payload;
}

export function randomId(bytes = 16) {
  return b64u(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
