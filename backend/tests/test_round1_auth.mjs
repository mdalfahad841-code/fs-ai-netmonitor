#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 1 auth + picked-fixes test script.
 * Phase 5 engine build, Round 1 (9 Dec 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Covers ONLY the Round 1 picked fixes (register lines 19/21):
 *   G-S4-08 (a) — PBKDF2-SHA256 10,000 iterations [DELEGATED]; lockout
 *     3 consecutive failures -> 30 min; +1s progressive delay (1 s, 2 s).
 *   T-Q-01 Option A — Warning: 299 header threshold 80% -> 70%.
 *   T-Q-06 Option A — per-org caps ANDed with per-user (std:org 600/min,
 *     probe:org 60/hour); agent-poll case 6/min/agent; jobs route mapping.
 *   T-HD-02 Option A — HTTP(S) port allowlist 80/443/8080/8443 enforced
 *     in validateTargetAddress (redirect hops inherit it).
 * Same assert/eq/exit-code pattern as backend/tests/test_backend.mjs.
 * Does NOT test the login handler via dispatch (handlers.mjs belongs to
 * the parent coordinator); the only HTTP check is a successful
 * register+login, which must not depend on failed logins.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch, ROUTES } from '../src/router.mjs';
import { InMemoryRateLimiter, rateLimitCheck, LOCKOUT_UPSERT_SQL, lockoutRowAfterIncrement } from '../src/ratelimit.mjs';
import { hashPassword, verifyPassword, lockoutDecision, progressiveDelayMs, sleep } from '../src/auth.mjs';
import { AUTH, RATE_CLASSES, HTTP_PORT_ALLOWLIST } from '../src/constants.mjs';
import { admitWork, defaultQuotaConfig } from '../src/quota.mjs';
import { validateTargetAddress, validateRedirectHop } from '../src/ssrf.mjs';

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
// 1. G-S4-08 (a): PBKDF2 10,000 iterations [DELEGATED]
// ---------------------------------------------------------------------------
{
  eq(AUTH.PBKDF2_ITERATIONS, 10000, 'G-S4-08 (a): PBKDF2_ITERATIONS === 10000 [DELEGATED]');
  const hash = await hashPassword('correct horse battery staple');
  assert(await verifyPassword('correct horse battery staple', hash), 'PBKDF2 round-trips at 10,000 iterations');
  assert(!(await verifyPassword('wrong password', hash)), 'PBKDF2 rejects a wrong password at 10,000 iterations');
  eq(hash.split('$')[1], '10000', 'stored hash format records 10000 iterations');
  eq(AUTH.FAILED_LOGINS_BEFORE_LOCKOUT, 3, 'G-S4-08 (a): FAILED_LOGINS_BEFORE_LOCKOUT === 3 [DELEGATED]');
  eq(AUTH.LOCKOUT_MS, 30 * 60 * 1000, 'G-S4-08 (a): LOCKOUT_MS === 30 minutes [DELEGATED]');
}

// ---------------------------------------------------------------------------
// 2. G-S4-08 (a): lockout decision + progressive delay + D1 row shape
// ---------------------------------------------------------------------------
{
  eq(lockoutDecision({ consecutiveFailures: 2, lockedUntilMs: null }), 'lock-now', "lockoutDecision: 2 failures -> 'lock-now' (this failure is the 3rd)");
  eq(lockoutDecision({ consecutiveFailures: 1, lockedUntilMs: null }), 'allow', "lockoutDecision: 1 failure -> 'allow'");
  eq(lockoutDecision({ consecutiveFailures: 0, lockedUntilMs: Date.now() + 1000 }), 'locked', 'lockoutDecision: locked account stays locked');
  eq(lockoutDecision({ consecutiveFailures: 1, lockedUntilMs: null }), 'allow', "lockoutDecision: 1 failure is not the lockout threshold");
  eq(progressiveDelayMs(1), 1000, 'progressiveDelayMs: 1 failure -> 1000 ms');
  eq(progressiveDelayMs(2), 2000, 'progressiveDelayMs: 2 failures -> 2000 ms');
  eq(progressiveDelayMs(3), 0, 'progressiveDelayMs: 3 failures -> 0 (lockout instead)');
  eq(progressiveDelayMs(4), 0, 'progressiveDelayMs: 4 failures -> 0 (lockout instead)');
  const now = Date.now();
  const row3 = lockoutRowAfterIncrement({ consecutive_failures: 2, locked_until: null }, now);
  eq(row3.consecutiveFailures, 3, 'lockoutRowAfterIncrement: 2 failures -> 3 consecutive failures');
  eq(row3.lockedUntilMs, now + 30 * 60 * 1000, 'lockoutRowAfterIncrement: 2 failures -> lockedUntil = now + 30 min');
  const row2 = lockoutRowAfterIncrement({ consecutive_failures: 1, locked_until: null }, now);
  eq(row2.consecutiveFailures, 2, 'lockoutRowAfterIncrement: 1 failure -> 2 consecutive failures');
  eq(row2.lockedUntilMs, null, 'lockoutRowAfterIncrement: 1 failure -> lockedUntil null');
  assert(LOCKOUT_UPSERT_SQL.includes('>= 3'), "LOCKOUT_UPSERT_SQL contains '>= 3'");
  assert(!LOCKOUT_UPSERT_SQL.includes('>= 5'), "LOCKOUT_UPSERT_SQL no longer contains '>= 5'");
  const t0 = Date.now();
  await sleep(25);
  assert(Date.now() - t0 >= 20, 'sleep(ms) resolves after the delay');
  assert(typeof sleep(0).then === 'function', 'sleep(ms) returns a Promise');
}

