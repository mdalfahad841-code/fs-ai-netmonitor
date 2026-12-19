/**
 * FS AI NetMonitor — endpoint handlers (99 endpoints after Phase 6
 * Rounds 1-3; Round 3 adds the five AI routes).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T06 (API design), P4-T01 (idempotency), P4-T02 (auth),
 * P4-T03 (agent auth), P4-T05 (schema), P4-T11 (truth), P4-T12 (audit),
 * P4-T17 (notifications), P4-T21 (safe ports), P4-T22 (AI storage).
 *
 * Conventions (API §2/§5/§9/§12/§13):
 * - Every query is scoped by organization_id; a request naming an org the
 *   caller is not a member of returns 404 (not 403).
 * - Every mutating endpoint writes an audit_logs row (via ctx.audit).
 * - Idempotency (G2-03/G2-04): same key + same payload -> 200 +
 *   Idempotency-Replayed: true with the ORIGINAL response (G2-08); same
 *   key + different payload -> 409 + existing reference. The original
 *   response is stored in `original_response_json` (migration 0002 — the
 *   OP-03 storage location, fixed at build; no new table).
 * - FK guards at the API layer mirror the D1 ON DELETE rules (fkRules.mjs):
 *   RESTRICT children block the delete with 409 until the purge procedure
 *   removes them explicitly; CASCADE children are removed with the parent
 *   (FK-37 schedules, FK-43 tokens); SET NULL children are nulled.
 *   D-RULE-1 (a): FK-34/FK-40 are RESTRICT — a target/check delete is
 *   blocked while a scoped alert rule exists (bare SET NULL would widen
 *   the rule to org-wide / all checks of the type).
 * - Measurement failures are NOT API errors: probe endpoints return 200
 *   with a truth contract whose execution_state names the failure.
 *
 * ctx shape (built by router.mjs): { store, user, agent, org, membership,
 * params, query, body, headers, requestId, ip, now, quotaConfig,
 * encryptionKeyAvailable, audit(action, resourceType, resourceId, details),
 * meter(metric, delta), probeTransport }.
 * probeTransport (Round 2): { fetch, connect } injected by the caller
 * (router deps.probeTransport) — the harness seam for the real probe.
 * Absent in production, where probeHttp uses global fetch and probeTcp
 * uses the Workers/node connect. A test that calls a probe path MUST
 * supply a fake transport; no probe path may make a live call in tests.
 */
import { Errors, jsonResponse } from './errors.mjs';
import { newId } from './store.mjs';
import { fkRuleFor } from './fkRules.mjs';
import { decideIdempotencyBranch, replayResponse, conflictResponse, payloadHash } from './idempotency.mjs';
import { validateTruth, toApiResult } from './truth.mjs';
import { validateCheckCreate, validateTargetCreate, validateAlertRuleCreate, requireString, unknownFieldProblems, isPlainObject, validateTargetUpdate, validateCheckUpdate, validateAlertRuleUpdate, validateAuthorizedScopes, parseAuthorizedScopes, USER_PREF_KEYS as PREFERENCE_KEYS } from './validate.mjs';
import { hashPassword, verifyPassword, sha256Hex, randomToken, checkSessionValidity, lockoutDecision, generateRecoveryCodes, hashRecoveryCode, progressiveDelayMs, sleep, DUMMY_PASSWORD_HASH } from './auth.mjs';
import { isClaimable, retryTransition, backoffDelayMs } from './scheduler.mjs';
import { AUTH, AGENT_AUTH, QUOTA_PROVISIONAL } from './constants.mjs';
import * as agentAuth from './agentAuth.mjs';
import { validateTargetAddress, checkScanAuthorization, cloudTcpPortDecision } from './ssrf.mjs';
import { quickRun } from './probes.mjs';
// Round 2 (2026-12-09): the real cloud probe (cloudProbe.mjs) replaces
// the dispatchCloudProbe stub for the on-demand paths. dispatchCloudProbe
// stays in probes.mjs — its NOT_SUPPORTED contract is pinned by
// test_backend.mjs and P4-T19/P4-T115 are still OPEN — but no handler
// calls it any more. Agent result/scope validation (agentTools.mjs),
// SNMP result validation (snmp.mjs) and incident correlation
// (incidents.mjs) wire in at agentSubmitResults.
import { probeTcp, probeHttp, targetUrl, targetHost } from './cloudProbe.mjs';
import { validateAgentResult, validateAgentScope, AGENT_JOB_INSERT_ROWS_WRITTEN, AGENT_CLAIM_UPDATE_ROWS_WRITTEN, AGENT_COMPLETION_UPDATE_ROWS_WRITTEN, AGENT_CHECK_WRITE_UNITS, AGENT_CHECK_STEADY_STATE_WRITE_UNITS } from './agentTools.mjs';
import { RESULT_INSERT_ROWS_WRITTEN } from './history.mjs';
import { writeUnitsForRows, h03Decision, h03Usage, derivePerUserPolicy, cadenceOverflowTable, h03AdmissionForChecks, quotaLadderState, QUOTA_THROTTLE_RETRY_SECONDS, chargeRowsWritten } from './quota.mjs';
import { findPreferLocalAgent, preferLocalJobRow } from './quotaConsumers.mjs';
import { validateSnmpPayload, validateSnmpResult } from './snmp.mjs';
import { validateSnmpOperation, validatePcapAggregate } from './advanced.mjs'; // Phase 6 Round 4 dispatch/ingestion wiring
import { evaluateResult, evaluateAgentLiveness } from './incidents.mjs';
import { validateChannelCreate, validateChannelConfig, CHANNEL_REGISTRY } from './notifications.mjs';
import { deliverToChannel, deliverAlert, encryptSecret, validatePushEndpoint, validatePushKeys, PUSH_PROMISE, TELEGRAM_FREE_STATUS } from './delivery.mjs';
import { availabilityReport, performanceReport, incidentsReport, ispReportCard, resultsToCsv, reportToCsv, shareImageSvg, filterPeriod, escapeHtml } from './reports.mjs';
import { searchRouters, routerLookup, switchState, ROUTER_GROUPS } from './routerLookup.mjs';
import { ALERT_POLICY, H03_POLICY } from './constants.mjs';
import {
  assertNoAiInEvidence, buildAiReference, chooseEngineBModel, deleteStoredExplanation,
  engineBQuotaState, findStoredExplanation, runEngineB, storeExplanation,
  ENGINE_B_MODELS, ENGINE_B_POLICY, AI_PRIVACY_POLICY,
} from './aiStorage.mjs';
import {
  buildAlertSummaryPacket, buildIncidentPacket, buildLatencyPacket, buildQuestionPacket,
  classifyQuestion, renderEngineA, validateEvidencePacket,
} from './engineA.mjs';
// Phase 8 Round 1 audit fix (audit 51 M-1): privacy disclosure wired into
// the Settings surface (GET /users/me/preferences) so the release-notes
// promise "Full disclosure in Settings" and the code meet.
import { PRIVACY_DISCLOSURE } from './privacy.mjs';

const ok = (body, status = 200, headers = {}) => jsonResponse(status, body, headers);
const created = (body) => jsonResponse(201, body);

function problemsResponse(problems, requestId) {
  const first = problems[0];
  return Errors.validation(first.message, { field: first.field, problems }, requestId);
}

function quotaResponse(ctx, message, details = {}) {
  return {
    status: 429,
    headers: { 'Retry-After': '3600' },
    body: { error: { code: 'QUOTA_EXCEEDED', message, details, request_id: ctx.requestId } },
  };
}

async function h03Gate(ctx, candidate, excludeCheckId = null) {
  const checks = (await ctx.store.list('monitoring_checks', { organization_id: ctx.org.id }, { limit: 500 }))
    .filter((c) => c.id !== excludeCheckId);
  const decision = h03Decision(checks, candidate);
  if (!decision.ok) {
    await ctx.audit('quota.throttled', 'monitoring_checks', excludeCheckId, { state: decision.state, equivalents: decision.equivalents });
    return quotaResponse(ctx, decision.message, { state: decision.state, equivalents: decision.equivalents, limit: decision.limit });
  }
  if (decision.warning) {
    await ctx.audit('quota.warned', 'monitoring_checks', excludeCheckId, { state: decision.state, equivalents: decision.equivalents });
  }
  return null;
}

function pagination(ctx) {
  const limit = Math.min(100, Math.max(1, Number(ctx.query.limit) || 50));
  return { limit, cursor: ctx.query.cursor || null };
}

function listResponse(rows, { limit }) {
  return { items: rows, meta: { count: rows.length, limit, next_cursor: null } };
}

// --- Idempotency wrapper for key-accepting creates (G2-01..G2-04, G2-08) ---
// `auditAction` is the endpoint's normal action: a replay/conflict IS
// audited (G2-09) with details_json marking idempotency "replayed"/"conflict".
async function idempotentCreate(ctx, { table, resourceType, auditAction, createFn }) {
  const key = ctx.headers['idempotency-key'] || ctx.headers['Idempotency-Key'];
  if (!key) {
    const { row, response, status } = await createFn(null);
    return jsonResponse(status || 201, response);
  }
  const hash = await payloadHash(ctx.body || {});
  const existing = await ctx.store.findByIdempotencyKey(table, ctx.org.id, key);
  const branch = decideIdempotencyBranch({
    existing: existing ? { row: existing, payloadHash: existing.payload_hash, response: existing.original_response_json ? JSON.parse(existing.original_response_json) : null } : null,
    requestPayloadHash: hash,
  });
  if (branch.branch === 'replay') {
    await ctx.audit(auditAction, resourceType, existing.id, { idempotency: 'replayed', idempotency_key: key });
    return replayResponse(branch.response || { id: existing.id });
  }
  if (branch.branch === 'conflict') {
    await ctx.audit(auditAction, resourceType, existing.id, { idempotency: 'conflict', idempotency_key: key });
    return conflictResponse(existing, resourceType, ctx.requestId);
  }
  const { row, response, status } = await createFn({ key, payloadHash: hash });
  return jsonResponse(status || 201, response);
}

// --- FK guards at the API layer (mirror of the D1 ON DELETE rules) ---
// Returns a 409 response when a RESTRICT child blocks the delete, else null.
// Soft-deleted children (deleted_at set) do not block: they are already
// retired, and the DB-level RESTRICT fires only on the hard delete (purge).
async function restrictGuard(ctx, parentTable, parentId, checks) {
  for (const { childTable, filter, label } of checks) {
    const rows = await ctx.store.list(childTable, filter, { limit: 500 });
    const active = rows.filter((r) => !r.deleted_at);
    const n = active.length;
    if (n > 0) {
      const rule = fkRuleFor(childTable, Object.keys(filter).find((k) => k !== 'organization_id') || '');
      return Errors.conflict(
        `Cannot delete this ${parentTable.slice(0, -1)}: ${n} ${label} still reference it (ON DELETE RESTRICT${rule ? `, ${rule.id}` : ''}). Remove or retarget them first.`,
        { resource_type: parentTable, existing_id: parentId },
        ctx.requestId,
      );
    }
  }
  return null;
}

// --- Generic CRUD factory ---
function makeCrud({ table, idPrefix, resource, auditPrefix, validateCreate, validateUpdate, idempotent = false, softDelete = false, onCreate, onDeleteGuard, createFields = [], updateFields = [], beforeCreate, beforeUpdate, auditActionForUpdate, afterCreate, afterUpdate, afterRemove }) {
  return {
    create: async (ctx) => {
      // Mass-assignment defence (checklist point 1): only allowlisted
      // fields may be set by the client; anything else is a 422, never
      // silently stored (status/creator/idempotency fields are server-set).
      if (!isPlainObject(ctx.body || {})) return problemsResponse([{ field: 'body', message: 'request body must be a JSON object.' }], ctx.requestId);
      const body = { ...(ctx.body || {}) };
      const problems = [
        ...unknownFieldProblems(body, createFields),
        ...(validateCreate ? validateCreate(body) : []),
      ];
      if (problems.length) return problemsResponse(problems, ctx.requestId);
      if (beforeCreate) {
        const blocked = await beforeCreate(ctx, body);
        if (blocked) return blocked;
      }
      const run = async (idem) => {
        const now = ctx.now;
        const row = {
          ...body,
          ...(onCreate ? onCreate(ctx) : {}),
          id: newId(idPrefix),
          organization_id: ctx.org.id,
          created_at: now,
          updated_at: now,
        };
        if (idem) {
          row.idempotency_key = idem.key;
          row.payload_hash = idem.payloadHash;
        }
        // JSON columns are stored as TEXT.
        for (const k of Object.keys(row)) {
          if (row[k] !== null && typeof row[k] === 'object') row[k] = JSON.stringify(row[k]);
        }
        await ctx.store.insert(table, row);
        if (afterCreate) await afterCreate(ctx, row);
        const response = { [resource]: publicRow(table, row) };
        if (idem) {
          await ctx.store.update(table, row.id, { original_response_json: JSON.stringify(response) }, ctx.org.id);
        }
        await ctx.audit(`${auditPrefix}.create`, resource, row.id, {});
        return { row, response, status: 201 };
      };
      if (idempotent) return idempotentCreate(ctx, { table, resourceType: resource, auditAction: `${auditPrefix}.create`, createFn: run });
      const { response, status } = await run(null);
      return jsonResponse(status, response);
    },
    list: async (ctx) => {
      const { limit } = pagination(ctx);
      const rows = await ctx.store.list(table, { organization_id: ctx.org.id }, { limit });
      return ok(listResponse(rows.map((r) => publicRow(table, r)), { limit }));
    },
    get: async (ctx) => {
      const row = await ctx.store.get(table, ctx.params.id, ctx.org.id);
      if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
      return ok({ [resource]: publicRow(table, row) });
    },
    patch: async (ctx) => {
      if (!isPlainObject(ctx.body || {})) return problemsResponse([{ field: 'body', message: 'request body must be a JSON object.' }], ctx.requestId);
      const body = { ...(ctx.body || {}) };
      const problems = [
        ...unknownFieldProblems(body, updateFields),
        ...(validateUpdate ? validateUpdate(body) : []),
      ];
      if (problems.length) return problemsResponse(problems, ctx.requestId);
      const existing = await ctx.store.get(table, ctx.params.id, ctx.org.id);
      if (!existing) return Errors.notFound('The requested resource was not found.', ctx.requestId);
      if (beforeUpdate) {
        const blocked = await beforeUpdate(ctx, existing, body);
        if (blocked) return blocked;
      }
      const patch = { ...body, updated_at: ctx.now };
      for (const k of Object.keys(patch)) {
        if (patch[k] !== null && typeof patch[k] === 'object') patch[k] = JSON.stringify(patch[k]);
      }
      const updated = await ctx.store.update(table, ctx.params.id, patch, ctx.org.id);
      if (afterUpdate) await afterUpdate(ctx, updated);
      await ctx.audit(auditActionForUpdate ? auditActionForUpdate(existing, body) : `${auditPrefix}.update`, resource, ctx.params.id, { fields: Object.keys(body) });
      return ok({ [resource]: publicRow(table, updated) });
    },
    remove: async (ctx) => {
      const existing = await ctx.store.get(table, ctx.params.id, ctx.org.id);
      if (!existing) return Errors.notFound('The requested resource was not found.', ctx.requestId);
      if (onDeleteGuard) {
        const blocked = await onDeleteGuard(ctx, existing);
        if (blocked) return blocked;
      }
      if (softDelete) {
        await ctx.store.update(table, ctx.params.id, { deleted_at: ctx.now, updated_at: ctx.now }, ctx.org.id);
      } else {
        await ctx.store.deleteHard(table, ctx.params.id, ctx.org.id);
      }
      if (afterRemove) await afterRemove(ctx, existing);
      await ctx.audit(`${auditPrefix}.delete`, resource, ctx.params.id, {});
      return ok({ deleted: true, id: ctx.params.id });
    },
  };
}

// Public row shape: JSON columns parsed back; secret/hash columns removed.
const HIDDEN_COLUMNS = new Set(['password_hash', 'session_token_hash', 'token_hash', 'bot_token_ciphertext', 'device_fingerprint_hash', 'recovery_code_hashes_json', 'reset_token_hash', 'reset_token_expires_at', 'reset_token_used_at']);
export function publicRow(table, row) {
  const out = {};
  // Push subscription keys are credentials-adjacent: never expose them
  // org-wide via channel list/get (audit Low). Endpoint host only.
  if (table === 'notification_channels' && row.config_json) {
    try {
      const cfg = typeof row.config_json === 'string' ? JSON.parse(row.config_json) : row.config_json;
      if (cfg?.subscription) {
        row = { ...row, config_json: JSON.stringify({ ...cfg, subscription: { endpoint_host: (() => { try { return new URL(cfg.subscription.endpoint).host; } catch { return null; } })(), keys: '[redacted]' } }) };
      }
    } catch { /* leave as-is */ }
  }
  for (const [k, v] of Object.entries(row)) {
    if (HIDDEN_COLUMNS.has(k)) continue;
    if (k === 'payload_hash' || k === 'original_response_json') continue;
    if (typeof v === 'string' && (k.endsWith('_json'))) {
      try { out[k] = JSON.parse(v); continue; } catch { /* fall through */ }
    }
    out[k] = v;
  }
  return out;
}

