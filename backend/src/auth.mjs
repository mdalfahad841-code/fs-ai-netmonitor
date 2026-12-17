/**
 * FS AI NetMonitor — user auth (P4-T02).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T02 (auth bundle), API §3.1, §7.1, §8 (strict class).
 *
 * Design rules implemented:
 * - Opaque session tokens; one active session per user (no sessions table);
 *   a new login invalidates the previous session. Token stored only as its
 *   SHA-256 hash (users.session_token_hash).
 * - Rolling 24 h expiry inside a 30-day absolute lifetime (A-11/M-15):
 *   refresh rotates the token and its 24 h expiry but cannot extend past
 *   the absolute boundary (users.session_issued_at, migration 0002);
 *   at the boundary the user re-authenticates with a full login.
 * - Passwords: PBKDF2-SHA256, salt 16 bytes, format
 *   pbkdf2-sha256$<iterations>$<salt-b64>$<hash-b64>. Iteration count is
 *   10,000 [DELEGATED, G-S4-08 (a) spec, register line 19 — the only
 *   measured ladder step passing the confirmed fit rule (file 37:
 *   median 2.748 ms, max 3.427 ms, 0/10 over; 25k FAILS it)]. The old
 *   "starting point 100,000 / BLOCKED on S-4" wording is superseded.
 * - Lockout behaviour: 3 consecutive failures lock the login path for
 *   30 minutes [DELEGATED, G-S4-08 (a) spec, register line 19]. The COUNTER is D1-backed (P4-T04 §3.1, atomic increment);
 *   per-isolate memory must never ship as the lockout store.
 * - Generic errors: wrong credentials return 401 with a generic message
 *   that never says whether the email exists (C-AUTH-2). Lockout is 423.
 * - No-MFA default (A-5 / standing owner decision 2026-11-11): login is
 *   email + password only. This code must never describe the login as
 *   MFA-protected. Recovery codes at registration + admin reset (A-9 (c)+(b));
 *   email-based reset is deferred (OD-2 sender undecided; a reset-token
 *   store may need a 19th-table owner decision — no such table is created).
 * - Client transport tension (P4-T02 §11.5, NOT silently resolved): API
 *   §3.1 specifies Authorization: Bearer <token>, while A-15 recommends
 *   httpOnly cookie + SameSite=Lax + custom-header CSRF. This code
 *   implements the Bearer transport as specified in API §3.1 AND the
 *   custom-header CSRF check on state-changing requests; the cookie
 *   transport is a build-time amendment (one transport to be picked at
 *   build; API §3.1 amended to match). The CSRF header check applies
 *   under either transport.
 */
import { AUTH } from './constants.mjs';
import { Errors } from './errors.mjs';

const enc = new TextEncoder();

export function sha256Hex(text) {
  return crypto.subtle.digest('SHA-256', enc.encode(text)).then((buf) =>
    [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''));
}

export function randomToken(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64encode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64decode(str) {
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

// PBKDF2-SHA256 via WebCrypto (available in Workers and in Node 20+).
export async function hashPassword(password, iterations = AUTH.PBKDF2_ITERATIONS) {
  if (typeof password !== 'string' || password.length < AUTH.PASSWORD_MIN_LENGTH || password.length > AUTH.PASSWORD_MAX_LENGTH) {
    throw new Error('password length out of bounds');
  }
  const salt = new Uint8Array(AUTH.PBKDF2_SALT_BYTES);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    AUTH.PBKDF2_HASH_BYTES * 8,
  );
  return `pbkdf2-sha256$${iterations}$${b64encode(salt)}$${b64encode(new Uint8Array(bits))}`;
}

export async function verifyPassword(password, stored) {
  try {
    if (typeof password !== 'string' || password.length > AUTH.PASSWORD_MAX_LENGTH) return false;
    if (typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
    const iterations = Number(parts[1]);
    // Bound stored parameters: a corrupted/hostile row must not be able to
    // turn one login into unbounded CPU work.
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100000) return false;
    const salt = b64decode(parts[2]);
    const expected = b64decode(parts[3]);
    if (salt.length !== AUTH.PBKDF2_SALT_BYTES || expected.length !== AUTH.PBKDF2_HASH_BYTES) return false;
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      key,
      expected.length * 8,
    ));
    let diff = bits.length === expected.length ? 0 : 1;
    for (let i = 0; i < Math.min(bits.length, expected.length); i++) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false; // malformed stored hash is a failed login, never a 500
  }
}

// Fixed dummy hash so unknown-email logins do the same PBKDF2 work as
// known-email logins (generic error + timing shape, checklist point 3).
export const DUMMY_PASSWORD_HASH = 'pbkdf2-sha256$10000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

// Session validity: rolling 24 h AND inside the 30-day absolute cap.
// `session` = { tokenHash, expiresAt, issuedAt }. Returns 'valid' |
// 'expired' | 'absolute-expired'. Expired sessions are rejected WITHOUT a
// database write (P4-T02 §3).
export function checkSessionValidity(session, now = Date.now()) {
  if (!session || !session.tokenHash) return 'expired';
  if (session.issuedAt && now - session.issuedAt > AUTH.SESSION_ABSOLUTE_MS) return 'absolute-expired';
  if (session.expiresAt && now > session.expiresAt) return 'expired';
  return 'valid';
}

