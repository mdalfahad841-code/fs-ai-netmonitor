#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 1 scheduler + job lifecycle tests (Phase 5).
 * Phase 5 engine build, Round 1 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. No D1 database, no wrangler command.
 *
 * Exercises scheduler.mjs (backoff, claimability, retry-in-place
 * transition, dispatcher tick) against the in-memory test store
 * (tests/memoryStore.mjs — test-only, never production), plus the
 * listDueSchedules ordering/org-scoping and the attempt_index column
 * (D-EB-10 (a)) in d1Store.mjs insertSql. Every assertion prints
 * PASS/FAIL; the process exits non-zero on any failure.
 * Does NOT test handlers (agentFailJob/claim/list/submit) — the parent
 * coordinator owns those — and does NOT test the login/auth path.
 */
import { MemoryStore } from './memoryStore.mjs';
import { BACKOFF_MS, backoffDelayMs, isClaimable, retryTransition, runDispatcherTick } from '../src/scheduler.mjs';
import { insertSql } from '../src/d1Store.mjs';
import { JOB_STATUSES } from '../src/validate.mjs';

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
function deepEq(a, b, label) {
  assert(JSON.stringify(a) === JSON.stringify(b), label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

const NOW = 1_700_000_000_000;
const ORG = 'org_1';
const ORG2 = 'org_2';

// ---------------------------------------------------------------------------
// 1. Backoff schedule (Engine §5.3: 30 s / 2 min / 5 min)
// ---------------------------------------------------------------------------
deepEq(BACKOFF_MS, [30000, 120000, 300000], 'BACKOFF_MS is [30s, 2min, 5min]');
eq(backoffDelayMs(1), 30000, 'backoffDelayMs(1) = 30 s');
eq(backoffDelayMs(2), 120000, 'backoffDelayMs(2) = 2 min');
eq(backoffDelayMs(3), 300000, 'backoffDelayMs(3) = 5 min');
eq(backoffDelayMs(0), null, 'backoffDelayMs(0) = null (no failure yet)');
eq(backoffDelayMs(-1), null, 'backoffDelayMs(-1) = null');
eq(backoffDelayMs(4), null, 'backoffDelayMs(4) = null (no 4th backoff step)');

// ---------------------------------------------------------------------------
// 2. Claimability (P5-T104 Option A: claimable only after
//    updated_at + backoff[retry_count - 1])
// ---------------------------------------------------------------------------
{
  const fresh = { status: 'scheduled', retry_count: 0, updated_at: NOW };
  assert(isClaimable(fresh, NOW), 'fresh scheduled job is claimable');
  const queued = { status: 'queued', retry_count: 0, updated_at: NOW };
  assert(isClaimable(queued, NOW), 'queued job is claimable (valid stored status, Engine §5.1)');
  const retry1 = { status: 'scheduled', retry_count: 1, updated_at: NOW };
  assert(!isClaimable(retry1, NOW + 29999), 'retry_count 1 NOT claimable 1 ms before the 30 s backoff');
  assert(isClaimable(retry1, NOW + 30000), 'retry_count 1 claimable exactly at the 30 s backoff');
  const retry2 = { status: 'scheduled', retry_count: 2, updated_at: NOW };
  assert(!isClaimable(retry2, NOW + 119999), 'retry_count 2 NOT claimable 1 ms before the 2 min backoff');
  assert(isClaimable(retry2, NOW + 120000), 'retry_count 2 claimable exactly at the 2 min backoff');
  // NOTE (audit F-1, Round 1): a scheduled job with retry_count 3 cannot
  // arise through retryTransition with the default max_retries 3 — the 3rd
  // failure is terminal (failed). These two assertions pin isClaimable's
  // boundary behaviour for the 5-min step (backoffDelayMs(3) = 300,000
  // ms), which gates a claim only if a job carries max_retries > 3. The
  // helper is correct; the reachable schedule with default max_retries 3
  // is 30 s / 2 min only.
  const retry3 = { status: 'scheduled', retry_count: 3, updated_at: NOW };
  assert(!isClaimable(retry3, NOW + 299999), 'retry_count 3 NOT claimable 1 ms before the 5 min backoff');
  assert(isClaimable(retry3, NOW + 300000), 'retry_count 3 claimable exactly at the 5 min backoff');
  const failedJob = { status: 'failed', retry_count: 3, updated_at: NOW };
  assert(!isClaimable(failedJob, NOW + 300000), 'terminal-failed job is NOT claimable');
  const claimed = { status: 'claimed', retry_count: 0, updated_at: NOW };
  assert(!isClaimable(claimed, NOW), 'claimed job is NOT claimable');
  const running = { status: 'running', retry_count: 0, updated_at: NOW };
  assert(!isClaimable(running, NOW), 'running job is NOT claimable');
}

// ---------------------------------------------------------------------------
// 3. Retry transition (P5-T104 Option A, retry in place; D-EB-9 (a):
//    terminal at retry_count = max_retries, DEFAULT 3)
// ---------------------------------------------------------------------------
{
  const t1 = retryTransition({ retry_count: 0, max_retries: 3 }, NOW);
  eq(t1.terminal, false, 'retryTransition: 1st retry is non-terminal');
  deepEq(
    t1.patch,
    { status: 'scheduled', retry_count: 1, lease_expires_at: null, agent_id: null, claimed_at: null, updated_at: NOW },
    'retryTransition: non-terminal patch fields exactly (lease/agent/claimed nulled, no completed_at)',
  );
  assert(!('completed_at' in t1.patch), 'retryTransition: non-terminal patch sets NO completed_at');
  assert(!('result_summary_json' in t1.patch), 'retryTransition: non-terminal patch leaves result_summary_json untouched');
  const t2 = retryTransition({ retry_count: 1, max_retries: 3 }, NOW);
  eq(t2.terminal, false, 'retryTransition: 2nd retry is non-terminal');
  eq(t2.patch.retry_count, 2, 'retryTransition: 2nd retry sets retry_count 2');
  const t3 = retryTransition({ retry_count: 2, max_retries: 3 }, NOW);
  eq(t3.terminal, true, 'retryTransition: 3rd retry is terminal at max_retries 3');
  deepEq(
    t3.patch,
    { status: 'failed', retry_count: 3, completed_at: NOW, updated_at: NOW },
    'retryTransition: terminal patch fields exactly (failed + completed_at set)',
  );
  const custom1 = retryTransition({ retry_count: 0, max_retries: 1 }, NOW);
  eq(custom1.terminal, true, 'retryTransition: custom max_retries 1 is terminal on the 1st retry');
  const custom5 = retryTransition({ retry_count: 2, max_retries: 5 }, NOW);
  eq(custom5.terminal, false, 'retryTransition: custom max_retries 5 is non-terminal at retry_count 3');
  eq(custom5.patch.status, 'scheduled', 'retryTransition: custom max_retries 5 retries to scheduled');
  const noMax = retryTransition({ retry_count: 2 }, NOW);
  eq(noMax.terminal, true, 'retryTransition: missing max_retries defaults to 3 (terminal at 3)');
}

// ---------------------------------------------------------------------------
// 4. JOB_STATUSES no longer contains 'retry' (P5-T104 pick)
// ---------------------------------------------------------------------------
assert(!JOB_STATUSES.includes('retry'), "JOB_STATUSES drops 'retry' (P5-T104 pick)");
assert(JOB_STATUSES.includes('scheduled') && JOB_STATUSES.includes('failed'), 'JOB_STATUSES keeps scheduled/failed');

// ---------------------------------------------------------------------------
// Helpers: seed a check + schedule into a MemoryStore
// ---------------------------------------------------------------------------
async function seedCheck(store, { checkId, orgId = ORG, enabled = 1, interval = 300, targetId = 'tgt_1', checkType = 'http_status', probeSource = 'local_agent' }) {
  await store.insert('monitoring_checks', {
    id: checkId, organization_id: orgId, project_id: null, target_id: targetId,
    name: `check ${checkId}`, check_type: checkType, probe_source: probeSource,
    interval_seconds: interval, enabled, timeout_ms: 10000, created_at: NOW, updated_at: NOW,
  });
  return checkId;
}
async function seedSchedule(store, { schedId, checkId, orgId = ORG, enabled = 1, interval = 300, nextRunAt = NOW - 1000 }) {
  await store.insert('monitoring_schedules', {
    id: schedId, organization_id: orgId, check_id: checkId, interval_seconds: interval,
    enabled, next_run_at: nextRunAt, last_run_at: null, last_job_id: null,
    created_at: NOW, updated_at: NOW,
  });
  return schedId;
}

// ---------------------------------------------------------------------------
// 5. Dispatcher tick: creates jobs for due schedules only, advances
//    next_run_at by exactly interval_seconds
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedCheck(store, { checkId: 'chk_due' });
  await seedSchedule(store, { schedId: 'sch_due', checkId: 'chk_due', nextRunAt: NOW - 5000 });
  await seedCheck(store, { checkId: 'chk_future' });
  await seedSchedule(store, { schedId: 'sch_future', checkId: 'chk_future', nextRunAt: NOW + 60000 });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  deepEq(res, { created: 1, reaped: 0, skipped: 0, dueRemaining: 0, paused: 0, scanRejected: 0, disabledSchedules: 0 }, 'tick creates exactly 1 job for the 1 due schedule');
  const jobs = await store.list('agent_jobs', { organization_id: ORG });
  eq(jobs.length, 1, 'exactly 1 job row exists after the tick');
  const job = jobs[0];
  eq(job.status, 'scheduled', 'created job is scheduled');
  eq(job.job_type, 'http_status', 'created job_type comes from the check');
  eq(job.check_id, 'chk_due', 'created job links the due check');
  eq(job.retry_count, 0, 'created job retry_count is 0');
  eq(job.max_retries, 3, 'created job max_retries is 3');
  assert(typeof job.idempotency_key === 'string' && job.idempotency_key.startsWith('job_'), 'created job has a generated job_ idempotency key');
  eq(job.created_at, NOW, 'created job created_at is the tick time');
  eq(job.updated_at, NOW, 'created job updated_at is the tick time');
  const sched = await store.get('monitoring_schedules', 'sch_due', ORG);
  eq(sched.next_run_at, NOW + 300 * 1000, 'due schedule next_run_at advances by exactly interval_seconds');
  eq(sched.last_run_at, NOW, 'due schedule last_run_at is the tick time');
  eq(sched.last_job_id, job.id, 'due schedule last_job_id is the created job');
  const future = await store.get('monitoring_schedules', 'sch_future', ORG);
  eq(future.next_run_at, NOW + 60000, 'not-yet-due schedule next_run_at is untouched');
  eq(future.last_job_id, null, 'not-yet-due schedule has no job');
}

// ---------------------------------------------------------------------------
// 6. Dispatcher tick: budget respected, dueRemaining reported; schedules
//    with disabled / missing checks are disabled, not advanced
//    (2026-12-18 lag self-heal; was skip-forever before)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  for (let i = 0; i < 12; i++) {
    await seedCheck(store, { checkId: `chk_b${i}` });
    await seedSchedule(store, { schedId: `sch_b${i}`, checkId: `chk_b${i}`, nextRunAt: NOW - (12 - i) * 1000 });
  }
  const res = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  eq(res.created, 10, 'budget 10 creates exactly 10 jobs from 12 due schedules');
  eq(res.dueRemaining, 1, 'dueRemaining reports 1 seen beyond the budget (budget+1 fetch caps what is seen)');
  const left = await store.listDueSchedules(ORG, NOW, 10);
  eq(left.length, 2, 'the 2 over-budget schedules are still due after the tick');
  assert(left.every((s) => s.next_run_at === NOW - 1000 || s.next_run_at === NOW - 2000), 'the 2 left due are the newest (oldest-first order)');
  const leftSched = await store.get('monitoring_schedules', 'sch_b11', ORG);
  eq(leftSched.next_run_at, NOW - 1000, 'over-budget schedule next_run_at is NOT advanced');
}
{
  const store = new MemoryStore();
  await seedCheck(store, { checkId: 'chk_off', enabled: 0 });
  await seedSchedule(store, { schedId: 'sch_off', checkId: 'chk_off', nextRunAt: NOW - 1000 });
  await seedSchedule(store, { schedId: 'sch_gone', checkId: 'chk_missing', nextRunAt: NOW - 1000 });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(res.created, 0, 'disabled/missing checks create no jobs');
  // 2026-12-18 lag self-heal: disabled AND missing checks now disable
  // their schedule (counted in disabledSchedules, not skipped) instead
  // of freezing due forever; next_run_at still NOT advanced.
  eq(res.skipped, 0, 'disabled/missing repairs are not counted as skipped (2026-12-18)');
  eq(res.disabledSchedules, 2, 'disabled + missing schedules both disabled by the tick (2026-12-18)');
  eq((await store.get('monitoring_schedules', 'sch_off', ORG)).enabled, 0, 'disabled check schedule is disabled');
  eq((await store.get('monitoring_schedules', 'sch_gone', ORG)).enabled, 0, 'missing check schedule is disabled');
  eq((await store.get('monitoring_schedules', 'sch_off', ORG)).next_run_at, NOW - 1000, 'disabled check schedule next_run_at is NOT advanced');
  eq((await store.get('monitoring_schedules', 'sch_gone', ORG)).next_run_at, NOW - 1000, 'missing check schedule next_run_at is NOT advanced');
}

