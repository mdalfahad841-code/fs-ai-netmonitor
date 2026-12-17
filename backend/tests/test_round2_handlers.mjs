#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 handler tests (Phase 5 engine build, 2026-12-09).
 * Isolated workspace only. $0 impact: no paid resource, no new account/token,
 * no production write, no deploy, no live external call. No D1 database.
 *
 * Covers the coordinator's handlers.mjs integration (Round 2):
 * - probeTarget / runCheck (cloud path) / quickRun https run the REAL
 *   probe (cloudProbe.mjs probeHttp / probeTcp) through the injected
 *   ctx.probeTransport { fetch, connect } — no live network in tests.
 *   Manual runs stay single-shot and unstored; measurement failures are
 *   200s with execution_state FAILED, never API errors.
 * - quickRun dns_lookup / reverse_dns still return the honest
 *   not-implemented result (no DoH client in this round); the allowlist
 *   422 is unchanged.
 * - agentSubmitResults: scope re-validation (403 out-of-scope),
 *   validateAgentResult (422 wrong method / credential key in value),
 *   SNMP payload + result validation (422), incident correlation via
 *   evaluateResult (2nd consecutive failure opens, 3rd updates, a
 *   passing result resolves; response carries incident.action).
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

// --- Fake probe transport (no live network anywhere in this file). --------
const fetchCalls = [];
const connectCalls = [];
const fakeFetch = async (url) => {
  fetchCalls.push(String(url));
  if (String(url).includes('/500')) return { status: 500, headers: { get: () => null } };
  return { status: 200, headers: { get: () => null } };
};
const fakeConnect = async (host, port) => {
  connectCalls.push([host, port]);
};
const failingConnect = async () => {
  const e = new Error('connect ECONNREFUSED 93.184.216.34:443');
  e.code = 'ECONNREFUSED';
  throw e;
};

