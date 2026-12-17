#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 1 handler tests (Phase 5 engine build, 2026-12-09).
 * Isolated workspace only. $0 impact: no paid resource, no new account/token,
 * no production write, no deploy, no live external call. No D1 database.
 *
 * Covers the coordinator's handlers.mjs integration (Round 1):
 * - login progressive delay (G-S4-08 (a): +1 s per consecutive failure —
 *   1 s after failure 1, 2 s after failure 2; failure 3 locks out for
 *   30 minutes with a 30-minute message + Retry-After 1800).
 * - agentFailJob retry-in-place via scheduler.retryTransition (P5-T104
 *   Option A): status -> scheduled, retry_count + 1, lease/agent/claimed
 *   nulled, terminal at retry_count = max_retries (default 3) -> failed;
 *   the 'retry' stored status never appears.
 * - agentClaimJob backoff enforcement: 409 + Retry-After inside the
 *   backoff window, 200 once it has elapsed.
 * - agentListJobs lists 'scheduled' jobs that are backoff-eligible only.
 * - agentSubmitResults stores attempt_index = job.retry_count (D-EB-10 (a)).
 *
 * Same assert/eq/exit-code pattern as test_backend.mjs; every assertion
 * prints PASS/FAIL; the process exits non-zero on any failure. No PASS
 * claim is made without this script's output.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig } from '../src/quota.mjs';
import { sha256Hex } from '../src/auth.mjs';
import { signResult } from '../src/agentAuth.mjs';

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

const store = new MemoryStore();
const deps = freshDeps(store);

// --- Setup: user + org + target + local-agent check + enrolled agent. ---
let r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email: 'h@example.com', password: 'correct horse battery staple', display_name: 'Handler User' } });
eq(r.status, 201, 'setup: register returns 201');
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h@example.com', password: 'correct horse battery staple' } });
eq(r.status, 200, 'setup: login returns 200');
const token = r.body.token;
r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name: 'Org H' } });
eq(r.status, 201, 'setup: create organization returns 201');
const orgId = r.body.organization.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Example', target_kind: 'website', address: 'https://example.com' } });
eq(r.status, 201, 'setup: create target returns 201');
const targetId = r.body.target.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
eq(r.status, 201, 'setup: create local-agent check returns 201');
const checkId = r.body.check.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token, body: { name: 'Laptop', os: 'windows' } });
eq(r.status, 201, 'setup: create agent returns 201');
const agentId = r.body.agent.id;
const enrollmentToken = r.body.enrollment_token;
const deviceFingerprint = 'fp-round1-handler-1';
r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: deviceFingerprint, hostname: 'LAPTOP-1', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
eq(r.status, 201, 'setup: agent enroll returns 201');
const agentSecret = r.body.agent_secret;
let agentToken = r.body.session_token;
const fingerprintHash = await sha256Hex(deviceFingerprint);