// --- Auth handlers (P4-T02) ---
export async function register(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['email', 'password', 'display_name'])];
  if (typeof body.email !== 'string' || body.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) problems.push({ field: 'email', message: 'email must be a valid email address.' });
  if (typeof body.password !== 'string' || body.password.length < AUTH.PASSWORD_MIN_LENGTH || body.password.length > AUTH.PASSWORD_MAX_LENGTH) problems.push({ field: 'password', message: `password must be between ${AUTH.PASSWORD_MIN_LENGTH} and ${AUTH.PASSWORD_MAX_LENGTH} characters.` });
  problems.push(...requireString(body, 'display_name', { maxLength: 200 }));
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const existing = await ctx.store.getUserByEmail(body.email.trim().toLowerCase());
  if (existing) return Errors.conflict('An account with this email already exists.', { field: 'email' }, ctx.requestId);
  const recoveryCodes = generateRecoveryCodes(10);
  const recoveryHashes = await Promise.all(recoveryCodes.map((c) => hashRecoveryCode(c)));
  const user = {
    id: newId('usr'),
    email: body.email.trim().toLowerCase(),
    password_hash: await hashPassword(body.password),
    display_name: body.display_name,
    email_verified_at: null,
    session_token_hash: null,
    session_expires_at: null,
    session_issued_at: null,
    last_login_at: null,
    status: 'active',
    created_at: ctx.now,
    updated_at: ctx.now,
  };
  await ctx.store.insert('users', user);
  // Recovery-code hashes live on the user row (A-9 (c)); the codes are
  // shown to the user exactly once, at registration.
  await ctx.store.update('users', user.id, { recovery_code_hashes_json: JSON.stringify(recoveryHashes) });
  await ctx.audit('auth.register', 'user', user.id, {}, { actorType: 'user', userId: user.id });
  return created({ user: publicRow('users', user), recovery_codes: recoveryCodes });
}

export async function login(ctx) {
  const body = ctx.body || {};
  // Generic error: never says whether the email exists (C-AUTH-2).
  const genericFail = () => Errors.unauthenticated('Incorrect email or password.', ctx.requestId);
  if (typeof body.email !== 'string' || typeof body.password !== 'string' || body.email.length > 254 || body.password.length > AUTH.PASSWORD_MAX_LENGTH) return genericFail();
  const emailKey = body.email.trim().toLowerCase();
  const counter = (await ctx.store.getLockoutCounter(`email:${emailKey}`)) || { consecutive_failures: 0, locked_until: null };
  if (counter.locked_until && ctx.now < counter.locked_until) {
    return {
      status: 423,
      headers: { 'Retry-After': String(Math.ceil((counter.locked_until - ctx.now) / 1000)) },
      body: { error: { code: 'RATE_LIMITED', message: 'Too many failed login attempts. Please try again in 30 minutes.', request_id: ctx.requestId } },
    };
  }
  const user = await ctx.store.getUserByEmail(emailKey);
  // Dummy-hash verification for unknown/suspended accounts: same PBKDF2
  // work, same generic error (checklist point 3).
  const passwordOk = await verifyPassword(body.password, user && user.status === 'active' ? user.password_hash : DUMMY_PASSWORD_HASH);
  if (!user || !passwordOk || user.status !== 'active') {
    const decision = lockoutDecision({ consecutiveFailures: counter.consecutive_failures || 0, lockedUntilMs: counter.locked_until }, ctx.now);
    await ctx.store.incrementLockoutCounter(`email:${emailKey}`, ctx.now);
    await ctx.audit('auth.login_failed', 'user', user ? user.id : null, { locked: decision === 'lock-now' }, { actorType: 'user', userId: user ? user.id : null });
    if (decision === 'lock-now') {
      return {
        status: 423,
        headers: { 'Retry-After': String(30 * 60) },
        body: { error: { code: 'RATE_LIMITED', message: 'Too many failed login attempts. Please try again in 30 minutes.', request_id: ctx.requestId } },
      };
    }
    // G-S4-08 (a) [DELEGATED]: +1 s progressive delay per consecutive
    // failure (1 s after failure 1, 2 s after failure 2; failure 3 locks
    // out instead). The delay is served before the generic 401 so online
    // guessing is slowed without leaking whether the email exists.
    const failuresAfter = (counter.consecutive_failures || 0) + 1;
    await sleep(progressiveDelayMs(failuresAfter));
    return genericFail();
  }
  await ctx.store.resetLockoutCounter(`email:${emailKey}`);
  // New login invalidates the previous session (one active session).
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await ctx.store.update('users', user.id, {
    session_token_hash: tokenHash,
    session_expires_at: ctx.now + AUTH.SESSION_ROLLING_MS,
    session_issued_at: ctx.now,
    last_login_at: ctx.now,
    updated_at: ctx.now,
  });
  await ctx.audit('auth.login', 'user', user.id, {}, { actorType: 'user', userId: user.id });
  return ok({ token, user: publicRow('users', { ...user, session_token_hash: undefined }) });
}

export async function logout(ctx) {
  if (ctx.user) {
    await ctx.store.update('users', ctx.user.id, { session_token_hash: null, session_expires_at: null, session_issued_at: null, updated_at: ctx.now });
    await ctx.audit('auth.logout', 'user', ctx.user.id, {});
  }
  return ok({ logged_out: true });
}

export async function refresh(ctx) {
  if (!ctx.user) return Errors.unauthenticated('Authentication required.', ctx.requestId);
  const validity = checkSessionValidity({
    tokenHash: ctx.user.session_token_hash,
    expiresAt: ctx.user.session_expires_at,
    issuedAt: ctx.user.session_issued_at,
  });
  // Beyond the 30-day absolute boundary the user re-authenticates.
  if (validity === 'absolute-expired') {
    return Errors.unauthenticated('Session expired. Please log in again.', ctx.requestId);
  }
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await ctx.store.update('users', ctx.user.id, {
    session_token_hash: tokenHash,
    session_expires_at: ctx.now + AUTH.SESSION_ROLLING_MS,
    updated_at: ctx.now,
  });
  await ctx.audit('auth.refresh', 'user', ctx.user.id, {});
  return ok({ token });
}

export async function me(ctx) {
  return ok({ user: publicRow('users', ctx.user) });
}

export async function changePassword(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['current_password', 'new_password'])];
  if (typeof body.current_password !== 'string' || typeof body.new_password !== 'string'
    || body.new_password.length < AUTH.PASSWORD_MIN_LENGTH || body.new_password.length > AUTH.PASSWORD_MAX_LENGTH) {
    problems.push({ field: 'new_password', message: `new_password must be between ${AUTH.PASSWORD_MIN_LENGTH} and ${AUTH.PASSWORD_MAX_LENGTH} characters.` });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const okPw = await verifyPassword(body.current_password, ctx.user.password_hash);
  if (!okPw) return Errors.unauthenticated('Incorrect email or password.', ctx.requestId);
  await ctx.store.update('users', ctx.user.id, {
    password_hash: await hashPassword(body.new_password),
    session_token_hash: null, // password change invalidates all sessions
    session_expires_at: null,
    session_issued_at: null,
    updated_at: ctx.now,
  });
  await ctx.audit('auth.password_change', 'user', ctx.user.id, {});
  return ok({ changed: true });
}

// Recovery-code reset (B-G3): email + single-use recovery code + new
// password. Generic error; strict rate limit at the router; sessions
// invalidated; code consumed. Reset-token storage home is the users row
// (D-P6-14 (vii)) — no email delivery exists in Phase 6 (D-P6-5 (b)).
export async function recoveryReset(ctx) {
  const body = ctx.body || {};
  const genericFail = () => Errors.unauthenticated('Recovery failed. Check the email, recovery code, and new password.', ctx.requestId);
  const problems = unknownFieldProblems(body, ['email', 'recovery_code', 'new_password']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  if (typeof body.email !== 'string' || typeof body.recovery_code !== 'string' || typeof body.new_password !== 'string'
    || body.new_password.length < AUTH.PASSWORD_MIN_LENGTH || body.new_password.length > AUTH.PASSWORD_MAX_LENGTH) {
    return genericFail();
  }
  const user = await ctx.store.getUserByEmail(body.email.trim().toLowerCase());
  let hashes = [];
  try { hashes = JSON.parse(user?.recovery_code_hashes_json || '[]'); } catch { hashes = []; }
  const presented = await hashRecoveryCode(body.recovery_code.trim().toUpperCase());
  const index = user && user.status === 'active' ? hashes.indexOf(presented) : -1;
  if (index < 0) {
    await ctx.audit('auth.recovery_reset_failed', 'user', user ? user.id : null, {}, { actorType: 'user', userId: user ? user.id : null });
    return genericFail();
  }
  hashes.splice(index, 1);
  await ctx.store.update('users', user.id, {
    password_hash: await hashPassword(body.new_password),
    recovery_code_hashes_json: JSON.stringify(hashes),
    reset_token_hash: null,
    reset_token_expires_at: null,
    reset_token_used_at: ctx.now,
    session_token_hash: null,
    session_expires_at: null,
    session_issued_at: null,
    updated_at: ctx.now,
  });
  await ctx.audit('auth.recovery_reset', 'user', user.id, { recovery_codes_remaining: hashes.length }, { actorType: 'user', userId: user.id });
  return ok({ reset: true, recovery_codes_remaining: hashes.length });
}

// --- Users ---
export async function getMyPreferences(ctx) {
  // Per-known-key queries (M-5): stored AI explanations share this table
  // and must never crowd ordinary preferences out of a capped list scan.
  const prefs = {};
  for (const key of PREFERENCE_KEYS) {
    const rows = await ctx.store.list('user_preferences', { user_id: ctx.user.id, pref_key: key }, { limit: 50 });
    for (const r of rows) {
      const scope = r.organization_id || 'global';
      prefs[`${scope}:${r.pref_key}`] = JSON.parse(r.pref_value_json);
    }
  }
  // Settings surface carries the full privacy disclosure (audit 51 M-1):
  // controller, lawful basis, processors, EN/BN text with figures read
  // from RETENTION. Read-only; no new route (route count stays 99).
  return ok({ preferences: prefs, privacy_disclosure: PRIVACY_DISCLOSURE });
}

export async function putMyPreferences(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['pref_key', 'pref_value', 'organization_id'])];
  if (!PREFERENCE_KEYS.includes(body.pref_key)) problems.push({ field: 'pref_key', message: 'pref_key is not an accepted preference key.' });
  if (body.pref_value === undefined) problems.push({ field: 'pref_value', message: 'pref_value is required.' });
  if (body.pref_value !== undefined && JSON.stringify(body.pref_value).length > 16384) {
    problems.push({ field: 'pref_value', message: 'pref_value is too large.' });
  }
  if (body.pref_key === 'notification_read_alert_ids'
    && (!Array.isArray(body.pref_value) || body.pref_value.length > 500 || body.pref_value.some((v) => typeof v !== 'string'))) {
    problems.push({ field: 'pref_value', message: 'notification_read_alert_ids must be an array of at most 500 alert ids.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const orgId = body.organization_id || null;
  if (orgId && !(await ctx.store.getMembership(orgId, ctx.user.id))) {
    return Errors.notFound('The requested resource was not found.', ctx.requestId);
  }
  const existing = (await ctx.store.list('user_preferences', { user_id: ctx.user.id, organization_id: orgId, pref_key: body.pref_key }))[0];
  const row = existing || { id: newId('prf'), user_id: ctx.user.id, organization_id: orgId, pref_key: body.pref_key };
  row.pref_value_json = JSON.stringify(body.pref_value);
  row.updated_at = ctx.now;
  if (existing) await ctx.store.update('user_preferences', existing.id, { pref_value_json: row.pref_value_json, updated_at: ctx.now });
  else await ctx.store.insert('user_preferences', row);
  await ctx.audit('user.preferences_update', 'user_preferences', row.id, { pref_key: body.pref_key });
  return ok({ preference: { key: body.pref_key, value: body.pref_value, organization_id: orgId } });
}

export async function getMyOrganizations(ctx) {
  const memberships = await ctx.store.list('memberships', { user_id: ctx.user.id }, { limit: 100 });
  const orgs = [];
  for (const m of memberships) {
    const org = await ctx.store.get('organizations', m.organization_id);
    if (org) orgs.push({ ...publicRow('organizations', org), role: m.role, membership_status: m.status });
  }
  return ok(listResponse(orgs, { limit: 100 }));
}

export async function deleteMe(ctx) {
  // User deletion is ANONYMISATION, not row deletion (DB §6.1): status ->
  // suspended immediately; personal data anonymized after a 30-day grace
  // period; audit_logs rows keep the user_id but no personal data.
  // Memberships are removed at anonymization time (FK-18 CASCADE fires
  // only on a true hard delete, which normally never happens).
  await ctx.store.update('users', ctx.user.id, { status: 'suspended', updated_at: ctx.now });
  await ctx.audit('user.delete_requested', 'user', ctx.user.id, { grace_days: 30 });
  return ok({ delete_requested: true, anonymised_after_days: 30 });
}

// --- Organizations ---
export async function createOrganization(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['name']), ...requireString(body, 'name', { maxLength: 200 })];
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `org-${Date.now()}`;
  const org = {
    id: newId('org'), name: body.name, slug, owner_user_id: ctx.user.id, plan: 'free',
    created_at: ctx.now, updated_at: ctx.now, deleted_at: null,
  };
  await ctx.store.insert('organizations', org);
  await ctx.store.insert('memberships', {
    id: newId('mem'), organization_id: org.id, user_id: ctx.user.id, role: 'owner', status: 'active',
    invited_by_user_id: null, created_at: ctx.now, updated_at: ctx.now,
  });
  await ctx.audit('organization.create', 'organization', org.id, {});
  return created({ organization: publicRow('organizations', org) });
}

export async function getOrganization(ctx) {
  return ok({ organization: publicRow('organizations', ctx.org) });
}

export async function patchOrganization(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['name'])];
  if (body.name !== undefined) problems.push(...requireString(body, 'name', { maxLength: 200 }));
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const patch = { updated_at: ctx.now };
  if (body.name !== undefined) patch.name = body.name;
  const updated = await ctx.store.update('organizations', ctx.org.id, patch);
  await ctx.audit('organization.update', 'organization', ctx.org.id, {});
  return ok({ organization: publicRow('organizations', updated) });
}

export async function deleteOrganization(ctx) {
  // Soft delete only: stops all monitoring immediately (deleted_at set).
  // Hard deletion completes only when the purge readiness gate passes
  // (D-ORG-1 (a) retention wins — see retention.mjs orgPurgeReadiness).
  // The purge procedure (purge.mjs / retention.mjs) performs the hard
  // delete; this endpoint never hard-deletes.
  if (ctx.membership.role !== 'owner') return Errors.forbidden('Only the organization owner can delete the organization.', ctx.requestId);
  await ctx.store.update('organizations', ctx.org.id, { deleted_at: ctx.now, updated_at: ctx.now });
  await ctx.audit('organization.delete', 'organization', ctx.org.id, { soft_delete: true });
  return ok({ deleted: true, soft_delete: true, id: ctx.org.id });
}

export async function listMembers(ctx) {
  const rows = await ctx.store.listMemberships(ctx.org.id);
  return ok(listResponse(rows.map((r) => publicRow('memberships', r)), { limit: 100 }));
}

export async function addMember(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['user_id', 'role'])];
  if (typeof body.user_id !== 'string' || !body.user_id) problems.push({ field: 'user_id', message: 'user_id is required.' });
  if (body.role && !['admin', 'member'].includes(body.role)) problems.push({ field: 'role', message: 'role must be admin or member; ownership changes only by transfer.' });
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  if (body.role === 'admin' && ctx.membership.role !== 'owner') {
    return Errors.forbidden('Only the organization owner can add an admin.', ctx.requestId);
  }
  const targetUser = await ctx.store.get('users', body.user_id);
  if (!targetUser) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const existing = await ctx.store.getMembership(ctx.org.id, body.user_id);
  if (existing) return Errors.conflict('This user is already a member of the organization.', {}, ctx.requestId);
  const row = {
    id: newId('mem'), organization_id: ctx.org.id, user_id: body.user_id,
    role: body.role || 'member', status: 'active', invited_by_user_id: ctx.user.id,
    created_at: ctx.now, updated_at: ctx.now,
  };
  await ctx.store.insert('memberships', row);
  await ctx.audit('organization.member_add', 'membership', row.id, { role: row.role });
  return created({ member: publicRow('memberships', row) });
}

