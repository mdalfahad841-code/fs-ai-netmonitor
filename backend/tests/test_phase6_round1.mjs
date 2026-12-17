#!/usr/bin/env node
/**
 * FS AI NetMonitor — Phase 6 Round 1 tests (2026-12-11).
 * Security hardening + alert engine + in-app + H-03 + O-3 + scopes.
 * Local harness only: MemoryStore + fake transports/resolvers.
 * $0, 0 D1 writes, 0 Worker invocations, 0 Neurons, no live calls.
 */
import { readFileSync } from 'node:fs';
import { MemoryStore } from './memoryStore.mjs';
import { dispatch, ROUTES, ROUTE_COUNT } from '../src/router.mjs';
import { InMemoryRateLimiter, rateLimitCheck } from '../src/ratelimit.mjs';
import { validateTargetAddress, cloudTcpPortDecision, checkDnsRebinding, GENERIC_SSRF_REASON } from '../src/ssrf.mjs';
import { probeHttp, probeTcp } from '../src/cloudProbe.mjs';
import { SSRF_LIMITS, ALERT_POLICY } from '../src/constants.mjs';
import { evaluateResult, evaluateAgentLiveness, evaluateSecurityFinding } from '../src/alertEngine.mjs';
import { h03Decision, h03AdmissionForChecks, cadenceOverflowTable, derivePerUserPolicy, intervalBudgetCheck } from '../src/quota.mjs';
import { D1Store, insertSql } from '../src/d1Store.mjs';
import { FK_RULES, FK_TALLY } from '../src/fkRules.mjs';
import { hashPassword, verifyPassword, generateRecoveryCodes, issueResetToken, consumeResetToken, sha256Hex } from '../src/auth.mjs';
import { signResult } from '../src/agentAuth.mjs';
import { runDispatcherTick } from '../src/scheduler.mjs';
import { validateAgentScope } from '../src/agentTools.mjs';

