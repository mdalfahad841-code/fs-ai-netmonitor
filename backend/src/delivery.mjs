/**
 * FS AI NetMonitor — notification delivery (Phase 6 Round 2, deliverable 6.3).
 * Isolated workspace only; local harness only in this round: every send goes
 * through an INJECTED transport. With no transport/config injected the
 * channel reports an honest 'unavailable' receipt — nothing is sent live
 * (live delivery proof is Round 4, gated by D-P6-17).
 *
 * Picks that bind this module:
 * - D-P6-3 (a) B-N5: browser-push built + promised ANDROID-SCOPED. S-7
 *   measured Android PASS; iOS/Windows are UNMEASURED and the promise
 *   label says so. No iOS/Windows promise is made anywhere.
 * - D-P6-4 (a) Telegram: free-status checked 2026-12-11 (official Bots
 *   FAQ: bots message users "at no cost" within ~1 msg/s/chat, 20/min
 *   group, ~30/s broadcast; paid broadcasts are opt-in above that and
 *   need 100k Stars + 100k MAU — never enabled here). The OWNER creates
 *   the bot via @BotFather; this code only consumes owner-supplied
 *   config (bot token via secure flow, stored AES-256-GCM ciphertext
 *   only, chat_id in config). No bot/account/token is created here.
 * - D-P6-5 (b): NO email channel in Phase 6. email/sms stay reserved/422.
 * - D-P6-15 (a): delivery retries capped at 3 attempts per alert/channel.
 * Alert generation is never throttled to save quota; delivery failure is
 * recorded honestly (audit row + receipt), never faked as delivered.
 */
import { buildAuditRow } from './audit.mjs';
import { NOTIFICATION_QUOTA } from './notifications.mjs';
import { isBlockedIp, isIpLiteral } from './ssrf.mjs';

export const PUSH_PROMISE = Object.freeze({
  scope: 'android',
  label: 'Browser push is proven and promised on Android only (S-7 measured PASS). iOS and Windows push are UNMEASURED — not promised.',
  measured: { android: 'PASS (S-7, 2026-12-05)', ios: 'UNMEASURED', windows: 'UNMEASURED' },
});