export async function patchMember(ctx) {
  const body = ctx.body || {};
  const member = await ctx.store.getMembership(ctx.org.id, ctx.params.userId);
  if (!member) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const problems = unknownFieldProblems(body, ['role']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  if (body.role && !['admin', 'member'].includes(body.role)) {
    return Errors.validation('role must be admin or member; ownership changes only by transfer.', { field: 'role' }, ctx.requestId);
  }
  if (member.role === 'owner') {
    return Errors.conflict('The organization owner role cannot be changed here. Transfer ownership first.', {}, ctx.requestId);
  }
  if (body.role === 'admin' && ctx.membership.role !== 'owner') {
    return Errors.forbidden('Only the organization owner can grant admin.', ctx.requestId);
  }
  const updated = await ctx.store.update('memberships', member.id, { role: body.role || member.role, updated_at: ctx.now });
  await ctx.audit('organization.member_role_change', 'membership', member.id, { role: updated.role });
  return ok({ member: publicRow('memberships', updated) });
}

export async function removeMember(ctx) {
  const member = await ctx.store.getMembership(ctx.org.id, ctx.params.userId);
  if (!member) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  if (member.role === 'owner') {
    return Errors.conflict('The organization owner cannot be removed. Transfer ownership first.', {}, ctx.requestId);
  }
  await ctx.store.deleteHard('memberships', member.id);
  await ctx.audit('organization.member_remove', 'membership', member.id, {});
  return ok({ removed: true, user_id: ctx.params.userId });
}

export async function transferOwnership(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, ['new_owner_user_id']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  if (typeof body.new_owner_user_id !== 'string' || !body.new_owner_user_id) return Errors.validation('new_owner_user_id is required.', { field: 'new_owner_user_id' }, ctx.requestId);
  const member = await ctx.store.getMembership(ctx.org.id, body.new_owner_user_id);
  if (!member) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  // FK-17 RESTRICT: user hard-delete is blocked until ownership transfers
  // or the org is soft-deleted — this endpoint IS the transfer that
  // unblocks it. The owner role in memberships and organizations.
  // owner_user_id must agree (DB §6.2).
  const oldOwner = await ctx.store.getMembership(ctx.org.id, ctx.org.owner_user_id);
  if (oldOwner) await ctx.store.update('memberships', oldOwner.id, { role: 'admin', updated_at: ctx.now });
  await ctx.store.update('memberships', member.id, { role: 'owner', updated_at: ctx.now });
  await ctx.store.update('organizations', ctx.org.id, { owner_user_id: body.new_owner_user_id, updated_at: ctx.now });
  await ctx.audit('organization.ownership_transfer', 'organization', ctx.org.id, { new_owner_user_id: body.new_owner_user_id });
  return ok({ transferred: true, new_owner_user_id: body.new_owner_user_id });
}

// --- Projects / Targets / Checks (generic CRUD + guards) ---
export const projectsCrud = makeCrud({
  table: 'projects', idPrefix: 'prj', resource: 'project', auditPrefix: 'project',
  createFields: ['name', 'description'],
  updateFields: ['name', 'description'],
  validateCreate: (b) => [...requireString(b, 'name', { maxLength: 200 }), ...(b.description !== undefined && b.description !== null ? requireString(b, 'description', { maxLength: 1000 }) : [])],
  validateUpdate: (b) => [...(b.name !== undefined ? requireString(b, 'name', { maxLength: 200 }) : []), ...(b.description !== undefined && b.description !== null ? requireString(b, 'description', { maxLength: 1000 }) : [])],
  onDeleteGuard: async (ctx, project) => {
    // DB §6.4: projects are hard-deleted only when they contain no targets;
    // otherwise the delete is rejected with 409 CONFLICT.
    const n = await ctx.store.count('monitoring_targets', { organization_id: ctx.org.id, project_id: project.id });
    if (n > 0) {
      return Errors.conflict(`Project still contains ${n} target(s). Remove or move the targets first.`, { resource_type: 'project', existing_id: project.id }, ctx.requestId);
    }
    return null;
  },
});

export const targetsCrud = makeCrud({
  table: 'monitoring_targets', idPrefix: 'tgt', resource: 'target', auditPrefix: 'target',
  createFields: ['name', 'target_kind', 'address', 'port', 'scope_json', 'device_json', 'labels_json', 'project_id'],
  updateFields: ['name', 'target_kind', 'address', 'port', 'scope_json', 'device_json', 'labels_json', 'project_id'],
  validateCreate: validateTargetCreate,
  validateUpdate: validateTargetUpdate,
  beforeCreate: async (ctx, body) => {
    if (body.project_id && !(await ctx.store.get('projects', body.project_id, ctx.org.id))) {
      return Errors.notFound('The requested resource was not found.', ctx.requestId);
    }
    return null;
  },
  beforeUpdate: async (ctx, existing, body) => {
    if (body.project_id && !(await ctx.store.get('projects', body.project_id, ctx.org.id))) {
      return Errors.notFound('The requested resource was not found.', ctx.requestId);
    }
    return null;
  },
  auditActionForUpdate: (existing, body) => (body.scope_json !== undefined ? 'target.scope_change' : 'target.update'),
  idempotent: true,
  softDelete: true,
  onCreate: (ctx) => ({
    status: 'unknown',
    created_by_user_id: ctx.user.id,
    project_id: ctx.body.project_id || null,
  }),
  onDeleteGuard: async (ctx, target) => {
    // FK-30 RESTRICT: target hard-delete blocked while checks exist.
    // FK-34 RESTRICT (D-RULE-1): blocked while a target-scoped rule exists.
    // FK-31/FK-35 RESTRICT: results/incidents age out by retention only.
    const guard = await restrictGuard(ctx, 'monitoring_targets', target.id, [
      { childTable: 'monitoring_checks', filter: { organization_id: ctx.org.id, target_id: target.id }, label: 'check(s)' },
      { childTable: 'alert_rules', filter: { organization_id: ctx.org.id, target_id: target.id }, label: 'target-scoped alert rule(s)' },
    ]);
    if (guard) return guard;
    const results = await ctx.store.count('monitoring_results', { organization_id: ctx.org.id, target_id: target.id });
    if (results > 0) {
      return Errors.conflict(`Target has ${results} stored result(s) that age out by retention only (FK-31 RESTRICT). Soft-deleted targets stop checks; results are not deleted with the target.`, { resource_type: 'monitoring_targets', existing_id: target.id }, ctx.requestId);
    }
    return null;
  },
});

export const checksCrud = makeCrud({
  table: 'monitoring_checks', idPrefix: 'chk', resource: 'check', auditPrefix: 'check',
  createFields: ['name', 'check_type', 'probe_source', 'target_id', 'project_id', 'interval_seconds', 'enabled', 'timeout_ms', 'thresholds_json'],
  updateFields: ['name', 'check_type', 'probe_source', 'interval_seconds', 'enabled', 'timeout_ms', 'thresholds_json'],
  validateCreate: validateCheckCreate,
  validateUpdate: validateCheckUpdate,
  beforeCreate: async (ctx, body) => {
    if (body.target_id && !(await ctx.store.get('monitoring_targets', body.target_id, ctx.org.id))) {
      return Errors.notFound('The requested resource was not found.', ctx.requestId);
    }
    if (body.project_id && !(await ctx.store.get('projects', body.project_id, ctx.org.id))) {
      return Errors.notFound('The requested resource was not found.', ctx.requestId);
    }
    return h03Gate(ctx, { ...body, enabled: body.enabled ?? 1, interval_seconds: body.interval_seconds ?? 300 });
  },
  beforeUpdate: async (ctx, existing, body) => {
    const merged = { ...existing, ...body };
    // Merged check_type/probe_source compatibility.
    const problems = validateCheckUpdate({ check_type: merged.check_type, probe_source: merged.probe_source });
    if (problems.length) return problemsResponse(problems, ctx.requestId);
    return h03Gate(ctx, merged, existing.id);
  },
  idempotent: true,
  softDelete: true,
  onCreate: (ctx) => ({
    interval_seconds: ctx.body.interval_seconds ?? 300,
    enabled: ctx.body.enabled ?? 1,
    timeout_ms: ctx.body.timeout_ms ?? 10000,
  }),
  // Phase 8 deploy audit H-1: a check without a schedule row can never
  // become due — creation must insert monitoring_schedules (due now,
  // first tick executes), patch keeps it in sync, delete disables it.
  afterCreate: async (ctx, row) => {
    await ctx.store.insert('monitoring_schedules', {
      id: newId('sch'), organization_id: ctx.org.id, check_id: row.id,
      interval_seconds: row.interval_seconds ?? 300,
      enabled: row.enabled ?? 1, next_run_at: ctx.now,
      last_run_at: null, last_job_id: null,
      created_at: ctx.now, updated_at: ctx.now,
    });
  },
  // Schedule sync on every patch (not only enabled changes): this is
  // also the re-enable path for a schedule disabled by the ticks'
  // scheduler-lag self-heal (2026-12-18, scheduler.mjs header) — when
  // the check is re-enabled here, schedule.enabled follows. next_run_at
  // is deliberately left untouched: a stale-past value makes the
  // schedule due on the next tick (monitoring resumes immediately and
  // advances from that tick's now; no catch-up burst).
  afterUpdate: async (ctx, row) => {
    const schedule = await ctx.store.getScheduleByCheckId(row.id, ctx.org.id);
    if (schedule) {
      await ctx.store.update('monitoring_schedules', schedule.id, {
        interval_seconds: row.interval_seconds ?? schedule.interval_seconds,
        enabled: row.enabled ?? schedule.enabled, updated_at: ctx.now,
      }, ctx.org.id);
    }
  },
  afterRemove: async (ctx, row) => {
    const schedule = await ctx.store.getScheduleByCheckId(row.id, ctx.org.id);
    if (schedule) {
      await ctx.store.update('monitoring_schedules', schedule.id,
        { enabled: 0, updated_at: ctx.now }, ctx.org.id);
    }
  },
  onDeleteGuard: async (ctx, check) => {
    // FK-40 RESTRICT (D-RULE-1): check delete blocked while a check-scoped
    // rule exists. FK-37 CASCADE: the schedule row is deleted with the
    // check (DB §6.8 — no history is kept there).
    const guard = await restrictGuard(ctx, 'monitoring_checks', check.id, [
      { childTable: 'alert_rules', filter: { organization_id: ctx.org.id, check_id: check.id }, label: 'check-scoped alert rule(s)' },
    ]);
    if (guard) return guard;
    const schedule = await ctx.store.getScheduleByCheckId(check.id, ctx.org.id);
    if (schedule) await ctx.store.deleteHard('monitoring_schedules', schedule.id, ctx.org.id);
    return null;
  },
});

export async function probeTarget(ctx) {
  const target = await ctx.store.get('monitoring_targets', ctx.params.targetId, ctx.org.id);
  if (!target) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const validation = await validateTargetAddress({ address: target.address, resolve: ctx.resolve || null });
  if (!validation.ok) {
    await ctx.audit('security.ssrf_blocked', 'target', target.id, { blocked: validation.code, detail: validation.detailReason || validation.reason });
    return Errors.semantic(validation.reason, { code: validation.code }, ctx.requestId);
  }
  if (target.port !== null && target.port !== undefined) {
    const portDecision = cloudTcpPortDecision(target.port, { s1Passed: ctx.s1Passed === true });
    if (!portDecision.allowed) {
      await ctx.audit('security.ssrf_blocked', 'target', target.id, { blocked: 'port', detail: portDecision.detailReason || portDecision.reason });
      return Errors.semantic(portDecision.reason, { field: 'port' }, ctx.requestId);
    }
  }
  // Real single-shot, unstored probe. Hostname targets fail closed
  // without a configured resolver (Round 1 SSRF finalisation).
  const probe = await probeHttp({ url: targetUrl(target), fetchImpl: ctx.probeTransport?.fetch, resolve: ctx.resolve || null });
  if (probe.execution_state === 'BLOCKED') {
    await ctx.audit('security.ssrf_blocked', 'target', target.id, { detail: probe._detail_reason || probe.error_code });
  }
  await ctx.audit('target.probe', 'target', target.id, {});
  return ok({ result: toApiResult({ ...probe, id: null, target_id: target.id, check_id: null, agent_id: null, latency_ms: probe.latency_ms, value_json: JSON.stringify(probe.value), sample_count: probe.sample_count, success_count: probe.success_count }) });
}

// --- Devices (filtered view over monitoring_targets, target_kind='device') ---
export async function listDevices(ctx) {
  const { limit } = pagination(ctx);
  const rows = (await ctx.store.list('monitoring_targets', { organization_id: ctx.org.id, target_kind: 'device' }, { limit })).filter((r) => !r.deleted_at);
  return ok(listResponse(rows.map((r) => publicRow('monitoring_targets', r)), { limit }));
}

export async function getDevice(ctx) {
  const row = await ctx.store.get('monitoring_targets', ctx.params.deviceId, ctx.org.id);
  if (!row || row.target_kind !== 'device') return Errors.notFound('The requested resource was not found.', ctx.requestId);
  return ok({ device: publicRow('monitoring_targets', row) });
}

export async function patchDevice(ctx) {
  const row = await ctx.store.get('monitoring_targets', ctx.params.deviceId, ctx.org.id);
  if (!row || row.target_kind !== 'device') return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['name', 'device_json'])];
  if (body.name !== undefined) problems.push(...requireString(body, 'name', { maxLength: 200 }));
  if (body.device_json !== undefined && (!isPlainObject(body.device_json) || JSON.stringify(body.device_json).length > 16384)) {
    problems.push({ field: 'device_json', message: 'device_json must be a JSON object.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const patch = { updated_at: ctx.now };
  if (body.name !== undefined) patch.name = body.name;
  if (body.device_json !== undefined) patch.device_json = JSON.stringify(body.device_json);
  const updated = await ctx.store.update('monitoring_targets', row.id, patch, ctx.org.id);
  await ctx.audit('device.update', 'target', row.id, {});
  return ok({ device: publicRow('monitoring_targets', updated) });
}

export async function getDeviceMetrics(ctx) {
  const row = await ctx.store.get('monitoring_targets', ctx.params.deviceId, ctx.org.id);
  if (!row || row.target_kind !== 'device') return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const results = await ctx.store.list('monitoring_results', { organization_id: ctx.org.id, target_id: row.id }, { limit: 20 });
  return ok({ device_id: row.id, metrics: results.map((r) => toApiResult(r)) });
}

// --- Checks: run (creates an agent job for agent checks — idempotent) ---
export async function runCheck(ctx) {
  const check = await ctx.store.get('monitoring_checks', ctx.params.checkId, ctx.org.id);
  if (!check) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const target = await ctx.store.get('monitoring_targets', check.target_id, ctx.org.id);
  // H-03: a manual run of a check beyond the admitted equivalent set
  // pauses with a quota response instead of spending write budget.
  {
    const checks = await ctx.store.list('monitoring_checks', { organization_id: ctx.org.id }, { limit: 500 });
    const admission = h03AdmissionForChecks(checks, check);
    if (!admission.admitted) {
      await ctx.audit('quota.paused', 'check', check.id, { equivalents: admission.equivalents, limit: admission.limit });
      return quotaResponse(ctx, 'This check is paused by the free-tier monitoring budget (H-03). Lengthen its interval or disable another check.', { equivalents: admission.equivalents, limit: admission.limit });
    }
  }
  // Phase 8 Round 3 (D-P7R2-4): quota throttle + prefer-local consumers
  // for a manual run. At >=85% the router passes the decision in
  // ctx.quota instead of delaying /run outright: a matrix-compatible
  // cloud check (dns_lookup today) with a fresh, in-scope agent is
  // routed to an agent job; anything else is delayed honestly. Existing
  // scheduled monitoring is not touched by this path.
  const throttled = ctx.quota?.throttled === true;
  if (throttled && check.probe_source === 'local_agent') {
    // Audit M-2: manual agent-job creation spends write budget too;
    // delay it like other new non-critical work. Scheduled agent
    // monitoring (dispatcher) is untouched.
    await ctx.audit('quota.throttled', 'check', check.id, { ladder_step: 1, prefer_local: 'already_local' });
    return {
      status: 429,
      headers: { 'Retry-After': String(QUOTA_THROTTLE_RETRY_SECONDS) },
      body: { error: { code: 'QUOTA_THROTTLED', message: 'New checks are delayed — monitoring of your existing targets continues normally.', details: { ladder_step: 1, retry_after_seconds: QUOTA_THROTTLE_RETRY_SECONDS, prefer_local: 'already_local' }, request_id: ctx.requestId } },
    };
  }
  if (throttled && check.probe_source === 'cloud_probe') {
    const routed = await findPreferLocalAgent({ store: ctx.store, orgId: ctx.org.id, check, target, now: ctx.now });
    if (routed.agent) {
      const runLocal = async (idem) => {
        const job = preferLocalJobRow({
          id: newId('job'), orgId: ctx.org.id, check, now: ctx.now,
          idempotencyKey: idem ? idem.key : `job_${randomToken(12)}`,
          payloadHash: idem ? idem.payloadHash : null,
        });
        await ctx.store.insert('agent_jobs', job);
        const response = { job: publicRow('agent_jobs', job), routing: 'local_agent', routing_reason: 'quota_prefer_local' };
        if (idem) await ctx.store.update('agent_jobs', job.id, { original_response_json: JSON.stringify(response) }, ctx.org.id);
        await ctx.audit('check.run', 'check', check.id, { job_id: job.id, routing: 'local_agent', quota_ladder_step: 7 });
        await chargeRowsWritten(ctx.store, ctx.org.id, writeUnitsForRows(6), ctx.now); // audit H-2 producer
        return { row: job, response, status: 201 };
      };
      return idempotentCreate(ctx, { table: 'agent_jobs', resourceType: 'job', auditAction: 'check.run', createFn: runLocal });
    }
    await ctx.audit('quota.throttled', 'check', check.id, { ladder_step: 1, prefer_local: routed.reason });
    return {
      status: 429,
      headers: { 'Retry-After': String(QUOTA_THROTTLE_RETRY_SECONDS) },
      body: { error: { code: 'QUOTA_THROTTLED', message: 'New checks are delayed — monitoring of your existing targets continues normally.', details: { ladder_step: 1, retry_after_seconds: QUOTA_THROTTLE_RETRY_SECONDS, prefer_local: routed.reason }, request_id: ctx.requestId } },
    };
  }
  if (check.probe_source === 'local_agent') {
    // Scan authorization: port_scan / lan_discovery / snmp_poll need
    // scope_json.scan_allowed = true + explicit ownership confirmation.
    if (['port_scan', 'lan_discovery', 'snmp_poll'].includes(check.check_type)) {
      const scanCheck = checkScanAuthorization({ jobType: check.check_type, target, confirmed: (ctx.body || {}).scan_confirmed === true });
      if (!scanCheck.ok) {
        await ctx.audit('scan.rejected', 'target', check.target_id, { reason: scanCheck.reason });
        return Errors.semantic(scanCheck.reason, { field: 'scan_confirmed' }, ctx.requestId);
      }
      await ctx.audit('scan.authorized', 'target', check.target_id, { check_type: check.check_type });
    }
    const run = async (idem) => {
      const job = {
        id: newId('job'), organization_id: ctx.org.id, agent_id: null, check_id: check.id,
        target_id: check.target_id, job_type: check.check_type, payload_json: JSON.stringify({ ownership_confirmed: (ctx.body || {}).scan_confirmed === true }),
        status: 'scheduled', lease_expires_at: null, retry_count: 0, max_retries: 3,
        // DB §6.11: agent_jobs.idempotency_key is NOT NULL. A client key is
        // used when supplied; otherwise the server generates one, so every
        // job is idempotent on its key (G2-05) even without a header.
        idempotency_key: idem ? idem.key : `job_${randomToken(12)}`,
        payload_hash: idem ? idem.payloadHash : null,
        result_summary_json: null, created_at: ctx.now, updated_at: ctx.now, claimed_at: null, completed_at: null,
      };
      await ctx.store.insert('agent_jobs', job);
      const response = { job: publicRow('agent_jobs', job) };
      if (idem) await ctx.store.update('agent_jobs', job.id, { original_response_json: JSON.stringify(response) }, ctx.org.id);
      await ctx.audit('check.run', 'check', check.id, { job_id: job.id });
      await chargeRowsWritten(ctx.store, ctx.org.id, writeUnitsForRows(6), ctx.now); // audit H-2 producer
      return { row: job, response, status: 201 };
    };
    return idempotentCreate(ctx, { table: 'agent_jobs', resourceType: 'job', auditAction: 'check.run', createFn: run });
  }
  // Round 2 (2026-12-09): cloud checks execute directly — no job row
  // (P4-T07 line 214; handlers.mjs runCheck precedent). A manual run is
  // a single-shot, unstored probe: the scheduled path (cloudProbe.mjs
  // executeDueCloudJobs) is what stores results and correlates
  // incidents, not this endpoint. The result is real (probeHttp /
  // probeTcp with the injected transport), never the old stub.
  if (!target) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  let probe;
  if (check.check_type === 'tcp_connect') {
    probe = await probeTcp({ host: targetHost(target), port: target.port, connect: ctx.probeTransport?.connect, resolve: ctx.resolve || null, requirePortAllowlist: true, s1Passed: ctx.s1Passed === true });
  } else if (check.check_type === 'http_status' || check.check_type === 'https_rtt' || check.check_type === 'http_check') {
    probe = await probeHttp({ url: targetUrl(target), fetchImpl: ctx.probeTransport?.fetch, resolve: ctx.resolve || null });
  } else {
    await ctx.audit('check.run', 'check', check.id, { reason: `unsupported cloud check type: ${check.check_type}` });
    return Errors.semantic(`unsupported cloud check type: ${check.check_type}`, { field: 'check_type' }, ctx.requestId);
  }
  if (probe.execution_state === 'BLOCKED') {
    await ctx.audit('security.ssrf_blocked', 'check', check.id, { detail: probe._detail_reason || probe.error_code });
  }
  await ctx.audit('check.run', 'check', check.id, {});
  return ok({ result: toApiResult({ ...probe, id: null, target_id: check.target_id, check_id: check.id, agent_id: null, latency_ms: probe.latency_ms, value_json: JSON.stringify(probe.value), sample_count: probe.sample_count, success_count: probe.success_count }) });
}

// --- Device refresh (creates an agent job — idempotent, G2-01 row 4) ---
export async function refreshDevice(ctx) {
  const device = await ctx.store.get('monitoring_targets', ctx.params.deviceId, ctx.org.id);
  if (!device || device.target_kind !== 'device') return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const run = async (idem) => {
    const job = {
      id: newId('job'), organization_id: ctx.org.id, agent_id: null, check_id: null,
      target_id: device.id, job_type: 'device_metrics', payload_json: '{}',
      status: 'scheduled', lease_expires_at: null, retry_count: 0, max_retries: 3,
      // DB §6.11: agent_jobs.idempotency_key is NOT NULL (see runCheck).
      idempotency_key: idem ? idem.key : `job_${randomToken(12)}`,
      payload_hash: idem ? idem.payloadHash : null,
      result_summary_json: null, created_at: ctx.now, updated_at: ctx.now, claimed_at: null, completed_at: null,
    };
    await ctx.store.insert('agent_jobs', job);
    const response = { job: publicRow('agent_jobs', job) };
    if (idem) await ctx.store.update('agent_jobs', job.id, { original_response_json: JSON.stringify(response) }, ctx.org.id);
    await ctx.audit('device.refresh', 'target', device.id, { job_id: job.id });
    return { row: job, response, status: 201 };
  };
  return idempotentCreate(ctx, { table: 'agent_jobs', resourceType: 'job', auditAction: 'device.refresh', createFn: run });
}

// --- Measurements ---
export async function listMeasurements(ctx) {
  const { limit } = pagination(ctx);
  const filter = { organization_id: ctx.org.id };
  if (ctx.query.target_id) filter.target_id = ctx.query.target_id;
  if (ctx.query.check_id) filter.check_id = ctx.query.check_id;
  if (ctx.query.granularity) filter.granularity = ctx.query.granularity;
  const rows = await ctx.store.list('monitoring_results', filter, { limit });
  return ok(listResponse(rows.map((r) => toApiResult(r)), { limit }));
}

export async function getMeasurement(ctx) {
  const row = await ctx.store.get('monitoring_results', ctx.params.resultId, ctx.org.id);
  if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  return ok({ result: toApiResult(row) });
}

export async function measurementsSummary(ctx) {
  const { limit } = pagination(ctx);
  const filter = { organization_id: ctx.org.id };
  if (ctx.query.target_id) filter.target_id = ctx.query.target_id;
  const rows = await ctx.store.list('monitoring_results', filter, { limit: 500 });
  // Honest aggregation, labelled as such: medians of stored rows, never
  // presented as single measured samples (P4-T05 §5).
  const latencies = rows.map((r) => r.latency_ms).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  const failed = rows.filter((r) => r.execution_state === 'FAILED' || r.execution_state === 'TIMEOUT').length;
  return ok({
    summary: {
      samples: rows.length,
      median_latency_ms: median, // null when unknown — never 0
      failed_probes: failed, // failed-probe share, never labelled packet loss (P4-T11 §2.2)
      packet_loss: null, // only from method=icmp rows; none here unless an ICMP row exists
      aggregated: true,
      window: ctx.query.window || 'all stored rows in scope',
    },
  });
}

export async function quickRunHandler(ctx) {
  // No-account endpoint. Result is NOT stored. Only the platform-wide
  // quick-run counter is written (API §7.8 note).
  // Round 2 (2026-12-09): https_rtt / http_status run the real probe
  // (probeHttp, injected transport); dns_lookup / reverse_dns still go
  // through the probes.mjs stub — no DoH client exists in this round,
  // so those return the honest not-implemented result, never a fake
  // measurement. The allowlist 422 (probes.mjs quickRun) is unchanged.
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, ['check_type', 'target']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  if (body.check_type === 'https_rtt' || body.check_type === 'http_status') {
    const address = typeof body.target === 'string' ? body.target : (body.target?.address ?? null);
    if (!address) return Errors.semantic('quick-run requires a target address.', { field: 'target' }, ctx.requestId);
    const url = address.startsWith('http://') || address.startsWith('https://') ? address : `https://${address}`;
    const probe = await probeHttp({ url, fetchImpl: ctx.probeTransport?.fetch, resolve: ctx.resolve || null });
    await ctx.meter('quick_run', 1, { platformWide: true });
    return ok({ result: toApiResult({ ...probe, id: null, target_id: null, check_id: null, agent_id: null, latency_ms: probe.latency_ms, value_json: JSON.stringify(probe.value), sample_count: probe.sample_count, success_count: probe.success_count }), stored: false });
  }
  const out = await quickRun({ checkType: body.check_type, target: body.target });
  if (!out.ok) return Errors.semantic(out.reason, { field: 'check_type' }, ctx.requestId);
  await ctx.meter('quick_run', 1, { platformWide: true });
  return ok({ result: toApiResult({ ...out.result, id: null, target_id: null, check_id: null, agent_id: null, latency_ms: out.result.latency_ms, value_json: JSON.stringify(out.result.value), sample_count: out.result.sample_count, success_count: out.result.success_count }), stored: false });
}

export async function exportMeasurements(ctx) {
  const { limit } = pagination(ctx);
  const rows = await ctx.store.list('monitoring_results', { organization_id: ctx.org.id }, { limit });
  const format = ctx.query.format || 'json';
  if (format === 'csv') {
    const header = 'id,target_id,check_id,method,measured_at,execution_state,latency_ms\n';
    const lines = rows.map((r) => [r.id, r.target_id, r.check_id || '', r.method, r.measured_at, r.execution_state, r.latency_ms ?? ''].join(',')).join('\n');
    return { status: 200, headers: { 'Content-Type': 'text/csv' }, body: header + lines };
  }
  return ok({ results: rows.map((r) => toApiResult(r)) });
}

// --- Incidents ---
export const incidentsCrud = {
  list: async (ctx) => {
    const { limit } = pagination(ctx);
    const rows = await ctx.store.list('incidents', { organization_id: ctx.org.id }, { limit });
    return ok(listResponse(rows.map((r) => publicRow('incidents', r)), { limit }));
  },
  get: async (ctx) => {
    const row = await ctx.store.get('incidents', ctx.params.incidentId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    return ok({ incident: publicRow('incidents', row) });
  },
  acknowledge: async (ctx) => {
    const row = await ctx.store.get('incidents', ctx.params.incidentId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    const timeline = JSON.parse(row.timeline_json || '[]');
    timeline.push({ state: 'acknowledged', at: ctx.now, note: `acknowledged by ${ctx.user.id}` });
    const updated = await ctx.store.update('incidents', row.id, { timeline_json: JSON.stringify(timeline), updated_at: ctx.now }, ctx.org.id);
    await ctx.audit('incident.acknowledge', 'incident', row.id, {});
    return ok({ incident: publicRow('incidents', updated) });
  },
  resolve: async (ctx) => {
    const row = await ctx.store.get('incidents', ctx.params.incidentId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    const timeline = JSON.parse(row.timeline_json || '[]');
    timeline.push({ state: 'resolved', at: ctx.now, note: 'resolved manually' });
    const updated = await ctx.store.update('incidents', row.id, { status: 'resolved', resolved_at: ctx.now, last_transition_at: ctx.now, timeline_json: JSON.stringify(timeline), updated_at: ctx.now }, ctx.org.id);
    await ctx.audit('incident.resolve', 'incident', row.id, {});
    return ok({ incident: publicRow('incidents', updated) });
  },
};

// --- Alerts / rules / channels ---
async function readAlertIds(ctx) {
  const rows = await ctx.store.list('user_preferences', { user_id: ctx.user.id, organization_id: ctx.org.id, pref_key: 'notification_read_alert_ids' }, { limit: 5 });
  try {
    const value = JSON.parse(rows[0]?.pref_value_json || '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  } catch { return []; }
}

function alertNotification(row, readIds) {
  return {
    ...publicRow('alerts', row),
    notification: {
      channel: 'in_app',
      read: readIds.includes(row.id),
      history: row.status === 'resolved',
    },
  };
}

export const alertsCrud = {
  // In-app notification surface (Round 1): active + resolved history,
  // per-user read state in user_preferences (no new table), unread count.
  list: async (ctx) => {
    const { limit } = pagination(ctx);
    let rows = await ctx.store.list('alerts', { organization_id: ctx.org.id }, { limit: 500 });
    rows = rows.sort((a, b) => (b.last_fired_at ?? b.created_at ?? 0) - (a.last_fired_at ?? a.created_at ?? 0));
    const readIds = await readAlertIds(ctx);
    const unreadCount = rows.filter((r) => !readIds.includes(r.id) && r.status !== 'resolved').length;
    if (ctx.query.status) rows = rows.filter((r) => r.status === ctx.query.status);
    if (ctx.query.alert_type) rows = rows.filter((r) => r.alert_type === ctx.query.alert_type);
    if (ctx.query.history === 'true') rows = rows.filter((r) => r.status === 'resolved');
    if (ctx.query.unread === 'true') rows = rows.filter((r) => !readIds.includes(r.id) && r.status !== 'resolved');
    const page = rows.slice(0, limit);
    return ok({
      items: page.map((r) => alertNotification(r, readIds)),
      meta: { count: page.length, limit, next_cursor: null, unread_count: unreadCount, channel: 'in_app' },
    });
  },
  get: async (ctx) => {
    const row = await ctx.store.get('alerts', ctx.params.alertId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    return ok({ alert: alertNotification(row, await readAlertIds(ctx)) });
  },
  read: async (ctx) => {
    const row = await ctx.store.get('alerts', ctx.params.alertId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    const readIds = await readAlertIds(ctx);
    if (!readIds.includes(row.id)) {
      const next = [...readIds, row.id].slice(-500);
      const existing = (await ctx.store.list('user_preferences', { user_id: ctx.user.id, organization_id: ctx.org.id, pref_key: 'notification_read_alert_ids' }, { limit: 5 }))[0];
      if (existing) await ctx.store.update('user_preferences', existing.id, { pref_value_json: JSON.stringify(next), updated_at: ctx.now });
      else await ctx.store.insert('user_preferences', { id: newId('prf'), user_id: ctx.user.id, organization_id: ctx.org.id, pref_key: 'notification_read_alert_ids', pref_value_json: JSON.stringify(next), updated_at: ctx.now });
    }
    await ctx.audit('notification.read', 'alert', row.id, {});
    return ok({ alert: alertNotification(row, [...readIds, row.id]), read: true });
  },
  acknowledge: async (ctx) => {
    const row = await ctx.store.get('alerts', ctx.params.alertId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    if (row.status === 'resolved') return Errors.conflict('A resolved alert cannot be acknowledged.', {}, ctx.requestId);
    const updated = await ctx.store.update('alerts', row.id, { status: 'acknowledged', acknowledged_at: ctx.now, acknowledged_by_user_id: ctx.user.id, updated_at: ctx.now }, ctx.org.id);
    await ctx.audit('alert.acknowledge', 'alert', row.id, {});
    return ok({ alert: alertNotification(updated, await readAlertIds(ctx)) });
  },
  resolve: async (ctx) => {
    const row = await ctx.store.get('alerts', ctx.params.alertId, ctx.org.id);
    if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    const updated = await ctx.store.update('alerts', row.id, { status: 'resolved', resolved_at: ctx.now, updated_at: ctx.now }, ctx.org.id);
    await ctx.audit('alert.resolve', 'alert', row.id, {});
    return ok({ alert: alertNotification(updated, await readAlertIds(ctx)) });
  },
};

export const alertRulesCrud = makeCrud({
  table: 'alert_rules', idPrefix: 'rul', resource: 'alert_rule', auditPrefix: 'alert_rule',
  createFields: ['target_id', 'check_id', 'alert_type', 'threshold_json', 'severity', 'cooldown_seconds', 'enabled', 'notify_channel_ids_json'],
  updateFields: ['alert_type', 'threshold_json', 'severity', 'cooldown_seconds', 'enabled', 'notify_channel_ids_json'],
  validateCreate: validateAlertRuleCreate,
  validateUpdate: validateAlertRuleUpdate,
  beforeCreate: async (ctx, body) => {
    if (body.target_id && !(await ctx.store.get('monitoring_targets', body.target_id, ctx.org.id))) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    if (body.check_id && !(await ctx.store.get('monitoring_checks', body.check_id, ctx.org.id))) return Errors.notFound('The requested resource was not found.', ctx.requestId);
    return null;
  },
  idempotent: true,
  softDelete: true,
  onCreate: (ctx) => ({
    severity: ctx.body.severity || 'warning',
    cooldown_seconds: ctx.body.cooldown_seconds ?? 900,
    enabled: ctx.body.enabled ?? 1,
    created_by_user_id: ctx.user.id,
  }),
});

// --- Notification channels (Phase 6 Round 2, 6.3) ---
// in_app unconditional; browser_push Android-scoped (D-P6-3 (a));
// telegram owner-created bot (D-P6-4 (a)); email/sms reserved 422
// (D-P6-5 (b) — no email channel in Phase 6).
function pushEndpointProblems(configJson) {
  let cfg = configJson;
  if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch { return []; } }
  const endpoint = cfg?.subscription?.endpoint;
  if (endpoint === undefined) return [];
  const problem = validatePushEndpoint(endpoint);
  return problem ? [{ field: 'config_json.subscription.endpoint', message: `push endpoint refused: ${problem}` }] : [];
}

const channelsCrudBase = makeCrud({
  table: 'notification_channels', idPrefix: 'nch', resource: 'notification_channel', auditPrefix: 'notification_channel',
  createFields: ['channel_type', 'name', 'config_json', 'enabled'],
  updateFields: ['name', 'config_json', 'enabled'],
  validateUpdate: (b) => [...(b.name !== undefined ? requireString(b, 'name', { maxLength: 200 }) : []), ...validateChannelConfig(b.config_json), ...pushEndpointProblems(b.config_json), ...(b.enabled !== undefined && ![true,false,0,1].includes(b.enabled) ? [{field:'enabled',message:'enabled must be a boolean.'}] : [])],
  validateCreate: (b) => {
    const problems = [...validateChannelCreate(b, { encryptionKeyAvailable: true }), ...pushEndpointProblems(b.config_json)];
    problems.push(...requireString(b, 'name', { maxLength: 200 }));
    return problems;
  },
  onCreate: (ctx) => ({ created_by_user_id: ctx.user.id, enabled: ctx.body.enabled ?? 1 }),
  onDeleteGuard: async () => null, // hard delete immediately (credentials); audit row written by makeCrud
});

export async function createChannel(ctx) {
  const body = ctx.body || {};
  if (body.channel_type === 'telegram') {
    // Owner-supplied bot config via secure flow: token arrives once,
    // is encrypted immediately, plaintext is never stored or returned.
    if (!ctx.encryptionKey) {
      return Errors.unavailable('Telegram channels cannot be created without the encryption key (503). The token is never stored in plaintext.', ctx.requestId);
    }
    const problems = [
      ...unknownFieldProblems(body, ['channel_type', 'name', 'config_json', 'enabled', 'bot_token']),
      ...requireString(body, 'name', { maxLength: 200 }),
      ...requireString(body, 'bot_token', { maxLength: 200 }),
      ...validateChannelConfig(body.config_json),
    ];
    const config = typeof body.config_json === 'string'
      ? (() => { try { return JSON.parse(body.config_json); } catch { return {}; } })()
      : (body.config_json || {});
    if (!config.chat_id) problems.push({ field: 'config_json.chat_id', message: 'config_json.chat_id is required (owner opt-in: message your bot first, then use that chat id).' });
    if (problems.length) return problemsResponse(problems, ctx.requestId);
    let ciphertext;
    try { ciphertext = await encryptSecret(body.bot_token, ctx.encryptionKey); }
    catch { return Errors.unavailable('Encryption key is misconfigured; channel not created.', ctx.requestId); }
    const row = {
      id: newId('nch'), organization_id: ctx.org.id, channel_type: 'telegram',
      name: body.name, config_json: JSON.stringify(config),
      bot_token_ciphertext: ciphertext, enabled: body.enabled ?? 1,
      verified_at: null, created_by_user_id: ctx.user.id,
      created_at: ctx.now, updated_at: ctx.now,
    };
    await ctx.store.insert('notification_channels', row);
    await ctx.audit('notification_channel.create', 'notification_channel', row.id, { channel_type: 'telegram' });
    return created({ notification_channel: publicRow('notification_channels', row), telegram_free_status: TELEGRAM_FREE_STATUS });
  }
  if (body.bot_token !== undefined) {
    return problemsResponse([{ field: 'bot_token', message: 'bot_token is only accepted for telegram channels.' }], ctx.requestId);
  }
  const result = await channelsCrudBase.create(ctx);
  if (body.channel_type === 'browser_push' && result.status === 201) {
    return jsonResponse(201, { ...result.body, push_promise: PUSH_PROMISE });
  }
  return result;
}

export const channelsCrud = { ...channelsCrudBase, create: createChannel };

export async function testChannel(ctx) {
  const channel = await ctx.store.get('notification_channels', ctx.params.channelId, ctx.org.id);
  if (!channel) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const registry = CHANNEL_REGISTRY[channel.channel_type];
  if (!registry || !registry.sends) {
    await ctx.audit('notification_channel.test', 'notification_channel', channel.id, { sent: false, reason: registry?.status || 'unknown channel type' });
    return Errors.unavailable(`Channel type ${channel.channel_type} cannot send (${registry?.status || 'unknown'}).`, ctx.requestId);
  }
  const receipt = await deliverToChannel({
    store: ctx.store, channel,
    alert: { id: null, title: 'NetMonitor test notification', message: 'This is a test from FS AI NetMonitor.', severity: 'info' },
    transport: ctx.notificationTransport, encryptionKey: ctx.encryptionKey, vapid: ctx.vapid, now: ctx.now,
  });
  await ctx.audit('notification_channel.test', 'notification_channel', channel.id, { sent: receipt.state === 'delivered', receipt_state: receipt.state, attempts: receipt.attempts });
  return ok({ receipt });
}

// --- Browser-push subscriptions (B-N5 Android-scoped) ---
export async function getPushConfig(ctx) {
  return ok({
    vapid_public_key: ctx.vapid?.publicKey ?? null,
    configured: !!(ctx.vapid?.publicKey && ctx.vapid?.privateKeyJwk),
    push_promise: PUSH_PROMISE,
  });
}

export async function createPushSubscription(ctx) {
  const body = ctx.body || {};
  const sub = body.subscription || {};
  const problems = [...unknownFieldProblems(body, ['subscription', 'name', 'platform'])];
  const endpointProblem = validatePushEndpoint(sub.endpoint);
  if (endpointProblem) {
    problems.push({ field: 'subscription.endpoint', message: `subscription.endpoint refused: ${endpointProblem}` });
  }
  if (body.platform !== undefined && !['android', 'unknown'].includes(body.platform)) {
    problems.push({ field: 'platform', message: 'platform must be android or unknown — push is promised Android-scoped only (B-N5); iOS/Windows are UNMEASURED.' });
  }
  if (body.name !== undefined) problems.push(...requireString(body, 'name', { maxLength: 200 }));
  const keysProblem = validatePushKeys(sub.keys);
  if (keysProblem) problems.push({ field: 'subscription.keys', message: keysProblem });
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const row = {
    id: newId('nch'), organization_id: ctx.org.id, channel_type: 'browser_push',
    name: body.name || 'Browser push (Android)',
    config_json: JSON.stringify({ subscription: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, platform: body.platform || 'android' }),
    bot_token_ciphertext: null, enabled: 1, verified_at: ctx.now,
    created_by_user_id: ctx.user.id, created_at: ctx.now, updated_at: ctx.now,
  };
  await ctx.store.insert('notification_channels', row);
  await ctx.audit('push_subscription.create', 'notification_channel', row.id, { platform: body.platform || 'android' });
  return created({ notification_channel: publicRow('notification_channels', row), push_promise: PUSH_PROMISE });
}

export async function deletePushSubscription(ctx) {
  const channel = await ctx.store.get('notification_channels', ctx.params.channelId, ctx.org.id);
  if (!channel || channel.channel_type !== 'browser_push') return Errors.notFound('The requested resource was not found.', ctx.requestId);
  await ctx.store.deleteHard('notification_channels', channel.id, ctx.org.id);
  await ctx.audit('push_subscription.delete', 'notification_channel', channel.id, {});
  return ok({ deleted: true, id: channel.id });
}

// --- Reports (on demand; D-P6-7 (a) no saved definitions, D-P6-8 (a)
// CSV/JSON + share-image only, no PDF) ---
function reportPeriod(ctx) {
  const from = ctx.query.from !== undefined ? Number(ctx.query.from) : null;
  const to = ctx.query.to !== undefined ? Number(ctx.query.to) : null;
  return {
    from: Number.isFinite(from) ? from : null,
    to: Number.isFinite(to) ? to : null,
  };
}
async function orgResults(ctx) {
  return ctx.store.list('monitoring_results', { organization_id: ctx.org.id }, { limit: 500 });
}
function truncationNote(rows) {
  return rows.length >= 500
    ? 'Window truncated at the 500 most recent stored rows; older rows in the period are not included.'
    : null;
}
async function orgIncidents(ctx) {
  return ctx.store.list('incidents', { organization_id: ctx.org.id }, { limit: 500 });
}

export async function reportAvailability(ctx) {
  const rows = await orgResults(ctx);
  return ok({ report: { ...availabilityReport(rows, reportPeriod(ctx)), truncation_note: truncationNote(rows) } });
}
export async function reportPerformance(ctx) {
  const rows = await orgResults(ctx);
  return ok({ report: { ...performanceReport(rows, reportPeriod(ctx)), truncation_note: truncationNote(rows) } });
}
export async function reportIncidents(ctx) {
  const period = reportPeriod(ctx);
  const rows = await orgIncidents(ctx);
  const report = incidentsReport(rows, period);
  return ok({ report: { ...report, truncation_note: truncationNote(rows), incidents: filterPeriod(rows, period).map((r) => publicRow('incidents', r)) } });
}
export async function reportIsp(ctx) {
  const results = await orgResults(ctx);
  const incidents = await orgIncidents(ctx);
  const card = ispReportCard({
    results, incidents,
    orgName: ctx.org.name ?? null, period: reportPeriod(ctx),
  });
  return ok({ report: { ...card, truncation_note: truncationNote(results) || truncationNote(incidents) } });
}
export async function reportShareImage(ctx) {
  const card = ispReportCard({
    results: await orgResults(ctx), incidents: await orgIncidents(ctx),
    orgName: ctx.org.name ?? null, period: reportPeriod(ctx),
  });
  return {
    status: 200,
    headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; sandbox" },
    body: shareImageSvg(card),
  };
}
export async function reportExport(ctx) {
  const body = ctx.body || {};
  if (body.saved_definition !== undefined || body.schedule !== undefined) {
    return problemsResponse([{ field: 'saved_definition', message: 'Saved/scheduled report definitions are not offered; reports are on-demand only (D-P6-7).' }], ctx.requestId);
  }
  const unknown = unknownFieldProblems(body, ['format', 'kind', 'from', 'to']);
  if (unknown.length) return problemsResponse(unknown, ctx.requestId);
  for (const f of ['from', 'to']) {
    if (body[f] !== undefined && !Number.isFinite(Number(body[f]))) {
      return problemsResponse([{ field: f, message: `${f} must be a millisecond timestamp.` }], ctx.requestId);
    }
  }
  const format = body.format || 'json';
  const kind = body.kind || 'results';
  if (!['results', 'isp'].includes(kind)) {
    return problemsResponse([{ field: 'kind', message: 'kind must be results or isp.' }], ctx.requestId);
  }
  if (!['json', 'csv'].includes(format)) {
    return problemsResponse([{ field: 'format', message: 'format must be json or csv. PDF is not offered (D-P6-8).' }], ctx.requestId);
  }
  const period = {
    from: Number.isFinite(Number(body.from)) && body.from !== undefined ? Number(body.from) : null,
    to: Number.isFinite(Number(body.to)) && body.to !== undefined ? Number(body.to) : null,
  };
  if (period.from !== null && period.to !== null && period.from > period.to) {
    return problemsResponse([{ field: 'from', message: 'from must be <= to.' }], ctx.requestId);
  }
  const results = filterPeriod(await orgResults(ctx), period);
  if (format === 'csv') {
    const csv = kind === 'isp'
      ? reportToCsv(ispReportCard({ results, incidents: await orgIncidents(ctx), orgName: ctx.org.name ?? null, period }))
      : resultsToCsv(results);
    return { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: csv };
  }
  return ok({ export: { format: 'json', kind, period, results: results.map((r) => toApiResult(r)) } });
}

// --- Router IP-only lookup (6.9, D-P6-13 (a)) ---
export async function routerLookupHandler(ctx) {
  const brand = ctx.query.brand;
  if (brand) {
    return ok({ router: routerLookup(brand), switches: switchState({ isOwner: ctx.membership?.role === 'owner' }) });
  }
  return ok({ groups: ROUTER_GROUPS, brands: searchRouters(ctx.query.q || '') });
}

// --- Agents (user-facing) ---
export async function createAgent(ctx) {
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['name', 'os', 'authorized_scopes', 'ownership_confirmed']), ...requireString(body, 'name', { maxLength: 200 })];
  if (body.authorized_scopes !== undefined) {
    problems.push(...validateAuthorizedScopes(body.authorized_scopes));
    if (body.authorized_scopes.length && body.ownership_confirmed !== true) {
      problems.push({ field: 'ownership_confirmed', message: 'ownership_confirmed must be true when authorized_scopes are set.' });
    }
  }
  if (body.os && !['windows', 'linux', 'macos', 'docker'].includes(body.os)) {
    problems.push({ field: 'os', message: 'os must be windows, linux, macos, or docker.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const agent = {
    id: newId('agt'), organization_id: ctx.org.id, name: body.name, hostname: null,
    os: body.os || 'windows', agent_version: null, status: 'pending',
    device_fingerprint_hash: null, last_seen_at: null, last_heartbeat_at: null,
    last_heartbeat_json: null, enrolled_at: null, enrolled_by_user_id: ctx.user.id,
    revoked_at: null, revoked_by_user_id: null, authorized_scopes_json: JSON.stringify(body.authorized_scopes || []), created_at: ctx.now, updated_at: ctx.now, deleted_at: null,
  };
  await ctx.store.insert('agents', agent);
  const enrollment = await agentAuth.createEnrollmentToken(ctx.store, { organizationId: ctx.org.id, createdByUserId: ctx.user.id });
  if (!enrollment.ok) {
    return Errors.conflict(enrollment.reason, {}, ctx.requestId);
  }
  await ctx.audit('agent.create', 'agent', agent.id, {});
  // The enrollment token value is returned exactly once, at creation.
  return created({ agent: publicRow('agents', agent), enrollment_token: enrollment.token });
}

export async function listAgents(ctx) {
  const { limit } = pagination(ctx);
  const rows = await ctx.store.list('agents', { organization_id: ctx.org.id }, { limit });
  return ok(listResponse(rows.map((r) => publicRow('agents', r)), { limit }));
}

export async function getAgent(ctx) {
  const row = await ctx.store.get('agents', ctx.params.agentId, ctx.org.id);
  if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  return ok({ agent: publicRow('agents', row) });
}

export async function patchAgentScopes(ctx) {
  const row = await ctx.store.get('agents', ctx.params.agentId, ctx.org.id);
  if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const body = ctx.body || {};
  const problems = [...unknownFieldProblems(body, ['authorized_scopes', 'ownership_confirmed'])];
  problems.push(...validateAuthorizedScopes(body.authorized_scopes));
  if (Array.isArray(body.authorized_scopes) && body.authorized_scopes.length && body.ownership_confirmed !== true) {
    problems.push({ field: 'ownership_confirmed', message: 'ownership_confirmed must be true when authorized_scopes are set.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const updated = await ctx.store.update('agents', row.id, {
    authorized_scopes_json: JSON.stringify(body.authorized_scopes),
    updated_at: ctx.now,
  }, ctx.org.id);
  await ctx.audit('agent.scope_change', 'agent', row.id, { scope_count: body.authorized_scopes.length });
  return ok({ agent: publicRow('agents', updated) });
}

export async function deleteAgent(ctx) {
  const row = await ctx.store.get('agents', ctx.params.agentId, ctx.org.id);
  if (!row) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  // Revocation is explicit and permanent for that row. Tokens are
  // hard-deleted with the agent after 90 days (FK-43 CASCADE); the
  // revocation itself is audited here (a bare CASCADE cannot produce it).
  const tokens = await ctx.store.list('agent_tokens', { agent_id: row.id }, { limit: 100 });
  for (const t of tokens) {
    await ctx.store.update('agent_tokens', t.id, { revoked_at: ctx.now });
  }
  await ctx.store.update('agents', row.id, { status: 'revoked', revoked_at: ctx.now, revoked_by_user_id: ctx.user.id, updated_at: ctx.now });
  // Phase 7 Round 1 defect D-P7R1-5 (T-AGENT-11): detail key must not be
  // secret-shaped — { tokens_revoked } matched the audit secret-key guard
  // and 500'd the revoke response after revocation had already applied.
  await ctx.audit('agent.revoke', 'agent', row.id, { revoked_count: tokens.length });
  return ok({ revoked: true, id: row.id });
}

// --- Agent protocol (agent session tokens only, never user tokens) ---
export async function agentEnroll(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, ['enrollment_token', 'device_fingerprint', 'hostname', 'os', 'agent_version', 'agent_id']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  for (const field of ['hostname', 'os', 'agent_version']) {
    if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].length > 200)) {
      return Errors.validation(`${field} must be a short string.`, { field }, ctx.requestId);
    }
  }
  const result = await agentAuth.enrollAgent(ctx.store, {
    enrollmentToken: body.enrollment_token,
    deviceFingerprint: body.device_fingerprint,
    hostname: body.hostname,
    os: body.os,
    agentVersion: body.agent_version,
    agentId: body.agent_id,
  });
  if (!result.ok) {
    await ctx.audit('agent.enroll_failed', 'agent', body.agent_id || null, { reason: result.reason }, { actorType: 'agent', agentId: body.agent_id || null, organizationId: result.organizationId });
    return Errors.unauthenticated(result.reason, ctx.requestId);
  }
  await ctx.audit('agent.enroll', 'agent', result.agentId, {}, { actorType: 'agent', agentId: result.agentId, organizationId: result.organizationId });
  return created({ agent_secret: result.agentSecret, session_token: result.sessionToken, agent_id: result.agentId });
}

export async function agentSession(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, ['agent_secret', 'device_fingerprint']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const result = await agentAuth.exchangeSession(ctx.store, { agentSecret: body.agent_secret, deviceFingerprint: body.device_fingerprint });
  if (!result.ok) {
    await ctx.audit('agent.session_exchange_failed', 'agent', result.agentId || null, { reason: 'exchange failed' }, { actorType: 'agent', agentId: result.agentId || null, organizationId: result.organizationId });
    return result.status === 403 ? Errors.forbidden(result.reason, ctx.requestId) : Errors.unauthenticated(result.reason, ctx.requestId);
  }
  await ctx.audit('agent.session_exchange', 'agent', result.agentId, {}, { actorType: 'agent', agentId: result.agentId, organizationId: result.organizationId });
  return ok({ session_token: result.sessionToken, agent_id: result.agentId });
}

export async function agentRotate(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, ['agent_secret', 'device_fingerprint']);
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const result = await agentAuth.rotateCredential(ctx.store, { agentSecret: body.agent_secret, deviceFingerprint: body.device_fingerprint });
  if (!result.ok) {
    await ctx.audit('agent.credential_rotate_failed', 'agent', result.agentId || null, { reason: 'rotation failed' }, { actorType: 'agent', agentId: result.agentId || null, organizationId: result.organizationId });
    return result.status === 403 ? Errors.forbidden(result.reason, ctx.requestId) : Errors.unauthenticated(result.reason, ctx.requestId);
  }
  await ctx.audit('agent.credential_rotate', 'agent', result.agentId, { overlap_ms: AGENT_AUTH.ROTATION_OVERLAP_MS }, { actorType: 'agent', agentId: result.agentId, organizationId: result.organizationId });
  return ok({ agent_secret: result.agentSecret, agent_id: result.agentId });
}

export async function agentHeartbeat(ctx) {
  const auth = await agentAuth.authenticateAgentToken(ctx.store, {
    sessionToken: ctx.headers.authorization?.replace(/^Bearer\s+/i, ''),
    deviceFingerprintHash: ctx.headers['x-agent-device'],
  });
  if (!auth.ok) {
    await ctx.audit('agent.heartbeat_rejected', 'agent', null, { reason: auth.reason });
    return auth.status === 403
      ? Errors.forbidden(auth.reason, ctx.requestId)
      : Errors.unauthenticated(auth.reason, ctx.requestId);
  }
  if (!isPlainObject(ctx.body || {}) || JSON.stringify(ctx.body || {}).length > 16384) {
    return Errors.validation('heartbeat body must be a small JSON object.', { field: 'body' }, ctx.requestId);
  }
  // Successful heartbeats write NO audit row (P4-T12 §4.1). They update the
  // agent row + the agent_heartbeats metering counter, and return a NEW
  // session token (rolling 1 h); the old token is revoked on issue.
  const newToken = randomToken(32);
  const newTokenHash = await sha256Hex(newToken);
  const oldTokenRow = auth.tokenRow;
  await ctx.store.update('agent_tokens', oldTokenRow.id, { revoked_at: ctx.now });
  await ctx.store.insert('agent_tokens', {
    id: newId('tok'), agent_id: auth.agent.id, organization_id: auth.agent.organization_id,
    token_hash: newTokenHash, token_type: 'session', device_binding_hash: oldTokenRow.device_binding_hash,
    expires_at: ctx.now + AGENT_AUTH.SESSION_TOKEN_TTL_MS, used_at: null, revoked_at: null, created_at: ctx.now,
  });
  await ctx.store.update('agents', auth.agent.id, {
    last_seen_at: ctx.now, last_heartbeat_at: ctx.now,
    last_heartbeat_json: JSON.stringify(ctx.body || {}), updated_at: ctx.now,
  });
  await ctx.meter('agent_heartbeats', 1, {});
  // Heartbeat recovers an agent_offline alert end-to-end (audit M-5).
  await evaluateAgentLiveness({ store: ctx.store, orgId: auth.agent.organization_id, agent: { ...auth.agent, last_heartbeat_at: ctx.now }, now: ctx.now });
  return ok({ session_token: newToken, status: agentAuth.deriveAgentLiveness({ ...auth.agent, last_heartbeat_at: ctx.now }, ctx.now) });
}

async function agentJobScopeGate(ctx, job) {
  const target = job.target_id ? await ctx.store.get('monitoring_targets', job.target_id, ctx.agent.organization_id) : null;
  let targetScope = null;
  try { targetScope = target?.scope_json ? JSON.parse(target.scope_json) : null; } catch { targetScope = null; }
  let jobParams = {};
  try { jobParams = job.payload_json ? JSON.parse(job.payload_json) : {}; } catch { jobParams = {}; }
  const scope = validateAgentScope({ agent: ctx.agent, job: { job_type: job.job_type, target: target?.address ?? null, parameters: jobParams }, targetScope });
  if (scope.decision !== 'allowed') return { ok: false, scope, target };
  // Round 4: SNMP depth operation gate at dispatch (read-only ops, OID
  // allowlist, v2c opt-in, credential sweep) when the job carries one.
  if (job.job_type === 'snmp_poll' && jobParams.operation) {
    const op = validateSnmpOperation({ operation: jobParams.operation, oids: jobParams.oids, version: jobParams.snmp_version ?? jobParams.version ?? null, securityLevel: jobParams.security_level ?? null, maxRows: jobParams.max_rows ?? null, device: { target: target?.address ?? null, snmpV2cOptIn: targetScope?.snmp_v2c_opt_in === true } });
    if (op.decision !== 'allowed') return { ok: false, scope: { decision: 'PERMISSION_REQUIRED', reason: op.problems.join(' ') }, target };
  }
  return { ok: true, scope, target };
}

export async function agentListJobs(ctx) {
  if (!ctx.agent) return Errors.unauthenticated('Authentication required.', ctx.requestId);
  // Jobs are created 'scheduled' (runCheck / refreshDevice / dispatcher);
  // only backoff-eligible ones are listed — a job inside its retry backoff
  // window (P5-T104 Option A) is not claimable yet and is not offered.
  const jobs = await ctx.store.list('agent_jobs', { organization_id: ctx.agent.organization_id, status: 'scheduled' }, { limit: 50 });
  const claimable = [];
  for (const job of jobs.filter((j) => isClaimable(j, ctx.now))) {
    // Unauthorized scan / out-of-scope jobs are not offered at all.
    const gate = await agentJobScopeGate(ctx, job);
    if (gate.ok) claimable.push(job);
    if (claimable.length >= 10) break;
  }
  return ok(listResponse(claimable.map((j) => publicRow('agent_jobs', j)), { limit: 10 }));
}

export async function agentClaimJob(ctx) {
  if (!ctx.agent) return Errors.unauthenticated('Authentication required.', ctx.requestId);
  const job = await ctx.store.get('agent_jobs', ctx.params.jobId, ctx.agent.organization_id);
  if (!job) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  if (job.status !== 'queued' && job.status !== 'scheduled') {
    return Errors.conflict('Job already claimed.', { resource_type: 'agent_jobs', existing_id: job.id }, ctx.requestId);
  }
  // P5-T104 Option A: a retried job is claimable only after its backoff
  // window (updated_at + backoff[retry_count - 1]) has elapsed. A claim
  // inside the window is rejected with 409 + Retry-After (seconds left).
  if (!isClaimable(job, ctx.now)) {
    const delay = backoffDelayMs(job.retry_count || 0);
    const retryAfter = delay != null ? Math.max(1, Math.ceil(((job.updated_at ?? 0) + delay - ctx.now) / 1000)) : 30;
    return {
      status: 409,
      headers: { 'Retry-After': String(retryAfter) },
      body: { error: { code: 'CONFLICT', message: 'Job is in its retry backoff window and cannot be claimed yet.', details: { resource_type: 'agent_jobs', existing_id: job.id, retry_after_seconds: retryAfter }, request_id: ctx.requestId } },
    };
  }
  const gate = await agentJobScopeGate(ctx, job);
  if (!gate.ok) {
    await ctx.audit('scan.rejected', 'agent_jobs', job.id, { reason: 'claim outside scope', decision: gate.scope.decision });
    return Errors.forbidden(`Job outside scope: ${gate.scope.reason}`, ctx.requestId);
  }
  // Job lease: API §11.3 flat 60 s (M-12 max(60s, 2x timeout) is a Phase 5
  // correction, recorded not adopted — see agentAuth.mjs).
  const leaseExpiresAt = agentAuth.jobLeaseExpiry(ctx.now, 10000);
  const updated = await ctx.store.update('agent_jobs', job.id, {
    status: 'claimed', agent_id: ctx.agent.id, lease_expires_at: leaseExpiresAt, claimed_at: ctx.now, updated_at: ctx.now,
  }, ctx.agent.organization_id);
  await ctx.audit('agent.job_claim', 'agent_jobs', job.id, { agent_id: ctx.agent.id });
  return ok({ job: publicRow('agent_jobs', updated) });
}

export async function agentSubmitResults(ctx) {
  if (!ctx.agent) return Errors.unauthenticated('Authentication required.', ctx.requestId);
  const body = ctx.body || {};
  const bodyProblems = unknownFieldProblems(body, ['job_id', 'run_id', 'result']);
  if (bodyProblems.length) return problemsResponse(bodyProblems, ctx.requestId);
  const job = body.job_id ? await ctx.store.get('agent_jobs', body.job_id, ctx.agent.organization_id) : null;
  if (!job) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  // Only the claiming agent may submit, and only while claimed/running
  // (Round 1 fix: unclaimed jobs were submittable by any agent).
  const existingResult = job.idempotency_key
    ? await ctx.store.findByIdempotencyKey('monitoring_results', ctx.agent.organization_id, job.idempotency_key)
    : null;
  if (!existingResult && (job.agent_id !== ctx.agent.id || !['claimed', 'running'].includes(job.status))) {
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'job not claimed by this agent' });
    return Errors.conflict('Job is not claimed by this agent.', { resource_type: 'agent_jobs', existing_id: job.id }, ctx.requestId);
  }
  // A result submitted after lease expiry is rejected with 409 (API §11.3)
  // — a lease rule, not an idempotency branch.
  if (job.lease_expires_at && ctx.now > job.lease_expires_at) {
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'lease expired' });
    return Errors.conflict('Job lease expired.', { resource_type: 'agent_jobs', existing_id: job.id }, ctx.requestId);
  }
  // Scope re-validation (Security §5.3, Round 2 agentTools.mjs): the
  // agent's authorized scope is re-checked server-side at submission,
  // before any result content is trusted. Out-of-scope -> 403
  // PERMISSION_REQUIRED; a job with no usable target -> 422.
  // Per-agent scopes are stored in agents.authorized_scopes_json
  // (Phase 6 Round 1, schema code only) and enforced here together
  // with the target scope and scan ownership confirmation.
  const scopeTarget = job.target_id ? await ctx.store.get('monitoring_targets', job.target_id, ctx.agent.organization_id) : null;
  let targetScope = null;
  try { targetScope = scopeTarget?.scope_json ? JSON.parse(scopeTarget.scope_json) : null; } catch { targetScope = null; }
  let jobParams = {};
  try { jobParams = job.payload_json ? JSON.parse(job.payload_json) : {}; } catch { jobParams = {}; }
  const scope = validateAgentScope({ agent: ctx.agent, job: { job_type: job.job_type, target: scopeTarget?.address ?? null, parameters: jobParams }, targetScope });
  // The scope reasons go to the 403/422 response only. The audit row
  // carries a redacted reason: scope reasons contain the word
  // "authorized" ("outside authorized scopes"), which
  // assertNoSecretsInDetails (audit.mjs) matches via /auth/i — the
  // raw reason would throw and surface as a 500 instead of the 403.
  // (Round 2 audit F-5 follow-up: same pattern as the §4.3 fix.)
  if (scope.decision === 'PERMISSION_REQUIRED') {
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'result outside scope', decision: scope.decision });
    return Errors.forbidden(`Result outside authorized scope: ${scope.reason}`, ctx.requestId);
  }
  if (scope.decision === 'NOT_SUPPORTED') {
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'scope check not supported', decision: scope.decision });
    return Errors.semantic(scope.reason, {}, ctx.requestId);
  }
  // HMAC verification is MANDATORY (Round 1 fix: it was optional and
  // the stored hash could be supplied by the caller). Key =
  // SHA-256(agent_secret); the server derives it from the stored
  // credential row(s) for this agent, including a rotation-overlap
  // credential. No signature or no stored credential -> 403.
  const signature = ctx.headers['x-result-signature'];
  const credentials = typeof ctx.store.getAgentCredentialsByAgentId === 'function'
    ? await ctx.store.getAgentCredentialsByAgentId(ctx.agent.id)
    : [];
  let signatureOk = false;
  if (signature) {
    for (const credential of credentials) {
      if (await agentAuth.verifyResultSignature(credential.secret_hash || credential.token_hash, body.result || {}, signature)) {
        signatureOk = true;
        break;
      }
    }
  }
  if (!signatureOk) {
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'missing or bad HMAC signature' });
    return Errors.forbidden('Result signature verification failed.', ctx.requestId);
  }
  // Truth-contract validation (P4-T11 §2.5): a valid signature with a
  // truth-contract violation returns 422 and the result is NOT stored.
  const truth = validateTruth(body.result || {}, { checkType: job.job_type });
  if (!truth.ok) {
    // Redacted audit reason (Round 2 audit F-5 follow-up): truth
    // errors embed the submitted value verbatim ("method has an unknown
    // value: <value>"), so a crafted value such as 'password' would
    // trip assertNoSecretsInDetails and surface as a 500 instead of
    // the 422. The full errors go to the 422 response only.
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'truth contract validation failed', problem_count: truth.errors.length });
    return Errors.semantic(truth.errors[0], { errors: truth.errors }, ctx.requestId);
  }
  // Round 2 (2026-12-09) agent-result validation (agentTools.mjs):
  // method per job type, DB §7.3 probe_source matrix, truth contract,
  // per-type value shapes, credential keys in value -> 422, NOT stored.
  const agentCheck = validateAgentResult({ jobType: job.job_type, result: body.result });
  if (!agentCheck.valid) {
    const reasons = agentCheck.problems.map((p) => `${p.field}: ${p.message}`);
    // The reasons name credential keys when one is present — they go
    // to the 422 response only. The audit row carries a redacted
    // reason: assertNoSecretsInDetails (audit.mjs) throws on any
    // secret-like string in details_json, including a key NAME.
    await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'agent result validation failed', problem_count: reasons.length });
    return Errors.semantic(reasons[0], { errors: reasons }, ctx.requestId);
  }
  // Round 2 SNMP result validation (snmp.mjs): snmp_poll results must
  // carry no credential keys and must match the SNMP result schema.
  // validateSnmpJob (job-shape: oids, version, v2c opt-in) is a
  // DISPATCH-time check and is NOT run here — runCheck-created jobs
  // carry payload '{}' with no SNMP parameters, so running it at
  // submission would reject every snmp_poll result. The job-shape
  // check belongs in dispatch (scheduler/dispatchAgentJob), not here.
  if (job.job_type === 'snmp_poll') {
    const payloadCheck = validateSnmpPayload({ payload: body.result });
    if (!payloadCheck.valid) {
      const reasons = payloadCheck.problems.map((p) => `${p.field}: ${p.message}`);
      // Redacted audit reason — see the agentCheck block above: the
      // problems name credential keys, which assertNoSecretsInDetails
      // refuses in details_json.
      await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'snmp payload validation failed', problem_count: reasons.length });
      return Errors.semantic(reasons[0], { errors: reasons }, ctx.requestId);
    }
    const snmpCheck = validateSnmpResult({ result: body.result });
    if (!snmpCheck.valid) {
      const reasons = snmpCheck.problems.map((p) => `${p.field}: ${p.message}`);
      await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'snmp result validation failed', problem_count: reasons.length });
      return Errors.semantic(reasons[0], { errors: reasons }, ctx.requestId);
    }
  }
  // Round 4: PCAP aggregate ingestion gate — allowlist-only aggregates;
  // raw capture fields reject the result, never stored.
  if (body.result?.value?.aggregate !== undefined) {
    const agg = validatePcapAggregate({ aggregate: body.result.value.aggregate, provenance: 'agent_measured' });
    if (!agg.valid) {
      await ctx.audit('agent.result_rejected', 'agent_jobs', job.id, { reason: 'pcap aggregate validation failed', problem_count: agg.problems.length });
      return Errors.semantic(agg.problems[0], { errors: agg.problems }, ctx.requestId);
    }
  }
  assertNoAiInEvidence({ table: 'monitoring_results', payload: body.result });
  // Idempotency on the job's idempotency_key (G2-05 / A-12, M-02 FIX
  // 9 Dec 2026, Round 3 follow-up, owner-authorized 20:17, option (a)):
  // same key + same payload -> 200 + Idempotency-Replayed with the
  // existing row; same key + different payload -> 409 CONFLICT with the
  // existing row reference. Uses decideIdempotencyBranch — the same
  // helper the key-accepting creates use (idempotentCreate). Pre-fix
  // code returned 200 for ANY duplicate (no payload comparison);
  // Round 3 measured it and the M-02 close was NOT granted until this
  // fix. Note: a row reachable here was written by this same function
  // (findByIdempotencyKey matches the job key; cloud-probe rows carry
  // idempotency_key null, so they can never match), hence
  // existing.payload_hash is always present — no null-hash fallback.
  const key = job.idempotency_key;
  const requestPayloadHash = await payloadHash(body.result || {});
  const existing = key ? await ctx.store.findByIdempotencyKey('monitoring_results', ctx.agent.organization_id, key) : null;
  if (existing) {
    const branch = decideIdempotencyBranch({
      existing: { row: existing, payloadHash: existing.payload_hash, response: null },
      requestPayloadHash,
    });
    if (branch.branch === 'replay') {
      await ctx.audit('agent.result_accepted', 'monitoring_results', existing.id, { idempotency: 'replayed' });
      return { status: 200, headers: { 'Idempotency-Replayed': 'true' }, body: { result: toApiResult(existing) } };
    }
    await ctx.audit('agent.result_rejected', 'monitoring_results', existing.id, { idempotency: 'conflict', idempotency_key: key });
    return conflictResponse(existing, 'monitoring_results', ctx.requestId);
  }
  const r = body.result;
  const row = {
    id: newId('res'), organization_id: ctx.agent.organization_id,
    project_id: null, target_id: job.target_id, check_id: job.check_id,
    agent_id: ctx.agent.id, job_id: job.id, run_id: body.run_id || null,
    // D-EB-10 (a) [DELEGATED]: attempt_index records which attempt of the
    // job produced this result (0 = first attempt, 1 = first retry, ...).
    attempt_index: job.retry_count || 0,
    probe_source: r.probe_source, execution_location: r.execution_location,
    method: r.method, measured_at: r.measured_at, data_quality: r.data_quality,
    execution_state: r.execution_state, confidence: r.confidence,
    error_code: r.error_code || null, error_message: r.error_message || null,
    latency_ms: r.latency_ms ?? null, value_json: JSON.stringify(r.value || {}),
    sample_count: r.sample_count ?? 1, success_count: r.success_count ?? 1,
    granularity: 'raw', idempotency_key: key, payload_hash: requestPayloadHash,
    created_at: ctx.now,
  };
  await ctx.store.insert('monitoring_results', row);
  await ctx.store.update('agent_jobs', job.id, {
    status: 'success', completed_at: ctx.now, updated_at: ctx.now,
    result_summary_json: JSON.stringify({ state: 'SUCCESS', latency_ms: row.latency_ms, samples: row.sample_count }),
  }, ctx.agent.organization_id);
  await ctx.audit('agent.result_accepted', 'monitoring_results', row.id, { job_id: job.id });
  // Round 2 incident correlation (incidents.mjs evaluateResult): the
  // 2nd consecutive failure opens one incident + one firing alert; a
  // passing result resolves them. Same call the scheduled cloud path
  // makes inside executeProbeJob — every stored result is correlated.
  const incident = await evaluateResult({ store: ctx.store, orgId: ctx.agent.organization_id, checkId: job.check_id, targetId: job.target_id, result: row, now: ctx.now,
    notify: (alert) => deliverAlert({ store: ctx.store, orgId: ctx.agent.organization_id, alert, transport: ctx.notificationTransport, encryptionKey: ctx.encryptionKey, vapid: ctx.vapid, now: ctx.now }) });
  // Round 2 audit F-1: the agent lifecycle cost is charged here,
  // mirroring executeProbeJob's cloud writeAccounting (file 08 §(h):
  // result 7 + job INSERT 6 + claim UPDATE 4 + completion UPDATE 3 =
  // 20; steady-state 21 = 20 + 1 DELETE at retention). The submission
  // step itself writes the result (7) + the completion UPDATE (3);
  // the job INSERT and claim UPDATE were written at the run/claim
  // steps. Reported on first submission only — the idempotency-replay
  // branch above returns the stored row without re-charging.
  await chargeRowsWritten(ctx.store, ctx.agent.organization_id,
    writeUnitsForRows(RESULT_INSERT_ROWS_WRITTEN + AGENT_COMPLETION_UPDATE_ROWS_WRITTEN), ctx.now); // audit H-2 producer
  return created({
    result: toApiResult(row),
    incident: { action: incident.action, consecutive_failures: incident.consecutiveFailures, incident_id: incident.incidentId, alert_id: incident.alertId },
    writeAccounting: {
      writeUnits: writeUnitsForRows(AGENT_CHECK_WRITE_UNITS),
      resultInsertWriteUnits: writeUnitsForRows(RESULT_INSERT_ROWS_WRITTEN),
      jobInsertWriteUnits: writeUnitsForRows(AGENT_JOB_INSERT_ROWS_WRITTEN),
      claimUpdateWriteUnits: writeUnitsForRows(AGENT_CLAIM_UPDATE_ROWS_WRITTEN),
      completionUpdateWriteUnits: writeUnitsForRows(AGENT_COMPLETION_UPDATE_ROWS_WRITTEN),
      steadyStateWriteUnits: writeUnitsForRows(AGENT_CHECK_STEADY_STATE_WRITE_UNITS),
      accountingNote: 'Charged figure is the file 08 §(h) agent lifecycle cost 20 (result 7 + job INSERT 6 + claim UPDATE 4 + completion UPDATE 3); steady-state lifecycle cost 21 (20 + 1 DELETE at retention) is recorded, not charged twice.',
    },
  });
}