let passed = 0;
let failed = 0;
const failures = [];
function assert(condition, label, extra = '') {
  if (condition) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; failures.push(label); console.log(`FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, label) { assert(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const PUBLIC = ['93.184.216.34'];
const resolvePublic = async () => PUBLIC;

// ---------------------------------------------------------------------------
// 1. SSRF numbers + T-SSRF-16/17/18
// ---------------------------------------------------------------------------
{
  eq(SSRF_LIMITS.HTTP_TOTAL_TIMEOUT_MS, 10000, 'SSRF: HTTP total timeout recorded 10s');
  eq(SSRF_LIMITS.TCP_TIMEOUT_MS, 5000, 'SSRF: TCP timeout recorded 5s');
  eq(SSRF_LIMITS.MAX_REDIRECTS, 5, 'SSRF: redirect limit recorded 5');
  eq(SSRF_LIMITS.RESPONSE_BODY_CAP_BYTES, 65536, 'SSRF: body cap recorded 64KiB');
  eq(ALERT_POLICY.DEFAULT_COOLDOWN_SECONDS, 900, 'alerts: default cooldown 15 min (D-P6-15)');
  // T-SSRF-16 disallowed ports, incl. 465/587 DISABLED (D-P6-14 (vi))
  for (const port of [22, 25, 3306, 5432, 465, 587, 6379]) {
    const d = cloudTcpPortDecision(port, { s1Passed: true });
    assert(!d.allowed && d.reason === GENERIC_SSRF_REASON && d.detailReason.includes(String(port)), `T-SSRF-16: cloud port ${port} blocked, generic outside/detail inside`);
  }
  assert(cloudTcpPortDecision(465, { s1Passed: true }).detailReason.includes('DISABLED'), 'T-SSRF-16: 465 stays DISABLED');
  assert(cloudTcpPortDecision(587, { s1Passed: true }).detailReason.includes('DISABLED'), 'T-SSRF-16: 587 stays DISABLED');
  assert(!cloudTcpPortDecision(443, { s1Passed: false }).allowed, 'T-SSRF-16: allowlisted port still gated until S-1 opens');
  assert(cloudTcpPortDecision(443, { s1Passed: true }).allowed, 'T-SSRF-16: 443 allowed when S-1 gate open');
  const badHttpPort = await validateTargetAddress({ address: 'https://example.com:6379/', resolve: resolvePublic });
  assert(!badHttpPort.ok && badHttpPort.reason === GENERIC_SSRF_REASON, 'T-SSRF-16: HTTP(S) non-allowlist port blocked generically');

  // T-SSRF-17 oversized response truncated/discarded, body never returned
  const bigBody = 'x'.repeat(200000);
  const fetchBig = async () => new Response(bigBody, { status: 200, headers: { 'content-length': String(bigBody.length) } });
  const big = await probeHttp({ url: 'https://example.com/', fetchImpl: fetchBig, resolve: resolvePublic });
  eq(big.value.response_truncated, true, 'T-SSRF-17: oversized declared body truncated');
  assert(!JSON.stringify(big.value).includes('xxxx'), 'T-SSRF-17: body bytes never stored/returned');
  const fetchStream = async () => new Response(bigBody, { status: 200 });
  const streamed = await probeHttp({ url: 'https://example.com/', fetchImpl: fetchStream, resolve: resolvePublic });
  eq(streamed.value.response_truncated, true, 'T-SSRF-17: streamed oversized body truncated at cap');
  assert(streamed.value.response_bytes_read <= SSRF_LIMITS.RESPONSE_BODY_CAP_BYTES + 1, 'T-SSRF-17: bytes read bounded by cap+1');

  // T-SSRF-18 slow response: total timeout, no partial status/body
  const fetchSlow = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const slow = await probeHttp({ url: 'https://example.com/', fetchImpl: fetchSlow, resolve: resolvePublic, timeoutMs: 60 });
  eq(slow.execution_state, 'TIMEOUT', 'T-SSRF-18: slow response times out on total deadline');
  assert(slow.value.status === null, 'T-SSRF-18: no partial status on timeout');

  // DNS finalisation (P5-T10)
  assert(!(await validateTargetAddress({ address: 'https://example.com/', resolve: null })).ok, 'SSRF: hostname without resolver fails closed');
  assert(!(await validateTargetAddress({ address: 'https://example.com/', resolve: async () => ['93.184.216.34', '10.0.0.5'] })).ok, 'SSRF: mixed public/private DNS rejected whole');
  assert(!(await validateTargetAddress({ address: 'https://example.com/', resolve: async () => [] })).ok, 'SSRF: empty DNS answer blocked');
  assert(!checkDnsRebinding(PUBLIC, ['8.8.8.8']).ok, 'SSRF: rebinding set change detected');
  assert(checkDnsRebinding(PUBLIC, PUBLIC).ok, 'SSRF: identical resolution passes rebinding check');
  for (const addr of ['http://2130706433/', 'http://017700000001/', 'http://0x7f000001/', 'http://127.1/', 'http://[::ffff:127.0.0.1]/', 'https://user:pass@example.com/', 'http://localhost./', 'http://metadata.google.internal/', 'http://169.254.169.254/latest/meta-data/']) {
    const r = await validateTargetAddress({ address: addr, resolve: resolvePublic });
    assert(!r.ok && r.reason === GENERIC_SSRF_REASON, `SSRF: ${addr} blocked generically`);
  }
  // Redirect chain beyond limit + redirect to private
  let hops = 0;
  const fetchRedirect = async () => { hops += 1; return new Response(null, { status: 302, headers: { location: `https://example.com/h${hops}` } }); };
  const chain = await probeHttp({ url: 'https://example.com/', fetchImpl: fetchRedirect, resolve: resolvePublic });
  assert(chain.execution_state !== 'SUCCESS' && chain.error_code === 'TOO_MANY_REDIRECTS', 'SSRF: redirect chain beyond 5 hops stopped');
  const fetchToPrivate = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
  const toPrivate = await probeHttp({ url: 'https://example.com/', fetchImpl: fetchToPrivate, resolve: resolvePublic });
  eq(toPrivate.execution_state, 'BLOCKED', 'SSRF: redirect to private address blocked');
  const tcpPrivate = await probeTcp({ host: '127.0.0.1', port: 443, connect: async () => true });
  eq(tcpPrivate.execution_state, 'BLOCKED', 'SSRF: TCP private literal blocked even on direct seam');
}

// ---------------------------------------------------------------------------
// 2. Rate limits per API group + strict/agent classes, fail closed
// ---------------------------------------------------------------------------
{
  const limiter = new InMemoryRateLimiter();
  const identity = { userId: 'u1', agentId: 'a1', ip: '203.0.113.9', orgId: 'org1' };
  assert(!rateLimitCheck(limiter, 'no-such-class', identity, {}).allowed, 'rate: unknown class fails closed');
  assert(!rateLimitCheck(limiter, 'standard', identity, { group: 'no-such-group' }).allowed, 'rate: unknown group fails closed');
  let last;
  for (let i = 0; i < 31; i++) last = rateLimitCheck(limiter, 'strict', identity, { path: '/api/v1/auth/logout', group: 'auth' });
  assert(!last.allowed, 'rate: auth group bucket 30/min/IP enforced');
  const limiter2 = new InMemoryRateLimiter();
  for (let i = 0; i < 10; i++) last = rateLimitCheck(limiter2, 'agent-enroll', identity, { group: 'agents-protocol' });
  assert(last.allowed, 'rate: enroll 10th within hour allowed');
  assert(!rateLimitCheck(limiter2, 'agent-enroll', identity, { group: 'agents-protocol' }).allowed, 'rate: enroll 11th/hour/IP blocked');
  const limiter3 = new InMemoryRateLimiter();
  for (let i = 0; i < 30; i++) last = rateLimitCheck(limiter3, 'agent-claim', identity, { group: 'agents-protocol' });
  assert(last.allowed && !rateLimitCheck(limiter3, 'agent-claim', identity, { group: 'agents-protocol' }).allowed, 'rate: claim cap 30/min/agent enforced');
  const limiter4 = new InMemoryRateLimiter();
  for (let i = 0; i < 5; i++) last = rateLimitCheck(limiter4, 'strict', identity, { path: '/api/v1/organizations/x/transfer-ownership', group: 'organizations' });
  assert(last.allowed && !rateLimitCheck(limiter4, 'strict', identity, { path: '/api/v1/organizations/x/transfer-ownership', group: 'organizations' }).allowed, 'rate: destructive strict cap 5/hour/user enforced');
  assert(ROUTES.every((r) => r.group), 'rate: every route has an API group');
  eq(ROUTE_COUNT, 99, 'routes: 99 after Round 3 AI additions (94 after Round 2)');
}

// ---------------------------------------------------------------------------
// Dispatch helpers
// ---------------------------------------------------------------------------
function freshDeps(store) {
  return { store, rateLimiter: new InMemoryRateLimiter(), allowedOrigins: [], resolve: resolvePublic, s1Passed: true };
}
async function call(deps, method, pathname, { token = null, agentToken = null, body = null, headers = {} } = {}) {
  const h = { 'x-requested-with': 'FS-AI-NetMonitor', ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (agentToken) h.authorization = `Bearer ${agentToken}`;
  return dispatch(deps, { method, pathname, query: {}, headers: h, body, ip: '203.0.113.10' });
}
async function setupUser(deps, email) {
  let r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email, password: 'correct horse battery', display_name: 'Round1 User' } });
  const recoveryCodes = r.body.recovery_codes;
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email, password: 'correct horse battery' } });
  const token = r.body.token;
  r = await call(deps, 'POST', '/api/v1/organizations', { token, body: { name: 'Org Round1' } });
  return { token, orgId: r.body.organization.id, recoveryCodes };
}