function freshDeps(store) {
  return {
    store,
    rateLimiter: new InMemoryRateLimiter(),
    quotaConfig: defaultQuotaConfig(),
    encryptionKeyAvailable: false,
    allowedOrigins: [],
    probeTransport: { fetch: fakeFetch, connect: fakeConnect },
    resolve: async () => ['93.184.216.34'],
    s1Passed: true,
  };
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

// --- Setup: user + org + targets + checks + enrolled agent. ----------------
let r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email: 'h2@example.com', password: 'correct horse battery staple', display_name: 'Handler User 2' } });
eq(r.status, 201, 'setup: register returns 201');
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'h2@example.com', password: 'correct horse battery staple' } });
eq(r.status, 200, 'setup: login returns 200');
const token = r.body.token;
r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name: 'Org H2' } });
eq(r.status, 201, 'setup: create organization returns 201');
const orgId = r.body.organization.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Example', target_kind: 'website', address: 'https://example.com' } });
eq(r.status, 201, 'setup: create target returns 201');
const targetId = r.body.target.id;
await store.update('monitoring_targets', targetId, { scope_json: JSON.stringify({ scan_allowed: true, ownership_confirmed: true }) }, orgId);
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
eq(r.status, 201, 'setup: create local-agent icmp check returns 201');
const checkId = r.body.check.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Web RTT', check_type: 'https_rtt', probe_source: 'cloud_probe', target_id: targetId } });
eq(r.status, 201, 'setup: create cloud https_rtt check returns 201');
const cloudCheckId = r.body.check.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'SNMP', check_type: 'snmp_poll', probe_source: 'local_agent', target_id: targetId } });
eq(r.status, 201, 'setup: create local-agent snmp_poll check returns 201');
const snmpCheckId = r.body.check.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'LAN', check_type: 'lan_discovery', probe_source: 'local_agent', target_id: targetId } });
eq(r.status, 201, 'setup: create local-agent lan_discovery check returns 201');
const lanCheckId = r.body.check.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Incident Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
eq(r.status, 201, 'setup: create incident-isolation icmp check returns 201');
const incidentCheckId = r.body.check.id;
// Scope target: scope_json names a DIFFERENT address, so a result for
// this target's own address is out of scope (validateAgentScope).
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Scoped', target_kind: 'website', address: 'https://example.com', scope_json: { address: 'https://other.example' } } });
eq(r.status, 201, 'setup: create scoped target returns 201');
const scopedTargetId = r.body.target.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Scoped Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: scopedTargetId } });
eq(r.status, 201, 'setup: create scoped icmp check returns 201');
const scopedCheckId = r.body.check.id;
// Blocked target: loopback — probeTarget must 422 on SSRF, never fetch.
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Loopback', target_kind: 'website', address: 'http://127.0.0.1' } });
eq(r.status, 201, 'setup: create loopback target returns 201');
const loopbackTargetId = r.body.target.id;
// TCP target + check: tcp_connect is local_agent-only in the API matrix
// (CHECK_PROBE_SOURCES), so the cloud tcp check row is inserted
// directly — the same fixture pattern test_round2_probe.mjs uses for
// executeProbeJob. runCheck's tcp branch is parity with that path.
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'TCP Target', target_kind: 'service', address: 'example.com', port: 443 } });
eq(r.status, 201, 'setup: create tcp target (port 443) returns 201');
const tcpTargetId = r.body.target.id;
await store.insert('monitoring_checks', { id: 'chk_tcp_1', organization_id: orgId, project_id: null, target_id: tcpTargetId, name: 'TCP', check_type: 'tcp_connect', probe_source: 'cloud_probe', enabled: 1 });
await store.insert('monitoring_checks', { id: 'chk_tls_1', organization_id: orgId, project_id: null, target_id: targetId, name: 'TLS', check_type: 'tls_check', probe_source: 'cloud_probe', enabled: 1 });
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token, body: { name: 'Laptop', os: 'windows' } });
eq(r.status, 201, 'setup: create agent returns 201');
const agentId = r.body.agent.id;
const enrollmentToken = r.body.enrollment_token;
const deviceFingerprint = 'fp-round2-handler-1';
r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: deviceFingerprint, hostname: 'LAPTOP-2', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
eq(r.status, 201, 'setup: agent enroll returns 201');
const agentSecret = r.body.agent_secret;
const agentToken = r.body.session_token;
const fingerprintHash = await sha256Hex(deviceFingerprint);
// Second agent: sections 9-13 submit 8 results; the agent-results
// rate class allows 10/min/agent, so section 14's 3 SNMP submissions
// run as a second agent instead of tripping the cap (429).
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token, body: { name: 'Desktop', os: 'windows' } });
eq(r.status, 201, 'setup: create second agent returns 201');
const agentId2 = r.body.agent.id;
const enrollmentToken2 = r.body.enrollment_token;
r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken2, device_fingerprint: 'fp-round2-handler-2', hostname: 'DESKTOP-2', os: 'windows', agent_version: '0.1.0', agent_id: agentId2 } });
eq(r.status, 201, 'setup: second agent enroll returns 201');
const agentSecret2 = r.body.agent_secret;
const agentToken2 = r.body.session_token;
const fingerprintHash2 = await sha256Hex('fp-round2-handler-2');

