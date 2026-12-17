#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 3 NEW tests: T-Q-02 / T-Q-04 / T-Q-05
 * (P5-T57–T59). Written 2026-12-09 under the D-EB-11 batch authorization
 * (owner 2026-12-09 19:23, option (a)). Isolated workspace only. $0.
 * No deploy, no production, no D1, no live external call.
 *
 * None of the three existed as a runnable FULL test anywhere in the phase5
 * workspace: test_wave4a.mjs covers them only partially (§O T-Q-02 layer,
 * §Q T-Q-04 layer sweep, §R T-Q-05 arithmetic). This file is their first
 * full run, written from the spec (P4-T13 lines 246-280; P4-T07 test
 * table lines 231-234):
 *   T-Q-02 — throttle of new jobs at 85%: staged exhaustion through the
 *     router (the scheduler/job-throttle path) + the dispatcher path.
 *   T-Q-04 — ladder order never skipped: staged exhaustion 0 -> 100%
 *     through the router, step-by-step log with usage at each step.
 *   T-Q-05 — agent traffic against the Workers request budget: one
 *     synthetic agent driven through the in-process router over a
 *     simulated 24 h at the specified cadences; dispatched requests
 *     COUNTED (each dispatch = 1 Worker request), not computed.
 *
 * Measurement inputs (filed, not asserted): S-11 (file 08) per-check
 * costs — cloud 9 insertion / 10 steady-state rows, agent 20 / 21;
 * S-5 (file 69) dispatcher verdict 25-49; Round 2 H-03 correction —
 * results 288,000/day (1,000 targets x 288 checks/day at 5-min
 * cadence), total ~1,163,000/day (~11.6x the 100,000 budget).
 *
 * Pass rules and tolerances, stated BEFORE running (never re-graded
 * after seeing numbers):
 *   T-Q-02 — PASS iff at >=85% admitWork reports ladderStep 1 (the
 *     throttle step fires), the Warning: 299 header is present (the user
 *     is told of high usage), non-critical creates are still admitted
 *     (throttle does not refuse — wave4a §O reading), and at 100%
 *     non-critical creates return 503 QUOTA_EXCEEDED. The dispatcher
 *     still creates jobs for due schedules at 85% and 100% (existing
 *     monitoring untouched — Free-Tier §9 step 2).
 *   T-Q-04 — PASS iff the ladder sequence observed through the router is
 *     -1 -> 0 -> 1 -> 6 in order, step 6 never appears before 100%,
 *     step 1 never appears before 85%.
 *   T-Q-05 — PASS iff each MODELLED component matches the H-03 model
 *     exactly (heartbeat 1,440/day; poll 2,880/day; results 1,440/day)
 *     and the planning ceiling recomputed from the MEASURED total falls
 *     inside the ~10-15-agent range. Any request class the model does
 *     not name is reported separately as unmodelled traffic, not folded
 *     into the match (the model names heartbeat + poll + results only).
 *
 * OBSERVE findings recorded in this file (not hidden, not graded):
 *   (a) No queue/delay hook and no throttle-specific message exist in
 *       code: at 85% a non-critical create completes immediately (201)
 *       and the only user-visible signals are the Warning: 299 header
 *       and the GET /usage numbers. Free-Tier §9 step 2's "queued or
 *       delayed" + "New checks are queued ..." message is unimplemented.
 *   (b) No interval-stretch hook exists: ladderStepForFraction never
 *       returns step 2, so the spec's "warn -> throttle -> interval
 *       stretch" sequence is warn -> throttle -> pause in code.
 */