// ---------------------------------------------------------------------------
// 3. Checklist: validation / mass assignment / role escalation / prefs
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'r1@example.com');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'T', target_kind: 'website', address: 'https://example.com', status: 'up', created_by_user_id: 'usr_evil' } });
  eq(r.status, 400, 'validation: mass-assignment fields rejected on target create');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'T', target_kind: 'website', address: 'https://example.com', scope_json: { scan_allowed: true } } });
  eq(r.status, 400, 'validation: scan_allowed without ownership_confirmed rejected');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: ['not', 'an', 'object'] });
  eq(r.status, 422, 'validation: non-object JSON body rejected');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/members`, { token, body: { user_id: 'usr_x', role: 'owner' } });
  eq(r.status, 400, 'validation: add-member cannot create owner');
  r = await call(deps, 'PUT', '/api/v1/users/me/preferences', { token, body: { pref_key: 'evil_key', pref_value: 1 } });
  eq(r.status, 400, 'validation: preference key allowlist enforced');
  r = await call(deps, 'PUT', '/api/v1/users/me/preferences', { token, body: { pref_key: 'theme', pref_value: 'dark', organization_id: 'org_someone_else' } });
  eq(r.status, 404, 'validation: org-scoped preference requires membership');
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}`, { token, body: { name: 42, plan: 'paid' } });
  eq(r.status, 400, 'validation: org patch type + unknown field rejected');
}

// ---------------------------------------------------------------------------
// 4. Checklist: password hashing, generic login, recovery, reset token
// ---------------------------------------------------------------------------
{
  const hash = await hashPassword('correct horse battery');
  assert(hash.startsWith('pbkdf2-sha256$10000$'), 'hashing: PBKDF2-SHA256 10,000 iterations (G-S4-08 (a))');
  assert(await verifyPassword('correct horse battery', hash), 'hashing: correct password verifies');
  assert(!(await verifyPassword('wrong password', hash)), 'hashing: wrong password rejected');
  assert(!(await verifyPassword('x', 'garbage')), 'hashing: malformed stored hash fails closed, no throw');
  assert(!(await verifyPassword('x', 'pbkdf2-sha256$999999999$AAAA$AAAA')), 'hashing: hostile iteration count bounded');
  const codes = generateRecoveryCodes(10);
  assert(codes.every((c) => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(c)), 'recovery: codes well-formed (crypto random)');

  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { recoveryCodes } = await setupUser(deps, 'login@example.com');
  const unknown = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'nobody@example.com', password: 'whatever12345' } });
  const wrong = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'login@example.com', password: 'wrong password' } });
  eq(unknown.status, 401, 'generic login: unknown email 401');
  eq(wrong.status, 401, 'generic login: wrong password 401');
  eq(unknown.body.error.message, wrong.body.error.message, 'generic login: identical message (no existence oracle)');
  let r = await call(deps, 'POST', '/api/v1/auth/recovery-reset', { body: { email: 'login@example.com', recovery_code: 'AAAA-AAAA', new_password: 'new password 123' } });
  eq(r.status, 401, 'recovery: wrong code generic failure');
  r = await call(deps, 'POST', '/api/v1/auth/recovery-reset', { body: { email: 'login@example.com', recovery_code: recoveryCodes[0], new_password: 'new password 123' } });
  eq(r.status, 200, 'recovery: valid code resets password');
  r = await call(deps, 'POST', '/api/v1/auth/recovery-reset', { body: { email: 'login@example.com', recovery_code: recoveryCodes[0], new_password: 'another password' } });
  eq(r.status, 401, 'recovery: code is single-use');
  r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'login@example.com', password: 'new password 123' } });
  eq(r.status, 200, 'recovery: new password logs in');

  const user = await store.getUserByEmail('login@example.com');
  const issued = await issueResetToken(store, user.id);
  const stored = await store.get('users', user.id);
  assert(stored.reset_token_hash && stored.reset_token_hash !== issued.token, 'reset token: only hash stored on users row (no 19th table)');
  assert(await consumeResetToken(store, stored, issued.token), 'reset token: valid token consumes');
  const after = await store.get('users', user.id);
  assert(!(await consumeResetToken(store, after, issued.token)), 'reset token: single-use');
}

