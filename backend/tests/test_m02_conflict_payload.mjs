#!/usr/bin/env node
/**
 * FS AI NetMonitor — M-02 FIX test: conflicting-payload agent result
 * (A-12 two-branch rule on the agent-result path; P5-T73 / G-2).
 * Written 2026-12-09 as the Round 3 follow-up (owner-authorized 20:17,
 * option (a)). Isolated workspace only. $0. No deploy, no production,
 * no D1, no live external call.
 *
 * Pass rule (spec, stated before running): PASS iff
 *   (1) same job key + same payload    -> 200 + Idempotency-Replayed: true
 *       with the SAME result row id (the 200 branch, regression);
 *   (2) same job key + different payload -> 409 CONFLICT, body error code
 *       CONFLICT, details.existing_id === the first row id,
 *       details.resource_type === 'monitoring_results', NO
 *       Idempotency-Replayed header, exactly one monitoring_results row,
 *       and the original row unchanged (latency_ms still 42);
 *   (3) the same payload with fields in a different order still replays
 *       200 (canonicalisation, G2-03d — field order does not count);
 *   (4) a different job (different key) with a different payload -> 201
 *       (a new key is a new submission, never a 409).
 *
 * Background: Round 3 measured the pre-fix code returning 200 for ANY
 * duplicate (no payload comparison) and the M-02 close was NOT granted.
 * The fix (handlers.mjs agentSubmitResults, 9 Dec 2026) routes the
 * duplicate path through decideIdempotencyBranch. This file proves both
 * branches live, through the HTTP dispatch, not by code read.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig } from '../src/quota.mjs';
import { signResult } from '../src/agentAuth.mjs';
import { sha256Hex } from '../src/auth.mjs';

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
async function agentSetup(deps) {
  const tokenA = await registerLogin(deps, 'm02-fix-a@example.com');
  const orgId = await makeOrg(deps, tokenA, 'Org M02-Fix');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'T', target_kind: 'website', address: 'https://example.com' } });
  const targetId = r.body.target.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
  const checkId = r.body.check.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token: tokenA, body: { name: 'Laptop', os: 'windows' } });
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  const deviceFingerprint = 'fp-m02-fix-1';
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

// ---------------------------------------------------------------------------
// 1. The 200 branch, regression: same key + same payload -> 200 + replayed
// ---------------------------------------------------------------------------
const store = new MemoryStore();
const deps = freshDeps(store);
const s = await agentSetup(deps);
const jobId = await runAndClaimJob(deps, s);
const job = await store.get('agent_jobs', jobId, s.orgId);
const resultBody = baseResult();

const first = await submitResult(deps, s, jobId, resultBody);
eq(first.status, 201, 'M-02-fix: first agent result submission returns 201');
const firstRowId = first.body?.result?.id;
assert(typeof firstRowId === 'string', 'M-02-fix: first submission returns a result row id');

const replay = await submitResult(deps, s, jobId, resultBody);
eq(replay.status, 200, 'M-02-fix: same key + same payload returns 200');
eq(replay.headers?.['Idempotency-Replayed'], 'true', 'M-02-fix: replay carries Idempotency-Replayed: true');
eq(replay.body?.result?.id, firstRowId, 'M-02-fix: replay returns the SAME result row id');
eq(await store.count('monitoring_results', { organization_id: s.orgId }), 1, 'M-02-fix: still exactly one row after the replay');

// ---------------------------------------------------------------------------
// 2. The 409 branch: same key + different payload -> 409 CONFLICT
// ---------------------------------------------------------------------------
const different = baseResult({ latency_ms: 55, value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 50, avg_ms: 55, max_ms: 61, latencies_ms: [50, 55, 57, 61] } });
const conflict = await submitResult(deps, s, jobId, different);
console.log(`EVIDENCE M-02-fix conflict response: status=${conflict.status} headers=${JSON.stringify(conflict.headers || {})} body=${JSON.stringify(conflict.body)}`);
eq(conflict.status, 409, 'M-02-fix: same key + different payload returns 409');
eq(conflict.body?.error?.code, 'CONFLICT', 'M-02-fix: 409 body carries error code CONFLICT');
eq(conflict.body?.error?.details?.existing_id, firstRowId, 'M-02-fix: 409 details carry the existing row id');
eq(conflict.body?.error?.details?.resource_type, 'monitoring_results', 'M-02-fix: 409 details name resource_type monitoring_results');
assert(conflict.headers?.['Idempotency-Replayed'] === undefined, 'M-02-fix: 409 carries NO Idempotency-Replayed header');
eq(await store.count('monitoring_results', { organization_id: s.orgId }), 1, 'M-02-fix: still exactly one row after the 409 (no second row written)');
const storedRow = await store.get('monitoring_results', firstRowId, s.orgId);
eq(storedRow?.latency_ms, 42, 'M-02-fix: original row unchanged after the 409 (latency_ms still 42)');
eq(storedRow?.idempotency_key, job.idempotency_key, 'M-02-fix: stored row carries the job idempotency_key');

// ---------------------------------------------------------------------------
// 3. Canonicalisation (G2-03d): same payload, different field order -> 200
// ---------------------------------------------------------------------------
const reorderedValue = Object.fromEntries(Object.entries(resultBody.value).reverse());
const reordered = { ...Object.fromEntries(Object.entries(resultBody).reverse()), value: reorderedValue };
const replayReordered = await submitResult(deps, s, jobId, reordered);
eq(replayReordered.status, 200, 'M-02-fix: same payload with fields reordered still returns 200');
eq(replayReordered.body?.result?.id, firstRowId, 'M-02-fix: reordered replay returns the SAME result row id');
eq(await store.count('monitoring_results', { organization_id: s.orgId }), 1, 'M-02-fix: still exactly one row after the reordered replay');

// ---------------------------------------------------------------------------
// 4. A different job (different key) + different payload -> 201, not 409
// ---------------------------------------------------------------------------
const jobId2 = await runAndClaimJob(deps, s);
const secondJobFirst = await submitResult(deps, s, jobId2, different);
eq(secondJobFirst.status, 201, 'M-02-fix: different job key + different payload returns 201 (new key, not a conflict)');
eq(await store.count('monitoring_results', { organization_id: s.orgId }), 2, 'M-02-fix: two rows after the second job submission');
const secondJobReplay = await submitResult(deps, s, jobId2, different);
eq(secondJobReplay.status, 200, 'M-02-fix: second job same payload replays 200');
eq(secondJobReplay.body?.result?.id, secondJobFirst.body?.result?.id, 'M-02-fix: second job replay returns its own row id');

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`FAILURES:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
  process.exit(1);
} else {
  console.log('ALL M-02-FIX TESTS PASSED');
}