// ---------------------------------------------------------------------------
// 3. T-Q-06 Option A: per-org caps ANDed with per-user; agent-poll case
// ---------------------------------------------------------------------------
{
  // Standard org cap: 5 users x 120 calls with the SAME orgId = 600 org
  // calls; the 6th user is refused by the org cap (identities carry orgId).
  const limiter = new InMemoryRateLimiter();
  const orgId = 'org_shared';
  let refused = 0;
  for (let u = 1; u <= 5; u++) {
    for (let i = 0; i < 120; i++) {
      const r = rateLimitCheck(limiter, 'standard', { userId: `user_${u}`, orgId });
      if (!r.allowed) refused += 1;
    }
  }
  eq(refused, 0, 'standard org cap: 5 users x 120 calls with same orgId all allowed (600 = org cap)');
  const sixth = rateLimitCheck(limiter, 'standard', { userId: 'user_6', orgId });
  assert(!sixth.allowed, 'standard org cap: 6th user refused by the org cap (601st org call)');
  eq(sixth.limit, RATE_CLASSES.standard.perMinutePerOrg, 'standard org cap: refusal carries the org limit (600)');

  // Org cap skipped when the identity carries no orgId.
  const noOrgLimiter = new InMemoryRateLimiter();
  let noOrgRefused = 0;
  for (let u = 1; u <= 6; u++) {
    for (let i = 0; i < 120; i++) {
      if (!rateLimitCheck(noOrgLimiter, 'standard', { userId: `user_${u}` }).allowed) noOrgRefused += 1;
    }
  }
  eq(noOrgRefused, 0, 'standard org cap: skipped when identity has no orgId (per-user caps only)');

  // Probe org cap: 6 users x 10 with same orgId = 60 org calls/hour;
  // the 7th user is refused by the org cap.
  const probeLimiter = new InMemoryRateLimiter();
  let probeRefused = 0;
  for (let u = 1; u <= 6; u++) {
    for (let i = 0; i < 10; i++) {
      if (!rateLimitCheck(probeLimiter, 'probe', { userId: `user_${u}`, orgId }).allowed) probeRefused += 1;
    }
  }
  eq(probeRefused, 0, 'probe org cap: 6 users x 10 with same orgId all allowed (60 = org cap)');
  const seventh = rateLimitCheck(probeLimiter, 'probe', { userId: 'user_7', orgId });
  assert(!seventh.allowed, 'probe org cap: 7th user refused by the org cap (61st org call)');
  eq(seventh.limit, RATE_CLASSES.probe.perHourPerOrg, 'probe org cap: refusal carries the org limit (60)');

  // Agent-poll case: 6 allowed, 7th refused with limit 6.
  const pollLimiter = new InMemoryRateLimiter();
  let pollAllowed = 0;
  for (let i = 0; i < 6; i++) {
    if (rateLimitCheck(pollLimiter, 'agent-poll', { agentId: 'agent_1' }).allowed) pollAllowed += 1;
  }
  eq(pollAllowed, 6, 'agent-poll: 6 calls allowed per agent per minute');
  const poll7 = rateLimitCheck(pollLimiter, 'agent-poll', { agentId: 'agent_1' });
  assert(!poll7.allowed, 'agent-poll: 7th call refused');
  eq(poll7.limit, 6, 'agent-poll: refusal limit is 6');
  eq(RATE_CLASSES.agent.agentPollPerMinutePerAgent, 6, 'RATE_CLASSES.agent.agentPollPerMinutePerAgent === 6 [DELEGATED]');
  // A different agent has its own bucket.
  assert(rateLimitCheck(pollLimiter, 'agent-poll', { agentId: 'agent_2' }).allowed, 'agent-poll: per-agent buckets are independent');
}