// ---------------------------------------------------------------------------
// 5. Checklist: SQL injection — identifier allowlist, bound values
// ---------------------------------------------------------------------------
{
  let threw = false;
  try { insertSql('users; DROP TABLE users', { id: 'x' }); } catch { threw = true; }
  assert(threw, 'SQL: malicious table identifier rejected');
  threw = false;
  try { insertSql('users', { id: 'x', 'email) VALUES (1); --': 'y' }); } catch { threw = true; }
  assert(threw, 'SQL: malicious column identifier rejected');
  const { sql, params: values } = insertSql('users', { id: 'usr_1', email: "a@b.c'; DROP TABLE users; --" });
  assert(sql.includes('?') && !sql.includes('DROP'), 'SQL: values bound with placeholders, never interpolated');
  eq(values[1], "a@b.c'; DROP TABLE users; --", 'SQL: hostile value carried as bound parameter only');
  const fakeDb = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) }) }) };
  const d1 = new D1Store(fakeDb);
  threw = false;
  try { await d1.list('users', { 'id OR 1=1': 'x' }); } catch { threw = true; }
  assert(threw, 'SQL: malicious filter column rejected');
  threw = false;
  try { await d1.update('users', 'usr_1', { 'status = 1; --': 'x' }); } catch { threw = true; }
  assert(threw, 'SQL: malicious patch column rejected');
}