// Authenticate a Bearer session token against a user row. Returns the user
// row or null. Never distinguishes "no such token" from "expired" to the
// caller — both are 401 UNAUTHENTICATED (generic message).
export async function authenticateUserToken(store, bearerToken) {
  if (!bearerToken) return null;
  const tokenHash = await sha256Hex(bearerToken);
  const user = await store.getUserBySessionTokenHash(tokenHash);
  if (!user) return null;
  if (user.status !== 'active') return null;
  const validity = checkSessionValidity({
    tokenHash: user.session_token_hash,
    expiresAt: user.session_expires_at,
    issuedAt: user.session_issued_at,
  });
  if (validity !== 'valid') return null;
  return user;
}

// CSRF: state-changing requests must carry the custom header
// (X-Requested-With: FS-AI-NetMonitor) AND, for browser callers, an Origin
// that matches the deployment origin (P4-T02 §6, A-15 conditions (ii)/(iii)).
// The header check applies under either transport (Bearer or cookie).
export function checkCsrf({ headers, allowedOrigins = [] }) {
  const customHeader = headers['x-requested-with'] || headers['X-Requested-With'];
  if (customHeader !== 'FS-AI-NetMonitor') {
    return { ok: false, reason: 'missing custom CSRF header' };
  }
  const origin = headers.origin || headers.Origin;
  if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
    return { ok: false, reason: 'origin not allowed' };
  }
  return { ok: true };
}

// Lockout decision (behaviour only — the counter store is D1-backed,
// P4-T04 §3.1). `counter` = { consecutiveFailures, lockedUntilMs } read
// from the D1 counter row. Returns 'allow' | 'locked' | 'lock-now'
// ('lock-now' = this failure is the 3rd: lock the account for 30 minutes).
export function lockoutDecision(counter, now = Date.now()) {
  if (counter.lockedUntilMs && now < counter.lockedUntilMs) return 'locked';
  if ((counter.consecutiveFailures || 0) + 1 >= AUTH.FAILED_LOGINS_BEFORE_LOCKOUT) return 'lock-now';
  return 'allow';
}

export function lockoutResponse(now = Date.now()) {
  return {
    status: 423,
    body: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many failed login attempts. Please try again in 30 minutes.',
        request_id: undefined,
      },
    },
    headers: { 'Retry-After': String(30 * 60) },
  };
}

// Progressive delay before the lockout threshold (G-S4-08 (a) spec
// [DELEGATED, register line 19]: +1s per consecutive failure — 1 s after
// failure 1, 2 s after failure 2; failure 3 triggers the lockout instead).
// Returns milliseconds to delay. The parent coordinator wires this into
// the login handler (handlers.mjs); this module only computes the delay.
export function progressiveDelayMs(consecutiveFailures) {
  if (consecutiveFailures === 1) return 1000;
  if (consecutiveFailures === 2) return 2000;
  return 0; // >= 3: lockout instead of a delay
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Recovery codes (A-9 (c)): issued at registration, stored server-side only
// as hashes, single-use, consumption audited. Codes are 8 groups of 4
// characters from an unambiguous alphabet; the user stores them.
export function generateRecoveryCodes(count = 10) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 symbols
  const codes = [];
  // Cryptographic randomness with rejection sampling (Round 1 fix: the
  // old Math.random() codes were predictable). 248 = 31*8 is the largest
  // multiple of the alphabet size below 256.
  const randomSymbol = () => {
    const buf = new Uint8Array(1);
    do { crypto.getRandomValues(buf); } while (buf[0] >= 248);
    return alphabet[buf[0] % alphabet.length];
  };
  for (let i = 0; i < count; i++) {
    let code = '';
    for (let g = 0; g < 2; g++) {
      for (let c = 0; c < 4; c++) code += randomSymbol();
      if (g === 0) code += '-';
    }
    codes.push(code);
  }
  return codes;
}

export async function hashRecoveryCode(code) {
  return sha256Hex(`recovery:${code}`);
}


// --- Reset-token store (D-P6-14 (vii)): no 19th table ---
// Concrete home: users.reset_token_hash / reset_token_expires_at /
// reset_token_used_at (schema code in migration 0001). Only the SHA-256
// hash is stored; the token value is returned once to the issuing caller.
// Email delivery is out of Phase 6 (D-P6-5 (b)), so no send path exists;
// issuance is for a future approved delivery/admin flow. Recovery codes
// (above) are the working B-G3 recovery path.
export async function issueResetToken(store, userId, now = Date.now()) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(`reset:${token}`);
  await store.update('users', userId, {
    reset_token_hash: tokenHash,
    reset_token_expires_at: now + AUTH.RESET_TOKEN_TTL_MS,
    reset_token_used_at: null,
    updated_at: now,
  });
  return { token, expiresAt: now + AUTH.RESET_TOKEN_TTL_MS };
}

export async function consumeResetToken(store, user, token, now = Date.now()) {
  if (!user || typeof token !== 'string' || !user.reset_token_hash) return false;
  if (user.reset_token_used_at || !user.reset_token_expires_at || now > user.reset_token_expires_at) return false;
  const presented = await sha256Hex(`reset:${token}`);
  let diff = presented.length === user.reset_token_hash.length ? 0 : 1;
  for (let i = 0; i < Math.min(presented.length, user.reset_token_hash.length); i++) {
    diff |= presented.charCodeAt(i) ^ user.reset_token_hash.charCodeAt(i);
  }
  if (diff !== 0) return false;
  await store.update('users', user.id, { reset_token_used_at: now, reset_token_hash: null, updated_at: now });
  return true;
}