// ---------------------------------------------------------------------------
// 6b. Dispatcher tick: cloud_probe checks are SKIPPED — no job, no advance
// (ROUND 2 CORRECTION, 2026-12-09: P4-T07 line 214 gives cloud checks no
// job lifecycle; handlers.mjs runCheck executes them directly; file 08
// §(h) cloud model 7 + 2 = 9 is the no-job-row path. The cloud tick —
// cloudProbe.mjs executeDueCloudJobs — owns cloud_probe schedules.)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedCheck(store, { checkId: 'chk_cloud', probeSource: 'cloud_probe' });
  await seedSchedule(store, { schedId: 'sch_cloud', checkId: 'chk_cloud', nextRunAt: NOW - 1000 });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  deepEq(res, { created: 0, reaped: 0, skipped: 0, dueRemaining: 0, paused: 0, scanRejected: 0, disabledSchedules: 0 }, 'tick window excludes cloud_probe check (2026-12-14 filter; no job, not counted skipped)');
  eq(await store.count('agent_jobs', { organization_id: ORG }), 0, 'cloud check creates NO job row');
  eq((await store.get('monitoring_schedules', 'sch_cloud', ORG)).next_run_at, NOW - 1000, 'cloud check schedule next_run_at is NOT advanced');
}
{
  // Mixed tick: the agent check gets its job; the cloud check is skipped.
  const store = new MemoryStore();
  await seedCheck(store, { checkId: 'chk_agent', probeSource: 'local_agent' });
  await seedSchedule(store, { schedId: 'sch_agent', checkId: 'chk_agent', nextRunAt: NOW - 2000 });
  await seedCheck(store, { checkId: 'chk_cloud2', probeSource: 'cloud_probe' });
  await seedSchedule(store, { schedId: 'sch_cloud2', checkId: 'chk_cloud2', nextRunAt: NOW - 1000 });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  deepEq(res, { created: 1, reaped: 0, skipped: 0, dueRemaining: 0, paused: 0, scanRejected: 0, disabledSchedules: 0 }, 'mixed tick: 1 agent job created, cloud check outside window (2026-12-14 filter)');
  const jobs = await store.list('agent_jobs', { organization_id: ORG });
  eq(jobs.length, 1, 'mixed tick: exactly 1 job row exists');
  eq(jobs[0].check_id, 'chk_agent', 'mixed tick: the job belongs to the agent check');
  eq((await store.get('monitoring_schedules', 'sch_agent', ORG)).next_run_at, NOW + 300 * 1000, 'mixed tick: agent schedule advances');
  eq((await store.get('monitoring_schedules', 'sch_cloud2', ORG)).next_run_at, NOW - 1000, 'mixed tick: cloud schedule does NOT advance');
}