export async function agentFailJob(ctx) {
  if (!ctx.agent) return Errors.unauthenticated('Authentication required.', ctx.requestId);
  const job = await ctx.store.get('agent_jobs', ctx.params.jobId, ctx.agent.organization_id);
  if (!job) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  if (job.agent_id !== ctx.agent.id || !['claimed', 'running'].includes(job.status)) {
    return Errors.conflict('Job is not claimed by this agent.', { resource_type: 'agent_jobs', existing_id: job.id }, ctx.requestId);
  }
  // P5-T104 Option A — retry in place (same row), DELEGATED 2026-12-09
  // (register P5-T104 fold-in; D-EB-9 (a) §6.11 reading: terminal at
  // retry_count = max_retries, default 3). This resolves the M-03
  // state-vs-new-row contradiction in code: no 'retry' stored status —
  // a non-terminal failure returns the job to 'scheduled' with lease /
  // agent / claimed nulled and the backoff window running from updated_at.
  // The transition itself lives in scheduler.mjs (retryTransition).
  const { patch, terminal } = retryTransition(job, ctx.now);
  const updated = await ctx.store.update('agent_jobs', job.id, patch, ctx.agent.organization_id);
  await ctx.audit('agent.job_failed', 'agent_jobs', job.id, { retry_count: patch.retry_count, terminal });
  return ok({ job: publicRow('agent_jobs', updated) });
}