async function insertJob(checkIdToRun, targetIdToUse, opts = {}) {
  // Direct job insert (bypasses the runCheck endpoint): the agent
  // sections submit many results, and the probe rate class allows
  // only 10/min per user — going through runCheck would 429 the
  // later sections. Claim flow itself is covered by the Round 1
  // suite; submission needs only a scheduled job row (agent match +
  // lease are what agentSubmitResults checks).
  jobSeq += 1;
  const id = `job_r2_${jobSeq}`;
  const jobType = opts.jobType || (checkIdToRun === snmpCheckId ? 'snmp_poll' : checkIdToRun === lanCheckId ? 'lan_discovery' : 'icmp_ping');
  await store.insert('agent_jobs', {
    id, organization_id: orgId, agent_id: null, check_id: checkIdToRun,
    target_id: targetIdToUse, job_type: jobType,
    payload_json: JSON.stringify(opts.payload || {}), status: 'scheduled', lease_expires_at: null,
    retry_count: 0, max_retries: 3, idempotency_key: `job_r2_${jobSeq}_key`,
    payload_hash: null, result_summary_json: null,
    created_at: Date.now(), updated_at: Date.now(), claimed_at: null, completed_at: null,
  });
  return id;
}
let jobSeq = 0;
async function submitResultBody(jobId, resultBody, asAgent = null) {
  // Round 1: only the claiming agent may submit — model the claim.
  await store.update('agent_jobs', jobId, { status: 'claimed', agent_id: asAgent ? agentId2 : agentId, lease_expires_at: Date.now() + 60000, claimed_at: Date.now(), updated_at: Date.now() }, orgId);
  const secret = asAgent ? agentSecret2 : agentSecret;
  const tok = asAgent ? agentToken2 : agentToken;
  const fp = asAgent ? fingerprintHash2 : fingerprintHash;
  const secretHash = await sha256Hex(secret);
  const sig = await signResult(secret, resultBody);
  return call(deps, 'POST', '/api/v1/agents/results', { agentToken: tok, headers: { 'x-agent-device': fp, 'x-result-signature': sig }, body: { job_id: jobId, result: resultBody } });
}
function icmpSuccess(latencyMs = 42) {
  // Go-agent value shape (agentTools.mjs SUCCESS_FIELDS['icmp_ping']);
  // 4 samples -> confidence 'medium' (deriveConfidence).
  return {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'medium', sample_count: 4, success_count: 4, latency_ms: latencyMs,
    value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47] },
  };
}
function icmpFailed() {
  // Mirrors the test_round2_agent.mjs FAILED fixture (confidence 'none').
  return {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'FAILED',
    confidence: 'none', sample_count: 1, success_count: 0, latency_ms: 120,
    error_code: 'ICMP_ALL_LOST', error_message: 'no reply',
    value: { target: 'https://example.com' },
  };
}
function snmpSuccess(overrides = {}) {
  return {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'snmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'low', sample_count: 1, success_count: 1, latency_ms: 12,
    value: {
      target: '192.168.1.5', port: 161,
      results: [{ oid: '1.3.6.1.2.1.1.3.0', value: 123456, type: 'timeticks' }],
      snmp_version: 'v2c (read-only GET)',
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. probeTarget runs the REAL probe through the injected fetch
// ---------------------------------------------------------------------------
{
  const before = fetchCalls.length;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets/${targetId}/probe`, { token, body: {} });
  eq(r.status, 200, 'probeTarget: real probe returns 200');
  eq(r.body.result?.method, 'https', 'probeTarget: result method is https (real probeHttp)');
  eq(r.body.result?.execution_state, 'SUCCESS', 'probeTarget: 200 from fake fetch is SUCCESS');
  eq(r.body.result?.value?.status, 200, 'probeTarget: value carries the measured status 200');
  assert(typeof r.body.result?.latency_ms === 'number', 'probeTarget: latency_ms is a measured number');
  eq(fetchCalls.length, before + 1, 'probeTarget: exactly one fetch call was made');
  assert(String(fetchCalls[fetchCalls.length - 1]).startsWith('https://example.com'), 'probeTarget: fetch went to the target URL');
  eq(await store.count('monitoring_results', { organization_id: orgId }), 0, 'probeTarget: single-shot probe stores NO result row');
}

// ---------------------------------------------------------------------------
// 2. probeTarget: HTTP 500 is a measured FAILED result, not an API error
// ---------------------------------------------------------------------------
{
  await store.insert('monitoring_targets', { id: 'tgt_500', organization_id: orgId, name: 'FiveHundred', target_kind: 'website', address: 'https://example.com/500' });
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets/tgt_500/probe`, { token, body: {} });
  eq(r.status, 200, 'probeTarget 500: still 200 (measurement failure is not an API error)');
  eq(r.body.result?.execution_state, 'FAILED', 'probeTarget 500: execution_state FAILED');
  eq(r.body.result?.error_info?.code, 'HTTP_500', 'probeTarget 500: error_info.code HTTP_500');
  eq(r.body.result?.value?.status, 500, 'probeTarget 500: value carries the measured status 500');
}

// ---------------------------------------------------------------------------
// 3. probeTarget: SSRF-blocked target is 422 and is never fetched
// ---------------------------------------------------------------------------
{
  const before = fetchCalls.length;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets/${loopbackTargetId}/probe`, { token, body: {} });
  eq(r.status, 422, 'probeTarget blocked: loopback target returns 422');
  eq(fetchCalls.length, before, 'probeTarget blocked: no fetch call was made for the blocked target');
}

// ---------------------------------------------------------------------------
// 4. runCheck (cloud path): real https probe, single-shot, unstored
// ---------------------------------------------------------------------------
{
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${cloudCheckId}/run`, { token, body: {} });
  eq(r.status, 200, 'runCheck cloud: real probe returns 200');
  eq(r.body.result?.method, 'https', 'runCheck cloud: result method is https');
  eq(r.body.result?.execution_state, 'SUCCESS', 'runCheck cloud: execution_state SUCCESS');
  eq(r.body.result?.check_id, cloudCheckId, 'runCheck cloud: result names the check');
  eq(await store.count('monitoring_results', { organization_id: orgId }), 0, 'runCheck cloud: manual run stores NO result row');
  eq(await store.count('agent_jobs', { organization_id: orgId }), 0, 'runCheck cloud: manual run creates NO job row');
}

// ---------------------------------------------------------------------------
// 5. runCheck (cloud path): tcp_connect via the injected connect
// ---------------------------------------------------------------------------
{
  const before = connectCalls.length;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/chk_tcp_1/run`, { token, body: {} });
  eq(r.status, 200, 'runCheck tcp: real probe returns 200');
  eq(r.body.result?.method, 'tcp_connect', 'runCheck tcp: result method is tcp_connect');
  eq(r.body.result?.execution_state, 'SUCCESS', 'runCheck tcp: connect success is SUCCESS');
  eq(r.body.result?.value?.connected, true, 'runCheck tcp: value.connected is true');
  eq(connectCalls.length, before + 1, 'runCheck tcp: exactly one connect call was made');
  eq(connectCalls[connectCalls.length - 1][0], 'example.com', 'runCheck tcp: connect went to the target host');
  eq(connectCalls[connectCalls.length - 1][1], 443, 'runCheck tcp: connect went to the target port 443');
}

// ---------------------------------------------------------------------------
// 6. runCheck (cloud path): refused connect is a measured FAILED 200
// ---------------------------------------------------------------------------
{
  deps.probeTransport = { fetch: fakeFetch, connect: failingConnect };
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/chk_tcp_1/run`, { token, body: {} });
  eq(r.status, 200, 'runCheck tcp refused: still 200 (measurement failure is not an API error)');
  eq(r.body.result?.execution_state, 'FAILED', 'runCheck tcp refused: execution_state FAILED');
  eq(r.body.result?.error_info?.code, 'ECONNREFUSED', 'runCheck tcp refused: error_info.code ECONNREFUSED');
  eq(r.body.result?.value?.connected, false, 'runCheck tcp refused: value.connected is false');
  deps.probeTransport = { fetch: fakeFetch, connect: fakeConnect };
}