// ---------------------------------------------------------------------------
// 7. Dispatcher tick: reaps an expired lease via the retry transition;
//    reaps a terminal lease to failed + completed_at; a live lease is
//    untouched; a fresh tick with nothing due creates nothing
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const auditCalls = [];
  const audit = async (action, resourceType, resourceId, details) => {
    auditCalls.push({ action, resourceType, resourceId, details });
  };
  await store.insert('agent_jobs', {
    id: 'job_stale', organization_id: ORG, agent_id: 'agt_1', check_id: 'chk_due', target_id: 'tgt_1',
    job_type: 'http_status', payload_json: '{}', status: 'claimed', lease_expires_at: NOW - 1000,
    retry_count: 0, max_retries: 3, idempotency_key: 'job_stale', result_summary_json: null,
    created_at: NOW - 60000, updated_at: NOW - 60000, claimed_at: NOW - 60000, completed_at: null,
  });
  await store.insert('agent_jobs', {
    id: 'job_live', organization_id: ORG, agent_id: 'agt_1', check_id: 'chk_due', target_id: 'tgt_1',
    job_type: 'http_status', payload_json: '{}', status: 'claimed', lease_expires_at: NOW + 60000,
    retry_count: 0, max_retries: 3, idempotency_key: 'job_live', result_summary_json: null,
    created_at: NOW - 1000, updated_at: NOW - 1000, claimed_at: NOW - 1000, completed_at: null,
  });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG, audit });
  deepEq(res, { created: 0, reaped: 1, skipped: 0, dueRemaining: 0, paused: 0, scanRejected: 0, disabledSchedules: 0 }, 'tick reaps exactly 1 expired lease, creates nothing');
  const stale = await store.get('agent_jobs', 'job_stale', ORG);
  eq(stale.status, 'scheduled', 'reaped job returns to scheduled (retry in place)');
  eq(stale.retry_count, 1, 'reaped job retry_count increments to 1');
  eq(stale.lease_expires_at, null, 'reaped job lease is cleared');
  eq(stale.agent_id, null, 'reaped job agent is cleared');
  eq(stale.claimed_at, null, 'reaped job claimed_at is cleared');
  eq(stale.completed_at, null, 'reaped non-terminal job has NO completed_at');
  eq(stale.updated_at, NOW, 'reaped job updated_at is the tick time');
  const live = await store.get('agent_jobs', 'job_live', ORG);
  eq(live.status, 'claimed', 'live lease is untouched by the reaper');
  eq(live.retry_count, 0, 'live lease retry_count is untouched');
  eq(auditCalls.length, 1, 'audit called once for the reaped lease');
  deepEq(
    auditCalls[0],
    { action: 'scheduler.lease_reaped', resourceType: 'agent_jobs', resourceId: 'job_stale', details: { retry_count: 1, terminal: false } },
    'audit call carries the reaped job id, retry_count and terminal flag',
  );
}
{
  const store = new MemoryStore();
  await store.insert('agent_jobs', {
    id: 'job_term', organization_id: ORG, agent_id: 'agt_1', check_id: 'chk_due', target_id: 'tgt_1',
    job_type: 'http_status', payload_json: '{}', status: 'claimed', lease_expires_at: NOW - 1000,
    retry_count: 2, max_retries: 3, idempotency_key: 'job_term', result_summary_json: null,
    created_at: NOW - 60000, updated_at: NOW - 60000, claimed_at: NOW - 60000, completed_at: null,
  });
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(res.reaped, 1, 'terminal lease is reaped');
  const term = await store.get('agent_jobs', 'job_term', ORG);
  eq(term.status, 'failed', 'terminal lease reaps to failed');
  eq(term.retry_count, 3, 'terminal lease retry_count reaches 3');
  eq(term.completed_at, NOW, 'terminal lease sets completed_at');
}
{
  const store = new MemoryStore();
  const res = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  deepEq(res, { created: 0, reaped: 0, skipped: 0, dueRemaining: 0, paused: 0, scanRejected: 0, disabledSchedules: 0 }, 'fresh tick with nothing due creates nothing');
}