async function runJob() {
  const res = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${checkId}/run`, { token, body: {} });
  eq(res.status, 201, 'helper: run check creates a job (201)');
  return res.body.job.id;
}

async function submitResult(jobId, latencyMs = 42) {
  const resultBody = {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    // Round 2 (2026-12-09): the value shape is the Go agent's
    // probes.go shape (agentTools.mjs SUCCESS_FIELDS['icmp_ping']),
    // enforced server-side by validateAgentResult at submission —
    // the old Phase 4 { packets_sent, packets_received } shape is
    // rejected now (missing target/sent/received/loss_percent/
    // min_ms/avg_ms/max_ms/latencies_ms). 4 samples -> 'medium'.
    confidence: 'medium', sample_count: 4, success_count: 4, latency_ms: latencyMs,
    value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47] },
  };
  const secretHash = await sha256Hex(agentSecret);
  const sig = await signResult(agentSecret, resultBody);
  return call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': sig }, body: { job_id: jobId, result: resultBody } });
}

// ---------------------------------------------------------------------------
// 1. Login progressive delay + 3-failure / 30-min lockout (G-S4-08 (a))
// ---------------------------------------------------------------------------
{
  // Failure 1: generic 401, served only after the 1 s progressive delay.
  let t0 = Date.now();
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h@example.com', password: 'wrong password' } });
  const elapsed1 = Date.now() - t0;
  eq(r.status, 401, 'login: 1st failed login returns generic 401');
  assert(elapsed1 >= 900, `login: 1st failure is delayed ~1 s (took ${elapsed1} ms)`);
  // Failure 2: generic 401, served only after the 2 s progressive delay.
  t0 = Date.now();
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h@example.com', password: 'wrong password' } });
  const elapsed2 = Date.now() - t0;
  eq(r.status, 401, 'login: 2nd failed login returns generic 401');
  assert(elapsed2 >= 1800, `login: 2nd failure is delayed ~2 s (took ${elapsed2} ms)`);
  // Failure 3: lockout, no delay — 423 with the 30-minute message.
  t0 = Date.now();
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h@example.com', password: 'wrong password' } });
  const elapsed3 = Date.now() - t0;
  eq(r.status, 423, 'login: 3rd consecutive failed login locks the account (423)');
  assert(elapsed3 < 900, `login: 3rd failure locks immediately, no progressive delay (took ${elapsed3} ms)`);
  eq(r.headers['Retry-After'], '1800', 'login: lockout carries Retry-After 1800 (30 min)');
  assert(String(r.body.error.message || '').includes('30 minutes'), 'login: lockout message says 30 minutes, not 15');
  // While locked, even the correct password is refused with 423.
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h@example.com', password: 'correct horse battery staple' } });
  eq(r.status, 423, 'login: correct password while locked still returns 423');
  assert(String(r.body.error.message || '').includes('30 minutes'), 'login: locked-branch message says 30 minutes');
}

// ---------------------------------------------------------------------------
// 2. agentListJobs: 'scheduled' + backoff-eligible only
// ---------------------------------------------------------------------------
const jobId = await runJob();
{
  r = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken, headers: { 'x-agent-device': fingerprintHash } });
  eq(r.status, 200, 'list: fresh scheduled job is listed (200)');
  eq((r.body.items || []).length, 1, 'list: exactly one job listed');
  eq((r.body.items || [])[0]?.id, jobId, 'list: the listed job is the created job');
}

// ---------------------------------------------------------------------------
// 3. agentFailJob retry-in-place (P5-T104 Option A) + claim backoff (409)
// ---------------------------------------------------------------------------
{
  // Claim, then fail once: non-terminal retry in place.
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'fail: claim before first failure returns 200');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/fail`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'fail: 1st failure returns 200');
  eq(r.body.job.status, 'scheduled', "fail: 1st failure returns the job to 'scheduled' (retry in place)");
  assert(r.body.job.status !== 'retry', "fail: 'retry' is never a stored status");
  eq(r.body.job.retry_count, 1, 'fail: 1st failure sets retry_count 1');
  eq(r.body.job.agent_id, null, 'fail: 1st failure nulls agent_id');
  eq(r.body.job.lease_expires_at, null, 'fail: 1st failure nulls lease_expires_at');
  eq(r.body.job.claimed_at, null, 'fail: 1st failure nulls claimed_at');
  eq(r.body.job.completed_at, null, 'fail: non-terminal failure sets no completed_at');

  // The job is inside its 30 s backoff: list hides it, claim is 409.
  r = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken, headers: { 'x-agent-device': fingerprintHash } });
  eq(r.status, 200, 'backoff: list inside the backoff window returns 200');
  eq((r.body.items || []).length, 0, 'backoff: job inside its backoff window is NOT listed');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 409, 'backoff: claim inside the backoff window returns 409');
  assert(r.headers['Retry-After'] !== undefined, 'backoff: 409 carries Retry-After');
  const retryAfter = Number(r.headers['Retry-After']);
  assert(retryAfter > 0 && retryAfter <= 30, `backoff: Retry-After is the seconds left in the 30 s window (${retryAfter})`);

  // Move the job past its backoff: list offers it again, claim succeeds.
  await store.update('agent_jobs', jobId, { updated_at: Date.now() - 31000 }, orgId);
  r = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken, headers: { 'x-agent-device': fingerprintHash } });
  eq((r.body.items || []).length, 1, 'backoff: job past its backoff window IS listed again');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'backoff: claim past the backoff window returns 200');

  // Fail twice more: 2nd is non-terminal, 3rd is terminal (max_retries 3).
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/fail`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.body.job.status, 'scheduled', "fail: 2nd failure returns the job to 'scheduled'");
  eq(r.body.job.retry_count, 2, 'fail: 2nd failure sets retry_count 2');
  await store.update('agent_jobs', jobId, { updated_at: Date.now() - 121000 }, orgId);
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'fail: claim past the 2 min backoff returns 200');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/fail`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.body.job.status, 'failed', 'fail: 3rd failure is terminal -> failed');
  eq(r.body.job.retry_count, 3, 'fail: 3rd failure sets retry_count 3');
  assert(r.body.job.completed_at !== null && r.body.job.completed_at !== undefined, 'fail: terminal failure sets completed_at');
  // A terminal job is not claimable and not listed.
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 409, 'fail: claim of a terminal job returns 409');
  r = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken, headers: { 'x-agent-device': fingerprintHash } });
  eq((r.body.items || []).length, 0, 'fail: terminal job is NOT listed');
}

// ---------------------------------------------------------------------------
// 4. agentSubmitResults stores attempt_index = job.retry_count (D-EB-10 (a))
// ---------------------------------------------------------------------------
{
  // Fresh job: first attempt -> attempt_index 0.
  const freshId = await runJob();
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${freshId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'attempt: claim of a fresh job returns 200');
  r = await submitResult(freshId);
  eq(r.status, 201, 'attempt: result for a fresh job is accepted (201)');
  const freshRows = await store.list('monitoring_results', { organization_id: orgId, job_id: freshId });
  eq(freshRows.length, 1, 'attempt: exactly one result row for the fresh job');
  eq(freshRows[0]?.attempt_index, 0, 'attempt: first-attempt result stores attempt_index 0');

  // Retried job: fail once, claim past backoff, submit -> attempt_index 1.
  const retryId = await runJob();
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${retryId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'attempt: claim before the retry failure returns 200');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${retryId}/fail`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.body.job.retry_count, 1, 'attempt: failure sets retry_count 1');
  await store.update('agent_jobs', retryId, { updated_at: Date.now() - 31000 }, orgId);
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${retryId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'attempt: claim past the backoff returns 200');
  r = await submitResult(retryId, 55);
  eq(r.status, 201, 'attempt: result for the retried job is accepted (201)');
  const retryRows = await store.list('monitoring_results', { organization_id: orgId, job_id: retryId });
  eq(retryRows.length, 1, 'attempt: exactly one result row for the retried job');
  eq(retryRows[0]?.attempt_index, 1, 'attempt: first-retry result stores attempt_index 1');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`Failures: ${failures.join(', ')}`);
  process.exit(1);
}