// --- Usage / system ---
export async function getUsage(ctx) {
  const periodStart = Date.UTC(new Date(ctx.now).getUTCFullYear(), new Date(ctx.now).getUTCMonth(), new Date(ctx.now).getUTCDate());
  const rows = await ctx.store.list('usage_metrics', { organization_id: ctx.org.id, period_start: periodStart }, { limit: 50 });
  const used = rows.filter((r) => r.metric_name === 'rows_written' && r.granularity === 'daily').reduce((s, r) => s + r.value, 0); // daily only: hourly ledger rows would double-count (audit L-1)
  return ok({
    usage: {
      organization_id: ctx.org.id,
      period_start: periodStart,
      rows_written_today: used,
      // H-03 policy (Phase 6 Round 1): derived from measured write
      // accounting; the old provisional figures are superseded.
      limits: {
        per_user_write_units_per_day: QUOTA_PROVISIONAL.PER_USER_WRITE_UNITS_PER_DAY,
        org_write_units_per_day: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY,
        org_targets_hard_cap: QUOTA_PROVISIONAL.ORG_TARGETS_HARD_CAP,
      },
      h03: await (async () => {
        const checks = await ctx.store.list('monitoring_checks', { organization_id: ctx.org.id }, { limit: 500 });
        const members = await ctx.store.listMemberships(ctx.org.id);
        return {
          policy: H03_POLICY,
          usage: h03Usage(checks),
          per_user: derivePerUserPolicy(Math.max(1, members.length)),
          cadence_overflow: cadenceOverflowTable(),
          note: 'Check-equivalents: a check every 5 minutes = 1 equivalent; slower checks cost proportionally less. Alert generation is never throttled to save quota.',
        };
      })(),
      // Ladder step 5 (show-status): the full active ladder + concrete
      // actions are visible, never hidden throttling (D-P7R1-3 fix).
      quota_ladder: quotaLadderState(
        { used, limit: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY },
        { config: ctx.quotaConfig },
      ),
      // Phase 8 Round 3: aggregate-early user notice (Retention §5.4) —
      // when the ladder shortens the raw window, Settings/usage says so.
      retention_state: quotaLadderState(
        { used, limit: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY },
        { config: ctx.quotaConfig },
      ).actions.aggregateEarly
        ? 'Quota pressure: raw results from completed days are being aggregated into hourly summaries earlier than the normal 7-day window. Incident-pinned results are never aggregated away.'
        : 'Normal retention: raw results are kept 7 days, then aggregated into hourly summaries.',
      metrics: rows.map((r) => ({ metric: r.metric_name, value: r.value, granularity: r.granularity })),
    },
  });
}