// ---------------------------------------------------------------------------
// 8. listDueSchedules: oldest next_run_at first; org scoping
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  await seedSchedule(store, { schedId: 'sch_new', checkId: 'chk_x', nextRunAt: NOW - 1000 });
  await seedSchedule(store, { schedId: 'sch_old', checkId: 'chk_x', nextRunAt: NOW - 9000 });
  await seedSchedule(store, { schedId: 'sch_mid', checkId: 'chk_x', nextRunAt: NOW - 5000 });
  await seedSchedule(store, { schedId: 'sch_off', checkId: 'chk_x', enabled: 0, nextRunAt: NOW - 9999 });
  await seedSchedule(store, { schedId: 'sch_future', checkId: 'chk_x', nextRunAt: NOW + 1000 });
  await seedSchedule(store, { schedId: 'sch_other', checkId: 'chk_x', orgId: ORG2, nextRunAt: NOW - 8000 });
  const due = await store.listDueSchedules(ORG, NOW, 10);
  deepEq(due.map((s) => s.id), ['sch_old', 'sch_mid', 'sch_new'], 'listDueSchedules returns oldest next_run_at first, enabled + due only');
  const due2 = await store.listDueSchedules(ORG2, NOW, 10);
  deepEq(due2.map((s) => s.id), ['sch_other'], 'listDueSchedules scopes to the given org');
  const limited = await store.listDueSchedules(ORG, NOW, 2);
  deepEq(limited.map((s) => s.id), ['sch_old', 'sch_mid'], 'listDueSchedules respects the limit');
}