export const TELEGRAM_FREE_STATUS = Object.freeze({
  checked_at: '2026-12-11',
  verdict: 'free for this use',
  source: 'https://core.telegram.org/bots/faq (official, fetched 2026-12-11)',
  detail: 'Bots message users at no cost within ~1 msg/s per chat, 20/min per group, ~30/s broadcast. Paid broadcasts (0.1 Stars/msg above 30/s, needs 100,000 Stars + 100,000 MAU) are opt-in and never enabled here. Bot creation via @BotFather is free and is the owner\'s step.',
});

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64urlEncode(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(text) {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function b64Encode(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function b64Decode(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

// --- Secret encryption at rest (AES-256-GCM, key from deployment env) ---
// Key material is owner/deployment supplied (base64 32 bytes). Without it
// Telegram channels cannot be created (503) — plaintext is never stored.
async function importAesKey(keyBase64) {
  const raw = b64Decode(keyBase64);
  if (raw.length !== 32) throw new Error('encryption key must be 32 bytes (base64)');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptSecret(plaintext, keyBase64) {
  const key = await importAesKey(keyBase64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
  return `v1.${b64Encode(iv)}.${b64Encode(ct)}`;
}
export async function decryptSecret(ciphertext, keyBase64) {
  const parts = String(ciphertext || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('unrecognised ciphertext format');
  const key = await importAesKey(keyBase64);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64Decode(parts[1]) }, key, b64Decode(parts[2]),
  );
  return dec.decode(pt);
}

// Push-endpoint SSRF guard (audit M-1, hardened after re-audit):
// allowlist of known Web Push service hosts only — an arbitrary
// hostname is never a legitimate push endpoint, so DNS-rebinding /
// nip.io-style names, trailing-dot tricks, internal names and
// non-443 ports are refused by construction. https only, no
// credentials, length-capped.
export const PUSH_SERVICE_HOSTS = Object.freeze([
  'fcm.googleapis.com', // Firebase Cloud Messaging (Chrome/Android)
  'updates.push.services.mozilla.com', // Mozilla autopush (Firefox)
  'web.push.apple.com', // Apple (recorded; iOS promise still UNMEASURED)
]);
const PUSH_SERVICE_SUFFIXES = Object.freeze(['.notify.windows.com']); // WNS (recorded; Windows UNMEASURED)
export function validatePushEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'string') return 'endpoint is required';
  if (endpoint.length > 2048) return 'endpoint is too long';
  let url;
  try { url = new URL(endpoint); } catch { return 'endpoint must be a valid URL'; }
  if (url.protocol !== 'https:') return 'endpoint must be https';
  if (url.username || url.password) return 'endpoint must not carry credentials';
  if (url.port && url.port !== '443') return 'endpoint port must be 443';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (PUSH_SERVICE_HOSTS.includes(host)) return null;
  if (PUSH_SERVICE_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) return null;
  return 'endpoint host is not a known push service';
}
export function validatePushKeys(keys) {
  const b64url = /^[A-Za-z0-9_-]+={0,2}$/;
  if (!keys?.p256dh || typeof keys.p256dh !== 'string' || keys.p256dh.length > 200 || !b64url.test(keys.p256dh)) {
    return 'subscription.keys.p256dh must be a base64url string';
  }
  if (!keys?.auth || typeof keys.auth !== 'string' || keys.auth.length > 100 || !b64url.test(keys.auth)) {
    return 'subscription.keys.auth must be a base64url string';
  }
  try {
    if (b64urlDecode(keys.p256dh).length !== 65) return 'subscription.keys.p256dh must decode to a 65-byte P-256 point';
    if (b64urlDecode(keys.auth).length < 16) return 'subscription.keys.auth must decode to at least 16 bytes';
  } catch { return 'subscription keys must be valid base64url'; }
  return null;
}

function parseConfig(channel) {
  const raw = channel?.config_json;
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

export function alertMessage(alert) {
  const title = alert?.title || 'NetMonitor alert';
  const message = alert?.message || '';
  const severity = alert?.severity || 'warning';
  return { title, body: message, text: `[${severity.toUpperCase()}] ${title}${message ? `\n${message}` : ''}` };
}

// --- Telegram adapter (owner-created bot; injected transport) ---
export async function sendTelegram({ channel, alert, transport, encryptionKey }) {
  const config = parseConfig(channel);
  if (!transport?.fetch) return { state: 'unavailable', error: 'no transport configured (live sends are gated, D-P6-17)' };
  if (!channel.bot_token_ciphertext) return { state: 'unavailable', error: 'bot token not configured by owner' };
  if (!encryptionKey) return { state: 'unavailable', error: 'encryption key unavailable' };
  if (!config.chat_id) return { state: 'unavailable', error: 'chat_id not configured (owner opt-in required)' };
  let token;
  try { token = await decryptSecret(channel.bot_token_ciphertext, encryptionKey); }
  catch { return { state: 'failed', error: 'bot token could not be decrypted' }; }
  const { text } = alertMessage(alert);
  let res;
  try {
    res = await transport.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.chat_id, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    // Never let the bot token (URL path) leak via error text into audit.
    const safe = String(err?.message || 'unknown').split(token).join('[redacted]');
    return { state: 'failed', error: `telegram transport error: ${safe}`, retryable: true };
  }
  if (res.status === 429) return { state: 'failed', error: 'telegram rate limit (429); free-tier limit respected, not bypassed', retryable: false };
  if (res.status < 200 || res.status >= 300) return { state: 'failed', error: `telegram API HTTP ${res.status}`, retryable: res.status >= 500 };
  return { state: 'delivered', error: null };
}

// --- Web Push adapter (RFC 8291 aes128gcm + RFC 8292 VAPID) ---
// VAPID keypair is deployment-supplied config; never generated or stored
// by this module. Subscription (endpoint + keys) lives in the channel
// row's config_json — no 19th table (A-22).
async function vapidHeader({ endpoint, vapid }) {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64urlEncode(enc.encode(JSON.stringify({
    aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject,
  })));
  const key = await crypto.subtle.importKey('jwk', vapid.privateKeyJwk,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key,
    enc.encode(`${header}.${payload}`));
  return `vapid t=${header}.${payload}.${b64urlEncode(sig)}, k=${vapid.publicKey}`;
}

export async function encryptPushPayload(subscription, plaintext) {
  const uaPublic = b64urlDecode(subscription.keys.p256dh);
  const authSecret = b64urlDecode(subscription.keys.auth);
  const asKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (ikm, saltBytes, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info }, k, len * 8));
  };
  const keyInfo = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(shared, authSecret, keyInfo, 32);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const cekKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const padded = new Uint8Array([...enc.encode(plaintext), 0x02]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cekKey, padded));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return new Uint8Array([...salt, ...rs, asPublic.length, ...asPublic, ...ct]);
}