// ---------------------------------------------------------------------------
// 4. T-Q-06 Option A: router route table — GET /api/v1/agents/jobs
// ---------------------------------------------------------------------------
{
  const jobsRoute = ROUTES.find((r) => r.method === 'GET' && r.path === '/api/v1/agents/jobs');
  eq(jobsRoute?.rate, 'agent-poll', "router: GET /api/v1/agents/jobs rate === 'agent-poll'");
}

// ---------------------------------------------------------------------------
// 5. T-Q-01 Option A: Warning: 299 header threshold 70%
// ---------------------------------------------------------------------------
{
  const cfg = defaultQuotaConfig();
  const at70 = admitWork({ used: 700, limit: 1000 }, { isCritical: false, config: cfg });
  assert(at70.admit && at70.warnHeader, 'admitWork: warnHeader true at 70%');
  const below70 = admitWork({ used: 699, limit: 1000 }, { isCritical: false, config: cfg });
  assert(below70.admit && !below70.warnHeader, 'admitWork: warnHeader false at 69.9%');
}

// ---------------------------------------------------------------------------
// 6. T-HD-02 Option A: HTTP(S) port allowlist in validateTargetAddress
// ---------------------------------------------------------------------------
{
  eq(JSON.stringify(HTTP_PORT_ALLOWLIST), JSON.stringify([80, 443, 8080, 8443]), 'HTTP_PORT_ALLOWLIST === [80, 443, 8080, 8443] [DELEGATED]');
  for (const port of [2375, 6379, 9200]) {
    const r = await validateTargetAddress({ address: `https://example.com:${port}/health`, resolve: null });
    assert(!r.ok && r.code === 'SSRF_BLOCKED', `validateTargetAddress blocks :${port}`);
    assert(r.detailReason.includes(`port ${port} is not allowed for HTTP(S) targets (allowed: 80, 443, 8080, 8443)`) && !r.reason.includes('allowlist'), `validateTargetAddress :${port} detailReason names the allowlist, external reason generic`);
  }
  for (const addr of ['https://example.com:8080/health', 'https://example.com:8443/health', 'https://example.com/health', 'http://example.com:80/health', 'https://example.com:443/health']) {
    const r = await validateTargetAddress({ address: addr, resolve: async () => ['93.184.216.34'] });
    assert(r.ok, `validateTargetAddress allows ${addr}`);
  }
  const hop = await validateRedirectHop('https://example.com:6379/redirect', null);
  assert(!hop.ok && hop.code === 'SSRF_BLOCKED', 'validateRedirectHop to :6379 is blocked (inherits validateTargetAddress)');
  const hopOk = await validateRedirectHop('https://example.com:8080/next', async () => ['93.184.216.34']);
  assert(hopOk.ok, 'validateRedirectHop to :8080 is allowed');
}

// ---------------------------------------------------------------------------
// 7. HTTP smoke: successful register + login (no failed-login dependence)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(), encryptionKeyAvailable: false, allowedOrigins: [] };
  const CSRF = { 'x-requested-with': 'FS-AI-NetMonitor' };
  let r = await dispatch(deps, { method: 'POST', pathname: '/api/v1/auth/register', headers: { ...CSRF }, body: { email: 'round1@example.com', password: 'correct horse battery staple', display_name: 'Round 1' }, ip: '127.0.0.1' });
  eq(r.status, 201, 'HTTP: register returns 201 (10,000-iteration hash)');
  r = await dispatch(deps, { method: 'POST', pathname: '/api/v1/auth/login', headers: { ...CSRF }, body: { email: 'round1@example.com', password: 'correct horse battery staple' }, ip: '127.0.0.1' });
  eq(r.status, 200, 'HTTP: login returns 200 with the 10,000-iteration hash');
  assert(typeof r.body.token === 'string' && r.body.token.length > 0, 'HTTP: login returns a token');
}

console.log(`\n${passed} passed, ${failed} failed${failed ? ` — FAILURES: ${failures.join('; ')}` : ''}`);
process.exit(failed ? 1 : 0);