export async function getUsageHistory(ctx) {
  const rows = await ctx.store.list('usage_metrics', { organization_id: ctx.org.id }, { limit: 100 });
  return ok(listResponse(rows.map((r) => publicRow('usage_metrics', r)), { limit: 100 }));
}

// Audit 58 M-2 (attempt 3): health/version must be truthful in
// production. d1 reflects the injected store binding (entry sets
// d1Connected when env.DB is bound); version is the release version,
// never the stale Phase-4 string.
export const RELEASE_VERSION = '1.0.0';

export async function systemHealth(ctx) {
  return ok({
    status: 'ok',
    components: {
      api: 'ok',
      d1: ctx.d1Connected ? 'connected' : 'not-connected',
      encryption_key: ctx.encryptionKeyAvailable ? 'ok' : 'unavailable',
    },
    version: RELEASE_VERSION,
  });
}

export async function systemVersion(ctx) {
  // Snippet-apply 2026-12-19: the only 5-minute cache in the API. This
  // is static, non-personal reference data (release version), never a
  // measurement, so a cached copy cannot present stale data as fresh.
  // Every other API response is no-store (router.mjs dispatch wrapper):
  // authenticated/personal answers and measurements are never cached.
  return ok(
    { version: RELEASE_VERSION, api: 'v1', phase: 'FS AI NetMonitor v1.0.0 — first production release' },
    200,
    { 'Cache-Control': 'public, max-age=300' },
  );
}