import { MemoryStore } from './memoryStore.mjs';
import { dispatch } from '../src/router.mjs';
import { InMemoryRateLimiter } from '../src/ratelimit.mjs';
import { defaultQuotaConfig, admitWork, ladderStepForFraction } from '../src/quota.mjs';
import { runDispatcherTick } from '../src/scheduler.mjs';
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
function freshDeps(store, quotaOverrides = {}) {
  return { store, rateLimiter: new InMemoryRateLimiter(), quotaConfig: defaultQuotaConfig(quotaOverrides), encryptionKeyAvailable: false, allowedOrigins: [] };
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
function periodStartToday(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
async function setUsageRowsWritten(store, orgId, value, now = Date.now()) {
  const periodStart = periodStartToday(now);
  const id = `use_${orgId}_rows_written_daily_${periodStart}`; // granularity in id (Phase 7 Round 2 D-P7R2-2)
  const existing = await store.get('usage_metrics', id);
  if (existing) await store.update('usage_metrics', id, { value }, orgId);
  else await store.insert('usage_metrics', { id, organization_id: orgId, metric_name: 'rows_written', period_start: periodStart, granularity: 'daily', value, created_at: now, updated_at: now });
  return periodStart;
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

// ---------------------------------------------------------------------------
// 1. T-Q-02 — throttle of new jobs at 85% (staged exhaustion, router +
//    dispatcher path). Quota limit set to 1,000 write-units so the stage
//    fractions are exact (0 / 700 / 850 / 1,000).
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store, { orgWriteUnitsPerDay: 1000 });
  const token = await registerLogin(deps, 'r3-tq02@example.com');
  const orgId = await makeOrg(deps, token, 'Org R3-TQ02');
  const cfg = deps.quotaConfig;

  const stages = [
    { used: 0, frac: '0%', step: -1, warn: false, createStatus: 201 },
    { used: 700, frac: '70%', step: 0, warn: true, createStatus: 201 },
    { used: 850, frac: '85%', step: 1, warn: true, createStatus: 429 }, // Phase 8 Round 3 D-P7R2-4: throttle consumer delays new work
    // 100%: the 503 refusal path — the Warning header is asserted only on
    // admitted responses (see OBSERVE below: the 503 path omits it).
    { used: 1000, frac: '100%', step: 6, warn: null, createStatus: 503 },
  ];
  for (const st of stages) {
    await setUsageRowsWritten(store, orgId, st.used);
    const d = admitWork({ used: st.used, limit: 1000 }, { config: cfg });
    eq(d.ladderStep, st.step, `T-Q-02(layer): at ${st.frac} admitWork reports ladderStep ${st.step}`);
    const r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: `T-${st.used}`, target_kind: 'website', address: 'https://example.com' } });
    eq(r.status, st.createStatus, `T-Q-02(HTTP): non-critical create at ${st.frac} returns ${st.createStatus}`);
    if (st.warn !== null) eq(r.headers?.Warning !== undefined, st.warn, `T-Q-02(HTTP): Warning: 299 header ${st.warn ? 'present' : 'absent'} at ${st.frac}`);
    if (st.createStatus === 503) {
      eq(r.body?.error?.code, 'QUOTA_EXCEEDED', 'T-Q-02(HTTP): 503 at 100% carries code QUOTA_EXCEEDED');
      assert(r.headers?.['Retry-After'] !== undefined, 'T-Q-02(HTTP): 503 at 100% carries Retry-After');
      observe(`T-Q-02: the 503 QUOTA_EXCEEDED response at 100% does NOT carry the Warning: 299 header (router.mjs step 6 early-returns before the warnHeader is attached; the quota signal on the refusal path is the 503 + QUOTA_EXCEEDED + Retry-After). Recorded, not graded — the Warning-header rule (API §8, >=70%) is asserted on admitted responses only.`);
    }
    console.log(`EVIDENCE T-Q-02 stage ${st.frac}: used=${st.used}/1000 ladderStep=${d.ladderStep} create=${r.status} warning=${r.headers?.Warning !== undefined}`);
  }
  // The user is told via GET /usage as well (rows_written_today + limits).
  await setUsageRowsWritten(store, orgId, 850);
  const usage = await call(deps, 'GET', `/api/v1/organizations/${orgId}/usage`, { token });
  eq(usage.status, 200, 'T-Q-02(HTTP): GET /usage at 85% returns 200');
  eq(usage.body?.usage?.rows_written_today, 850, 'T-Q-02(HTTP): GET /usage at 85% reports rows_written_today 850');

  // Scheduler path: the dispatcher creates jobs for due schedules at 85%
  // AND at 100% (existing monitoring untouched — Free-Tier §9 step 2).
  await store.insert('monitoring_targets', { id: 'tgt_tq02', organization_id: orgId, name: 'T', target_kind: 'website', address: 'https://example.com', created_at: Date.now(), updated_at: Date.now() });
  await store.insert('monitoring_checks', { id: 'chk_tq02', organization_id: orgId, project_id: null, target_id: 'tgt_tq02', name: 'Ping', check_type: 'icmp_ping', probe_source: 'local_agent', interval_seconds: 300, enabled: 1, timeout_ms: 10000, created_at: Date.now(), updated_at: Date.now() });
  await store.insert('monitoring_schedules', { id: 'sch_tq02', organization_id: orgId, check_id: 'chk_tq02', interval_seconds: 300, enabled: 1, next_run_at: Date.now() - 1000, last_run_at: null, last_job_id: null, created_at: Date.now(), updated_at: Date.now() });
  await setUsageRowsWritten(store, orgId, 850);
  let tick = await runDispatcherTick(store, { now: Date.now(), orgId });
  eq(tick.created, 1, 'T-Q-02(scheduler): dispatcher creates 1 job for the due schedule at 85% usage (existing monitoring untouched)');
  await setUsageRowsWritten(store, orgId, 1000);
  await store.update('monitoring_schedules', 'sch_tq02', { next_run_at: Date.now() - 1000 }, orgId);
  tick = await runDispatcherTick(store, { now: Date.now(), orgId });
  eq(tick.created, 1, 'T-Q-02(scheduler): dispatcher still creates 1 job for the due schedule at 100% usage (existing monitoring untouched; only new on-demand work pauses)');
  observe('T-Q-02: Phase 8 Round 3 (D-P7R2-4) wired the throttle consumer — at 85% the non-critical create is delayed 429 QUOTA_THROTTLED with Retry-After and the spec message; existing scheduled monitoring continues (dispatcher still creates due jobs).');
}

