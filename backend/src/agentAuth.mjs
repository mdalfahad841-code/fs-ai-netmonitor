/**
 * FS AI NetMonitor — agent auth chain (P4-T03).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T03 (agent auth chain design review), design-notes/H-04,
 * design-notes/H-05, API §11, Local Agent §5.3/§6.1/§7.2.
 *
 * THE ONE HMAC RULE (H-05): HMAC key = SHA-256(agent_secret), computed by
 * the agent from its stored secret and by the server from its stored hash,
 * so the server never needs the raw secret. HMAC with key = secret and
 * HMAC with key = SHA-256(secret) produce different outputs; the two
 * documents disagreed, and this rule is the recorded H-05 recommendation.
 *
 * O-3 WIRED (Phase 6 Round 1, D-P6-14 (iv) [DELEGATED]): session exchange
 * and credential rotation are registered routes, harness-tested. The
 * credential row is agent_tokens token_type='device_credential' (schema
 * code; production application under separate A-14 authorisation).
 *
 * CLARIFIED (P5-T93, 29 Nov 2026): A-7 says "24-hour lease with renewal".
 * As written in A-7 the wording is ambiguous; the clarified reading is that
 * 24 h is the ENROLLMENT-TOKEN lifetime ONLY (DB §6.10) — not the session
 * lease (1 h) or the job lease (60 s). This module implements the enrollment
 * token's 24 h lifetime and the 1 h session token and the 60 s job lease as
 * three separate figures, and does NOT implement a 24-hour lease of any kind.
 * No build may treat the A-7 wording as a lease duration.
 */
import { AGENT_AUTH } from './constants.mjs';
import { sha256Hex, randomToken } from './auth.mjs';

const enc = new TextEncoder();

// --- HMAC chain (H-05, the ONE rule) ---
// Canonical result body: stable JSON (sorted keys, recursive) — the same
// canonical form as idempotency.mjs so agent and server agree byte-for-byte.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// Agent side: HMAC-SHA256(canonical body, key = SHA-256(agent_secret)).
export async function signResult(agentSecret, resultBody) {
  const keyBytes = await crypto.subtle.digest('SHA-256', enc.encode(agentSecret));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(canonicalJson(resultBody)));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Server side: same derivation, from the STORED HASH (never the raw secret).