// --- Audit-log read (admin+ only; members get 404 — T-ISO-04) ---
export async function listAuditLogs(ctx) {
  const { limit } = pagination(ctx);
  const rows = await ctx.store.listAuditLogs(ctx.org.id, {
    from: ctx.query.from ? Number(ctx.query.from) : undefined,
    to: ctx.query.to ? Number(ctx.query.to) : undefined,
    action: ctx.query.action,
    actor: ctx.query.actor,
    limit,
  });
  return ok({ logs: rows.map((r) => publicRow('audit_logs', r)), meta: { next_cursor: null } });
}

// --- AI: Engine A facts + Engine B rephrase (Phase 6 Round 3; 6.4/6.5/6.6) ---
// Engine A computes every fact from stored rows. Engine B is an injected
// adapter only (tests use fakes; no live Workers AI call in Round 3) and
// may only rephrase the evidence packet. Validator failure, model error,
// timeout or quota exhaustion returns labelled Engine A text — never a
// silent model swap and never invented text.
const AI_EXPLAIN_FIELDS = ['organization_id', 'target_id', 'incident_id', 'language', 'use_engine_b'];
const AI_ASK_FIELDS = ['organization_id', 'question', 'target_id', 'incident_id', 'language', 'use_engine_b'];
const AI_ENGINE_B_FAMILIES = new Set(['explanation', 'summary', 'trend', 'recommendation']);

function aiLanguage(body) {
  return body.language === 'bn' ? 'bn' : 'en';
}

async function aiOrgContext(ctx, organizationId) {
  if (typeof organizationId !== 'string' || !organizationId) return null;
  const org = await ctx.store.get('organizations', organizationId);
  if (!org || org.deleted_at) return null;
  const membership = await ctx.store.getMembership(organizationId, ctx.user.id);
  if (!membership) return null;
  return { org, membership };
}