// ---------------------------------------------------------------------------
// 2. T-Q-04 — ladder order is never skipped (staged exhaustion 0 -> 100%
//    through the router; step-by-step log with usage at each step).
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store, { orgWriteUnitsPerDay: 1000 });
  const token = await registerLogin(deps, 'r3-tq04@example.com');
  const orgId = await makeOrg(deps, token, 'Org R3-TQ04');
  const cfg = deps.quotaConfig;

  const sweep = [0, 690, 700, 840, 850, 990, 1000];
  const expectedSteps = [-1, -1, 0, 0, 1, 1, 6];
  const seen = [];
  for (let i = 0; i < sweep.length; i++) {
    await setUsageRowsWritten(store, orgId, sweep[i]);
    const step = ladderStepForFraction(sweep[i] / 1000, cfg);
    seen.push(step);
    eq(step, expectedSteps[i], `T-Q-04(staged): at ${sweep[i] / 10}% the ladder step is ${expectedSteps[i]}`);
    const r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token, body: { name: `T-${sweep[i]}`, target_kind: 'website', address: 'https://example.com' } });
    const want = sweep[i] >= 1000 ? 503 : sweep[i] >= 850 ? 429 : 201; // Phase 8 Round 3 D-P7R2-4 throttle consumer
    eq(r.status, want, `T-Q-04(staged): non-critical create at ${sweep[i] / 10}% returns ${want}`);
    console.log(`EVIDENCE T-Q-04 stage ${sweep[i] / 10}%: ladderStep=${step} create=${r.status}`);
  }
  eq(seen.join(','), '-1,-1,0,0,1,1,6', 'T-Q-04(staged): step sequence is -1 -> 0 -> 1 -> 6 in order, never jumping');
  assert(!seen.slice(0, 6).includes(6), 'T-Q-04(staged): step 6 (pause) never appears before 100%');
  assert(!seen.slice(0, 4).includes(1), 'T-Q-04(staged): step 1 (throttle) never appears before 85%');
  observe('T-Q-04: no interval-stretch hook exists in code — ladderStepForFraction never returns step 2, so the spec\'s "warn -> throttle -> interval stretch" sequence is warn -> throttle -> pause as implemented. The "never jumping" reading applied here is the wave4a §Q reading: no step appears out of order and pause appears only at 100%.');
}