// ---------------------------------------------------------------------------
// 6. Agent scopes, ownership, session/rotate (O-3), mandatory HMAC/device
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'agent@example.com');
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token, body: { name: 'Laptop', authorized_scopes: ['192.168.1.0/24'] } });
  eq(r.status, 400, 'scopes: setting scopes without ownership confirmation rejected');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token, body: { name: 'Laptop', os: 'windows', authorized_scopes: ['10.0.0.0/8'], ownership_confirmed: true } });
  eq(r.status, 201, 'scopes: agent created with stored scopes');
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  eq(JSON.stringify(r.body.agent.authorized_scopes_json), JSON.stringify(['10.0.0.0/8']), 'scopes: stored scopes returned');
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/agents/${agentId}/scopes`, { token, body: { authorized_scopes: ['0.0.0.0/0'], ownership_confirmed: true } });
  eq(r.status, 400, 'scopes: whole-internet scope rejected');
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/agents/${agentId}/scopes`, { token, body: { authorized_scopes: ['not-a-cidr'], ownership_confirmed: true } });
  eq(r.status, 400, 'scopes: malformed CIDR rejected');

  const fingerprint = 'fp-round1-device';
  r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: fingerprint, hostname: 'LAPTOP', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
  eq(r.status, 201, 'agent: enrollment succeeds for pending org agent');
  const agentSecret = r.body.agent_secret;
  let agentToken = r.body.session_token;
  const fingerprintHash = await sha256Hex(fingerprint);

  // Session exchange + rotation overlap (O-3)
  r = await call(deps, 'POST', '/api/v1/agents/session', { body: { agent_secret: agentSecret, device_fingerprint: 'wrong-device' } });
  eq(r.status, 403, 'O-3: session exchange fingerprint mismatch 403');
  r = await call(deps, 'POST', '/api/v1/agents/session', { body: { agent_secret: agentSecret, device_fingerprint: fingerprint } });
  eq(r.status, 200, 'O-3: session exchange succeeds');
  agentToken = r.body.session_token;
  r = await call(deps, 'POST', '/api/v1/agents/rotate', { body: { agent_secret: agentSecret, device_fingerprint: fingerprint } });
  eq(r.status, 200, 'O-3: credential rotation succeeds');
  const newSecret = r.body.agent_secret;
  r = await call(deps, 'POST', '/api/v1/agents/session', { body: { agent_secret: agentSecret, device_fingerprint: fingerprint } });
  eq(r.status, 200, 'O-3: old credential works inside 5-min overlap');
  const oldHash = await sha256Hex(agentSecret);
  store.credentials.get(oldHash).overlap_until_ms = Date.now() - 1;
  r = await call(deps, 'POST', '/api/v1/agents/session', { body: { agent_secret: agentSecret, device_fingerprint: fingerprint } });
  eq(r.status, 401, 'O-3: old credential rejected after overlap');
  r = await call(deps, 'POST', '/api/v1/agents/session', { body: { agent_secret: newSecret, device_fingerprint: fingerprint } });
  eq(r.status, 200, 'O-3: new credential works');
  agentToken = r.body.session_token;

  // Device binding mandatory
  r = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken });
  eq(r.status, 403, 'agent: missing device fingerprint header rejected');

  // Scope gate on claim: private target outside stored 10/8 scope
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Router', target_kind: 'device', address: '192.168.1.10' } });
  const targetId = r.body.target.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'Ping router', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
  const checkId = r.body.check.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${checkId}/run`, { token, body: {} });
  const jobId = r.body.job.id;
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 403, 'scopes: claim outside stored agent scope forbidden');
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/agents/${agentId}/scopes`, { token, body: { authorized_scopes: ['192.168.1.0/24'], ownership_confirmed: true } });
  eq(r.status, 200, 'scopes: scope patch succeeds with confirmation');
  r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
  eq(r.status, 200, 'scopes: claim inside stored scope allowed');

  // Mandatory HMAC
  const resultBody = {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'medium', sample_count: 4, success_count: 4, latency_ms: 42,
    value: { target: '192.168.1.10', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47] },
  };
  r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: { job_id: jobId, result: resultBody } });
  eq(r.status, 403, 'HMAC: unsigned result rejected');
  const sig = await signResult(newSecret, resultBody);
  r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': sig }, body: { job_id: jobId, result: resultBody } });
  eq(r.status, 201, 'HMAC: correctly signed result accepted');

  // Ownership confirmation on manual scan + scheduler scan skip
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'SNMP router', check_type: 'snmp_poll', probe_source: 'local_agent', target_id: targetId } });
  const snmpCheckId = r.body.check.id;
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${snmpCheckId}/run`, { token, body: {} });
  eq(r.status, 422, 'ownership: manual snmp_poll without confirmation rejected');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${snmpCheckId}/run`, { token, body: { scan_confirmed: true } });
  eq(r.status, 422, 'ownership: confirmation without scan_allowed still rejected');
  await store.update('monitoring_targets', targetId, { scope_json: JSON.stringify({ scan_allowed: true, ownership_confirmed: true }) }, orgId);
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${snmpCheckId}/run`, { token, body: { scan_confirmed: true } });
  eq(r.status, 201, 'ownership: confirmed scan on scan_allowed target runs');
  const now = Date.now();
  // Schedule row auto-created with the check (deploy audit H-1 fix); no manual insert.
  await store.update('monitoring_targets', targetId, { scope_json: JSON.stringify({ scan_allowed: true }) }, orgId);
  const tick = await runDispatcherTick(store, { now: now + 1000, orgId });
  eq(tick.scanRejected, 1, 'ownership: scheduled scan without standing confirmation skipped');
}

// ---------------------------------------------------------------------------
// 7. Alert engine — all 11 types, near-misses, cooldown/dedup/flap/ack
// ---------------------------------------------------------------------------
const NOW = 1_700_000_000_000;
async function alertFixture({ checkType = 'http_status', probeSource = 'cloud_probe', targetKind = 'website', rule = null } = {}) {
  const store = new MemoryStore();
  await store.insert('monitoring_targets', { id: 'tgt_1', organization_id: 'org_1', name: 'example', target_kind: targetKind, address: 'https://example.com', port: 443 });
  await store.insert('monitoring_checks', { id: 'chk_1', organization_id: 'org_1', project_id: null, target_id: 'tgt_1', name: 'check', check_type: checkType, probe_source: probeSource, enabled: 1, interval_seconds: 300, created_at: NOW });
  if (rule) {
    await store.insert('alert_rules', { id: 'rul_1', organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1', threshold_json: '{}', severity: 'warning', cooldown_seconds: 900, enabled: 1, created_at: NOW, updated_at: NOW, ...rule });
  }
  let seq = 0;
  async function evaluate(overrides = {}, at = NOW + (++seq) * 60000) {
    const row = {
      id: `res_${seq}_${Math.random().toString(36).slice(2, 8)}`,
      organization_id: 'org_1', target_id: 'tgt_1', check_id: 'chk_1',
      probe_source: probeSource, method: 'https', measured_at: at,
      execution_state: 'SUCCESS', error_code: null, latency_ms: 42,
      value_json: JSON.stringify({ status: 200, ok: true }), created_at: at,
      ...overrides,
    };
    if (overrides.value) row.value_json = JSON.stringify(overrides.value);
    await store.insert('monitoring_results', row);
    return evaluateResult({ store, orgId: 'org_1', checkId: 'chk_1', targetId: 'tgt_1', result: row, now: at });
  }
  async function alertsOfType(type) {
    return (await store.list('alerts', { organization_id: 'org_1' }, { limit: 100 })).filter((a) => a.alert_type === type);
  }
  return { store, evaluate, alertsOfType };
}
const FAIL = { execution_state: 'FAILED', error_code: 'HTTP_500', value: { status: 500, ok: false } };
{
  // target_down + near-miss (1 failure) + dedup/cooldown/ack/recovery
  const f = await alertFixture();
  let out = await f.evaluate(FAIL);
  eq(out.action, 'none', 'alert target_down: 1 failure is a near-miss');
  out = await f.evaluate(FAIL);
  eq(out.action, 'incident-opened', 'alert target_down: 2 failures fire');
  let alerts = await f.alertsOfType('target_down');
  eq(alerts.length, 1, 'alert target_down: one alert');
  assert(alerts[0].evidence_json && alerts[0].evidence_json.length > 2, 'alert: evidence recorded');
  out = await f.evaluate(FAIL);
  alerts = await f.alertsOfType('target_down');
  eq(alerts[0].dedup_count, 2, 'alert dedup: repeat increments dedup_count');
  eq(out.cooldownElapsed, false, 'alert cooldown: inside 15-min default, no re-fire');
  await f.store.update('alerts', alerts[0].id, { status: 'acknowledged', acknowledged_at: NOW }, 'org_1');
  out = await f.evaluate(FAIL, NOW + 20 * 60000);
  alerts = await f.alertsOfType('target_down');
  eq(alerts.length, 1, 'alert ack: acknowledged alert dedups, no duplicate');
  eq(out.cooldownElapsed, false, 'alert ack: acknowledgement stops re-fire past cooldown');
  await f.evaluate({ execution_state: 'SUCCESS' }, NOW + 21 * 60000);
  out = await f.evaluate({ execution_state: 'SUCCESS' }, NOW + 22 * 60000);
  eq(out.action, 'resolved', 'alert recovery: 2 successes resolve');
  alerts = await f.alertsOfType('target_down');
  eq(alerts[0].status, 'resolved', 'alert history: resolved alert retained');

  // device_offline
  const d = await alertFixture({ checkType: 'device_metrics', probeSource: 'local_agent', targetKind: 'device' });
  await d.evaluate(FAIL); await d.evaluate(FAIL);
  eq((await d.alertsOfType('device_offline')).length, 1, 'alert device_offline fires');

  // high_latency + equal-threshold near-miss
  const l = await alertFixture({ rule: { alert_type: 'high_latency', threshold_json: JSON.stringify({ threshold_ms: 100 }) } });
  await l.evaluate({ latency_ms: 100, value: { median_latency_ms: 100 } });
  await l.evaluate({ latency_ms: 100, value: { median_latency_ms: 100 } });
  eq((await l.alertsOfType('high_latency')).length, 0, 'alert high_latency: equal to threshold is a near-miss');
  await l.evaluate({ latency_ms: 150, value: { median_latency_ms: 150 } });
  await l.evaluate({ latency_ms: 160, value: { median_latency_ms: 160 } });
  eq((await l.alertsOfType('high_latency')).length, 1, 'alert high_latency fires above threshold x2');

  // packet_loss only from agent ICMP
  const p = await alertFixture({ checkType: 'icmp_ping', probeSource: 'local_agent', rule: { alert_type: 'packet_loss', threshold_json: JSON.stringify({ loss_percent: 10 }) } });
  await p.evaluate({ method: 'icmp', value: { loss_percent: 25 } });
  await p.evaluate({ method: 'icmp', value: { loss_percent: 30 } });
  eq((await p.alertsOfType('packet_loss')).length, 1, 'alert packet_loss fires from agent ICMP');
  const pc = await alertFixture({ rule: { alert_type: 'packet_loss', threshold_json: JSON.stringify({ loss_percent: 10 }) } });
  await pc.evaluate({ method: 'https', value: { loss_percent: 90 } });
  await pc.evaluate({ method: 'https', value: { loss_percent: 90 } });
  eq((await pc.alertsOfType('packet_loss')).length, 0, 'alert packet_loss: cloud failed-probe ratio never counts');

  // high_jitter
  const j = await alertFixture({ checkType: 'icmp_ping', probeSource: 'local_agent', rule: { alert_type: 'high_jitter', threshold_json: JSON.stringify({ jitter_ms: 20 }) } });
  await j.evaluate({ method: 'icmp', value: { jitter_ms: 35 } });
  await j.evaluate({ method: 'icmp', value: { jitter_ms: 40 } });
  eq((await j.alertsOfType('high_jitter')).length, 1, 'alert high_jitter fires');

  // ssl_expiry + equal near-miss; domain_expiry
  const s = await alertFixture({ checkType: 'ssl_expiry' });
  await s.evaluate({ value: { days_to_expiry: 30 } });
  eq((await s.alertsOfType('ssl_expiry')).length, 0, 'alert ssl_expiry: equal to 30d threshold is a near-miss');
  await s.evaluate({ value: { days_to_expiry: 10 } });
  eq((await s.alertsOfType('ssl_expiry')).length, 1, 'alert ssl_expiry fires below threshold');
  const dom = await alertFixture({ checkType: 'domain_expiry' });
  await dom.evaluate({ value: { domain_days_to_expiry: 5 } });
  eq((await dom.alertsOfType('domain_expiry')).length, 1, 'alert domain_expiry fires');

  // dns_failure
  const dns = await alertFixture({ checkType: 'dns_lookup' });
  await dns.evaluate(FAIL); await dns.evaluate(FAIL);
  eq((await dns.alertsOfType('dns_failure')).length, 1, 'alert dns_failure fires');

  // service_degradation
  const svc = await alertFixture({ checkType: 'service_status' });
  await svc.evaluate({ execution_state: 'PARTIAL', value: { status: 'degraded', degraded_components: 2 } });
  await svc.evaluate({ execution_state: 'PARTIAL', value: { status: 'degraded', degraded_components: 2 } });
  eq((await svc.alertsOfType('service_degradation')).length, 1, 'alert service_degradation fires');

  // agent_offline + unresponsive + recovery
  const a = await alertFixture();
  await a.store.insert('agents', { id: 'agt_1', organization_id: 'org_1', name: 'Laptop', status: 'active', last_heartbeat_at: NOW });
  let live = await evaluateAgentLiveness({ store: a.store, orgId: 'org_1', agent: { id: 'agt_1', name: 'Laptop', status: 'active', last_heartbeat_at: NOW }, now: NOW + 4 * 60000 });
  eq(live.action, 'agent-unresponsive', 'alert agent_offline: 3 missed heartbeats = unresponsive warning');
  live = await evaluateAgentLiveness({ store: a.store, orgId: 'org_1', agent: { id: 'agt_1', name: 'Laptop', status: 'active', last_heartbeat_at: NOW }, now: NOW + 11 * 60000 });
  eq(live.action, 'agent-offline', 'alert agent_offline: 10 min silent = offline');
  live = await evaluateAgentLiveness({ store: a.store, orgId: 'org_1', agent: { id: 'agt_1', name: 'Laptop', status: 'active', last_heartbeat_at: NOW + 12 * 60000 }, now: NOW + 12 * 60000 });
  eq(live.action, 'resolved', 'alert agent_offline: heartbeat recovers');

  // security_finding + below-severity near-miss
  const sec = await alertFixture();
  let sf = await evaluateSecurityFinding({ store: sec.store, orgId: 'org_1', targetId: 'tgt_1', finding: { id: 'f1', severity: 'info', title: 'minor' }, now: NOW });
  eq(sf.action, 'none', 'alert security_finding: below severity is a near-miss');
  sf = await evaluateSecurityFinding({ store: sec.store, orgId: 'org_1', targetId: 'tgt_1', finding: { id: 'f2', severity: 'critical', title: 'exposed admin' }, now: NOW });
  assert(sf.alertId, 'alert security_finding fires at/above severity');

  // flapping: F S F S in an hour -> one warning, no down spam
  const fl = await alertFixture();
  await fl.evaluate(FAIL, NOW);
  await fl.evaluate({ execution_state: 'SUCCESS' }, NOW + 60000);
  await fl.evaluate(FAIL, NOW + 120000);
  const flapOut = await fl.evaluate({ execution_state: 'SUCCESS' }, NOW + 180000);
  eq(flapOut.action, 'flapping', 'alert flapping: 3 alternations in an hour -> flapping warning');
  const flapAlerts = await fl.alertsOfType('target_down');
  eq(flapAlerts.length, 1, 'alert flapping: exactly one alert, no spam');
  eq(flapAlerts[0].severity, 'warning', 'alert flapping: warning severity');
}

// ---------------------------------------------------------------------------
// 8. In-app surface + tenant isolation
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const a = await setupUser(deps, 'inapp-a@example.com');
  const b = await setupUser(deps, 'inapp-b@example.com');
  await store.insert('alerts', {
    id: 'alert_1', organization_id: a.orgId, alert_type: 'target_down', severity: 'critical',
    status: 'firing', title: 'Target down', message: 'down', evidence_json: '[]',
    dedup_key: 'target_down:default:chk_1', dedup_count: 1,
    first_fired_at: Date.now(), last_fired_at: Date.now(), created_at: Date.now(), updated_at: Date.now(),
  });
  let r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/alerts`, { token: a.token });
  eq(r.body.meta.unread_count, 1, 'in-app: unread count 1');
  eq(r.body.items[0].notification.channel, 'in_app', 'in-app: channel labelled in_app');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/alerts/alert_1/read`, { token: a.token, body: {} });
  eq(r.status, 200, 'in-app: mark read succeeds');
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/alerts`, { token: a.token });
  eq(r.body.meta.unread_count, 0, 'in-app: unread count 0 after read');
  r = await call(deps, 'GET', `/api/v1/organizations/${a.orgId}/alerts`, { token: b.token });
  eq(r.status, 404, 'tenant isolation: cross-org alert list 404');
  r = await call(deps, 'POST', `/api/v1/organizations/${a.orgId}/alerts/alert_1/read`, { token: b.token, body: {} });
  eq(r.status, 404, 'tenant isolation: cross-org alert read 404');
}