// `storedSecretHash` is the hex SHA-256 of agent_secret (H-04 storage row).
export async function verifyResultSignature(storedSecretHash, resultBody, presentedHex) {
  if (!/^[0-9a-f]{64}$/i.test(storedSecretHash || '') || !/^[0-9a-f]{64}$/i.test(presentedHex || '')) return false;
  const keyBytes = Uint8Array.from(storedSecretHash.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(presentedHex.match(/../g).map((h) => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', key, sig, enc.encode(canonicalJson(resultBody)));
}

// --- Enrollment tokens ---
// Created by an admin+ user; single-use; expires 24 h after creation
// (DB §6.10). agent_id is null until claimed. Max 5 pending per user;
// max 10 enroll attempts per user per hour (Local Agent §5.2).
export async function createEnrollmentToken(store, { organizationId, createdByUserId }) {
  const pending = await store.countPendingEnrollmentTokens(organizationId, createdByUserId);
  if (pending >= AGENT_AUTH.MAX_PENDING_ENROLLMENT_TOKENS_PER_USER) {
    return { ok: false, reason: 'too many pending enrollment tokens' };
  }
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const row = {
    id: `tok_${randomToken(12)}`,
    agent_id: null,
    organization_id: organizationId,
    token_hash: tokenHash,
    token_type: 'enrollment',
    device_binding_hash: null,
    expires_at: Date.now() + AGENT_AUTH.ENROLLMENT_TOKEN_TTL_MS,
    used_at: null,
    revoked_at: null,
    created_at: Date.now(),
  };
  await store.insert('agent_tokens', row);
  // The token VALUE is returned exactly once, at creation, and never again.
  return { ok: true, token, row };
}

// Enroll: validate the enrollment token, bind it to the agent row, issue the
// device-bound credential (agent_secret, shown once) + a 1 h session token.
// Only SHA-256 hashes are stored (DB §6.10). Returns 'ok' | error reason.
// NOTE: the credential hash is stored via store.storeAgentCredential — the
// H-04 storage row. Until O-3 approves that row, this function records the
// hash through the same interface but the D1 migration for the column is
// the draft in design-notes/H-04, NOT in migrations/0001_init.sql.
export async function enrollAgent(store, { enrollmentToken, deviceFingerprint, hostname, os, agentVersion, agentId }) {
  if (typeof enrollmentToken !== 'string' || enrollmentToken.length < 16 || enrollmentToken.length > 256
    || typeof deviceFingerprint !== 'string' || deviceFingerprint.length < 4 || deviceFingerprint.length > 512
    || typeof agentId !== 'string' || agentId.length > 128) {
    return { ok: false, status: 401, reason: 'invalid enrollment request' };
  }
  const tokenHash = await sha256Hex(enrollmentToken);
  const tokenRow = await store.getTokenByHash(tokenHash);
  if (!tokenRow || tokenRow.token_type !== 'enrollment') return { ok: false, status: 401, reason: 'invalid enrollment token' };
  if (tokenRow.used_at) return { ok: false, status: 401, reason: 'enrollment token already used', organizationId: tokenRow.organization_id };
  if (tokenRow.revoked_at) return { ok: false, status: 401, reason: 'enrollment token revoked', organizationId: tokenRow.organization_id };
  if (Date.now() > tokenRow.expires_at) return { ok: false, status: 401, reason: 'enrollment token expired', organizationId: tokenRow.organization_id };
  // The agent row must exist, belong to the token's org, and still be
  // pending. (Round 1 fix: enrollment previously trusted any agent_id.)
  const agentRow = await store.get('agents', agentId);
  if (!agentRow || agentRow.organization_id !== tokenRow.organization_id || agentRow.status !== 'pending' || agentRow.deleted_at) {
    return { ok: false, status: 401, reason: 'invalid enrollment request', organizationId: tokenRow.organization_id };
  }

  const agentSecret = randomToken(32);
  const agentSecretHash = await sha256Hex(agentSecret);
  const sessionToken = randomToken(32);
  const sessionTokenHash = await sha256Hex(sessionToken);
  const fingerprintHash = await sha256Hex(deviceFingerprint);

  await store.markTokenUsed(tokenRow.id, Date.now());
  await store.storeAgentCredential({ agentId, secretHash: agentSecretHash, fingerprintHash });
  await store.insert('agent_tokens', {
    id: `tok_${randomToken(12)}`,
    agent_id: agentId,
    organization_id: tokenRow.organization_id,
    token_hash: sessionTokenHash,
    token_type: 'session',
    device_binding_hash: fingerprintHash,
    expires_at: Date.now() + AGENT_AUTH.SESSION_TOKEN_TTL_MS,
    used_at: null,
    revoked_at: null,
    created_at: Date.now(),
  });
  await store.update('agents', agentId, {
    status: 'active',
    device_fingerprint_hash: fingerprintHash,
    hostname: hostname ?? null,
    os,
    agent_version: agentVersion ?? null,
    enrolled_at: Date.now(),
    last_seen_at: Date.now(),
  });
  // agent_secret + session token are returned exactly once, in the TLS
  // enrollment response, and never again. The agent stores the secret in
  // the OS credential store (never a plaintext config file, never logs).
  return { ok: true, agentSecret, sessionToken, agentId, organizationId: tokenRow.organization_id };
}

// Authenticate an agent session token. Validates: token hash -> agent row ->
// status active -> organization scope -> device fingerprint binding.
// Every agent call after enrollment sends Authorization: Bearer
// <session_token> AND X-Agent-Device (fingerprint hash); mismatch -> 403.
export async function authenticateAgentToken(store, { sessionToken, deviceFingerprintHash }) {
  if (!sessionToken) return { ok: false, status: 401, reason: 'missing agent session token' };
  const tokenHash = await sha256Hex(sessionToken);
  const tokenRow = await store.getTokenByHash(tokenHash);
  if (!tokenRow || tokenRow.token_type !== 'session') return { ok: false, status: 401, reason: 'invalid agent session token' };
  if (tokenRow.revoked_at) return { ok: false, status: 401, reason: 'agent session token revoked' };
  if (Date.now() > tokenRow.expires_at) return { ok: false, status: 401, reason: 'agent session token expired' };
  const agent = await store.get('agents', tokenRow.agent_id);
  if (!agent || agent.status !== 'active') return { ok: false, status: 401, reason: 'agent not active' };
  if (agent.organization_id !== tokenRow.organization_id) {
    return { ok: false, status: 403, reason: 'agent organization mismatch' };
  }
  if (!deviceFingerprintHash || !tokenRow.device_binding_hash || deviceFingerprintHash !== tokenRow.device_binding_hash) {
    return { ok: false, status: 403, reason: 'device fingerprint mismatch' };
  }
  return { ok: true, agent, tokenRow };
}

// --- Session exchange + rotation (O-3 wired, D-P6-14 (iv)) ---
// Failure order: expired session -> exchange -> if exchange fails,
// re-enroll. Rotation: authenticated with the current credential; the
// cloud issues a new credential; the old one stays valid for the
// 5-minute overlap, then is revoked by the store lookup expiry check.
async function credentialAgent(store, credential) {
  if (!credential) return null;
  const agent = await store.get('agents', credential.agent_id);
  if (!agent || agent.status !== 'active' || agent.deleted_at) return null;
  if (agent.organization_id !== credential.organization_id) return null;
  return agent;
}

export async function exchangeSession(store, { agentSecret, deviceFingerprint }) {
  if (typeof agentSecret !== 'string' || agentSecret.length < 16 || agentSecret.length > 256
    || typeof deviceFingerprint !== 'string' || deviceFingerprint.length < 4 || deviceFingerprint.length > 512) {
    return { ok: false, status: 401, reason: 'invalid device credential' };
  }
  const secretHash = await sha256Hex(agentSecret);
  const credential = await store.getAgentCredentialBySecretHash(secretHash);
  if (!credential || credential.revoked_at) return { ok: false, status: 401, reason: 'invalid device credential' };
  if (credential.overlap_until_ms && Date.now() > credential.overlap_until_ms) {
    return { ok: false, status: 401, reason: 'invalid device credential' };
  }
  const agent = await credentialAgent(store, credential);
  if (!agent) return { ok: false, status: 401, reason: 'invalid device credential' };
  const fingerprintHash = await sha256Hex(deviceFingerprint);
  if (!credential.fingerprint_hash || fingerprintHash !== credential.fingerprint_hash) {
    return { ok: false, status: 403, reason: 'device fingerprint mismatch', agentId: agent.id, organizationId: agent.organization_id };
  }
  const sessionToken = randomToken(32);
  const sessionTokenHash = await sha256Hex(sessionToken);
  await store.insert('agent_tokens', {
    id: `tok_${randomToken(12)}`,
    agent_id: credential.agent_id,
    organization_id: credential.organization_id,
    token_hash: sessionTokenHash,
    token_type: 'session',
    device_binding_hash: fingerprintHash,
    expires_at: Date.now() + AGENT_AUTH.SESSION_TOKEN_TTL_MS,
    used_at: null,
    revoked_at: null,
    created_at: Date.now(),
  });
  return { ok: true, sessionToken, agentId: agent.id, organizationId: agent.organization_id };
}

export async function rotateCredential(store, { agentSecret, deviceFingerprint }) {
  if (typeof agentSecret !== 'string' || agentSecret.length < 16 || agentSecret.length > 256
    || typeof deviceFingerprint !== 'string' || deviceFingerprint.length < 4 || deviceFingerprint.length > 512) {
    return { ok: false, status: 401, reason: 'invalid device credential' };
  }
  const secretHash = await sha256Hex(agentSecret);
  const credential = await store.getAgentCredentialBySecretHash(secretHash);
  if (!credential || credential.revoked_at) return { ok: false, status: 401, reason: 'invalid device credential' };
  if (credential.overlap_until_ms && Date.now() > credential.overlap_until_ms) {
    return { ok: false, status: 401, reason: 'invalid device credential' };
  }
  const agent = await credentialAgent(store, credential);
  if (!agent) return { ok: false, status: 401, reason: 'invalid device credential' };
  // A superseded credential inside its overlap may exchange/HMAC but
  // must not rotate again (audit L-3): overlap does not bound a leaked
  // old secret if it can mint fresh credentials.
  const superseded = credential.overlap_until_ms
    || (credential.expires_at && credential.created_at && credential.expires_at - credential.created_at < 89 * 24 * 60 * 60 * 1000);
  if (superseded) return { ok: false, status: 401, reason: 'invalid device credential' };
  const fingerprintHash = await sha256Hex(deviceFingerprint);
  if (!credential.fingerprint_hash || fingerprintHash !== credential.fingerprint_hash) {
    return { ok: false, status: 403, reason: 'device fingerprint mismatch', agentId: agent.id, organizationId: agent.organization_id };
  }
  const newSecret = randomToken(32);
  const newSecretHash = await sha256Hex(newSecret);
  await store.storeAgentCredential({
    agentId: credential.agent_id,
    secretHash: newSecretHash,
    fingerprintHash,
    supersedesHash: secretHash,
    overlapUntilMs: Date.now() + AGENT_AUTH.ROTATION_OVERLAP_MS,
  });
  return { ok: true, agentSecret: newSecret, agentId: agent.id, organizationId: agent.organization_id };
}

// Backwards-compatible names (older tests/docs referenced the drafts).
export const exchangeSessionDraft = exchangeSession;
export const rotateCredentialDraft = rotateCredential;

// Heartbeat rolling refresh: a heartbeat returns a NEW session token
// (rolling 1 h); the old token is revoked on issue. Missed heartbeats:
// 'unresponsive' after 3 missed (3 min), 'offline' after 10 min
// (Local Agent §8.3). NOTE: API §11.2 still says the server "marks it
// offline" after 3 missed heartbeats — Hardening M-05, a Phase 5
// correction, recorded here not resolved.
export function deriveAgentLiveness(agent, now = Date.now()) {
  if (agent.status === 'revoked' || agent.status === 'pending') return agent.status;
  if (!agent.last_heartbeat_at) return 'active';
  const silentMs = now - agent.last_heartbeat_at;
  if (silentMs > 10 * 60 * 1000) return 'offline';
  if (silentMs > 3 * 60 * 1000) return 'unresponsive';
  return 'active';
}

// Job lease: API §11.3 flat 60 s vs Engine §5.2 / Local Agent §8.2
// max(60 s, 2x timeout) — M-12 recommends the latter as a Phase 5
// correction. This module implements the API §11.3 figure as written and
// exposes the M-12 figure alongside it; it does NOT silently adopt M-12.
export function jobLeaseExpiry(claimedAtMs, timeoutMs) {
  return claimedAtMs + AGENT_AUTH.JOB_LEASE_MS;
}
export function jobLeaseExpiryM12(claimedAtMs, timeoutMs) {
  return claimedAtMs + Math.max(AGENT_AUTH.JOB_LEASE_MS, 2 * (timeoutMs || 0));
}
