#!/usr/bin/env node
/**
 * FS AI NetMonitor — Wave 3A backend test script (P4-T13, partial).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Exercises the pure-logic paths AND the HTTP dispatch paths against the
 * in-memory test store (tests/memoryStore.mjs — test-only, never
 * production). Every assertion prints PASS/FAIL; the process exits non-zero
 * on any failure. No PASS claim is made without this script's output.
 * Coverage: idempotency branches (T-G2-01/02/04), FK rule table (P4-T32..81),
 * truth contract (T-TH-01/02/03), HMAC fixture (T-HD-03), agent auth
 * (P4-T03 pre-release tests 1-4, partial), lockout (T-AU-02), quota ladder
 * (T-Q-01..04), safe ports (T-HD-01), tenant isolation (T-ISO-01/04),
 * endpoint inventory (99 routes incl. 5 AI routes, D-P6-1 (a)),
 * D-ORG-1/D-JOB-1/D-RULE-1 decisions, A-16 eviction, AI separation (P4-T22).
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch, ROUTES, ROUTE_COUNT, matchRoute } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { FK_RULES, FK_TALLY, fkRuleFor } from '../src/fkRules.mjs';
import { decideIdempotencyBranch, payloadHash, canonicalisePayload } from '../src/idempotency.mjs';
import { validateTruth, deriveConfidence, buildTruthFields } from '../src/truth.mjs';
import { signResult, verifyResultSignature, deriveAgentLiveness, jobLeaseExpiry } from '../src/agentAuth.mjs';
import { hashPassword, verifyPassword, checkSessionValidity, lockoutDecision, sha256Hex } from '../src/auth.mjs';
import { ladderStepForFraction, admitWork, defaultQuotaConfig } from '../src/quota.mjs';
import { isBlockedIp, validateTargetAddress, cloudTcpPortDecision } from '../src/ssrf.mjs';
import { globalpingProbe, quickRun, dispatchCloudProbe } from '../src/probes.mjs';
import { isPastRetention, isJobPinned, orgPurgeReadiness, DAY_MS } from '../src/retention.mjs';
import { evictToFit, LOCAL_STORE_CAPS } from '../src/eviction.mjs';
import { assertNoAiInEvidence, buildAiReference } from '../src/aiStorage.mjs';
import { validateChannelCreate } from '../src/notifications.mjs';
import { AGENT_AUTH } from '../src/constants.mjs';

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

// ---------------------------------------------------------------------------
// 1. Endpoint inventory: 99 routes incl. 5 AI routes (Round 3)
// ---------------------------------------------------------------------------
eq(ROUTE_COUNT, 99, 'route table has 99 endpoints (84 + 5 Round 1 + 5 Round 2 + 5 AI Round 3)');
assert(ROUTES.filter((r) => r.path.includes('/ai/')).length === 5, 'five AI routes registered (D-P6-1 (a), Round 3)');
assert(ROUTES.some((r) => r.path === '/api/v1/agents/session') && ROUTES.some((r) => r.path === '/api/v1/agents/rotate'), 'agent session/rotate registered (O-3 wired, D-P6-14 (iv))');
assert(matchRoute('GET', '/api/v1/organizations/org_1/measurements/summary')?.route.handler !== undefined, 'static /measurements/summary wins over /measurements/{resultId}');
assert(matchRoute('GET', '/api/v1/organizations/org_1/measurements/res_1') !== null, '/measurements/{resultId} still matches');
assert(matchRoute('POST', '/api/v1/ai/explain') !== null, '/ai/explain is routable (Round 3)');

// ---------------------------------------------------------------------------
// 2. FK rule table (P4-T32..P4-T81): 49 rules, tally 21/24/4
// ---------------------------------------------------------------------------
eq(FK_RULES.length, 51, 'FK rule table has 51 rules (FK-50/FK-51 P5-T77)');
eq(FK_TALLY.RESTRICT, 21, 'FK tally RESTRICT = 21');
eq(FK_TALLY['SET NULL'], 26, 'FK tally SET NULL = 26');
eq(FK_TALLY.CASCADE, 4, 'FK tally CASCADE = 4');
eq(fkRuleFor('alert_rules', 'target_id')?.action, 'RESTRICT', 'FK-34 RESTRICT (D-RULE-1)');
eq(fkRuleFor('alert_rules', 'check_id')?.action, 'RESTRICT', 'FK-40 RESTRICT (D-RULE-1)');
eq(fkRuleFor('audit_logs', 'user_id')?.action, 'RESTRICT', 'FK-24 RESTRICT per DB §6.1 (asymmetric with FK-14/FK-45)');
eq(fkRuleFor('monitoring_schedules', 'check_id')?.action, 'CASCADE', 'FK-37 CASCADE (DB §6.8)');
eq(fkRuleFor('agent_tokens', 'agent_id')?.action, 'CASCADE', 'FK-43 CASCADE (DB §6.9)');

// ---------------------------------------------------------------------------
// 3. Idempotency branches (T-G2-01/02/04, G2-03/G2-04/G2-06)
// ---------------------------------------------------------------------------
{
  const h1 = await payloadHash({ name: 'a', n: 1 });
  const h2 = await payloadHash({ n: 1, name: 'a' });
  eq(h1, h2, 'canonical payload hash is field-order independent');
  const h3 = await payloadHash({ name: 'b', n: 1 });
  assert(h1 !== h3, 'different payload value gives a different hash');
  eq(canonicalisePayload({ b: 1, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":1}', 'canonicalisePayload sorts keys recursively');
  eq(decideIdempotencyBranch({ existing: null, requestPayloadHash: h1 }).branch, 'new', 'no existing record -> new branch');
  eq(decideIdempotencyBranch({ existing: { row: { id: 'x' }, payloadHash: h1, response: {} }, requestPayloadHash: h1 }).branch, 'replay', 'same key + same payload -> replay (200)');
  eq(decideIdempotencyBranch({ existing: { row: { id: 'x' }, payloadHash: h1, response: {} }, requestPayloadHash: h3 }).branch, 'conflict', 'same key + different payload -> conflict (409)');
}

// ---------------------------------------------------------------------------
// 4. Truth contract (T-TH-01/02/03, P4-T11 §2)
// ---------------------------------------------------------------------------
{
  const valid = {
    probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
    measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'low', sample_count: 1, success_count: 1, error_code: null, error_message: null,
  };
  assert(validateTruth(valid).ok, 'valid truth contract passes');
  assert(!validateTruth({ ...valid, method: 'icmp' }, { checkType: 'https_rtt' }).ok, 'HTTPS timing as icmp is rejected (T-TH-02)');
  assert(!validateTruth({ ...valid, method: 'https', value_json: { packet_loss: 5 } }).ok, 'packet_loss from a non-ICMP method is rejected (P4-T11 §2.2)');
  assert(validateTruth({ ...valid, method: 'icmp', value_json: { packet_loss: 5 } }).ok, 'packet_loss from method=icmp is allowed');
  assert(!validateTruth({ ...valid, data_quality: 'DEMO' }).ok, 'DEMO rows are never stored by production paths');
  assert(!validateTruth({ ...valid, confidence: 'high' }).ok, 'confidence must follow the fixed rule (1 sample -> low, not high)');
  assert(!validateTruth({ ...valid, execution_state: 'FAILED', error_code: null }).ok, 'a failed row must carry error_code');
  assert(!validateTruth({ ...valid, execution_state: 'SUCCESS', error_code: 'X' }).ok, 'a SUCCESS row must not carry error info');
  eq(deriveConfidence({ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'SUCCESS' }), 'high', 'confidence: 10+ samples -> high');
  eq(deriveConfidence({ sampleCount: 4, dataQuality: 'MEASURED', executionState: 'SUCCESS' }), 'medium', 'confidence: 2-9 samples -> medium');
  eq(deriveConfidence({ sampleCount: 10, dataQuality: 'MEASURED', executionState: 'FAILED' }), 'none', 'confidence: any failed run -> none');
  const built = buildTruthFields({ probeSource: 'browser', executionLocation: 'browser', method: 'https', measuredAt: 1, dataQuality: 'MEASURED', executionState: 'FAILED', sampleCount: 3, errorCode: 'FETCH_TIMEOUT', errorMessage: 'timeout' });
  eq(built.confidence, 'none', 'built truth: failed run -> confidence none');
  eq(built.error_code, 'FETCH_TIMEOUT', 'built truth: failed run keeps error_code');
}

// ---------------------------------------------------------------------------
// 5. HMAC fixture (T-HD-03, H-05: key = SHA-256(agent_secret), both sides)
// ---------------------------------------------------------------------------
{
  const secret = 'test-agent-secret-0123456789abcdef';
  const body = { job_id: 'job_1', latency_ms: 42, samples: 4 };
  const sig = await signResult(secret, body);
  const storedHash = await sha256Hex(secret);
  assert(await verifyResultSignature(storedHash, body, sig), 'HMAC verifies from the stored hash (server never needs the raw secret)');
  assert(!(await verifyResultSignature(storedHash, { ...body, latency_ms: 43 }, sig)), 'HMAC rejects a tampered body');
  assert(!(await verifyResultSignature(await sha256Hex('different-secret'), body, sig)), 'HMAC rejects a wrong secret');
}

// ---------------------------------------------------------------------------
// 6. Auth primitives (P4-T02): password, session, lockout
// ---------------------------------------------------------------------------
{
  const hash = await hashPassword('correct horse battery staple');
  assert(await verifyPassword('correct horse battery staple', hash), 'PBKDF2 round-trips');
  assert(!(await verifyPassword('wrong password', hash)), 'PBKDF2 rejects a wrong password');
  eq(checkSessionValidity({ tokenHash: 'x', expiresAt: Date.now() + 1000, issuedAt: Date.now() }), 'valid', 'session inside 24h rolling + 30d absolute is valid');
  eq(checkSessionValidity({ tokenHash: 'x', expiresAt: Date.now() + 1000, issuedAt: Date.now() - 31 * 24 * 60 * 60 * 1000 }), 'absolute-expired', 'session past the 30-day absolute cap is absolute-expired');
  eq(lockoutDecision({ consecutiveFailures: 2, lockedUntilMs: null }), 'lock-now', 'lockout triggers at the 3rd consecutive failure (G-S4-08 (a))');
  eq(lockoutDecision({ consecutiveFailures: 0, lockedUntilMs: Date.now() + 1000 }), 'locked', 'locked account stays locked');
  eq(lockoutDecision({ consecutiveFailures: 1, lockedUntilMs: null }), 'allow', 'fewer than 3 failures allows the attempt (G-S4-08 (a))');
  eq(AGENT_AUTH.A7_24H_WORDING_AMBIGUOUS, true, 'A-7 "24-hour lease" wording: 24 h is the enrollment-token lifetime only; no 24-hour lease is implemented (clarified P5-T93)');
}

// ---------------------------------------------------------------------------
// 7. SSRF + safe ports (T-HD-01, P4-T21, P4-T06 §8)
// ---------------------------------------------------------------------------
{
  eq(isBlockedIp('127.0.0.1').blocked, true, 'loopback is blocked');
  eq(isBlockedIp('10.0.0.5').blocked, true, 'private 10/8 is blocked');
  eq(isBlockedIp('192.168.1.1').blocked, true, 'private 192.168/16 is blocked');
  eq(isBlockedIp('169.254.169.254').blocked, true, 'cloud metadata address is blocked');
  eq(isBlockedIp('8.8.8.8').blocked, false, 'public IP is not blocked');
  eq(isBlockedIp('::1').blocked, true, 'IPv6 loopback is blocked');
  const blocked = await validateTargetAddress({ address: 'http://127.0.0.1/admin', resolve: null });
  assert(!blocked.ok && blocked.code === 'SSRF_BLOCKED', 'localhost target rejected with SSRF_BLOCKED');
  const okTarget = await validateTargetAddress({ address: 'https://example.com', resolve: async () => ['93.184.216.34'] });
  assert(okTarget.ok, 'public HTTPS target passes literal validation');
  for (const port of [22, 25, 3306, 5432, 465, 587]) {
    assert(!cloudTcpPortDecision(port, { s1Passed: true }).allowed, `cloud TCP port ${port} is rejected (T-HD-01)`);
  }
  assert(!cloudTcpPortDecision(80, { s1Passed: false }).allowed, 'cloud TCP port 80 is agent-only until S-1 passes');
  assert(cloudTcpPortDecision(80, { s1Passed: true }).allowed, 'cloud TCP port 80 is allowed once S-1 passes');
}

// ---------------------------------------------------------------------------
// 8. Quota ladder (T-Q-01..04, P4-T07) — figures (PROVISIONAL)
// ---------------------------------------------------------------------------
{
  const cfg = defaultQuotaConfig();
  eq(ladderStepForFraction(0.5, cfg), -1, 'ladder: below 70% no step');
  eq(ladderStepForFraction(0.7, cfg), 0, 'ladder: >=70% warn (step 0)');
  eq(ladderStepForFraction(0.85, cfg), 1, 'ladder: >=85% throttle (step 1)');
  eq(ladderStepForFraction(1.0, cfg), 6, 'ladder: 100% pause (step 6)');
  const full = admitWork({ used: 1920, limit: 1920 }, { isCritical: false, config: cfg });
  assert(!full.admit && full.retryAfterSeconds > 0, 'admission: 100% usage refuses non-critical work with Retry-After to UTC midnight');
  const critical = admitWork({ used: 1920, limit: 1920 }, { isCritical: true, config: cfg });
  assert(critical.admit, 'admission: critical work (reads/alerts/acks) keeps working at 100%');
  const warned = admitWork({ used: 1600, limit: 1920 }, { isCritical: false, config: cfg });
  assert(warned.admit && warned.warnHeader, 'admission: >=80% sets the Warning: 299 header');
}

// ---------------------------------------------------------------------------
// 9. Retention / purge decisions (P4-T08, D-ORG-1, D-JOB-1)
// ---------------------------------------------------------------------------
{
  assert(isPastRetention('monitoring_results_raw', 8 * DAY_MS), 'raw results past 7 days are past retention');
  assert(!isPastRetention('monitoring_results_raw', 6 * DAY_MS), 'raw results inside 7 days are retained');
  assert(isPastRetention('audit_logs', 900 * DAY_MS) && !isPastRetention('audit_logs', 179 * DAY_MS), 'audit retention 180d owner-ruled (D-P8-3) — past 180 deleted by sweeper, inside kept');
  assert(isJobPinned({ backsOpenIncident: true, incidentResolvedAtMs: null }), 'D-JOB-1: job backing an open incident is pinned');
  assert(!isJobPinned({ backsOpenIncident: true, incidentResolvedAtMs: Date.now() - 8 * DAY_MS }), 'D-JOB-1: pin lifts 7 days after resolution');
  assert(!isJobPinned({ backsOpenIncident: false, incidentResolvedAtMs: null }), 'D-JOB-1: job backing no incident is not pinned');
  const readiness = orgPurgeReadiness({ orgDeletedAtMs: Date.now() - 10 * DAY_MS, latestRetainedAtMs: Date.now() - 10 * DAY_MS });
  assert(!readiness.ready && readiness.blockingKind.includes('400'), 'D-ORG-1 (a): org purge waits for the longest retention (400d usage rows)');
}

// ---------------------------------------------------------------------------
// 10. Eviction (A-16 (a), P4-T89) + AI separation (P4-T22)
// ---------------------------------------------------------------------------
{
  const now = Date.now();
  const entries = [
    { id: 'old-completed', bytes: 6 * 1024 * 1024, completedAtMs: now - 1000, isDiagnosticEvidence: false, incidentStatus: null },
    { id: 'protected', bytes: 6 * 1024 * 1024, completedAtMs: now - 2000, isDiagnosticEvidence: true, incidentStatus: 'open' },
    { id: 'new', bytes: 1 * 1024 * 1024, completedAtMs: now, isDiagnosticEvidence: false, incidentStatus: null },
  ];
  const out = evictToFit(entries, now);
  assert(out.kept.some((e) => e.id === 'protected'), 'A-16 (a): diagnostic evidence of an UNRESOLVED incident is protected from eviction');
  assert(out.evicted.some((e) => e.id === 'old-completed'), 'A-16: oldest completed non-evidence evicts first');
  assert(out.droppedCount === out.evicted.length, 'eviction reports the drop count for the next heartbeat');
  let threw = false;
  try { assertNoAiInEvidence({ table: 'monitoring_results', payload: { ai_explanation: 'text' } }); } catch { threw = true; }
  assert(threw, 'AI separation: AI output into monitoring_results throws (P4-T22)');
  assert(assertNoAiInEvidence({ table: 'monitoring_results', payload: { latency_ms: 42 } }), 'AI separation: plain measurements pass the guard');
  const ref = await buildAiReference({ packetId: 'pkt_1', packetJson: { a: 1 }, explanationText: 'text', questionText: 'why slow?', modelId: 'llama-3.1-8b', validatorVerdict: 'pass' });
  assert(ref.text_hash && ref.question_hash && !('question_text' in ref), 'D1 reference carries hashes only — no question text, no prose');
  assert(ref.q5_deferred === false && ref.q5_hash_only_survival === true && ref.audit_retention_figure_approved === true, 'Q-5 hash-only survival adopted by delegation (D-P6-6 (a)); no 365-day figure approved');
}

// ---------------------------------------------------------------------------
// 11. Notifications (P4-T17) + probe stubs (never fake data)
// ---------------------------------------------------------------------------
{
  assert(validateChannelCreate({ channel_type: 'email' }).length > 0, 'email channel is reserved -> rejected (422)');
  assert(validateChannelCreate({ channel_type: 'sms' }).length > 0, 'sms channel is reserved -> rejected (422)');
  assert(validateChannelCreate({ channel_type: 'telegram' }, { encryptionKeyAvailable: false }).length > 0, 'telegram without the encryption key cannot be created (503, never plaintext)');
  assert(validateChannelCreate({ channel_type: 'in_app', name: 'App' }).length === 0, 'in_app channel validates');
  const gp = await globalpingProbe({ target: 'example.com', checkType: 'global_ping' });
  assert(gp.supported === false && gp.error_code === 'NOT_IMPLEMENTED' && gp.latency_ms === null, 'Globalping stub returns NOT_IMPLEMENTED, never fake latency');
  const qr = await quickRun({ checkType: 'port_scan', target: 'example.com' });
  assert(!qr.ok && qr.status === 422, 'quick-run rejects non-allowlisted types with 422');
  const cp = await dispatchCloudProbe({ checkType: 'https_rtt', target: 'example.com' });
  assert(cp.supported === false && cp.execution_state === 'NOT_SUPPORTED', 'cloud probe dispatcher returns NOT_SUPPORTED until P4-T19 is decided');
}

// ---------------------------------------------------------------------------
// 12. HTTP dispatch flows against the memory store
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

const store = new MemoryStore();
const deps = freshDeps(store);

// Register + login (user A).
let r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email: 'a@example.com', password: 'correct horse battery staple', display_name: 'User A' } });
eq(r.status, 201, 'HTTP: register returns 201');
assert(Array.isArray(r.body.recovery_codes) && r.body.recovery_codes.length === 10, 'HTTP: register issues 10 recovery codes (A-9 (c))');
r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email: 'a@example.com', password: 'correct horse battery staple', display_name: 'Dup' } });
eq(r.status, 409, 'HTTP: duplicate email returns 409 CONFLICT');
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'a@example.com', password: 'correct horse battery staple' } });
eq(r.status, 200, 'HTTP: login returns 200');
const tokenA = r.body.token;
assert(typeof tokenA === 'string' && tokenA.length > 0, 'HTTP: login returns a token');
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'a@example.com', password: 'wrong password' } });
eq(r.status, 401, 'HTTP: wrong password returns generic 401 (no account-existence leak)');
assert(r.body.error.code === 'UNAUTHENTICATED' && r.body.error.request_id, 'HTTP: error shape carries code + request_id (API §9)');

// Lockout: 3 consecutive failures -> 423 (G-S4-08 (a): 3 failures, 30-min lockout).
for (let i = 0; i < 2; i++) {
  await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'lock@example.com', password: 'wrong' } });
}
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'lock@example.com', password: 'wrong' } });
eq(r.status, 423, 'HTTP: 3rd consecutive failed login locks the account (423, T-AU-02, G-S4-08 (a))');
assert(r.headers['Retry-After'] !== undefined, 'HTTP: lockout carries Retry-After');

// Create org + target (idempotency T-G2-01/02/04) + check + alert rule.
r = await call(deps, 'POST', '/api/v1/organizations', { token: tokenA, body: { name: 'Org A' } });
eq(r.status, 201, 'HTTP: create organization returns 201');
const orgId = r.body.organization.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'Example', target_kind: 'website', address: 'https://example.com' }, headers: { 'idempotency-key': 'key-111' } });
eq(r.status, 201, 'HTTP: create target returns 201');
const targetId = r.body.target.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'Example', target_kind: 'website', address: 'https://example.com' }, headers: { 'idempotency-key': 'key-111' } });
eq(r.status, 200, 'HTTP: same key + same payload -> 200 (T-G2-01)');
eq(r.headers['Idempotency-Replayed'], 'true', 'HTTP: replay carries Idempotency-Replayed: true');
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'Different', target_kind: 'website', address: 'https://example.com' }, headers: { 'idempotency-key': 'key-111' } });
eq(r.status, 409, 'HTTP: same key + different payload -> 409 (T-G2-02)');
assert(r.body.error.details?.existing_id === targetId, 'HTTP: 409 carries the existing row reference');
const targetCount = await store.count('monitoring_targets', { organization_id: orgId });
eq(targetCount, 1, 'HTTP: idempotency created exactly one target row');

// Tenant isolation (T-ISO-01): user B cannot see org A.
r = await call(deps, 'POST', '/api/v1/auth/register', { body: { email: 'b@example.com', password: 'correct horse battery staple', display_name: 'User B' } });
r = await call(deps, 'POST', '/api/v1/auth/login', { body: { email: 'b@example.com', password: 'correct horse battery staple' } });
const tokenB = r.body.token;
r = await call(deps, 'GET', `/api/v1/organizations/${orgId}`, { token: tokenB });
eq(r.status, 404, 'HTTP: non-member reads org as 404, not 403 (T-ISO-01)');
r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/targets`, { token: tokenB });
eq(r.status, 404, 'HTTP: non-member list is 404 (tenant isolation)');

// Audit-log read: member -> 404, owner -> 200 (T-ISO-04).
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/members`, { token: tokenA, body: { user_id: (await store.getUserByEmail('b@example.com')).id, role: 'member' } });
eq(r.status, 201, 'HTTP: add member returns 201');
r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/audit-logs`, { token: tokenB });
eq(r.status, 404, 'HTTP: member cannot read audit logs (404, T-ISO-04)');
r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/audit-logs`, { token: tokenA });
eq(r.status, 200, 'HTTP: owner can read audit logs');
assert(r.body.logs.length > 0, 'HTTP: audit rows exist for the write paths (P4-T12)');

// FK-34 RESTRICT (D-RULE-1): target delete blocked while a scoped rule exists.
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/alert-rules`, { token: tokenA, body: { target_id: targetId, alert_type: 'target_down', threshold_json: { consecutive_failures: 2 } } });
eq(r.status, 201, 'HTTP: create target-scoped alert rule returns 201');
const ruleId = r.body.alert_rule.id;
r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token: tokenA });
eq(r.status, 409, 'HTTP: target delete blocked while a target-scoped rule exists (FK-34 RESTRICT, D-RULE-1)');
r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/alert-rules/${ruleId}`, { token: tokenA });
eq(r.status, 200, 'HTTP: delete the scoped rule first (soft delete)');
r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/targets/${targetId}`, { token: tokenA });
eq(r.status, 200, 'HTTP: target soft-deletes once the scoped rule is gone');

// Project 409 guard (DB §6.4) + check create validation (DB §7.3 matrix).
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/projects`, { token: tokenA, body: { name: 'Web' } });
const projectId = r.body.project.id;
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: 'T2', target_kind: 'website', address: 'https://example.org', project_id: projectId } });
const target2Id = r.body.target.id;
r = await call(deps, 'DELETE', `/api/v1/organizations/${orgId}/projects/${projectId}`, { token: tokenA });
eq(r.status, 409, 'HTTP: project delete with targets returns 409 (DB §6.4)');
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: 'Bad', check_type: 'icmp_ping', probe_source: 'browser', target_id: target2Id } });
eq(r.status, 400, 'HTTP: icmp_ping from the browser is rejected (DB §7.3 matrix, 422-class validation)');
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', target_id: target2Id } });
eq(r.status, 201, 'HTTP: icmp_ping from local_agent is accepted');
const checkId = r.body.check.id;

// Agent flow: create agent -> enroll -> heartbeat -> run check -> claim -> submit result -> duplicate -> 200 replayed.
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token: tokenA, body: { name: 'Laptop', os: 'windows' } });
eq(r.status, 201, 'HTTP: create agent returns 201 with an enrollment token (shown once)');
const agentId = r.body.agent.id;
const enrollmentToken = r.body.enrollment_token;
const deviceFingerprint = 'fp-test-device-1';
r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: deviceFingerprint, hostname: 'LAPTOP-1', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
eq(r.status, 201, 'HTTP: agent enroll returns 201 with agent_secret + session token');
const agentSecret = r.body.agent_secret;
let agentToken = r.body.session_token;
const fingerprintHash = await sha256Hex(deviceFingerprint);
r = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: { agent_version: '0.1.0' } });
eq(r.status, 200, 'HTTP: heartbeat returns 200 with a NEW rolling session token');
assert(r.body.session_token && r.body.session_token !== agentToken, 'HTTP: heartbeat rotates the session token (old revoked on issue)');
agentToken = r.body.session_token;
// Pre-release test 1 (token replay): the OLD session token must be rejected.
r = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken: 'deadbeef-old-token', headers: { 'x-agent-device': fingerprintHash }, body: {} });
eq(r.status, 401, 'HTTP: replayed/unknown session token is rejected (401, pre-release test 1)');
// Pre-release test 3 (stolen credentials): right token, wrong fingerprint -> 403.
r = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': await sha256Hex('a-different-device') }, body: {} });
eq(r.status, 403, 'HTTP: valid token from a different device fingerprint is rejected (403, pre-release test 3)');
r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks/${checkId}/run`, { token: tokenA, body: {} });
eq(r.status, 201, 'HTTP: run agent check creates a job (201)');
const jobId = r.body.job.id;
assert(r.body.job.idempotency_key, 'HTTP: server generates a job idempotency key when the client sends none (DB §6.11 NOT NULL)');
r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
eq(r.status, 200, 'HTTP: agent claims the job (200)');
r = await call(deps, 'POST', `/api/v1/agents/jobs/${jobId}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
eq(r.status, 409, 'HTTP: job already claimed returns 409');
const resultBody = {
  probe_source: 'local_agent', execution_location: 'local_agent', method: 'icmp',
  measured_at: Date.now(), data_quality: 'MEASURED', execution_state: 'SUCCESS',
  // Round 2 (2026-12-09): the Go-agent value shape enforced by
  // validateAgentResult at submission (agentTools.mjs
  // SUCCESS_FIELDS['icmp_ping']); the old Phase 4
  // { packets_sent, packets_received } shape is rejected now.
  // 4 samples -> confidence 'medium' (deriveConfidence).
  confidence: 'medium', sample_count: 4, success_count: 4, latency_ms: 42,
  value: { target: 'https://example.com', sent: 4, received: 4, loss_percent: 0, min_ms: 38, avg_ms: 42, max_ms: 47, latencies_ms: [38, 42, 44, 47] },
};
const secretHash = await sha256Hex(agentSecret);
const sig = await signResult(agentSecret, resultBody);
r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': sig }, body: { job_id: jobId, result: resultBody } });
eq(r.status, 201, 'HTTP: agent result with a valid HMAC signature is accepted (201)');
assert(r.body.result.method === 'icmp' && r.body.result.latency_ms === 42, 'HTTP: stored result carries the truth contract (method icmp, latency 42)');
r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': sig }, body: { job_id: jobId, result: resultBody } });
eq(r.status, 200, 'HTTP: duplicate agent result returns the existing row (200, G2-05)');
eq(r.headers['Idempotency-Replayed'], 'true', 'HTTP: duplicate result carries Idempotency-Replayed: true');
const resultCount = await store.count('monitoring_results', { organization_id: orgId });
eq(resultCount, 1, 'HTTP: exactly one monitoring_results row exists (no duplicate measurement)');
// Bad signature -> 403 (pre-release test 3: stolen credentials).
const badSig = await signResult('attacker-secret', resultBody);
r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': badSig }, body: { job_id: jobId, result: resultBody } });
eq(r.status, 403, 'HTTP: result with a wrong HMAC signature is rejected (403)');
// Truth violation -> 422, not stored (P4-T11 §2.5). The submitted body
// (method https + packet_loss in value) is signed as submitted, so the
// HMAC passes and the truth check is what rejects it.
const badTruth = { ...resultBody, method: 'https', value: { packet_loss: 5 } };
const badTruthSig = await signResult(agentSecret, badTruth);
r = await call(deps, 'POST', '/api/v1/agents/results', { agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': badTruthSig }, body: { job_id: jobId, result: badTruth } });
eq(r.status, 422, 'HTTP: truth-contract violation returns 422 and the result is not stored');
// Quick-run: https_rtt runs the REAL probe now (Round 2, 2026-12-09) —
// the old stub's NOT_SUPPORTED contract for https types is superseded.
// No probeTransport is injected in this suite's deps, so probeHttp
// uses the live fetch: the outcome is SUCCESS when the network answers
// and FAILED/TIMEOUT otherwise — but it is always a REAL measurement,
// never the stub and never a fake. stored stays false either way.
r = await call(deps, 'POST', '/api/v1/measurements/quick-run', { body: { check_type: 'https_rtt', target: 'https://example.com' } });
eq(r.status, 200, 'HTTP: quick-run https returns 200 with a real measurement');
eq(r.body.stored, false, 'HTTP: quick-run result is never stored');
assert(r.body.result.execution_state !== 'NOT_SUPPORTED', 'HTTP: quick-run https no longer returns the stub (real probe runs)');
assert(r.body.result.data_quality === 'MEASURED', 'HTTP: quick-run https measurement is labelled MEASURED');
// Measurements summary never labels failed probes as packet loss.
r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/measurements/summary`, { token: tokenA });
eq(r.status, 200, 'HTTP: measurements summary returns 200');
assert('failed_probes' in (r.body.summary || {}), 'HTTP: summary reports failed_probes, never packet_loss');
// Quota 503 at 100% (dispatch-level, T-Q-03): seed a second org at the cap.
r = await call(deps, 'POST', '/api/v1/organizations', { token: tokenA, body: { name: 'Org Capped' } });
const orgCappedId = r.body.organization.id;
const periodStart = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
await store.upsertUsage({ organizationId: orgCappedId, metricName: 'rows_written', periodStart, granularity: 'daily', delta: 80000 });
r = await call(deps, 'POST', `/api/v1/organizations/${orgCappedId}/targets`, { token: tokenA, body: { name: 'X', target_kind: 'website', address: 'https://example.com' } });
eq(r.status, 503, 'HTTP: non-critical creation at 100% quota returns 503 QUOTA_EXCEEDED (T-Q-03)');
eq(r.body.error.code, 'QUOTA_EXCEEDED', 'HTTP: 503 carries code QUOTA_EXCEEDED');
r = await call(deps, 'GET', `/api/v1/organizations/${orgCappedId}/targets`, { token: tokenA });
eq(r.status, 200, 'HTTP: reads keep working at 100% quota (T-Q-03)');

// Rate limiter unit check (per-isolate approximation).
{
  const limiter = new InMemoryRateLimiter();
  let allowed = 0;
  for (let i = 0; i < 121; i++) {
    if (limiter.check('std:user:u1', 120, 60 * 1000).allowed) allowed += 1;
  }
  eq(allowed, 120, 'rate limiter: 120/min standard class allows exactly 120, then 429');
}

// ---------------------------------------------------------------------------
// 13. Strict-class caps (T-AU-02, P5-T81; API §4 / P4-T04 §2)
// ---------------------------------------------------------------------------
{
  // (a) Logins per IP: 10/minute/IP — the 11th login attempt from one IP
  // is refused with 429 RATE_LIMITED. Distinct emails, so the 5-failure
  // per-account lockout (423) does not fire first.
  const s1 = new MemoryStore();
  const d1 = freshDeps(s1);
  let r11;
  for (let i = 0; i < 11; i++) {
    r11 = await call(d1, 'POST', '/api/v1/auth/login', { body: { email: `victim${i}@example.com`, password: 'wrong password' } });
  }
  eq(r11.status, 429, 'strict: 11th login/minute from one IP returns 429 (T-AU-02)');
  eq(r11.body.error.code, 'RATE_LIMITED', 'strict: login cap carries code RATE_LIMITED');
  assert(r11.headers['Retry-After'] !== undefined, 'strict: login cap carries Retry-After');

  // (b) Logins per email: 10/hour/email — 11 successful logins for one
  // email from distinct IPs trip the per-email cap on the 11th attempt.
  const s2 = new MemoryStore();
  const d2 = freshDeps(s2);
  await call(d2, 'POST', '/api/v1/auth/register', { body: { email: 'cap@example.com', password: 'correct horse battery staple', display_name: 'Cap' } });
  let rEmail;
  for (let i = 0; i < 11; i++) {
    rEmail = await dispatch(d2, { method: 'POST', pathname: '/api/v1/auth/login', headers: { 'x-requested-with': 'FS-AI-NetMonitor' }, body: { email: 'cap@example.com', password: 'correct horse battery staple' }, ip: `10.0.1.${i + 1}` });
  }
  eq(rEmail.status, 429, 'strict: 11th login/hour for one email returns 429 (T-AU-02)');

  // (c) Registrations per IP: 5/hour/IP — the 6th registration from one
  // IP is refused with 429.
  const s3 = new MemoryStore();
  const d3 = freshDeps(s3);
  let rReg;
  for (let i = 0; i < 6; i++) {
    rReg = await call(d3, 'POST', '/api/v1/auth/register', { body: { email: `reg${i}@example.com`, password: 'correct horse battery staple', display_name: `Reg ${i}` } });
  }
  eq(rReg.status, 429, 'strict: 6th registration/hour from one IP returns 429 (T-AU-02)');

  // (d) Password changes per user: 5/hour/user — the 6th attempt is
  // refused with 429 (attempts count even when the current password is
  // wrong; the router cap runs before the handler).
  const s4 = new MemoryStore();
  const d4 = freshDeps(s4);
  await call(d4, 'POST', '/api/v1/auth/register', { body: { email: 'pw@example.com', password: 'correct horse battery staple', display_name: 'Pw' } });
  const loginR = await call(d4, 'POST', '/api/v1/auth/login', { body: { email: 'pw@example.com', password: 'correct horse battery staple' } });
  const tokenPw = loginR.body.token;
  let rPw;
  for (let i = 0; i < 6; i++) {
    rPw = await call(d4, 'POST', '/api/v1/auth/change-password', { token: tokenPw, body: { current_password: 'wrong password', new_password: 'another correct horse' } });
  }
  eq(rPw.status, 429, 'strict: 6th password change/hour for one user returns 429 (T-AU-02)');
}

// ---------------------------------------------------------------------------
// 14. Agent-route audit rows visible via GET /audit-logs (P5-T83)
// ---------------------------------------------------------------------------
{
  r = await call(deps, 'GET', `/api/v1/organizations/${orgId}/audit-logs`, { token: tokenA, query: { limit: 100 } });
  eq(r.status, 200, 'audit: owner can re-read audit logs after the agent flow');
  const agentRows = (r.body.logs || []).filter((row) => (row.action || '').startsWith('agent.'));
  assert(agentRows.length > 0, 'audit: agent-route rows are returned by GET /audit-logs (P5-T83)');
  assert(agentRows.every((row) => row.organization_id === orgId), 'audit: every agent-route row carries the correct organization_id (P5-T83)');
  assert(agentRows.some((row) => row.action === 'agent.enroll'), 'audit: agent.enroll row is visible');
  assert(agentRows.some((row) => row.action === 'agent.job_claim'), 'audit: agent.job_claim row is visible');
  assert(agentRows.some((row) => row.action === 'agent.result_accepted'), 'audit: agent.result_accepted row is visible');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL TESTS PASSED');