// ---------------------------------------------------------------------------
// 9. H-03 policy
// ---------------------------------------------------------------------------
{
  const cloudChecks = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: i }));
  assert(h03Decision(cloudChecks, null).ok, 'H-03: 20 cloud equivalents at 5m admitted');
  assert(!h03Decision(cloudChecks, { id: 'c21', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1 }).ok, 'H-03: 21st cloud equivalent over policy');
  assert(h03Decision(cloudChecks.slice(0, 19), { id: 'c21', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1 }).ok && h03Decision(Array.from({length:40},(_,i)=>({id:`h${i}`,probe_source:'cloud_probe',interval_seconds:600,enabled:1})), null).ok, 'H-03: slower cadence fits overflow shape (40 at 10m)');
  const table = cadenceOverflowTable();
  eq(table.find((t) => t.intervalSeconds === 600).cloudChecks, 40, 'H-03: 40 cloud checks at 10m');
  eq(table.find((t) => t.intervalSeconds === 900).cloudChecks, 60, 'H-03: 60 cloud checks at 15m');
  const perUser = derivePerUserPolicy(4);
  eq(perUser.cloudCheckEquivalentsPerUser, 5, 'H-03 per-user: 5 cloud equivalents at 4 members');
  eq(perUser.agentCheckEquivalentsPerUser, 3, 'H-03 per-user: 3 agent equivalents at 4 members');
  eq(perUser.writeUnitsPerDayPerUser, 20000, 'H-03 per-user: 20,000 write units/day');
  const admission = h03AdmissionForChecks([...cloudChecks, { id: 'c21', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: 99 }], { id: 'c21', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1 });
  assert(!admission.admitted, 'H-03: check beyond admitted set pauses');
  assert(!intervalBudgetCheck({ targets: 1000, intervalSeconds: 300 }).fits, 'H-03: 1000 targets at 5m does not fit');
  assert(intervalBudgetCheck({ targets: 20, intervalSeconds: 300 }).fits, 'H-03: 20 targets at 5m fits');
}