export async function sendBrowserPush({ channel, alert, transport, vapid }) {
  const config = parseConfig(channel);
  const subscription = config.subscription;
  if (!transport?.fetch) return { state: 'unavailable', error: 'no transport configured (live sends are gated, D-P6-17)' };
  if (!vapid?.publicKey || !vapid?.privateKeyJwk || !vapid?.subject) {
    return { state: 'unavailable', error: 'VAPID keys not configured by deployment' };
  }
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return { state: 'unavailable', error: 'push subscription incomplete' };
  }
  const endpointProblem = validatePushEndpoint(subscription.endpoint);
  if (endpointProblem) return { state: 'unavailable', error: `push endpoint refused: ${endpointProblem}` };
  const { title, body } = alertMessage(alert);
  const payload = JSON.stringify({
    title, body, alert_id: alert?.id ?? null,
    platform_scope: PUSH_PROMISE.scope, promise: PUSH_PROMISE.label,
  });
  let encrypted;
  let authorization;
  try {
    encrypted = await encryptPushPayload(subscription, payload);
    authorization = await vapidHeader({ endpoint: subscription.endpoint, vapid });
  } catch (err) {
    return { state: 'failed', error: `push encryption failed: ${err?.message || 'unknown'}` };
  }
  let res;
  try {
    res = await transport.fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: alert?.severity === 'critical' ? 'high' : 'normal',
      },
      body: encrypted,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    return { state: 'failed', error: `push transport error: ${err?.message || 'unknown'}`, retryable: true };
  }
  if (res.status === 404 || res.status === 410) {
    return { state: 'failed', error: `push subscription gone (HTTP ${res.status}); subscription should be removed`, subscriptionGone: true };
  }
  if (res.status < 200 || res.status >= 300) {
    return { state: 'failed', error: `push service HTTP ${res.status}`, retryable: res.status >= 500 }; // 429: respect, do not hammer (audit M-2)
  }
  return { state: 'delivered', error: null };
}

// --- Delivery engine: ≤3 attempts, honest receipts, audit per outcome ---
export async function deliverToChannel({ store, channel, alert, transport = null, encryptionKey = null, vapid = null, now = Date.now(), backoffMs = [250, 750], sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const maxAttempts = NOTIFICATION_QUOTA.MAX_RETRIES; // 3 (D-P6-15)
  let last = { state: 'unavailable', error: 'unknown channel type' };
  let attempts = 0;
  if (channel.channel_type === 'in_app') {
    // In-app is unconditional: the alert row itself is the delivery.
    last = { state: 'delivered', error: null };
    attempts = 1;
  } else {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      if (channel.channel_type === 'telegram') {
        last = await sendTelegram({ channel, alert, transport, encryptionKey });
      } else if (channel.channel_type === 'browser_push') {
        last = await sendBrowserPush({ channel, alert, transport, vapid });
      } else {
        last = { state: 'unavailable', error: `channel type ${channel.channel_type} has no delivery adapter in Phase 6` };
      }
      if (last.state === 'delivered' || last.state === 'unavailable') break;
      if (last.subscriptionGone) break;
      // Audit M-2: retry ONLY retryable failures (5xx/transport), with
      // backoff; 429 and other 4xx stop immediately. Cap stays 3.
      if (!last.retryable) break;
      if (attempt === maxAttempts) break;
      await sleepImpl(backoffMs[attempt - 1] ?? 750);
    }
  }
  const receipt = {
    channel_id: channel.id,
    channel_type: channel.channel_type,
    alert_id: alert?.id ?? null,
    attempts,
    max_attempts: maxAttempts,
    state: last.state,
    error: last.error ?? null,
    delivered_at: last.state === 'delivered' ? now : null,
    ...(channel.channel_type === 'browser_push' ? { platform_scope: PUSH_PROMISE.scope, promise: PUSH_PROMISE.label } : {}),
  };
  if (store?.insertAudit) {
    await store.insertAudit(buildAuditRow({
      organizationId: channel.organization_id,
      actorType: 'system',
      action: last.state === 'delivered' ? 'notification.delivered' : 'notification.delivery_failed',
      resourceType: 'notification_channel',
      resourceId: channel.id,
      details: {
        channel_type: channel.channel_type, alert_id: alert?.id ?? null,
        attempts, state: last.state, error: last.error ?? null,
      },
    }));
  }
  return receipt;
}

export async function deliverAlert({ store, orgId, alert, transport = null, encryptionKey = null, vapid = null, now = Date.now() }) {
  const channels = await store.list('notification_channels', { organization_id: orgId }, { limit: 100 });
  const enabled = channels.filter((c) => c.enabled === 1 || c.enabled === true);
  const receipts = [];
  for (const channel of enabled) {
    receipts.push(await deliverToChannel({ store, channel, alert, transport, encryptionKey, vapid, now }));
  }
  return receipts;
}