// ---------------------------------------------------------------------------
// 9. d1Store insertSql includes attempt_index for monitoring_results
//    (D-EB-10 (a))
// ---------------------------------------------------------------------------
{
  const { sql, params } = insertSql('monitoring_results', {
    id: 'res_1', organization_id: ORG, job_id: 'job_1', attempt_index: 1,
    probe_source: 'cloud_probe', execution_location: 'cloud', method: 'https',
    measured_at: NOW, data_quality: 'MEASURED', execution_state: 'SUCCESS',
    confidence: 'high', value_json: '{}', created_at: NOW,
  });
  assert(sql.includes('attempt_index'), 'insertSql for monitoring_results includes attempt_index');
  assert(sql.indexOf('attempt_index') > sql.indexOf('job_id'), 'insertSql lists attempt_index after job_id');
  eq(params[sql.split('(')[1].split(')')[0].split(', ').indexOf('attempt_index')], 1, 'insertSql binds the attempt_index value');
}

// ---------------------------------------------------------------------------
// 10. Lockout counter (G-S4-08 (a) spec [DELEGATED]: 3 failures -> 30 min)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const key = 'login:org_1:user@example.com';
  let row = await store.incrementLockoutCounter(key, NOW);
  eq(row.consecutive_failures, 1, 'lockout: 1st failure counts 1');
  eq(row.locked_until, null, 'lockout: 1st failure does not lock');
  row = await store.incrementLockoutCounter(key, NOW + 1000);
  eq(row.locked_until, null, 'lockout: 2nd failure does not lock');
  row = await store.incrementLockoutCounter(key, NOW + 2000);
  eq(row.consecutive_failures, 3, 'lockout: 3rd failure counts 3');
  eq(row.locked_until, NOW + 2000 + 30 * 60 * 1000, 'lockout: 3rd failure locks for 30 min');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`FAILURES: ${failures.join('; ')}`);
  process.exit(1);
}
