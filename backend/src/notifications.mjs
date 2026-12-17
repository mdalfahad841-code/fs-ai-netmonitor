/**
 * FS AI NetMonitor — provider-independent notification interface (P4-T17).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T17 (notification interface design), P4-T06 §7 (API §7.10),
 * P4-T05 §2.15 (notification_channels).
 *
 * The alert engine never knows a provider. Channel registry:
 * - in_app: ACTIVE
 * - browser_push: BUILT Phase 6 Round 2, Android-scoped promise
 *   (D-P6-3 (a) [DELEGATED]); iOS/Windows UNMEASURED, not promised.
 *   Delivery adapter: delivery.mjs (injected transport only).
 * - telegram: BUILT Phase 6 Round 2 after the free-status check
 *   (official Bots FAQ, 2026-12-11: free for this use); owner-created
 *   bot only (D-P6-4 (a) [DELEGATED]); adapter in delivery.mjs.
 * - email: OUT of Phase 6 (D-P6-5 [DELEGATED]); sms RESERVED — both
 *   rejected with 422. No phone
 *   numbers are stored. Open/click tracking is off.
 * DeliveryReceipt: max 3 retries. Credentials encrypted server-side
 * (bot_token_ciphertext, AES-256-GCM under a Worker environment secret;
 * if the key is unavailable, Telegram channels cannot be created — API
 * returns 503, never stores the token in plaintext).
 * Quota guard: provider cap minus 10% margin; per-user cap proposed
 * 10/day (P4-T17 — "proposed", not approved).
 */
import { CHANNEL_TYPES, RESERVED_CHANNEL_TYPES } from './validate.mjs';

export const CHANNEL_REGISTRY = Object.freeze({
  in_app: { status: 'active', sends: true },
  // Phase 6 Round 2 (D-P6-3 (a) B-N5): built, Android-scoped promise.
  browser_push: { status: 'active-android-scoped', sends: true, platform_scope: 'android', promise: 'Proven and promised on Android only (S-7 PASS); iOS/Windows UNMEASURED — not promised.' },
  // Phase 6 Round 2 (D-P6-4 (a)): free-status verified 2026-12-11;
  // owner creates the bot; sends only with owner config + transport.
  telegram: { status: 'active-owner-configured', sends: true, note: 'free for this use (official Bots FAQ, checked 2026-12-11); owner-created bot only' },
  email: { status: 'reserved', sends: false }, // D-P6-5 (b): no email in Phase 6
  sms: { status: 'reserved', sends: false },
});

export const NOTIFICATION_QUOTA = Object.freeze({
  MAX_RETRIES: 3,
  PER_USER_PER_DAY_PROPOSED: 10, // "proposed" (P4-T17) — not an approved cap
  PROVIDER_MARGIN_FRACTION: 0.1, // provider cap minus 10% margin
});

// Validate a channel creation request. Returns problems array.
// email/sms -> 422 (reserved). Unknown type -> 422. Telegram without an
// encryption key -> 503 (never plaintext).
function secretKeyIn(value) {
  // Iterative, no depth limit: config size is bounded (4096 bytes), so
  // deep nesting cannot bypass or exhaust the stack (re-audit M-1).
  const stack = [value];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [key, v] of Object.entries(current)) {
      if (/token|secret|password|credential|api[_-]?key|private[_-]?key|bearer/i.test(key)) return true;
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return false;
}

export function validateChannelConfig(config) {
  const problems = [];
  if (config === undefined || config === null) return problems;
  let cfg = config;
  if (typeof cfg === 'string') {
    try { cfg = JSON.parse(cfg); } catch { return [{ field: 'config_json', message: 'config_json must be a JSON object.' }]; }
  }
  if (typeof cfg !== 'object' || Array.isArray(cfg)) return [{ field: 'config_json', message: 'config_json must be a JSON object.' }];
  if (JSON.stringify(cfg).length > 4096) problems.push({ field: 'config_json', message: 'config_json is too large.' });
  if (secretKeyIn(cfg)) problems.push({ field: 'config_json', message: 'secrets are never stored in config_json; they live only in encrypted server-side fields.' });
  return problems;
}

export function validateChannelCreate(body, { encryptionKeyAvailable = false } = {}) {
  const problems = [];
  if (!body.channel_type) {
    problems.push({ field: 'channel_type', message: 'channel_type is required.' });
    return problems;
  }
  if (RESERVED_CHANNEL_TYPES.includes(body.channel_type)) {
    problems.push({
      field: 'channel_type',
      message: `channel_type ${body.channel_type} is reserved and rejected with 422 until approved.`,
      code: 'RESERVED_CHANNEL',
    });
    return problems;
  }
  if (!CHANNEL_TYPES.includes(body.channel_type)) {
    problems.push({ field: 'channel_type', message: `channel_type must be one of: ${CHANNEL_TYPES.join(', ')}.` });
    return problems;
  }
  if (body.channel_type === 'telegram' && !encryptionKeyAvailable) {
    problems.push({
      field: 'bot_token_ciphertext',
      message: 'Telegram channels cannot be created without the encryption key (503). The token is never stored in plaintext.',
      code: 'ENCRYPTION_UNAVAILABLE',
    });
  }
  problems.push(...validateChannelConfig(body.config_json));
  if (body.enabled !== undefined && ![true, false, 0, 1].includes(body.enabled)) {
    problems.push({ field: 'enabled', message: 'enabled must be a boolean.' });
  }
  return problems;
}

// Legacy receipt shape (Phase 4 interface). Phase 6 Round 2 delivery
// lives in delivery.mjs with real adapters + honest receipts; this
// helper remains for shape compatibility only.
export function buildDeliveryReceipt({ channelId, alertId, attempt = 1 }) {
  return {
    channel_id: channelId,
    alert_id: alertId,
    attempt,
    max_retries: NOTIFICATION_QUOTA.MAX_RETRIES,
    state: 'not-sent', // interface only — no provider adapter is wired in Phase 4
    delivered_at: null,
    error: null,
  };
}

// Retry policy: max 3 retries, then the receipt is terminal 'failed'.
// No open/click tracking is ever attached to a receipt.
export function nextRetry(receipt) {
  if (receipt.attempt >= NOTIFICATION_QUOTA.MAX_RETRIES) {
    return { ...receipt, state: 'failed', error: 'max retries reached (3)' };
  }
  return { ...receipt, attempt: receipt.attempt + 1, state: 'retrying' };
}
