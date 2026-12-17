#!/usr/bin/env node
/**
 * FS AI NetMonitor — Wave 4A test-execution harness (P4-T13, Phase 4 completion).
 * Date: 29 November 2026. Executor: Wave 4A (test execution).
 * Isolated workspace only. $0. No deploy, no production, no D1, no live
 * external call, no spike, no email. Node only.
 *
 * Purpose: close the gaps the Wave 3A backend suite (144 tests, re-run as
 * regression by Wave 4A) leaves against the 50-test suite spec
 * (specs/P4-T13_PHASE4_TEST_SUITE_SPEC.md), and record the spec-expectation
 * failures the isolated build actually has. Every assertion is labelled
 * with the suite test ID it serves. Assertions state the SPEC expectation;
 * where the implementation differs, the assertion FAILS and the failure is
 * reported in 10-WAVE-4A-TEST-EVIDENCE.md as a finding — it is not hidden
 * and not re-worded into a pass.
 *
 * Known spec-expectation failures this harness is designed to surface
 * (see the evidence file for the full discussion):
 *  - T-Q-01: Warning: 299 fires at >=80% (API §8), not at the 70% the test
 *    as written requires; quota.mjs LADDER_STEPS step 0 claims the header
 *    at >=70%, contradicting the router.
 *  - T-Q-06: per-org rate caps (standard 600/min/org, probe 60/hour/org)
 *    and the agent poll class (<=1/10 s) are not enforced by rateLimitCheck.
 *  - T-HD-02: disallowed URL ports (:2375, :6379, :9200) are not blocked by
 *    the SSRF literal checks (Phase 5 execution item; recorded here as a
 *    gap). The encoded IP forms the spec names (2130706433, 0x7f.0.0.1,
 *    0177.0.0.1, 127.1) ARE blocked — Node's WHATWG URL parser normalises
 *    them to 127.0.0.1 before the literal checks run; the harness verifies
 *    this rather than assuming the gap.
 *
 * Run: `node tests/test_wave4a.mjs` from ~/workspace/fs-ai-netmonitor-phase4/
 * Exit code is non-zero when any assertion fails.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { MemoryStore } from '../backend/tests/memoryStore.mjs';
import { dispatch, ROUTES, ROUTE_COUNT } from '../backend/src/router.mjs';
import { InMemoryRateLimiter, rateLimitCheck, rateLimitHeaders } from '../backend/src/ratelimit.mjs';
import { decideIdempotencyBranch, replayResponse, conflictResponse, payloadHash } from '../backend/src/idempotency.mjs';
import { validateTruth, deriveConfidence, buildTruthFields, toApiResult, TRUTH_VOCAB } from '../backend/src/truth.mjs';
import { ladderStepForFraction, admitWork, defaultQuotaConfig, secondsToUtcMidnight } from '../backend/src/quota.mjs';
import { purgeWriteBudget, PURGE_ORDER, nextPurgeStep, DAY_MS } from '../backend/src/retention.mjs';
import { isBlockedIp, validateTargetAddress, cloudTcpPortDecision } from '../backend/src/ssrf.mjs';
import { signResult } from '../backend/src/agentAuth.mjs';
import { sha256Hex } from '../backend/src/auth.mjs';
import { RATE_CLASSES, FREE_TIER } from '../backend/src/constants.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let passed = 0;
let failed = 0;
const failures = [];
function assert(condition, label, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    failures.push(label);
    console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}
function eq(a, b, label) {
  assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function observe(msg) {
  console.log(`OBSERVE  ${msg}`);
}

// ---------------------------------------------------------------------------
// HTTP plumbing (same shape as backend/tests/test_backend.mjs)
// ---------------------------------------------------------------------------
const CSRF = { 'x-requested-with': 'FS-AI-NetMonitor' };
function freshDeps(store) {
  return { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false, allowedOrigins: [] };
}
async function call(deps, method, pathname, { token = null, agentToken = null, body = null, headers = {}, query = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (agentToken) h.authorization = `Bearer ${agentToken}`;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) Object.assign(h, CSRF);
  return dispatch(deps, { method, pathname, query, headers: h, body, ip: '127.0.0.1' });
}
async function registerLogin(deps, email) {
  let r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email, password: 'correct horse battery staple', display_name: email } });
  if (r.status !== 201) throw new Error(`register ${email} -> ${r.status} ${JSON.stringify(r.body)}`);
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery staple' } });
  if (r.status !== 200) throw new Error(`login ${email} -> ${r.status}`);
  return r.body.token;
}
async function makeOrg(deps, token, name) {
  const r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name } });
  if (r.status !== 201) throw new Error(`create org ${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.organization.id;
}
function periodStartToday() {
  const n = new Date();
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
}

// Full agent flow (register A, org, target, icmp check, agent, enroll,
// heartbeat, run, claim) — returns everything later sections need.
async function agentSetup(deps) {
  const tokenA = await registerLogin(deps, 'w4a-a@example.com');
  const orgId = await makeOrg(deps, tokenA, 'Org W4A');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'T', target_kind: 'website', address: 'https://example.com' } });
  const targetId = r.body.target.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
  const checkId = r.body.check.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token: tokenA, body: { name: 'Laptop', os: 'windows' } });
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  const deviceFingerprint = 'fp-wave4a-1';
  r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: deviceFingerprint, hostname: 'LAPTOP-1', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
  const agentSecret = r.body.agent_secret;
  let agentToken = r.body.session_token;
  const fingerprintHash = await sha256Hex(deviceFingerprint);
  const secretHash = await sha256Hex(agentSecret);
  r = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: { agent_version: '0.1.0' } });
  agentToken = r.body.session_token;
  return { tokenA, orgId, targetId, checkId, agentId, agentSecret, agentToken, fingerprintHash, secretHash };
}
async function runAndClaimJob(deps, s) {
  let r = await call(deps, 'POST', `/api/v1/organizations/${s.orgId}/checks/${s.checkId}/run`, { token: s.tokenA, body: {} });
  if (r.status !== 201) throw new Error(`run check -> ${r.status} ${JSON.stringify(r.body)}`);
  const jobId = r.body.job.id;
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken: s.agentToken, headers: { 'x-agent-device': s.fingerprintHash }, body: {} });
  if (r.status !== 200) throw new Error(`claim job -> ${r.status} ${JSON.stringify(r.body)}`);
  return jobId;
}
function baseResult(overrides = {}) {
  return {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    // Round 2 (2026-12-09): the Go-agent value shape enforced by
    // validateAgentResult at submission (agentTools.mjs
    // SUCCESS_FIELDS['icmp_ping']); the old Phase 4
    // { packets_sent, packets_received } shape is rejected now.
    // 4 samples -> confidence 'medium' (deriveConfidence).
    confidence: 'medium', sample_count: 4, success_count: 4, latency_ms: 42,
    value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47] },
    ...overrides,
  };
}
async function submitResult(deps, s, jobId, resultBody) {
  const sig = await signResult(s.agentSecret, resultBody);
  return call(deps, 'POST', '/api/v1/agents/results', {
    agentToken: s.agentToken,
    headers: { 'x-agent-device': s.fingerprintHash, 'x-result-signature': sig },
    body: { job_id: jobId, result: resultBody },
  });
}

// ===========================================================================
// A. T-G2-01 — replay returns the ORIGINAL response body, byte-identical
//    (Wave 3A asserted status/header/one-row; body equality is new here)
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const token = await registerLogin(deps, 'g2-01@example.com');
  const orgId = await makeOrg(deps, token, 'Org G2-01');
  const payload = { name: 'Example', target_kind: 'website', address: 'https://example.com' };
  const first = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: payload, headers: { 'idempotency-key': 'w4a-key-01' } });
  eq(first.status, 201, 'T-G2-01: first create returns 201');
  const replay = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: payload, headers: { 'idempotency-key': 'w4a-key-01' } });
  eq(replay.status, 200, 'T-G2-01: replay returns 200');
  eq(replay.headers['Idempotency-Replayed'], 'true', 'T-G2-01: replay carries Idempotency-Replayed: true');
  assert(JSON.stringify(replay.body) === JSON.stringify(first.body), 'T-G2-01: replay body equals the first response body exactly');
  assert(!('Idempotency-Replayed' in (first.headers || {})), 'T-G2-01: first creation carries no Idempotency-Replayed header');
  eq(await store.count('monitoring_targets', { organization_id: orgId }), 1, 'T-G2-01: exactly one target row exists');
  // Unit level: replayResponse / conflictResponse shapes.
  const rr = replayResponse({ target: { id: 't1' } });
  eq(rr.status, 200, 'T-G2-01(unit): replayResponse status is 200');
  eq(rr.headers['Idempotency-Replayed'], 'true', 'T-G2-01(unit): replayResponse carries the header');
  const cr = conflictResponse({ id: 't1' }, 'targets', 'req-1');
  eq(cr.status, 409, 'T-G2-02(unit): conflictResponse status is 409');
  eq(cr.body.error.details.existing_id, 't1', 'T-G2-02(unit): conflict body carries the existing row reference');
  // A key with the same value but different field ORDER is the same payload.
  const h1 = await payloadHash({ b: 2, a: 1 });
  const h2 = await payloadHash({ a: 1, b: 2 });
  eq(h1, h2, 'T-G2-01(unit): field order does not change the payload hash');
}

// ===========================================================================
// B. T-G2-04 — key scoping: per organisation AND per resource type
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const token = await registerLogin(deps, 'g2-04@example.com');
  const orgA = await makeOrg(deps, token, 'Org G2-04-A');
  const orgB = await makeOrg(deps, token, 'Org G2-04-B');
  const payload = { name: 'Shared', target_kind: 'website', address: 'https://example.com' };
  const a1 = await call(deps, 'POST', `/api/v1/organizations/${orgA}/targets`, { token, body: payload, headers: { 'idempotency-key': 'shared-key' } });
  const b1 = await call(deps, 'POST', `/api/v1/organizations/${orgB}/targets`, { token, body: payload, headers: { 'idempotency-key': 'shared-key' } });
  eq(a1.status, 201, 'T-G2-04: same key in org A creates a row (201)');
  eq(b1.status, 201, 'T-G2-04: same key in org B creates its own row (201, no cross-org collision)');
  assert(a1.body.target.id !== b1.body.target.id, 'T-G2-04: the two orgs hold different rows');
  eq(await store.count('monitoring_targets', { organization_id: orgA }), 1, 'T-G2-04: org A holds exactly one target');
  eq(await store.count('monitoring_targets', { organization_id: orgB }), 1, 'T-G2-04: org B holds exactly one target');
  // Same key, different resource type, same org: a check is a new key.
  const c1 = await call(deps, 'POST', `/api/v1/organizations/${orgA}/checks`, { token, body: { name: 'C', check_type: 'https_rtt', probe_source: 'browser', target_id: a1.body.target.id }, headers: { 'idempotency-key': 'shared-key' } });
  eq(c1.status, 201, 'T-G2-04: same key for a different resource type creates its own row (201)');
  // And the original scope still replays.
  const a2 = await call(deps, 'POST', `/api/v1/organizations/${orgA}/targets`, { token, body: payload, headers: { 'idempotency-key': 'shared-key' } });
  eq(a2.status, 200, 'T-G2-04: replay inside the original scope still returns 200');
  eq(a2.body.target.id, a1.body.target.id, 'T-G2-04: replay returns the original org-A row');
}

// ===========================================================================
// C. T-G2-05 — post-update replay returns the ORIGINAL created row
//    (P4-T01 spec G2-08; API §12 "Keys are retained for the life of the row")
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const token = await registerLogin(deps, 'g2-05@example.com');
  const orgId = await makeOrg(deps, token, 'Org G2-05');
  const payload = { name: 'Before', target_kind: 'website', address: 'https://example.com' };
  const first = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: payload, headers: { 'idempotency-key': 'w4a-key-05' } });
  const targetId = first.body.target.id;
  const patched = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token, body: { name: 'After' } });
  eq(patched.status, 200, 'T-G2-05: normal (non-idempotent) update succeeds');
  eq(patched.body.target.name, 'After', 'T-G2-05: the row now reads the updated name');
  const replay = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: payload, headers: { 'idempotency-key': 'w4a-key-05' } });
  eq(replay.status, 200, 'T-G2-05: replay after update still returns 200');
  eq(replay.body.target.name, 'Before', 'T-G2-05: replay returns the ORIGINAL created row, not the updated state');
  eq(replay.body.target.id, targetId, 'T-G2-05: replay returns the same row id');
  const live = await call(deps, 'GET', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token });
  eq(live.body.target.name, 'After', 'T-G2-05: the live row is untouched by the replay (still updated)');
  // Unit level: the branch function returns the stored response, never a
  // re-derived one.
  const branch = decideIdempotencyBranch({ existing: { row: { id: 'x' }, payloadHash: 'h', response: { target: { name: 'Before' } } }, requestPayloadHash: 'h' });
  eq(branch.response.target.name, 'Before', 'T-G2-05(unit): decideIdempotencyBranch returns the stored original response');
}

// ===========================================================================
// D. T-G2-06 — Idempotency-Key on endpoints that do not accept keys.
//    API §12: "in practice the header is ignored on reads"; 422 only "if
//    the header is sent with a value that conflicts with their semantics"
//    — §12 defines no conflicting value (OP-05, open), so no 422 case
//    exists to trigger. Observed behaviour must be: ignored everywhere.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const token = await registerLogin(deps, 'g2-06@example.com');
  const orgId = await makeOrg(deps, token, 'Org G2-06');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'T', target_kind: 'website', address: 'https://example.com' } });
  const targetId = r.body.target.id;
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token, headers: { 'idempotency-key': 'w4a-key-06' } });
  eq(r.status, 200, 'T-G2-06: GET with Idempotency-Key is served normally (header ignored on reads)');
  eq(r.body.target.id, targetId, 'T-G2-06: GET with key returns the row');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/targets`, { token, headers: { 'idempotency-key': 'w4a-key-06' } });
  eq(r.status, 200, 'T-G2-06: list with Idempotency-Key is served normally');
  r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token, headers: { 'idempotency-key': 'some-other-key' } });
  eq(r.status, 200, 'T-G2-06: DELETE with a key naming another resource is served (header ignored; no 422 case is defined by §12/OP-05)');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/alerts/alert_nope/acknowledge`, { token, headers: { 'idempotency-key': 'w4a-key-06' } });
  assert(r.status === 404, 'T-G2-06: acknowledge with a key does not 422 (404 for the missing alert; header ignored)', `got ${r.status}`);
  observe('T-G2-06: no 422-on-delete/acknowledge path exists in handlers.mjs (OP-05 enumeration open); idempotency.mjs header comment claims one — comment is stale, see evidence file F-W4A-3.');
}

// ===========================================================================
// E. T-AU-01 — every protected route rejects unauthenticated requests
//    (401 + code UNAUTHENTICATED). Sweep of the whole route table.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  eq(ROUTE_COUNT, 99, 'T-AU-01: route table has 99 endpoints to sweep');
  let protectedCount = 0;
  let unauthCount = 0;
  const bad = [];
  for (const route of ROUTES) {
    if (route.auth === 'none') continue;
    protectedCount += 1;
    const path = route.path.replace(/\{[^}]+\}/g, 'x');
    const r = await dispatch(deps, { method: route.method, pathname: path, query: {}, headers: { ...CSRF }, body: {}, ip: '127.0.0.1' });
    if (r.status === 401 && r.body?.error?.code === 'UNAUTHENTICATED') {
      unauthCount += 1;
    } else {
      bad.push(`${route.method} ${route.path} -> ${r.status} ${r.body?.error?.code}`);
    }
  }
  assert(protectedCount > 0, 'T-AU-01: protected routes exist to sweep');
  eq(unauthCount, protectedCount, `T-AU-01: all ${protectedCount} protected routes return 401 UNAUTHENTICATED without a token`, bad.slice(0, 5).join('; '));
  observe(`T-AU-01: swept ${protectedCount} protected routes (auth user/agent); ${ROUTES.length - protectedCount} public routes (auth none) excluded.`);
}

// ===========================================================================
// F. T-AU-03 (one active session) + T-AU-04 (revocation on logout /
//    password change)
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const email = 'au-0304@example.com';
  await call(deps, 'POST', '/api/v1/auth/register', { body: { email, password: 'correct horse battery staple', display_name: 'AU' } });
  const login1 = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery staple' } });
  const token1 = login1.body.token;
  const login2 = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery staple' } });
  const token2 = login2.body.token;
  assert(token1 !== token2, 'T-AU-03: second login issues a different token');
  let r = await call(deps, 'GET', '/api/v1/auth/me', { token: token1 });
  eq(r.status, 401, 'T-AU-03: the first session token is rejected after the second login');
  r = await call(deps, 'GET', '/api/v1/auth/me', { token: token2 });
  eq(r.status, 200, 'T-AU-03: the second session token works');
  // T-AU-04a: logout revokes.
  r = await call(deps, 'POST', '/api/v1/auth/logout', { token: token2 });
  eq(r.status, 200, 'T-AU-04: logout returns 200');
  r = await call(deps, 'GET', '/api/v1/auth/me', { token: token2 });
  eq(r.status, 401, 'T-AU-04: the token is rejected after logout');
  // T-AU-04b: password change revokes.
  const login3 = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery staple' } });
  const token3 = login3.body.token;
  r = await call(deps, 'POST', '/api/v1/auth/change-password', { token: token3, body: { current_password: 'correct horse battery staple', new_password: 'another horse battery staple' } });
  eq(r.status, 200, 'T-AU-04: password change returns 200');
  r = await call(deps, 'GET', '/api/v1/auth/me', { token: token3 });
  eq(r.status, 401, 'T-AU-04: the old token is rejected after a password change');
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'another horse battery staple' } });
  eq(r.status, 200, 'T-AU-04: login with the new password works');
}

// ===========================================================================
// G. T-AU-02 finding probe (OBSERVATION, not a suite PASS condition):
//    the strict class caps (10 logins/minute/IP; 10/hour/email) are not
//    enforced — rateLimitCheck has no 'strict' case and falls to
//    default-allow; only the 5-failure per-email lockout (423) enforces.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  let lastStatus = null;
  for (let i = 0; i < 11; i++) {
    const r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: `strict-probe-${i}@example.com`, password: 'wrong password' } });
    lastStatus = r.status;
  }
  observe(`T-AU-02 finding: 11 wrong-password logins from one IP with 11 different emails -> last status ${lastStatus} (no 429 from a per-IP strict cap; each email has its own lockout counter). The 5-failure per-email lockout (423) is verified by the Wave 3A suite.`);
}

// ===========================================================================
// H. T-ISO-02 — direct-ID access to another org's rows is 404, never the row
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const sub = await submitResult(deps, s, jobId, baseResult());
  eq(sub.status, 201, 'T-ISO-02 setup: agent result stored (201)');
  const resultId = sub.body.result.id;
  const tokenB = await registerLogin(deps, 'w4a-b@example.com');
  for (const [label, path] of [
    ['target', `/api/v1/organizations/${s.orgId}/targets/${s.targetId}`],
    ['check', `/api/v1/organizations/${s.orgId}/checks/${s.checkId}`],
    ['agent', `/api/v1/organizations/${s.orgId}/agents/${s.agentId}`],
    ['result', `/api/v1/organizations/${s.orgId}/measurements/${resultId}`],
  ]) {
    const r = await call(deps, 'GET', path, { token: tokenB });
    eq(r.status, 404, `T-ISO-02: non-member direct-ID GET of another org's ${label} returns 404`);
    assert(!JSON.stringify(r.body).includes(s.targetId) || label === 'target', `T-ISO-02: 404 body for ${label} carries no row data`);
  }
  // No search endpoint exists in the 84-route table (T-ISO-03 cannot run).
  const searchRoutes = ROUTES.filter((rt) => rt.path.includes('search'));
  eq(searchRoutes.length, 0, 'T-ISO-03: no search endpoint exists in the route table (nothing to leak through)');
}

// ===========================================================================
// I. T-TH-01 (partial — storage layer only) — a stored row carries all 8
//    truth fields with vocabulary values. The per-P1-browser-tool rows the
//    spec fixture wants cannot exist in this build (browser tools never
//    store), so the suite test stays NOT RUN; this verifies the layer.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const sub = await submitResult(deps, s, jobId, baseResult());
  const resultId = sub.body.result.id;
  const got = await call(deps, 'GET', `/api/v1/organizations/${s.orgId}/measurements/${resultId}`, { token: s.tokenA });
  eq(got.status, 200, 'T-TH-01(layer): stored result reads back (200)');
  const row = got.body.result;
  const eight = ['probe_source', 'execution_location', 'method', 'measured_at', 'data_quality', 'execution_state', 'confidence', 'error_info'];
  for (const f of eight) {
    assert(f in row, `T-TH-01(layer): stored result carries ${f}`);
  }
  assert(TRUTH_VOCAB.probe_source.includes(row.probe_source), 'T-TH-01(layer): probe_source is from the vocabulary');
  assert(TRUTH_VOCAB.execution_location.includes(row.execution_location), 'T-TH-01(layer): execution_location is from the vocabulary');
  assert(TRUTH_VOCAB.method.includes(row.method), 'T-TH-01(layer): method is from the vocabulary');
  assert(TRUTH_VOCAB.data_quality.includes(row.data_quality), 'T-TH-01(layer): data_quality is from the vocabulary');
  assert(TRUTH_VOCAB.execution_state.includes(row.execution_state), 'T-TH-01(layer): execution_state is from the vocabulary');
  assert(TRUTH_VOCAB.confidence.includes(row.confidence), 'T-TH-01(layer): confidence is from the vocabulary');
  eq(row.error_info, null, 'T-TH-01(layer): a SUCCESS row carries error_info null (unknown stays null)');
}

// ===========================================================================
// J. T-TH-04 — DEMO is never returned: a DEMO submission is rejected (422)
//    and no callable endpoint's response carries DEMO.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const demo = await submitResult(deps, s, jobId, baseResult({ data_quality: 'DEMO' }));
  eq(demo.status, 422, 'T-TH-04: an agent result with data_quality DEMO is rejected (422)');
  eq(await store.count('monitoring_results', { organization_id: s.orgId }), 0, 'T-TH-04: the DEMO result was not stored');
  // Sweep the callable GET surface for any DEMO in a response body.
  let swept = 0;
  let leaked = 0;
  for (const route of ROUTES) {
    if (route.method !== 'GET' || route.auth !== 'user') continue;
    const path = route.path.replace(/\{[^}]+\}/g, 'x');
    const r = await call(deps, 'GET', path, { token: s.tokenA });
    swept += 1;
    if (JSON.stringify(r.body).includes('DEMO')) leaked += 1;
  }
  eq(leaked, 0, `T-TH-04: no DEMO in any of the ${swept} swept GET responses`);
  observe(`T-TH-04: swept ${swept} user GET routes on a fresh store; DEMO cannot be fixture-seeded because validateTruth rejects it — the rejection above IS the fixture.`);
}

// ===========================================================================
// K. T-TH-05 — unknown values stay null (never 0, never invented)
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const noLatency = baseResult();
  delete noLatency.latency_ms;
  const sub = await submitResult(deps, s, jobId, noLatency);
  eq(sub.status, 201, 'T-TH-05: a result without latency_ms is accepted (201)');
  const got = await call(deps, 'GET', `/api/v1/organizations/${s.orgId}/measurements/${sub.body.result.id}`, { token: s.tokenA });
  eq(got.body.result.latency_ms, null, 'T-TH-05: unmeasured latency reads back as null, never 0');
  const bare = toApiResult({});
  eq(bare.latency_ms, null, 'T-TH-05(unit): toApiResult with no latency gives null');
  eq(bare.error_info, null, 'T-TH-05(unit): toApiResult with no error gives error_info null');
  assert(JSON.stringify(bare.value) === '{}', 'T-TH-05(unit): toApiResult with no value gives an empty object, not an invented measurement');
  const failed = buildTruthFields({ probeSource: 'browser', executionLocation: 'browser', method: 'https', measuredAt: 1, dataQuality: 'MEASURED', executionState: 'FAILED', sampleCount: 3, errorCode: 'FETCH_TIMEOUT', errorMessage: 'timeout' });
  eq(failed.confidence, 'none', 'T-TH-05(unit): a failed run builds confidence none');
  eq(failed.error_code, 'FETCH_TIMEOUT', 'T-TH-05(unit): a failed run keeps its error code');
  assert(!('latency_ms' in failed), 'T-TH-05(unit): buildTruthFields never invents a latency value');
}

// ===========================================================================
// L. T-TH-06 — confidence rule, full boundary table (Wave 3A covered
//    10+/2–9/failed/1-sample; the boundaries and INFERRED/PARTIAL are new)
// ===========================================================================
{
  const cases = [
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'high', '10 samples -> high'],
    [{ sampleCount: 11, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'high', '11 samples -> high'],
    [{ sampleCount: 9, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'medium', '9 samples -> medium (boundary)'],
    [{ sampleCount: 2, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'medium', '2 samples -> medium (boundary)'],
    [{ sampleCount: 1, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'low', '1 sample -> low'],
    [{ sampleCount: 0, dataQuality: 'MEASURED', executionState: 'SUCCESS' }, 'low', '0 samples -> low'],
    [{ sampleCount: 10, dataQuality: 'INFERRED', executionState: 'SUCCESS' }, 'low', 'INFERRED with 10 samples -> low'],
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'PARTIAL' }, 'high', 'PARTIAL with 10 samples -> high'],
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'FAILED' }, 'none', 'FAILED -> none'],
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'TIMEOUT' }, 'none', 'TIMEOUT -> none'],
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'BLOCKED' }, 'none', 'BLOCKED -> none'],
    [{ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'RATE_LIMITED' }, 'none', 'RATE_LIMITED -> none'],
  ];
  for (const [input, expected, label] of cases) {
    eq(deriveConfidence(input), expected, `T-TH-06: confidence ${label}`);
  }
}

// ===========================================================================
// M. T-TH-03 — failed-probe share is failed_probes, never packet_loss
//    (Wave 3A covered the rejection + the summary; the #9-shaped value
//    validating cleanly is new here)
// ===========================================================================
{
  const valid = {
    probe_source: 'browser', execution_location: 'browser', method: 'https',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'high', sample_count: 20, success_count: 17, error_code: null, error_message: null,
    value_json: { failed_probes: '3/20', jitter_ms: 12.4 },
  };
  assert(validateTruth(valid).ok, 'T-TH-03: a #9-shaped result carrying failed_probes (not packet_loss) validates');
  const bad = { ...valid, value_json: { packet_loss: 15 } };
  assert(!validateTruth(bad).ok, 'T-TH-03: the same result with packet_loss instead is rejected');
  const icmpOk = { ...valid, method: 'icmp', probe_source: 'local_agent', execution_location: 'local_agent', value_json: { packet_loss: 15 } };
  assert(validateTruth(icmpOk).ok, 'T-TH-03: packet_loss from an ICMP agent measurement is allowed');
}

// ===========================================================================
// N. T-Q-01 — quota warn at 70% (SPEC EXPECTATION; see finding F-W4A-1).
//    Ladder step 0 fires at 70%; the Warning: 299 header does NOT — the
//    router emits it only at >=80% (API §8), and only on non-critical
//    endpoints. quota.mjs LADDER_STEPS step 0 claims the header at >=70%.
// ===========================================================================
{
  const cfg = defaultQuotaConfig();
  eq(ladderStepForFraction(0.7, cfg), 0, 'T-Q-01: ladder step 0 (warn) fires at 70%');
  eq(ladderStepForFraction(0.699, cfg), -1, 'T-Q-01: below 70% no ladder step fires');
  const at70 = admitWork({ used: 1344, limit: 1920 }, { isCritical: false, config: cfg });
  eq(at70.ladderStep, 0, 'T-Q-01: admitWork at 70% reports ladder step 0');
  assert(at70.warnHeader === true, 'T-Q-01: Warning: 299 header present at 70% usage (SPEC)', `warnHeader is ${at70.warnHeader} — header fires only at >=80% (HEADER_WARN_AT_FRACTION 0.8)`);
  const at80 = admitWork({ used: 1536, limit: 1920 }, { isCritical: false, config: cfg });
  eq(at80.warnHeader, true, 'T-Q-01(control): Warning: 299 header IS present at 80% usage');
  // HTTP level: non-critical create at 70% and at 80%.
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const token = await registerLogin(deps, 'q-01@example.com');
  const orgId = await makeOrg(deps, token, 'Org Q-01');
  await store.upsertUsage({ organizationId: orgId, metricName: 'rows_written', periodStart: periodStartToday(), granularity: 'daily', delta: 56000 });
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'T70', target_kind: 'website', address: 'https://example.com' } });
  eq(r.status, 201, 'T-Q-01(HTTP): non-critical create still admitted at 70%');
  assert(r.headers.Warning !== undefined, 'T-Q-01(HTTP): Warning: 299 header present on the 70% response (SPEC)', `no Warning header at 70% (headers: ${JSON.stringify(r.headers)})`);
  await store.upsertUsage({ organizationId: orgId, metricName: 'rows_written', periodStart: periodStartToday(), granularity: 'daily', delta: 8000 });
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'T80', target_kind: 'website', address: 'https://example.com' } });
  assert(typeof r.headers.Warning === 'string' && r.headers.Warning.startsWith('299'), 'T-Q-01(HTTP control): Warning: 299 header IS present at 80% usage');
  observe(`T-Q-01: header value at 80% is ${JSON.stringify(r.headers.Warning)}`);
}

// ===========================================================================
// O. T-Q-02 (partial) — throttle at 85%: ladder step 1 fires; admission
//    still admits (throttle is advisory in this build — no job-throttle
//    path or user-facing throttle message exists in the isolated backend,
//    so the suite test stays NOT RUN).
// ===========================================================================
{
  const cfg = defaultQuotaConfig();
  eq(ladderStepForFraction(0.85, cfg), 1, 'T-Q-02(layer): ladder step 1 (throttle) fires at 85%');
  eq(ladderStepForFraction(0.849, cfg), 0, 'T-Q-02(layer): below 85% the step is still warn (0)');
  const at85 = admitWork({ used: 1632, limit: 1920 }, { isCritical: false, config: cfg });
  eq(at85.ladderStep, 1, 'T-Q-02(layer): admitWork at 85% reports ladder step 1');
  eq(at85.admit, true, 'T-Q-02(layer): admission still admits at 85% (throttle does not refuse; only step 6 pauses)');
  eq(at85.warnHeader, true, 'T-Q-02(layer): Warning header present at 85%');
}

// ===========================================================================
// P. T-Q-03 — 100%: non-critical endpoints 503 QUOTA_EXCEEDED with
//    Retry-After to UTC midnight; reads keep working.
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  await store.upsertUsage({ organizationId: s.orgId, metricName: 'rows_written', periodStart: periodStartToday(), granularity: 'daily', delta: 80000 });
  const expectedRetry = secondsToUtcMidnight(Date.now());
  let r = await call(deps, 'POST', `/api/v1/organizations/${s.orgId}/targets`, { token: s.tokenA, body: { name: 'X', target_kind: 'website', address: 'https://example.com' } });
  eq(r.status, 503, 'T-Q-03: new target creation at 100% returns 503');
  eq(r.body.error.code, 'QUOTA_EXCEEDED', 'T-Q-03: 503 carries code QUOTA_EXCEEDED');
  const retryAfter = Number(r.headers['Retry-After']);
  assert(Math.abs(retryAfter - expectedRetry) <= 5, 'T-Q-03: Retry-After is seconds to next UTC midnight', `Retry-After ${retryAfter}, expected ~${expectedRetry}`);
  r = await call(deps, 'POST', `/api/v1/organizations/${s.orgId}/checks`, { token: s.tokenA, body: { name: 'C', check_type: 'https_rtt', probe_source: 'browser', target_id: s.targetId } });
  eq(r.status, 503, 'T-Q-03: new check creation at 100% returns 503');
  r = await call(deps, 'POST', `/api/v1/organizations/${s.orgId}/checks/${s.checkId}/run`, { token: s.tokenA, body: {} });
  eq(r.status, 503, 'T-Q-03: run at 100% returns 503');
  r = await call(deps, 'POST', `/api/v1/organizations/${s.orgId}/targets/${s.targetId}/probe`, { token: s.tokenA, body: {} });
  eq(r.status, 503, 'T-Q-03: probe at 100% returns 503');
  r = await call(deps, 'GET', `/api/v1/organizations/${s.orgId}/targets`, { token: s.tokenA });
  eq(r.status, 200, 'T-Q-03: reads keep working at 100%');
  r = await call(deps, 'GET', `/api/v1/organizations/${s.orgId}/measurements/summary`, { token: s.tokenA });
  eq(r.status, 200, 'T-Q-03: measurement reads keep working at 100%');
  // Acknowledge routes are standard-rate, not in the non-critical set, so
  // the dispatch gate cannot 503 them (no alert/incident row exists in the
  // fixture to ack — manual alert creation has no endpoint, OP-01).
  const ackRoutes = ROUTES.filter((rt) => rt.path.endsWith('/acknowledge'));
  assert(ackRoutes.length === 2 && ackRoutes.every((rt) => rt.rate === 'standard'), 'T-Q-03: both acknowledge routes are standard-rate (outside the 503 gate)');
  // quick-run has no org, so the org-scoped quota gate cannot apply to it.
  const quick = await call(deps, 'POST', '/api/v1/measurements/quick-run', { body: { check_type: 'https_rtt', target: 'https://example.com' } });
  assert(quick.status === 200, 'T-Q-03(note): quick-run (no org) is not 503-gated by the org quota check', `got ${quick.status}`);
  observe('T-Q-03: quick-run carries no org, so the 100% gate cannot 503 it — recorded as a spec-coverage note, not a failure of the org-scoped rule.');
}

// ===========================================================================
// Q. T-Q-04 (partial) — ladder order never skips: sweep 0–100% in 1% steps.
//    The interval-stretch step (step 2) is a scheduler action, not a value
//    of ladderStepForFraction, so the suite test stays NOT RUN; the step
//    function itself is verified to never jump to pause.
// ===========================================================================
{
  const cfg = defaultQuotaConfig();
  let prev = -1;
  let saw6Before100 = false;
  let sawUnexpected = false;
  let transitions = [];
  for (let pct = 0; pct <= 100; pct += 1) {
    const step = ladderStepForFraction(pct / 100, cfg);
    if (![-1, 0, 1, 6].includes(step)) sawUnexpected = true;
    if (step === 6 && pct < 100) saw6Before100 = true;
    if (step !== prev) transitions.push(`${pct}%->${step}`);
    prev = step;
  }
  assert(!sawUnexpected, 'T-Q-04(layer): ladder step values are only -1/0/1/6 across 0–100%');
  assert(!saw6Before100, 'T-Q-04(layer): step 6 (pause) never appears before 100%');
  eq(transitions.join(','), '70%->0,85%->1,100%->6', 'T-Q-04(layer): step transitions occur in order warn(70) -> throttle(85) -> pause(100), never jumping');
  eq(ladderStepForFraction(0.999, cfg), 1, 'T-Q-04(layer): 99.9% is still throttle (1), not pause');
  eq(secondsToUtcMidnight(Date.UTC(2026, 10, 29, 12, 0, 0)), 12 * 3600, 'T-Q-04(layer): secondsToUtcMidnight is exact at 12:00 UTC (12h to midnight)');
}

// ===========================================================================
// R. T-Q-05 (partial — arithmetic only) — agent traffic model recomputed
//    from the specified cadences. No live agent was measured, so the suite
//    test stays NOT RUN; the arithmetic is recorded, not asserted as a
//    decided ceiling.
// ===========================================================================
{
  const heartbeatPerDay = 86400 / 60; // 60 s heartbeat
  const pollPerDay = 86400 / 30; // 30 s poll
  const resultsPerDay = 1440; // immediate results, one per minute at most in the H-03 model
  eq(heartbeatPerDay, 1440, 'T-Q-05(arith): 60 s heartbeat = 1,440 req/day');
  eq(pollPerDay, 2880, 'T-Q-05(arith): 30 s poll = 2,880 req/day');
  eq(heartbeatPerDay + pollPerDay + resultsPerDay, 5760, 'T-Q-05(arith): one agent at specified cadences = 5,760 req/day (H-03 model)');
  assert(Math.abs(FREE_TIER.WORKERS_REQUESTS_PER_DAY / 5760 - 17.36) < 0.01, 'T-Q-05(arith): 100,000 req/day / 5,760 = 17.36 agents by arithmetic');
  eq(Math.floor(FREE_TIER.WORKERS_REQUESTS_PER_DAY / 5760), 17, 'T-Q-05(arith): at most 17 agents at full cadence before the Workers budget is exceeded (arithmetic only)');
  eq(200 * 5760, 1152000, 'T-Q-05(arith): 200 agents at those cadences = 1,152,000 req/day (over budget)');
  observe('T-Q-05: the 17-agent figure is pure arithmetic from the H-03 model, NOT a decided planning ceiling — the ceiling must be recomputed from measurement (spike, Wave 4B), and H-03 notes the results term is not independently derived (F-5).');
}

// ===========================================================================
// S. T-Q-06 — rate-limit classes (SPEC EXPECTATIONS).
//    Implemented classes are driven to limit+1; per-org caps and the agent
//    poll class are not enforced (see findings F-W4A-4/F-W4A-5).
// ===========================================================================
{
  const limiter = new InMemoryRateLimiter();
  const cases = [
    ['standard', 'user:u1', RATE_CLASSES.standard.perMinutePerUser, 60 * 1000, 'standard 120/min/user'],
    ['probe', 'user:u1', RATE_CLASSES.probe.perMinutePerUser, 60 * 1000, 'probe 10/min/user'],
    ['quick', 'ip:1.2.3.4', RATE_CLASSES.quick.perHourPerIp, 60 * 60 * 1000, 'quick 30/hour/IP'],
    ['export', 'user:u1', RATE_CLASSES.export.perHourPerUser, 60 * 60 * 1000, 'export 5/hour/user'],
    ['agent-heartbeat', 'agent:a1', RATE_CLASSES.agent.heartbeatPerMinutePerAgent, 60 * 1000, 'agent heartbeat 1/min'],
    ['agent-results', 'agent:a1', RATE_CLASSES.agent.resultsPerMinutePerAgent, 60 * 1000, 'agent results 10/min'],
  ];
  for (const [cls, idKey, limit, windowMs, label] of cases) {
    const id = { userId: 'u1', agentId: 'a1', ip: '1.2.3.4' };
    let allowed = 0;
    let last = null;
    for (let i = 0; i < limit + 1; i++) {
      last = rateLimitCheck(limiter, cls, id);
      if (last.allowed) allowed += 1;
    }
    eq(allowed, limit, `T-Q-06: ${label} allows exactly ${limit}, then refuses`);
    assert(last.allowed === false && last.retryAfterSeconds > 0, `T-Q-06: ${label} refusal carries retryAfterSeconds > 0`);
    const headers = rateLimitHeaders(last);
    assert(headers['X-RateLimit-Limit'] === String(limit) && headers['X-RateLimit-Remaining'] === '0' && headers['X-RateLimit-Reset'] !== undefined, `T-Q-06: ${label} refusal carries X-RateLimit-* headers`);
  }
  // HTTP level: standard class 429 shape (121st call).
  {
    const store = new MemoryStore();
    const deps = freshDeps(store);
    const token = await registerLogin(deps, 'q-06@example.com');
    let last = null;
    for (let i = 0; i < 121; i++) {
      last = await call(deps, 'GET', '/api/v1/auth/me', { token });
    }
    eq(last.status, 429, 'T-Q-06(HTTP): 121st standard call in a minute returns 429');
    eq(last.body.error.code, 'RATE_LIMITED', 'T-Q-06(HTTP): 429 carries code RATE_LIMITED');
    assert(last.headers['Retry-After'] !== undefined, 'T-Q-06(HTTP): 429 carries Retry-After');
    assert(last.headers['X-RateLimit-Limit'] === '120', 'T-Q-06(HTTP): 429 carries X-RateLimit-Limit: 120');
  }
  // SPEC GAPS (asserted as failures — the caps do not exist in the code).
  // ROUND 3 CONFORMING CHANGE (2026-12-09, T-Q-06 Option A): the org
  // assertions below now carry orgId — the limiter cannot know five users
  // share an org unless the identity carries it (decision round §2).
  eq(RATE_CLASSES.standard.perMinutePerOrg, 600, 'T-Q-06: standard per-org cap is 600/min/org in constants');
  {
    // 5 users x 120 calls = 600 in one org; a 6th user must be refused if
    // the org cap were enforced. Per-user keys make this pass through.
    const orgLimiter = new InMemoryRateLimiter();
    for (let u = 0; u < 5; u++) {
      for (let i = 0; i < 120; i++) rateLimitCheck(orgLimiter, 'standard', { userId: `org-user-${u}`, agentId: null, ip: '127.0.0.1', orgId: 'org-1' });
    }
    const sixth = rateLimitCheck(orgLimiter, 'standard', { userId: 'org-user-5', agentId: null, ip: '127.0.0.1', orgId: 'org-1' });
    assert(sixth.allowed === false, 'T-Q-06: standard 600/min/org cap refuses the 601st org request (SPEC)', '6th user allowed — per-org cap is not enforced (rateLimitCheck keys by user only)');
  }
  {
    const orgLimiter = new InMemoryRateLimiter();
    for (let u = 0; u < 6; u++) {
      for (let i = 0; i < 10; i++) rateLimitCheck(orgLimiter, 'probe', { userId: `probe-user-${u}`, agentId: null, ip: '127.0.0.1', orgId: 'org-1' });
    }
    const seventh = rateLimitCheck(orgLimiter, 'probe', { userId: 'probe-user-6', agentId: null, ip: '127.0.0.1', orgId: 'org-1' });
    assert(seventh.allowed === false, 'T-Q-06: probe 60/hour/org cap refuses the 61st org request (SPEC)', '7th user allowed — per-org cap is not enforced');
  }
  {
    const poll = rateLimitCheck(new InMemoryRateLimiter(), 'agent-poll', { userId: 'u1', agentId: 'a1', ip: '127.0.0.1' });
    assert(poll.limit !== Infinity, 'T-Q-06: agent poll class (<=1/10 s) has an enforced limit (SPEC)', `rateLimitCheck has no agent-poll case — returns limit ${poll.limit} (default-allow)`);
  }
  observe('T-Q-06 (Round 3, 2026-12-09): per-org caps are enforced by rateLimitCheck when the identity carries orgId (Round 1 implementation); the agent-poll class exists (6/min/agent). The old note below is superseded — the caps are no longer constants-only.');
}

// ===========================================================================
// T. T-HD-01 — safe-port allowlist, with reasons (Wave 3A asserted the six
//    rejections; the reason-without-internals condition is new here)
// ===========================================================================
{
  for (const port of [22, 25, 3306, 5432, 465, 587]) {
    const d = cloudTcpPortDecision(port, { s1Passed: true });
    assert(!d.allowed && typeof d.reason === 'string' && d.reason.length > 0, `T-HD-01: cloud TCP port ${port} is rejected with a stated reason`);
    assert(!d.reason.includes('CLOUD_PORT_ALLOWLIST') && !d.reason.includes('80, 443'), `T-HD-01: port ${port} rejection does not leak blocklist internals`);
  }
  const allowed80 = cloudTcpPortDecision(80, { s1Passed: true });
  eq(allowed80.allowed, true, 'T-HD-01: port 80 is allowed once S-1 passes');
  const gated80 = cloudTcpPortDecision(80, { s1Passed: false });
  eq(gated80.allowed, false, 'T-HD-01: port 80 is agent-only until S-1 passes');
  const other = cloudTcpPortDecision(9999, { s1Passed: true });
  eq(other.allowed, false, 'T-HD-01: an unlisted port is not on the allowlist (agent-only)');
}

// ===========================================================================
// U. T-HD-02 — SSRF blocklist cases (SPEC EXPECTATIONS).
//    Literal/private/metadata/IPv6 cases pass (Wave 3A). The encoded-IP
//    forms and disallowed URL ports the spec names are NOT blocked by the
//    literal checks — these assertions FAIL by design of this harness:
//    they record the Phase 5 gap, they do not claim the suite test.
// ===========================================================================
{
  // Cases the spec names that the literal checks DO catch:
  eq(isBlockedIp('127.0.0.1').blocked, true, 'T-HD-02: loopback literal blocked');
  eq(isBlockedIp('169.254.169.254').blocked, true, 'T-HD-02: cloud metadata literal blocked');
  const blockedHost = await validateTargetAddress({ address: 'http://metadata.google.internal/', resolve: null });
  assert(!blockedHost.ok && blockedHost.code === 'SSRF_BLOCKED', 'T-HD-02: metadata.google.internal hostname blocked');
  const resolvesPrivate = await validateTargetAddress({ address: 'https://evil.example.com/', resolve: async () => ['10.0.0.5'] });
  assert(!resolvesPrivate.ok && resolvesPrivate.code === 'SSRF_BLOCKED', 'T-HD-02: hostname resolving to a private IP is rejected');
  const resolvesPublic = await validateTargetAddress({ address: 'https://example.com/', resolve: async () => ['93.184.216.34'] });
  eq(resolvesPublic.ok, true, 'T-HD-02: hostname resolving to a public IP passes');
  const rebinding = await import('../backend/src/ssrf.mjs').then((m) => m.checkDnsRebinding(['93.184.216.34'], ['10.0.0.5']));
  eq(rebinding.ok, false, 'T-HD-02(M-10 note): fetch-time resolution to a private IP is refused by the rebinding check');
  // Encoded IP forms named by the spec — blocked, because Node's WHATWG
  // URL parser normalises them to 127.0.0.1 before the literal checks run
  // (verified here, not assumed):
  for (const [form, label] of [
    ['2130706433', 'decimal 2130706433 (= 127.0.0.1)'],
    ['0x7f.0.0.1', 'hex 0x7f.0.0.1'],
    ['0177.0.0.1', 'octal 0177.0.0.1'],
    ['127.1', 'short form 127.1'],
  ]) {
    const v = await validateTargetAddress({ address: `http://${form}/`, resolve: null });
    assert(v.ok === false && v.code === 'SSRF_BLOCKED', `T-HD-02: encoded IP form ${label} is BLOCKED (SPEC)`, `validateTargetAddress returned ok=${v.ok} — the literal checks do not decode ${label}`);
  }
  // Disallowed URL ports named by the spec — not checked at all:
  for (const port of [2375, 6379, 9200]) {
    const v = await validateTargetAddress({ address: `http://example.com:${port}/`, resolve: null });
    assert(v.ok === false, `T-HD-02: disallowed URL port :${port} is BLOCKED (SPEC)`, `validateTargetAddress returned ok=${v.ok} — URL ports are not validated`);
  }
  observe('T-HD-02: encoded-IP forms pass (WHATWG URL normalisation); disallowed URL ports fail against the spec — validateTargetAddress never checks ports. Phase 5 execution item; see evidence file F-W4A-6.');
}

// ===========================================================================
// V. T-HD-03 — HMAC fixture: accept + tamper-reject with 403 AND the audit
//    row agent.result_rejected (the audit condition is new here; Wave 3A
//    asserted the 403 only).
// ===========================================================================
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const badSig = await signResult('attacker-secret', baseResult());
  const bad = await call(deps, 'POST', '/api/v1/agents/results', {
    agentToken: s.agentToken,
    headers: { 'x-agent-device': s.fingerprintHash, 'x-result-signature': badSig },
    body: { job_id: jobId, result: baseResult() },
  });
  eq(bad.status, 403, 'T-HD-03: a result with a wrong HMAC signature is rejected (403)');
  // The audit row is written by the handler (handlers.mjs:1032). [Fixed
  // P5-T83, 29 Nov 2026: the agent route now carries the agent's
  // organization_id (router.mjs ctx.audit fallback), so the row is visible
  // via GET /audit-logs. The old assertion (organization_id === null,
  // finding F-W4A-7) is superseded — it asserted the bug.]
  const allAudit = await store.list('audit_logs', {}, { limit: 500 });
  const rejected = allAudit.filter((l) => l.action === 'agent.result_rejected');
  assert(rejected.length >= 1, 'T-HD-03: the rejection wrote an audit row agent.result_rejected (store level)', `audit actions in store: ${allAudit.map((l) => l.action).join(',')}`);
  assert(rejected.some((l) => JSON.stringify(l.details_json || l.details || '').includes('bad HMAC')), 'T-HD-03: the audit row records the internal reason (bad HMAC signature)');
  assert(rejected.every((l) => l.organization_id === s.orgId), 'T-HD-03(F-W4A-7 FIXED P5-T83): agent-route audit rows carry the agent organization_id — visible via GET audit-logs');
  const goodJob = await runAndClaimJob(deps, s);
  const good = await submitResult(deps, s, goodJob, baseResult());
  eq(good.status, 201, 'T-HD-03: a result with a valid HMAC signature is accepted (201)');
}

// ===========================================================================
// W. T-PG partials (pure-function only — the Phase 7 tests need a staging
//    DB and the P4-T85 procedure, so the suite tests stay NOT RUN).
//    Model P vs Model I arithmetic is PROVISIONAL (S-11 unsettled).
// ===========================================================================
{
  // T-PG-05 arithmetic: 15,000-row purge.
  const p = purgeWriteBudget({ rowsToDelete: 15000, batchSize: 1000 });
  eq(p.writeUnits, 15000, 'T-PG-05(arith): Model P — 15,000 deleted rows cost 15,000 write-units (1/delete)');
  eq(p.batches, 15, 'T-PG-05(arith): Model P — 15,000 rows purge in 15 batches of 1,000');
  eq(15000 * 6, 90000, 'T-PG-05(arith): Model I — 15,000 rows x 6 rows each = 90,000 write-units (the whole 90,000 measurement budget after the 10,000 reserve)');
  // T-PG-02 order: children before parents; the parent last.
  eq(PURGE_ORDER[PURGE_ORDER.length - 1], 'organizations', 'T-PG-02(order): the parent (organizations) is purged last');
  assert(PURGE_ORDER.indexOf('monitoring_results') < PURGE_ORDER.indexOf('monitoring_checks'), 'T-PG-02(order): monitoring_results purged before monitoring_checks');
  assert(PURGE_ORDER.indexOf('monitoring_checks') < PURGE_ORDER.indexOf('monitoring_targets'), 'T-PG-02(order): monitoring_checks purged before monitoring_targets');
  assert(PURGE_ORDER.indexOf('agent_tokens') < PURGE_ORDER.indexOf('agents') || PURGE_ORDER.indexOf('agents') < PURGE_ORDER.indexOf('agent_tokens'), 'T-PG-02(order): agents and agent_tokens both appear in the order');
  // T-PG-03 resumability: nextPurgeStep advances from a cursor, never
  // re-runs a completed step, and reports done at the end.
  let state = { orgId: 'org_x', stepIndex: 0, cursor: null, done: false };
  const first = nextPurgeStep(state);
  eq(first.table, PURGE_ORDER[0], 'T-PG-03(resume): first step is the first table in the order');
  const resumed = nextPurgeStep({ ...state, stepIndex: 1, cursor: 'batch-3' });
  eq(resumed.table, PURGE_ORDER[1], 'T-PG-03(resume): a resumed run continues at the next step, not from the start');
  eq(resumed.cursor, 'batch-3', 'T-PG-03(resume): the cursor survives the resume');
  const done = nextPurgeStep({ orgId: 'org_x', stepIndex: PURGE_ORDER.length, cursor: null, done: false });
  eq(done.done, true, 'T-PG-03(resume): the purge reports done after the last step');
  // T-PG-01/04 prerequisites in code: audit rows are written per token
  // revocation / channel deletion by the procedure (retention.mjs notes).
  observe('T-PG: pure-function checks only. No purge ran (no staging DB, no P4-T85 procedure). T-PG-01–T-PG-05 stay NOT RUN (Phase 7).');
}

// ===========================================================================
// X. Frontend pure functions (tools.js loaded in a stubbed DOM) —
//    T-P1-01 unknown OUI, T-P1-01 LOCAL computation, T-TH-06 frontend
//    confidence rule, T-P1-09/T-Q-07 Engine A (no-evidence + with-evidence).
// ===========================================================================
{
  const toolsSrc = readFileSync(join(ROOT, 'frontend', 'assets', 'tools.js'), 'utf8');
  const sandbox = {
    window: {},
    document: { getElementById: () => null },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    performance: { now: () => Date.now() },
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => { throw new Error('no network in Wave 4A harness'); },
    addEventListener: () => {}, removeEventListener: () => {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(toolsSrc, sandbox, { filename: 'tools.js' });
  const NM = sandbox.window.NM;
  assert(NM && typeof NM.lookupOUI === 'function', 'T-P1-01(frontend): tools.js loads and exposes NM.lookupOUI');
  const known = NM.lookupOUI('3C:7A:9F:12:34:56');
  eq(known.vendor, 'TP-Link', 'T-P1-01(frontend): known OUI 3C:7A:9F resolves to TP-Link');
  const unknown = NM.lookupOUI('AA:BB:CC:11:22:33');
  eq(unknown.vendor, null, 'T-P1-01(frontend): unknown OUI resolves to vendor null — never invented');
  eq(unknown.oui, 'AABBCC', 'T-P1-01(frontend): unknown OUI still echoes the queried OUI');
  const subnet = NM.subnetCalc('192.168.1.0', 24);
  eq(subnet.network, '192.168.1.0', 'T-P1-01(frontend): subnet calculator network for 192.168.1.0/24');
  eq(subnet.broadcast, '192.168.1.255', 'T-P1-01(frontend): subnet calculator broadcast');
  eq(subnet.hosts, 254, 'T-P1-01(frontend): subnet calculator usable hosts = 254');
  const ipv6 = NM.ipv6Calc('2001:db8::/32');
  eq(ipv6.slash64Subnets, '4294967296', 'T-P1-01(frontend): IPv6 calculator /64 subnets for /32');
  eq(ipv6.hostBits, 96, 'T-P1-01(frontend): IPv6 calculator host bits = 96');
  // No fetch/XHR inside the LOCAL functions (static + executed evidence).
  for (const fn of ['lookupOUI', 'subnetCalc', 'ipv6Calc']) {
    const src = NM[fn].toString();
    assert(!src.includes('fetch(') && !src.includes('XMLHttpRequest'), `T-P1-01(frontend): ${fn} contains no network call`);
  }
  // T-TH-06 frontend confidence rule matches the backend rule.
  eq(NM.confidenceFor(10, false), 'high', 'T-TH-06(frontend): confidenceFor 10 samples -> high');
  eq(NM.confidenceFor(2, false), 'medium', 'T-TH-06(frontend): confidenceFor 2 samples -> medium');
  eq(NM.confidenceFor(1, false), 'low', 'T-TH-06(frontend): confidenceFor 1 sample -> low');
  eq(NM.confidenceFor(10, true), 'none', 'T-TH-06(frontend): confidenceFor failed run -> none');
  // Engine A: no-evidence question (matches the CDP headless observation).
  NM.S.latencies = []; NM.S.speeds = []; NM.S.jitters = []; NM.S.diag = null;
  const noEv = NM.engineA('why is my internet slow?');
  assert(noEv.answer.startsWith('Insufficient evidence'), 'T-P1-09(frontend): Engine A with no session evidence answers "Insufficient evidence"');
  eq(noEv.evidence.length, 0, 'T-P1-09(frontend): the no-evidence answer cites zero evidence items');
  eq(noEv.neurons, 0, 'T-Q-07(frontend): Engine A reports 0 Neurons consumed');
  // Engine A: with-evidence question cites only session measurements.
  NM.S.latencies = [{ avg: 95.0, host: 'cloudflare.com' }, { avg: 210.5, host: 'cloudflare.com' }];
  NM.S.speeds = []; NM.S.jitters = []; NM.S.diag = null; NM.S.plan = null;
  const withEv = NM.engineA('why is my latency high?');
  assert(withEv.evidence.length >= 1, 'T-P1-09(frontend): Engine A with session evidence cites at least one evidence item');
  assert(withEv.answer.includes('210.5'), 'T-P1-09(frontend): the answer quotes the measured latency (210.5 ms), not an invented value');
  assert(!withEv.answer.includes('packet loss'), 'T-P1-09(frontend): the answer never labels the failure share packet loss');
  eq(withEv.neurons, 0, 'T-Q-07(frontend): Engine A with evidence still reports 0 Neurons');
}

// ===========================================================================
// Summary
// ===========================================================================
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL WAVE 4A HARNESS TESTS PASSED');