// ---------------------------------------------------------------------------
// 10. Schema code: FK-50/51, scopes + reset columns, doc fix
// ---------------------------------------------------------------------------
{
  eq(FK_RULES.length, 51, 'schema: 51 FK rules');
  eq(FK_TALLY['SET NULL'], 26, 'schema: SET NULL tally 26');
  const migration = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  assert(migration.includes('authorized_scopes_json'), 'schema: agents.authorized_scopes_json in creation schema');
  assert(migration.includes('reset_token_hash'), 'schema: users.reset_token_hash in creation schema');
  assert((migration.match(/CREATE TABLE/g) || []).length === 18, 'schema: still 18 tables, no 19th');
  const aiDoc = readFileSync(new URL('../../../research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_AI_ARCHITECTURE.md', import.meta.url), 'utf8');
  assert(!aiDoc.includes('traceroute-mtr') && aiDoc.includes('"tool_id": "traceroute"'), 'P5-T05: traceroute-mtr corrected to traceroute');
}


// ---------------------------------------------------------------------------
// 11. Independent-audit fixes M-1..M-5
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const { token, orgId } = await setupUser(deps, 'auditfix@example.com');
  // M-1 channel secret via PATCH
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, { token, body: { channel_type: 'in_app', name: 'In app' } });
  const channelId = r.body.notification_channel.id;
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/notification-channels/${channelId}`, { token, body: { config_json: { nested: { bot_token: 'SECRETVALUE' } } } });
  eq(r.status, 400, 'M-1: channel PATCH secret config rejected');
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/notification-channels`, { token });
  assert(!JSON.stringify(r.body).includes('SECRETVALUE'), 'M-1: secret value absent from channel list');
  let deep = { bot_token: 'DEEPSECRET' };
  for (let i = 0; i < 8; i++) deep = { wrap: deep };
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/notification-channels/${channelId}`, { token, body: { config_json: deep } });
  eq(r.status, 400, 'M-1: deeply nested (depth 8) secret config rejected on PATCH');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/notification-channels`, { token, body: { channel_type: 'in_app', name: 'Deep', config_json: deep } });
  eq(r.status, 400, 'M-1: deeply nested secret config rejected on create');
  r = await call(deps, 'PATCH', `/api/v1/organizations/${orgId}/notification-channels/${channelId}`, { token, body: { config_json: { auth: { privateKey: 'x' } } } });
  eq(r.status, 400, 'M-1: privateKey naming rejected');
  // M-2 scope widening
  const narrowAgent = { id: 'agt_n', status: 'active', authorized_scopes_json: JSON.stringify(['192.168.1.0/24']) };
  eq(validateAgentScope({ agent: narrowAgent, job: { jobType: 'port_scan', target: '8.8.8.8', ports: [443] }, targetScope: { scan_allowed: true, ownership_confirmed: true, allowed_cidr: ['0.0.0.0/0'] } }).decision,
    'PERMISSION_REQUIRED', 'M-2: target allowed_cidr cannot widen stored agent scope');
  eq(validateAgentScope({ agent: narrowAgent, job: { jobType: 'lan_discovery', subnet: '10.0.0.0/0' }, targetScope: { scan_allowed: true, ownership_confirmed: true } }).decision,
    'PERMISSION_REQUIRED', 'M-2: lan_discovery /0 subnet rejected');
  eq(validateAgentScope({ agent: narrowAgent, job: { jobType: 'lan_discovery', subnet: '10.0.0.0/16' }, targetScope: { scan_allowed: true, ownership_confirmed: true } }).decision,
    'PERMISSION_REQUIRED', 'M-2: LAN subnet outside stored scope rejected');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'Wide', target_kind: 'website', address: 'https://example.com', scope_json: { allowed_cidr: ['0.0.0.0/0'] } } });
  eq(r.status, 400, 'M-2: whole-internet allowed_cidr rejected at validation');
  // M-3 H-03 warn band creates through to 20, 21st 429 (combined cap:
  // 20 cloud equiv = 57,600 rows, inside 80,000)
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: 'H03', target_kind: 'website', address: 'https://example.com' } });
  const h03TargetId = r.body.target.id;
  let created = 0;
  for (let i = 0; i < 20; i++) {
    r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: `C${i}`, check_type: 'http_status', probe_source: 'cloud_probe', target_id: h03TargetId, interval_seconds: 300 } });
    if (r.status === 201) created += 1;
  }
  eq(created, 20, 'M-3: checks create through warn band to admitted 20 (no 500)');
  r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token, body: { name: 'C21', check_type: 'http_status', probe_source: 'cloud_probe', target_id: h03TargetId, interval_seconds: 300 } });
  eq(r.status, 429, 'M-3: 21st cloud equivalent rejected 429');
  // M-4 combined pool ceiling
  const fullBoth = [
    ...Array.from({ length: 20 }, (_, i) => ({ id: `cc${i}`, probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: i })),
    ...Array.from({ length: 13 }, (_, i) => ({ id: `aa${i}`, probe_source: 'local_agent', interval_seconds: 300, enabled: 1, created_at: 100 + i })),
  ];
  assert(!h03Decision(fullBoth, null).ok, 'M-4: full cloud + full agent exceeds combined ceiling, not admitted');
  assert(h03Decision(fullBoth.slice(0, 20), null).ok, 'M-4: full cloud alone admitted');
  // M-5 liveness end-to-end: dispatcher sweep fires, heartbeat recovers
  const store2 = new MemoryStore();
  const deps2 = freshDeps(store2);
  const u = await setupUser(deps2, 'liveness@example.com');
  r = await call(deps2, 'POST', `/api/v1/organizations/${u.orgId}/agents`, { token: u.token, body: { name: 'Laptop', os: 'windows' } });
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  r = await call(deps2, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: 'fp-live', hostname: 'L', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
  const agentToken = r.body.session_token;
  const fpHash = await sha256Hex('fp-live');
  const silentSince = Date.now() - 11 * 60000;
  await store2.update('agents', agentId, { last_heartbeat_at: silentSince }, u.orgId);
  await runDispatcherTick(store2, { now: Date.now(), orgId: u.orgId });
  let alerts = (await store2.list('alerts', { organization_id: u.orgId })).filter((a) => a.alert_type === 'agent_offline' && a.status === 'firing');
  eq(alerts.length, 1, 'M-5: dispatcher sweep fires agent_offline end-to-end');
  r = await call(deps2, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': fpHash }, body: {} });
  eq(r.status, 200, 'M-5: heartbeat succeeds');
  alerts = (await store2.list('alerts', { organization_id: u.orgId })).filter((a) => a.alert_type === 'agent_offline' && a.status === 'resolved');
  eq(alerts.length, 1, 'M-5: heartbeat recovers agent_offline end-to-end');
}

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL PHASE 6 ROUND 1 TESTS PASSED');
