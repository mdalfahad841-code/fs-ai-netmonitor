#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 3 NEW test: T-G2-03 agent-result duplicate
 * (P4-T13 §B / P4-T01 G2-05). Written 2026-12-09 under the D-EB-11 batch
 * authorization (owner 2026-12-09 19:23, option (a)). Isolated workspace
 * only. $0. No deploy, no production, no D1, no live external call.
 *
 * T-G2-03 did NOT exist as runnable code anywhere in the phase5 workspace
 * (test_wave4a.mjs covers T-G2-01/02-unit/04/05/06; test_backend.mjs covers
 * T-G2-01/02/04 at the HTTP level). This file is the first runnable
 * T-G2-03, written from the spec (P4-T13 lines 58-64; P4-T01 lines 121,
 * 133, G2-05): fixture agent result submitted twice with the same job key.
 *
 * Pass rule (spec, stated before running): PASS iff the second submission
 * returns the existing monitoring_results row with 200 (the §12 branch).
 * A 409 outcome on this path is recorded BLOCKED-ON-M-02, not PASS/FAIL.
 *
 * M-02 VERIFICATION PROBE (§2, OBSERVE only — not counted in the
 * PASS/FAIL totals): the same job key with a DIFFERENT valid payload.
 * The idempotency.mjs header claims the agent path implements the
 * two-branch rule (different payload -> 409); handlers.mjs
 * agentSubmitResults as read performs NO payload comparison (it returns
 * the existing row with 200 for any duplicate on the job key). This probe
 * records the measured outcome verbatim so the M-02 verification can
 * judge the claim against the code.
 *
 * M-02 FIX NOTE, 9 Dec 2026 (Round 3 follow-up, audit finding F-A1):
 * the paragraph above describes the PRE-FIX code and is SUPERSEDED —
 * kept verbatim as the Round 3 record. The fix routes the duplicate path
 * through decideIdempotencyBranch, so this probe now returns 409; the
 * 409 branch is asserted in test_m02_conflict_payload.mjs.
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
function observe(msg) {
  console.log(`OBSERVE  ${msg}`);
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
  const tokenA = await registerLogin(deps, 'r3-g203-a@example.com');
  const orgId = await makeOrg(deps, tokenA, 'Org R3-G203');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'T', target_kind: 'website', address: 'https://example.com' } });
  const targetId = r.body.target.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
  const checkId = r.body.check.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token: tokenA, body: { name: 'Laptop', os: 'windows' } });
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  const deviceFingerprint = 'fp-round3-g203-1';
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
// 1. T-G2-03 — agent result duplicate on the job's idempotency_key
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const job = await store.get('agent_jobs', jobId, s.orgId);
  const resultBody = baseResult();

  const first = await submitResult(deps, s, jobId, resultBody);
  eq(first.status, 201, 'T-G2-03: first agent result submission returns 201');
  const firstRowId = first.body?.result?.id;
  assert(typeof firstRowId === 'string', 'T-G2-03: first submission returns a result row id');
  eq(await store.count('monitoring_results', { organization_id: s.orgId }), 1, 'T-G2-03: exactly one monitoring_results row exists after the first submission');

  // Second submission: the SAME result body, same job key (the job's
  // idempotency_key). The lease is 60 s; this resubmission is immediate.
  const second = await submitResult(deps, s, jobId, resultBody);
  console.log(`EVIDENCE T-G2-03 first response: status=${first.status} result_id=${firstRowId}`);
  console.log(`EVIDENCE T-G2-03 second response: status=${second.status} headers=${JSON.stringify(second.headers || {})} result_id=${second.body?.result?.id}`);
  if (second.status === 409) {
    observe('T-G2-03: second submission returned 409 — recorded BLOCKED-ON-M-02, not PASS and not FAIL (spec P4-T13 lines 58-64).');
  } else {
    eq(second.status, 200, 'T-G2-03: second submission (same key + same payload) returns 200 + existing row');
    eq(second.headers?.['Idempotency-Replayed'], 'true', 'T-G2-03: second submission carries Idempotency-Replayed: true');
    eq(second.body?.result?.id, firstRowId, 'T-G2-03: second submission returns the SAME result row id (no second row)');
    assert(JSON.stringify(second.body?.result) === JSON.stringify(first.body?.result), 'T-G2-03: replay body equals the first response body exactly');
    eq(await store.count('monitoring_results', { organization_id: s.orgId }), 1, 'T-G2-03: still exactly one monitoring_results row after the duplicate (0 additional rows written)');
    const rowsForJob = await store.list('monitoring_results', { organization_id: s.orgId, job_id: jobId });
    eq(rowsForJob.length, 1, 'T-G2-03: exactly one row for this job_id');
    eq(rowsForJob[0]?.idempotency_key, job.idempotency_key, 'T-G2-03: stored row carries the job idempotency_key');
  }
}

// ---------------------------------------------------------------------------
// 2. M-02 verification probe (OBSERVE only): same job key, DIFFERENT payload
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const s = await agentSetup(deps);
  const jobId = await runAndClaimJob(deps, s);
  const first = await submitResult(deps, s, jobId, baseResult());
  eq(first.status, 201, 'T-G2-03(probe setup): first submission returns 201');
  // A different but still valid result for the SAME job: different
  // latencies (payload differs in field values, so the canonical hash
  // differs). Signed with the same agent secret.
  const different = baseResult({ latency_ms: 55, value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 50, avg_ms: 55, max_ms: 61, latencies_ms: [50, 55, 57, 61] } });
  const second = await submitResult(deps, s, jobId, different);
  console.log(`EVIDENCE T-G2-03(probe) different-payload response: status=${second.status} headers=${JSON.stringify(second.headers || {})} body=${JSON.stringify(second.body)}`);
  // M-02 FIX, 9 Dec 2026 (Round 3 follow-up): the probe above now returns
  // 409 — the pre-fix observation below is SUPERSEDED, kept verbatim as
  // the Round 3 record. The 409 branch is asserted in
  // test_m02_conflict_payload.mjs; this probe stays OBSERVE-only.
  observe(`T-G2-03(probe): same job key + DIFFERENT payload returned status ${second.status} (pre-fix the handler performed no payload comparison and returned 200 + existing row for any duplicate on the job key; the fix routes the duplicate path through decideIdempotencyBranch). Row count after probe: ${await store.count('monitoring_results', { organization_id: s.orgId })} (expected 1 — no second row in either branch).`);
}

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`FAILURES:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
  process.exit(1);
} else {
  console.log('ALL T-G2-03 TESTS PASSED');
}