// ---------------------------------------------------------------------------
// 7. runCheck (cloud path): unsupported check type is 422
// ---------------------------------------------------------------------------
{
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/chk_tls_1/run`, { token, body: {} });
  eq(r.status, 422, 'runCheck cloud: unsupported check type returns 422');
  assert(String(r.body.error?.message || '').includes('tls_check'), 'runCheck cloud: 422 names the unsupported check type');
}

// ---------------------------------------------------------------------------
// 8. quickRun: https is real; dns_lookup stays honestly unimplemented
// ---------------------------------------------------------------------------
{
  r = await call(deps, 'POST', '/api/v1/measurements/quick-run', { body: { check_type: 'https_rtt', target: 'example.com' } });
  eq(r.status, 200, 'quickRun https: real probe returns 200');
  eq(r.body.result?.execution_state, 'SUCCESS', 'quickRun https: execution_state SUCCESS');
  eq(r.body.result?.method, 'https', 'quickRun https: result method is https');
  eq(r.body.stored, false, 'quickRun https: result is NOT stored');
  eq(await store.count('monitoring_results', { organization_id: orgId }), 0, 'quickRun https: no result row stored');
  r = await call(deps, 'POST', '/api/v1/measurements/quick-run', { body: { check_type: 'dns_lookup', target: 'example.com' } });
  eq(r.status, 200, 'quickRun dns: stub path still returns 200');
  eq(r.body.result?.execution_state, 'NOT_SUPPORTED', 'quickRun dns: no DoH client — honest NOT_SUPPORTED, never a fake measurement');
  eq(r.body.stored, false, 'quickRun dns: result is NOT stored');
  r = await call(deps, 'POST', '/api/v1/measurements/quick-run', { body: { check_type: 'port_scan', target: 'example.com' } });
  eq(r.status, 422, 'quickRun allowlist: port_scan still returns 422');
}

// ---------------------------------------------------------------------------
// 9. agentSubmitResults: happy path stores + incident.action 'none'
// ---------------------------------------------------------------------------
{
  const jobId = await insertJob(checkId, targetId);
  r = await submitResultBody(jobId, icmpSuccess());
  eq(r.status, 201, 'submit happy: valid icmp result is accepted (201)');
  eq(r.body.incident?.action, 'none', 'submit happy: passing result correlates to incident action none');
  // Round 2 audit F-1: the agent lifecycle cost is charged in code.
  eq(r.body.writeAccounting?.writeUnits, 20, 'submit happy: writeAccounting charges the agent lifecycle cost 20 (file 08 §(h))');
  eq(r.body.writeAccounting?.steadyStateWriteUnits, 21, 'submit happy: writeAccounting records steady-state 21');
  eq(r.body.writeAccounting?.resultInsertWriteUnits, 7, 'submit happy: writeAccounting result component is 7');
  eq(r.body.writeAccounting?.jobInsertWriteUnits, 6, 'submit happy: writeAccounting job INSERT component is 6');
  eq(r.body.writeAccounting?.claimUpdateWriteUnits, 4, 'submit happy: writeAccounting claim UPDATE component is 4');
  eq(r.body.writeAccounting?.completionUpdateWriteUnits, 3, 'submit happy: writeAccounting completion UPDATE component is 3');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: jobId })).length, 1, 'submit happy: exactly one result row stored');
}

// ---------------------------------------------------------------------------
// 10. agentSubmitResults: wrong method is 422, NOT stored
// ---------------------------------------------------------------------------
{
  const jobId = await insertJob(checkId, targetId);
  r = await submitResultBody(jobId, { ...icmpSuccess(), method: 'https' });
  eq(r.status, 422, 'submit method: https method for an icmp_ping job returns 422');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: jobId })).length, 0, 'submit method: rejected result is NOT stored');
}

// ---------------------------------------------------------------------------
// 11. agentSubmitResults: credential key in value is 422, NOT stored
// ---------------------------------------------------------------------------
{
  const jobId = await insertJob(checkId, targetId);
  r = await submitResultBody(jobId, { ...icmpSuccess(), value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47], api_key: 'secret' } });
  eq(r.status, 422, 'submit credential: api_key in value returns 422');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: jobId })).length, 0, 'submit credential: rejected result is NOT stored');
}

// ---------------------------------------------------------------------------
// 12. agentSubmitResults: out-of-scope target is 403, NOT stored
// ---------------------------------------------------------------------------
{
  const jobId = await insertJob(scopedCheckId, scopedTargetId);
  r = await submitResultBody(jobId, icmpSuccess());
  eq(r.status, 403, 'submit scope: result for a target outside its scope_json returns 403');
  assert(String(r.body.error?.message || '').includes('scope'), 'submit scope: 403 names the scope');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: jobId })).length, 0, 'submit scope: rejected result is NOT stored');
}

// ---------------------------------------------------------------------------
// 13. agentSubmitResults: incident correlation (open -> update -> resolve)
// ---------------------------------------------------------------------------
{
  const job1 = await insertJob(incidentCheckId, targetId);
  r = await submitResultBody(job1, icmpFailed());
  eq(r.status, 201, 'incident: 1st failure is accepted (201)');
  eq(r.body.incident?.action, 'none', 'incident: 1st consecutive failure opens nothing');
  eq(r.body.incident?.consecutive_failures, 1, 'incident: 1st failure reports 1 consecutive failure');
  const job2 = await insertJob(incidentCheckId, targetId);
  r = await submitResultBody(job2, icmpFailed());
  eq(r.status, 201, 'incident: 2nd failure is accepted (201)');
  eq(r.body.incident?.action, 'incident-opened', 'incident: 2nd consecutive failure opens the incident');
  assert(r.body.incident?.incident_id, 'incident: opened incident has an id');
  assert(r.body.incident?.alert_id, 'incident: opened incident has a firing alert id');
  const openIncidents = await store.list('incidents', { organization_id: orgId, check_id: incidentCheckId, status: 'open' });
  eq(openIncidents.length, 1, 'incident: exactly ONE open incident exists after the 2nd failure');
  const firingAlerts = await store.list('alerts', { organization_id: orgId, check_id: incidentCheckId, status: 'firing' });
  eq(firingAlerts.length, 1, 'incident: exactly ONE firing alert exists after the 2nd failure');
  const job3 = await insertJob(incidentCheckId, targetId);
  r = await submitResultBody(job3, icmpFailed());
  eq(r.body.incident?.action, 'incident-updated', 'incident: 3rd failure updates the same incident (dedup)');
  eq((await store.list('incidents', { organization_id: orgId, check_id: incidentCheckId, status: 'open' })).length, 1, 'incident: still exactly ONE open incident after the 3rd failure');
  const job4 = await insertJob(incidentCheckId, targetId);
  r = await submitResultBody(job4, icmpSuccess());
  eq(r.status, 201, 'incident: passing result is accepted (201)');
  eq(r.body.incident?.action, 'none', 'incident: first passing result does not yet resolve (2-success recovery)');
  const job5 = await insertJob(incidentCheckId, targetId);
  r = await submitResultBody(job5, icmpSuccess());
  eq(r.body.incident?.action, 'resolved', 'incident: second passing result resolves the incident');
  eq((await store.list('incidents', { organization_id: orgId, check_id: incidentCheckId, status: 'open' })).length, 0, 'incident: no open incident remains after recovery');
  eq((await store.list('alerts', { organization_id: orgId, check_id: incidentCheckId, status: 'firing' })).length, 0, 'incident: no firing alert remains after recovery');
}

// ---------------------------------------------------------------------------
// 14. agentSubmitResults: SNMP validation (payload, schema, happy path)
// ---------------------------------------------------------------------------
{
  // Credential key at the payload top level: validateAgentResult does
  // not scan top-level keys, so this isolates validateSnmpPayload.
  const job1 = await insertJob(snmpCheckId, targetId);
  r = await submitResultBody(job1, snmpSuccess({ community_string: 'public' }), 'agent2');
  eq(r.status, 422, 'submit snmp payload: top-level credential key returns 422');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: job1 })).length, 0, 'submit snmp payload: rejected result is NOT stored');
  // OID outside the allowlist: passes the generic agent check, fails
  // validateSnmpResult — isolates the SNMP schema check.
  const job2 = await insertJob(snmpCheckId, targetId);
  r = await submitResultBody(job2, snmpSuccess({ value: { target: '192.168.1.5', port: 161, results: [{ oid: '1.3.6.1.4.1.99999.1', value: 1, type: 'integer' }], snmp_version: 'v2c (read-only GET)' } }), 'agent2');
  eq(r.status, 422, 'submit snmp schema: OID outside the allowlist returns 422');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: job2 })).length, 0, 'submit snmp schema: rejected result is NOT stored');
  // Valid SNMP result is accepted.
  const job3 = await insertJob(snmpCheckId, targetId);
  r = await submitResultBody(job3, snmpSuccess(), 'agent2');
  eq(r.status, 201, 'submit snmp happy: valid snmp_poll result is accepted (201)');
  eq(r.body.incident?.action, 'none', 'submit snmp happy: passing result correlates to incident action none');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: job3 })).length, 1, 'submit snmp happy: exactly one result row stored');
}

// ---------------------------------------------------------------------------
// 15. Audit-guard regressions (Round 2 audit F-5 follow-up): validator /
// scope text must never 500 through the audit row. assertNoSecretsInDetails
// (audit.mjs) matches /password|secret|token|auth|community|credential|
// api_key|private/i — so a truth error embedding a crafted value
// ('password') and a scope reason containing 'authorized' both threw
// before the redaction fix. Both must return their proper status now.
// ---------------------------------------------------------------------------
{
  deps.rateLimiter.reset(); // isolate from the 10/min results cap
  // Truth violation whose error embeds the submitted value 'password'.
  const job1 = await insertJob(checkId, targetId);
  r = await submitResultBody(job1, { ...icmpSuccess(), method: 'password' });
  eq(r.status, 422, 'audit-guard truth: method=password truth violation returns 422, not 500');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: job1 })).length, 0, 'audit-guard truth: rejected result is NOT stored');
  // lan_discovery on a public subnet with no scope on record: the scope
  // reason is '... outside authorized scopes ...' — contains 'authorized'.
  const job2 = await insertJob(lanCheckId, targetId, { jobType: 'lan_discovery', payload: { subnet: '8.8.8.0/24' } });
  r = await submitResultBody(job2, icmpSuccess());
  eq(r.status, 403, 'audit-guard scope: out-of-scope lan_discovery returns 403, not 500');
  assert(String(r.body.error?.message || '').includes('authorized scopes'), 'audit-guard scope: 403 carries the scope reason in the response');
  eq((await store.list('monitoring_results', { organization_id: orgId, job_id: job2 })).length, 0, 'audit-guard scope: rejected result is NOT stored');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`Failures: ${failures.join(', ')}`);
  process.exit(1);
}