// ---------------------------------------------------------------------------
// 3. T-Q-05 — agent traffic against the Workers request budget.
//    One synthetic agent, 5 icmp_ping checks at 5-min cadence (5 targets),
//    driven through the in-process router over a simulated 24 h with a
//    virtual clock (global Date.now override; dispatch reads Date.now()).
//    Every dispatch inside the window is COUNTED as 1 Worker request.
//    Model (H-03): heartbeat 60 s = 1,440/day; poll 30 s = 2,880/day;
//    results immediate = 1,440/day (5 targets x 288 checks/day); total
//    5,760 req/day/agent; ceiling floor(100,000 / 5,760) = 17 agents.
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const deps = freshDeps(store);
  const tokenA = await registerLogin(deps, 'r3-tq05-a@example.com');
  const orgId = await makeOrg(deps, tokenA, 'Org R3-TQ05');
  // 5 targets + 5 icmp_ping checks (local_agent), one agent.
  const checkIds = [];
  for (let i = 0; i < 5; i++) {
    let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/targets`, { token: tokenA, body: { name: `T${i}`, target_kind: 'website', address: 'https://example.com' } });
    const targetId = r.body.target.id;
    r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/checks`, { token: tokenA, body: { name: `Ping${i}`, check_type: 'icmp_ping', probe_source: 'local_agent', target_id: targetId } });
    checkIds.push(r.body.check.id);
  }
  let r = await call(deps, 'POST', `/api/v1/organizations/${orgId}/agents`, { token: tokenA, body: { name: 'Laptop', os: 'windows' } });
  const agentId = r.body.agent.id;
  const enrollmentToken = r.body.enrollment_token;
  const deviceFingerprint = 'fp-round3-tq05-1';
  r = await call(deps, 'POST', '/api/v1/agents/enroll', { body: { enrollment_token: enrollmentToken, device_fingerprint: deviceFingerprint, hostname: 'LAPTOP-1', os: 'windows', agent_version: '0.1.0', agent_id: agentId } });
  const agentSecret = r.body.agent_secret;
  let agentToken = r.body.session_token;
  const fingerprintHash = await sha256Hex(deviceFingerprint);
  const secretHash = await sha256Hex(agentSecret);
  r = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: { agent_version: '0.1.0' } });
  agentToken = r.body.session_token;

  // Schedules due at T0, 5-min intervals. Seeded directly (the scheduler
  // test's own seeding pattern); the dispatcher creates the jobs.
  // T0 is the REAL setup time floored to the minute: the virtual clock
  // must start at (not 13 h before) the setup timestamps, or the
  // sliding-window limiter counts the future-dated setup heartbeat entry
  // (InMemoryRateLimiter.check keeps every t > now - windowMs, with no
  // t <= now guard) and 429s every heartbeat until virtual now passes
  // the real setup time. All timestamps share one clock in production;
  // the virtual day starts at setup time here for the same reason.
  // T0 is the NEXT minute boundary after setup: the setup heartbeat
  // itself lands inside the minute starting at floor(realNow), so
  // starting the virtual day there would 429 exactly the first virtual
  // heartbeat (1 prior event in its 60 s window).
  const realNow0 = Date.now();
  const T0 = (Math.floor(realNow0 / 60000) + 1) * 60000;
  for (let i = 0; i < 5; i++) {
    await store.insert('monitoring_schedules', { id: `sch_tq05_${i}`, organization_id: orgId, check_id: checkIds[i], interval_seconds: 300, enabled: 1, next_run_at: T0, last_run_at: null, last_job_id: null, created_at: T0, updated_at: T0 });
  }

  const realNow = Date.now;
  let virtualNow = T0;
  Date.now = () => virtualNow;
  const counts = { heartbeat: 0, poll: 0, claim: 0, submit: 0, non2xx: 0 };
  try {
    for (let step = 0; step < 288; step++) {
      // 5-min boundary: the dispatcher creates one job per due schedule.
      const tick = await runDispatcherTick(store, { now: virtualNow, orgId });
      if (tick.created !== 5) throw new Error(`dispatcher tick at step ${step} created ${tick.created} jobs, expected 5`);
      for (let k = 0; k < 10; k++) {
        virtualNow += 30000; // 30 s poll cadence
        if ((virtualNow - T0) % 60000 === 0) {
          const hb = await call(deps, 'POST', '/api/v1/agents/heartbeat', { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: { agent_version: '0.1.0' } });
          counts.heartbeat += 1;
          if (hb.status !== 200) counts.non2xx += 1;
          else agentToken = hb.body.session_token; // rolling 1 h token
        }
        const poll = await call(deps, 'GET', '/api/v1/agents/jobs', { agentToken, headers: { 'x-agent-device': fingerprintHash } });
        counts.poll += 1;
        if (poll.status !== 200) { counts.non2xx += 1; continue; }
        for (const job of poll.body?.items || []) {
          const claim = await call(deps, 'POST', `/api/v1/agents/jobs/${job.id}/claim`, { agentToken, headers: { 'x-agent-device': fingerprintHash }, body: {} });
          counts.claim += 1;
          if (claim.status !== 200) { counts.non2xx += 1; continue; }
          const resultBody = baseResult();
          const sig = await signResult(agentSecret, resultBody);
          const sub = await call(deps, 'POST', '/api/v1/agents/results', {
            agentToken, headers: { 'x-agent-device': fingerprintHash, 'x-result-signature': sig },
            body: { job_id: job.id, result: resultBody },
          });
          counts.submit += 1;
          if (sub.status !== 201) counts.non2xx += 1;
        }
      }
      if ((step + 1) % 48 === 0) console.log(`T-Q-05 progress: ${step + 1}/288 steps (virtual ${new Date(virtualNow).toISOString()}) counts=${JSON.stringify(counts)}`);
    }
  } finally {
    Date.now = realNow;
  }
  const total = counts.heartbeat + counts.poll + counts.claim + counts.submit;
  const modelled = counts.heartbeat + counts.poll + counts.submit;
  console.log(`EVIDENCE T-Q-05 measured counts (24 h simulated): heartbeat=${counts.heartbeat} poll=${counts.poll} claim=${counts.claim} submit(results)=${counts.submit} non2xx=${counts.non2xx} total=${total} modelledTotal=${modelled}`);
  eq(counts.heartbeat, 1440, 'T-Q-05(measured): heartbeat 60 s = 1,440 req/day (model exact)');
  eq(counts.poll, 2880, 'T-Q-05(measured): poll 30 s = 2,880 req/day (model exact)');
  eq(counts.submit, 1440, 'T-Q-05(measured): results immediate = 1,440 req/day for 5 targets at 5-min cadence (model exact)');
  eq(modelled, 5760, 'T-Q-05(measured): modelled components total 5,760 req/day/agent (model exact)');
  eq(counts.non2xx, 0, 'T-Q-05(measured): 0 non-2xx responses in the window (cadences stay inside the enforced rate classes)');
  eq(await store.count('monitoring_results', { organization_id: orgId }), 1440, 'T-Q-05(measured): exactly 1,440 monitoring_results rows stored (one per job)');
  const ceilingMeasured = Math.floor(100000 / total);
  const ceilingModel = Math.floor(100000 / 5760);
  console.log(`EVIDENCE T-Q-05 ceilings: measured-total ${total} req/day/agent -> floor(100,000/${total}) = ${ceilingMeasured} agents; model 5,760 -> ${ceilingModel} agents`);
  assert(ceilingMeasured >= 10 && ceilingMeasured <= 15, `T-Q-05(measured): ceiling recomputed from the measured total is ${ceilingMeasured} agents, inside the ~10-15 planning range`);
  observe(`T-Q-05: the H-03 model omits the claim request (1 per job): measured total is ${total} req/day/agent vs the 5,760 model (+${(((total - 5760) / 5760) * 100).toFixed(1)}%), so the true per-agent cost is ${total}/day and the recomputed ceiling is ${ceilingMeasured} agents (model: ${ceilingModel}). The modelled components match exactly; the model itself undercounts by the claim class — a model correction for the fold-in, in the same pattern as the Round 2 H-03 correction (96,000 -> 288,000/day).`);
}

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total.`);
if (failed > 0) {
  console.log(`FAILURES:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
  process.exit(1);
} else {
  console.log('ALL T-Q-02/04/05 TESTS PASSED');
}