async function aiLoadEvidence(ctx, orgId, { targetId = null, incidentId = null }) {
  const [results, alerts, incidents, targets, alertRules] = await Promise.all([
    ctx.store.list('monitoring_results', { organization_id: orgId }, { limit: 500 }),
    ctx.store.list('alerts', { organization_id: orgId }, { limit: 500 }),
    ctx.store.list('incidents', { organization_id: orgId }, { limit: 500 }),
    ctx.store.list('monitoring_targets', { organization_id: orgId }, { limit: 500 }),
    ctx.store.list('alert_rules', { organization_id: orgId }, { limit: 500 }),
  ]);
  let target = null;
  let incident = null;
  if (targetId) {
    target = targets.find((t) => t.id === targetId) || null;
    if (!target) return null;
  }
  if (incidentId) {
    incident = incidents.find((i) => i.id === incidentId) || null;
    if (!incident) return null;
    if (target && incident.target_id && incident.target_id !== target.id) return null; // mismatched scope
    if (!target && incident.target_id) target = targets.find((t) => t.id === incident.target_id) || null;
  }
  return {
    results: target ? results.filter((r) => r.target_id === target.id) : results,
    allResults: results,
    alerts: target ? alerts.filter((a) => a.target_id === target.id) : alerts,
    incidents,
    targets,
    alertRules,
    target,
    incident,
    truncated: results.length >= 500 || alerts.length >= 500,
  };
}

async function aiAudit(ctx, orgId, action, explanationId, details) {
  return ctx.audit(action, 'ai_explanation', explanationId, details, {
    organizationId: orgId,
    userId: ctx.user.id,
    ipAddress: null, // P-4 minimisation: AI audit rows carry no IP address
    createdAt: ctx.now,
  });
}

function aiEngineLabel(engineB, language) {
  if (engineB.state === 'available') {
    return language === 'bn'
      ? `Engine A-এর তথ্য, Engine B (${engineB.model_label || engineB.modelLabel}) ব্যাখ্যা করেছে`
      : `Engine A findings explained by Engine B (${engineB.model_label || engineB.modelLabel})`;
  }
  if (engineB.state === 'engine_a_only') {
    return language === 'bn' ? 'শুধু Engine A' : 'Engine A only';
  }
  const reason = {
    user_allowance_exhausted: language === 'bn' ? 'আজকের Engine B allowance শেষ' : 'daily Engine B allowance exhausted',
    global_quota_exhausted: language === 'bn' ? 'আজকের Engine B quota শেষ' : 'daily Engine B quota exhausted',
    validator_rejected: language === 'bn' ? 'Engine B উত্তর validator-এ বাতিল হয়েছে' : 'Engine B answer rejected by validator',
    model_adapter_not_configured: language === 'bn' ? 'Engine B এখন উপলব্ধ নয়' : 'Engine B unavailable',
    model_error: language === 'bn' ? 'Engine B ত্রুটি' : 'Engine B error',
    model_timeout: language === 'bn' ? 'Engine B timeout' : 'Engine B timeout',
    fallback_not_available_for_language: language === 'bn' ? 'বাংলায় Engine B শুধু Granite — আজকের Granite allowance শেষ, 8B বাংলা fallback নয়' : 'Engine B fallback is English-only; Bangla is Granite-only',
  }[engineB.reason] || (language === 'bn' ? 'Engine B উপলব্ধ নয়' : 'Engine B unavailable');
  return language === 'bn' ? `Engine A (Engine B নয়: ${reason})` : `Engine A (not Engine B: ${reason})`;
}

function aiPublicRecord(record, quota = null) {
  return {
    id: record.id,
    organization_id: record.organization_id,
    language: record.language,
    question_family: record.question_family,
    packet: record.packet,
    engine_a: {
      text: record.engine_a_text,
      html: escapeHtml(record.engine_a_text),
    },
    engine_b: {
      state: record.engine_b.state,
      reason: record.engine_b.reason,
      model: record.engine_b.model,
      model_label: record.engine_b.model_label,
      text: record.engine_b.text,
      html: record.engine_b.text ? escapeHtml(record.engine_b.text) : null,
      validator: record.engine_b.validator,
    },
    answer: {
      text: record.answer_text,
      html: escapeHtml(record.answer_text),
      engine_label: record.engine_label,
    },
    confidence: record.packet.confidence,
    truth: {
      source: record.packet.source,
      method: record.packet.method,
      method_code: record.packet.method_code,
      quality: record.packet.data_quality,
      state: record.packet.execution_state,
    },
    coverage: record.packet.coverage,
    quota,
    storage: {
      table: AI_PRIVACY_POLICY.storageTable,
      deletable: true,
      question_text_stored: false,
      audit_reference: 'hash-only',
      audit_retention_figure_approved: true // D-P8-3 owner-ruled 180 days, 2026-12-16,
    },
    created_at: record.created_at,
  };
}

async function aiServePacket(ctx, { orgId, packet, question, questionFamily, language, useEngineB }) {
  const packetCheck = validateEvidencePacket(packet);
  if (!packetCheck.ok) {
    return Errors.validation(`Evidence packet failed validation: ${packetCheck.errors.join('; ')}`, { field: 'packet' }, ctx.requestId);
  }
  const questionHash = await sha256Hex(`${ctx.user.id}:${orgId}:${question || ''}`); // salted per user+org
  // Canonical evidence identity excludes packet_id/created_at so an exact
  // re-ask about the same stored evidence replays the stored answer
  // instead of burning another Engine B call (Option A trigger T1/T2).
  const canonicalPacket = { ...packet };
  delete canonicalPacket.packet_id;
  delete canonicalPacket.created_at;
  const evidenceHash = await sha256Hex(JSON.stringify(canonicalPacket));
  const explanationId = `aix_${(await sha256Hex(`${ctx.user.id}:${orgId}:${language}:${questionHash}:${evidenceHash}`)).slice(0, 32)}`;

  const existing = await findStoredExplanation(ctx.store, { explanationId, userId: ctx.user.id });
  // Replay only a successful Engine B answer (or when Engine B is not
  // requested). A stored failure/exhaustion/rejection must not freeze
  // the answer forever — re-asking retries (M-3).
  if (existing && existing.record.organization_id === orgId
    && (!useEngineB || existing.record.engine_b.state === 'available')) {
    const quota = await engineBQuotaState(ctx.store, { userId: ctx.user.id, now: ctx.now });
    return ok({ explanation: aiPublicRecord(existing.record, quota), replayed: true });
  }

  const engineAText = renderEngineA(packet, language);
  let engineB = {
    state: 'engine_a_only',
    reason: useEngineB ? null : 'engine_b_not_requested',
    model: null,
    model_label: null,
    text: null,
    validator: null,
  };
  let quota = await engineBQuotaState(ctx.store, { userId: ctx.user.id, now: ctx.now });

  if (useEngineB) {
    const choice = chooseEngineBModel(quota, language);
    if (!choice.model) {
      engineB = { ...engineB, state: 'unavailable', reason: choice.state };
      await aiAudit(ctx, orgId, 'ai.quota_exhausted', explanationId, {
        packet_id: packet.packet_id,
        evidence_hash: evidenceHash,
        question_hash: questionHash,
        state: choice.state,
        language,
        question_family: questionFamily,
      });
    } else if (!ctx.aiModelAdapter) {
      engineB = { ...engineB, state: 'unavailable', reason: 'model_adapter_not_configured', model: choice.model.id, model_label: choice.model.label };
    } else {
      const attempt = await runEngineB({
        packet,
        question,
        language,
        model: choice.model,
        modelAdapter: ctx.aiModelAdapter,
      });
      const reference = await buildAiReference({
        packetId: packet.packet_id,
        packetJson: packet,
        explanationText: attempt.text || attempt.rejectedText || null,
        questionHash,
        modelId: attempt.model,
        validatorVerdict: attempt.validator?.verdict || 'not_run',
      });
      await aiAudit(ctx, orgId, 'ai.engine_b_invocation', explanationId, {
        ...reference,
        explanation_id: explanationId,
        state: attempt.state,
        reason: attempt.reason,
        neurons_charged: attempt.neuronsCharged,
        language,
        question_family: questionFamily,
      });
      try { await ctx.meter('ai_neurons_charged', attempt.neuronsCharged, { platformWide: true }); } catch { /* metering never fails the answer */ }
      if (attempt.state === 'validator_rejected') {
        await aiAudit(ctx, orgId, 'ai.validator_rejected', explanationId, {
          packet_id: packet.packet_id,
          evidence_hash: reference.evidence_hash,
          text_hash: reference.text_hash,
          question_hash: reference.question_hash,
          model_identity: attempt.model,
          validator_verdict: 'fail',
          reasons: attempt.validator.reasons,
        });
      }
      engineB = {
        state: attempt.state,
        reason: attempt.reason,
        model: attempt.model,
        model_label: attempt.modelLabel,
        text: attempt.state === 'available' ? attempt.text : null,
        validator: attempt.validator,
      };
      quota = await engineBQuotaState(ctx.store, { userId: ctx.user.id, now: ctx.now });
    }
  }

  const record = {
    id: explanationId,
    organization_id: orgId,
    user_id: ctx.user.id,
    language,
    question_family: questionFamily,
    question_hash: questionHash,
    evidence_hash: evidenceHash,
    packet,
    engine_a_text: engineAText,
    engine_b: engineB,
    answer_text: engineB.state === 'available' ? engineB.text : engineAText,
    engine_label: aiEngineLabel(engineB, language),
    created_at: ctx.now,
  };
  await storeExplanation(ctx.store, record, ctx.now);
  await aiAudit(ctx, orgId, 'ai.explanation_created', explanationId, {
    packet_id: packet.packet_id,
    evidence_hash: evidenceHash,
    text_hash: await sha256Hex(record.answer_text),
    question_hash: questionHash,
    model_identity: engineB.model,
    validator_verdict: engineB.validator?.verdict || 'not_run',
    engine_b_state: engineB.state,
    language,
    question_family: questionFamily,
    q5_hash_only_survival: true,
    audit_retention_figure_approved: true // D-P8-3 owner-ruled 180 days, 2026-12-16,
  });
  return ok({ explanation: aiPublicRecord(record, quota), replayed: false });
}

export async function aiExplain(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, AI_EXPLAIN_FIELDS);
  if (body.language !== undefined && !['en', 'bn'].includes(body.language)) {
    problems.push({ field: 'language', message: 'language must be en or bn.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const orgCtx = await aiOrgContext(ctx, body.organization_id);
  if (!orgCtx) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const evidence = await aiLoadEvidence(ctx, orgCtx.org.id, { targetId: body.target_id || null, incidentId: body.incident_id || null });
  if (!evidence) return Errors.notFound('The requested resource was not found.', ctx.requestId);

  const packetId = `pkt_${(await sha256Hex(`${orgCtx.org.id}:${body.target_id || ''}:${body.incident_id || ''}:${ctx.now}`)).slice(0, 24)}`;
  let packet;
  if (evidence.incident) {
    packet = buildIncidentPacket({
      packetId,
      findingId: evidence.incident.id,
      incident: evidence.incident,
      results: evidence.allResults,
      incidents: evidence.incidents,
      now: ctx.now,
    });
  } else if (evidence.target) {
    packet = buildLatencyPacket({
      packetId,
      findingId: evidence.target.id,
      results: evidence.results,
      targetId: evidence.target.id,
      now: ctx.now,
    });
  } else {
    packet = buildAlertSummaryPacket({
      packetId,
      findingId: orgCtx.org.id,
      alerts: evidence.alerts,
      alertRules: evidence.alertRules,
      results: evidence.allResults,
      now: ctx.now,
    });
  }
  return aiServePacket(ctx, {
    orgId: orgCtx.org.id,
    packet,
    question: '',
    questionFamily: evidence.incident || evidence.target ? 'explanation' : 'summary',
    language: aiLanguage(body),
    useEngineB: body.use_engine_b !== false,
  });
}

export async function aiAsk(ctx) {
  const body = ctx.body || {};
  const problems = unknownFieldProblems(body, AI_ASK_FIELDS);
  if (typeof body.question !== 'string' || !body.question.trim()) {
    problems.push({ field: 'question', message: 'question is required.' });
  } else if (body.question.length > ENGINE_B_POLICY.maxQuestionChars) {
    problems.push({ field: 'question', message: `question must be at most ${ENGINE_B_POLICY.maxQuestionChars} characters.` });
  }
  if (body.language !== undefined && !['en', 'bn'].includes(body.language)) {
    problems.push({ field: 'language', message: 'language must be en or bn.' });
  }
  if (problems.length) return problemsResponse(problems, ctx.requestId);
  const orgCtx = await aiOrgContext(ctx, body.organization_id);
  if (!orgCtx) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const evidence = await aiLoadEvidence(ctx, orgCtx.org.id, { targetId: body.target_id || null, incidentId: body.incident_id || null });
  if (!evidence) return Errors.notFound('The requested resource was not found.', ctx.requestId);

  const family = classifyQuestion(body.question);
  const packetId = `pkt_${(await sha256Hex(`${orgCtx.org.id}:${await sha256Hex(body.question)}:${ctx.now}`)).slice(0, 24)}`;
  const packet = evidence.incident && (family === 'explanation' || family === 'recommendation')
    ? buildIncidentPacket({
      packetId,
      incident: evidence.incident,
      results: evidence.allResults,
      incidents: evidence.incidents,
      now: ctx.now,
    })
    : buildQuestionPacket({
    packetId,
    findingId: evidence.incident?.id || evidence.target?.id || orgCtx.org.id,
    question: body.question,
    results: evidence.results,
    alerts: evidence.alerts,
    alertRules: evidence.alertRules,
    incidents: evidence.incidents,
    targetId: evidence.target?.id || null,
    incident: evidence.incident,
    now: ctx.now,
  });
  return aiServePacket(ctx, {
    orgId: orgCtx.org.id,
    packet,
    question: body.question,
    questionFamily: family,
    language: aiLanguage(body),
    useEngineB: body.use_engine_b !== false && AI_ENGINE_B_FAMILIES.has(family),
  });
}

export async function aiGetExplanation(ctx) {
  const found = await findStoredExplanation(ctx.store, { explanationId: ctx.params.explanationId, userId: ctx.user.id });
  if (!found) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const orgCtx = await aiOrgContext(ctx, found.record.organization_id);
  if (!orgCtx) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  const quota = await engineBQuotaState(ctx.store, { userId: ctx.user.id, now: ctx.now });
  return ok({ explanation: aiPublicRecord(found.record, quota) });
}

export async function aiQuota(ctx) {
  const quota = await engineBQuotaState(ctx.store, { userId: ctx.user.id, now: ctx.now });
  return ok({
    quota,
    models: {
      primary: { model: ENGINE_B_MODELS.primary.id, label: ENGINE_B_MODELS.primary.label, allowance_per_day: ENGINE_B_MODELS.primary.dailyAllowancePerUser },
      fallback: { model: ENGINE_B_MODELS.fallback.id, label: ENGINE_B_MODELS.fallback.label, allowance_per_day: ENGINE_B_MODELS.fallback.dailyAllowancePerUser },
    },
    policy: {
      max_calls_per_minute_per_user: ENGINE_B_POLICY.maxCallsPerMinutePerUser,
      exhaustion: ENGINE_B_POLICY.exhaustion,
      live_model_calls_in_round_3: 0,
    },
  });
}

export async function aiDeleteExplanation(ctx) {
  const found = await findStoredExplanation(ctx.store, { explanationId: ctx.params.explanationId, userId: ctx.user.id });
  if (!found) return Errors.notFound('The requested resource was not found.', ctx.requestId);
  // Creator may always delete their own stored explanation, even after
  // membership removal (privacy right); read still requires membership.
  const deleted = await deleteStoredExplanation(ctx.store, { explanationId: ctx.params.explanationId, userId: ctx.user.id });
  await aiAudit(ctx, found.record.organization_id, 'ai.explanation_deleted', ctx.params.explanationId, {
    packet_id: found.record.packet.packet_id,
    evidence_hash: found.record.evidence_hash,
    text_hash: await sha256Hex(found.record.answer_text),
    question_hash: found.record.question_hash,
    model_identity: found.record.engine_b.model,
    validator_verdict: found.record.engine_b.validator?.verdict || 'not_run',
    q5_hash_only_survival: true,
    audit_retention_figure_approved: true // D-P8-3 owner-ruled 180 days, 2026-12-16,
  });
  return ok({
    deleted: !!deleted,
    id: ctx.params.explanationId,
    stored_explanation_deleted: true,
    hash_only_audit_reference_remains: true,
    audit_retention_figure_approved: true // D-P8-3 owner-ruled 180 days, 2026-12-16,
  });
}
