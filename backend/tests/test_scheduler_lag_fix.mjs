/**
 * Scheduler-lag self-heal regression tests (owner-approved
 * investigate+fix, 2026-12-18). Root cause: production schedule
 * sch_fe5960b7ddde8d9529632523 enabled=1 with its check
 * chk_16f7c32cfea2a1507f3e1c47 enabled=0 (direct/legacy write; the API
 * path syncs schedule.enabled in checksCrud afterUpdate). Both ticks
 * skipped disabled-check schedules without advancing or disabling, so
 * next_run_at froze forever and stuck rows could starve real schedules
 * behind them in the oldest-first budget window.
 *
 * Fixed semantics under test:
 * - Due schedule + missing / disabled / soft-deleted check -> schedule
 *   disabled (enabled=0, updated_at=now, next_run_at untouched: the run
 *   did not happen, Engine §4.2 step 5 exception), counted in
 *   `disabledSchedules` (not `skipped`), audited
 *   'scheduler.schedule_disabled', not due again.
 * - Repairs do not consume the execution budget: stuck rows ahead of a
 *   real due schedule do not starve it in the same tick (bounded by
 *   MAX_SCHEDULE_REPAIRS_PER_TICK per tick).
 * - Skip-without-advance preserved: H-03 pause, scan rejection, SSRF
 *   rejection, wrong probe_source — schedule stays enabled, due, and
 *   next_run_at untouched.
 * - Re-enabling the check via the API patch (checksCrud afterUpdate)
 *   re-enables the schedule; stale-past next_run_at = due next tick.
 * Local harness only: MemoryStore + injected fetch/validator, $0.
 */
import { runDispatcherTick, MAX_SCHEDULE_REPAIRS_PER_TICK } from '../src/scheduler.mjs';
import { executeDueCloudJobs } from '../src/cloudProbe.mjs';
import { checksCrud } from '../src/handlers.mjs';
import { D1Store } from '../src/d1Store.mjs';
import { MemoryStore } from './memoryStore.mjs';

let passed = 0; let failed = 0;
function ok(cond, name, extra = '') {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
}
function eq(a, b, name) { ok(a === b, name, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const NOW = 1_800_000_000_000;
const ORG = 'org_lagfix';
const cloudTick = (store, over = {}) => executeDueCloudJobs({
  store, now: NOW, orgId: ORG,
  validateTarget: async () => ({ ok: true }),
  fetchImpl: async () => new Response('ok', { status: 200 }),
  ...over,
});

async function seedTarget(store, id = 'tgt_1', over = {}) {
  await store.insert('monitoring_targets', {
    id, organization_id: ORG, name: 't', target_kind: 'website',
    address: 'https://example.com', port: 443, scope_json: '{}',
    created_at: NOW, updated_at: NOW, deleted_at: null, ...over,
  });
}
async function seedCheck(store, id, over = {}) {
  await store.insert('monitoring_checks', {
    id, organization_id: ORG, project_id: null, target_id: 'tgt_1',
    name: id, check_type: 'http_status', probe_source: 'cloud_probe',
    interval_seconds: 3600, enabled: 1, timeout_ms: 10000,
    thresholds_json: '{}', created_at: NOW, updated_at: NOW,
    deleted_at: null, ...over,
  });
}
async function seedSchedule(store, id, checkId, over = {}) {
  await store.insert('monitoring_schedules', {
    id, organization_id: ORG, check_id: checkId, interval_seconds: 3600,
    enabled: 1, next_run_at: NOW - 60_000, last_run_at: null,
    last_job_id: null, created_at: NOW - 120_000, updated_at: NOW - 120_000,
    ...over,
  });
}
const getSched = (store, id) => store.get('monitoring_schedules', id, ORG);
const repairAudits = (store) => store.rows('audit_logs')
  .filter((r) => r.action === 'scheduler.schedule_disabled');

// --- 1. Dispatcher: disabled agent check -> schedule disabled, not due again
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_off', { probe_source: 'local_agent', enabled: 0 });
  await seedSchedule(store, 'sch_off', 'chk_off');
  const tick = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(tick.created, 0, 'dispatcher disabled: no job created');
  eq(tick.disabledSchedules, 1, 'dispatcher disabled: disabledSchedules=1');
  eq(tick.skipped, 0, 'dispatcher disabled: repair not counted as skipped');
  const sch = await getSched(store, 'sch_off');
  eq(sch.enabled, 0, 'dispatcher disabled: schedule enabled=0');
  eq(sch.updated_at, NOW, 'dispatcher disabled: updated_at=now');
  eq(sch.next_run_at, NOW - 60_000, 'dispatcher disabled: next_run_at NOT advanced (run did not happen)');
  eq(sch.last_run_at, null, 'dispatcher disabled: last_run_at untouched');
  const audits = repairAudits(store);
  eq(audits.length, 1, 'dispatcher disabled: one scheduler.schedule_disabled audit row (no audit fn injected)');
  eq(JSON.parse(audits[0].details_json).reason, 'check_disabled', 'dispatcher disabled: audit reason check_disabled');
  eq(audits[0].resource_id, 'sch_off', 'dispatcher disabled: audit resource is the schedule');
  const tick2 = await runDispatcherTick(store, { now: NOW + 60_000, orgId: ORG });
  eq(tick2.disabledSchedules + tick2.created + tick2.skipped, 0, 'dispatcher disabled: not due again on next tick');
}

// --- 2. Cloud: disabled check (the production shape) -> schedule disabled
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_off', { enabled: 0 });
  await seedSchedule(store, 'sch_off', 'chk_off');
  const tick = await cloudTick(store);
  eq(tick.executed, 0, 'cloud disabled: not executed');
  eq(tick.disabledSchedules, 1, 'cloud disabled: disabledSchedules=1');
  eq(tick.skipped, 0, 'cloud disabled: repair not counted as skipped');
  const sch = await getSched(store, 'sch_off');
  eq(sch.enabled, 0, 'cloud disabled: schedule enabled=0');
  eq(sch.next_run_at, NOW - 60_000, 'cloud disabled: next_run_at NOT advanced');
  eq(repairAudits(store).length, 1, 'cloud disabled: audit row written');
  const tick2 = await cloudTick(store, { now: NOW + 60_000 });
  eq(tick2.disabledSchedules + tick2.executed + tick2.skipped, 0, 'cloud disabled: not due again on next tick');
}

// --- 3. Missing check: surfaces in BOTH ticks (LEFT JOIN), first tick repairs
for (const [label, run] of [
  ['dispatcher', (s) => runDispatcherTick(s, { now: NOW, orgId: ORG })],
  ['cloud', (s) => cloudTick(s)],
]) {
  const store = new MemoryStore();
  await seedSchedule(store, 'sch_gone', 'chk_missing');
  const tick = await run(store);
  eq(tick.disabledSchedules, 1, `${label} missing: disabledSchedules=1`);
  const sch = await getSched(store, 'sch_gone');
  eq(sch.enabled, 0, `${label} missing: schedule enabled=0`);
  eq(sch.next_run_at, NOW - 60_000, `${label} missing: next_run_at NOT advanced`);
  eq(JSON.parse(repairAudits(store)[0].details_json).reason, 'check_missing',
    `${label} missing: audit reason check_missing`);
}

// --- 4. Soft-deleted check (enabled=1, deleted_at set) -> disabled, never run
// store.get does not filter deleted_at, so this guards the explicit check.
for (const [label, source, run] of [
  ['dispatcher', 'local_agent', (s) => runDispatcherTick(s, { now: NOW, orgId: ORG })],
  ['cloud', 'cloud_probe', (s) => cloudTick(s)],
]) {
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_del', { probe_source: source, enabled: 1, deleted_at: NOW - 1000 });
  await seedSchedule(store, 'sch_del', 'chk_del');
  const tick = await run(store);
  eq(tick.disabledSchedules, 1, `${label} deleted: disabledSchedules=1`);
  eq((tick.created ?? tick.executed), 0, `${label} deleted: check not run`);
  eq((await getSched(store, 'sch_del')).enabled, 0, `${label} deleted: schedule enabled=0`);
  eq(JSON.parse(repairAudits(store)[0].details_json).reason, 'check_deleted',
    `${label} deleted: audit reason check_deleted`);
}

// --- 5. Enabled checks still dispatch / execute and advance
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_agent', { probe_source: 'local_agent' });
  await seedSchedule(store, 'sch_agent', 'chk_agent');
  const tick = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(tick.created, 1, 'dispatcher enabled: job created');
  eq(tick.disabledSchedules, 0, 'dispatcher enabled: no repair');
  eq((await getSched(store, 'sch_agent')).next_run_at, NOW + 3600_000,
    'dispatcher enabled: schedule advanced by interval');
}
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_cloud');
  await seedSchedule(store, 'sch_cloud', 'chk_cloud');
  const tick = await cloudTick(store);
  eq(tick.executed, 1, 'cloud enabled: executed');
  eq(tick.disabledSchedules, 0, 'cloud enabled: no repair');
  eq((await getSched(store, 'sch_cloud')).next_run_at, NOW + 3600_000,
    'cloud enabled: schedule advanced by interval');
}

// --- 6. Skip-without-advance preserved: scan rejection (dispatcher)
{
  const store = new MemoryStore();
  await seedTarget(store); // scope_json '{}': no scan_allowed / ownership
  await seedCheck(store, 'chk_scan', { probe_source: 'local_agent', check_type: 'port_scan' });
  await seedSchedule(store, 'sch_scan', 'chk_scan');
  const tick = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(tick.scanRejected, 1, 'scan: rejected');
  eq(tick.disabledSchedules, 0, 'scan: schedule NOT disabled');
  const sch = await getSched(store, 'sch_scan');
  eq(sch.enabled, 1, 'scan: schedule stays enabled');
  eq(sch.next_run_at, NOW - 60_000, 'scan: next_run_at NOT advanced');
}

// --- 7. Skip-without-advance preserved: H-03 pause (cloud)
{
  const store = new MemoryStore();
  await seedTarget(store);
  // 12 cloud + 12 agent checks at 300 s exceed the combined ceiling
  // (phase7 B2 shape: cloud executed 2, tail H03_PAUSED); only the
  // last cloud check has a due schedule.
  for (let i = 0; i < 12; i++) {
    await seedCheck(store, `chk_h${i}`, { interval_seconds: 300, created_at: NOW + i });
    await seedCheck(store, `chk_ha${i}`, {
      probe_source: 'local_agent', interval_seconds: 300, created_at: NOW + i,
    });
  }
  await seedSchedule(store, 'sch_h11', 'chk_h11', { interval_seconds: 300 });
  const tick = await cloudTick(store);
  eq(tick.executed, 0, 'H03: paused check not executed');
  eq(tick.outcomes[0]?.reason, 'H03_PAUSED', 'H03: outcome H03_PAUSED');
  eq(tick.disabledSchedules, 0, 'H03: schedule NOT disabled');
  const sch = await getSched(store, 'sch_h11');
  eq(sch.enabled, 1, 'H03: schedule stays enabled');
  eq(sch.next_run_at, NOW - 60_000, 'H03: next_run_at NOT advanced');
}

// --- 8. Skip-without-advance preserved: SSRF rejection (cloud)
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_ssrf');
  await seedSchedule(store, 'sch_ssrf', 'chk_ssrf');
  const tick = await cloudTick(store, {
    validateTarget: async () => ({ ok: false, code: 'SSRF_BLOCKED', reason: 'blocked' }),
  });
  eq(tick.executed, 0, 'SSRF: not executed');
  eq(tick.skipped, 1, 'SSRF: counted skipped');
  eq(tick.disabledSchedules, 0, 'SSRF: schedule NOT disabled');
  const sch = await getSched(store, 'sch_ssrf');
  eq(sch.enabled, 1, 'SSRF: schedule stays enabled');
  eq(sch.next_run_at, NOW - 60_000, 'SSRF: next_run_at NOT advanced');
}

// --- 9. Wrong probe_source: other tick owns it, neither disables it
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_cloud');
  await seedSchedule(store, 'sch_cloud', 'chk_cloud');
  await seedCheck(store, 'chk_agent', { probe_source: 'local_agent' });
  await seedSchedule(store, 'sch_agent', 'chk_agent');
  const d = await runDispatcherTick(store, { now: NOW, orgId: ORG });
  eq(d.created, 1, 'wrong-source: dispatcher creates only the agent job');
  eq(d.disabledSchedules, 0, 'wrong-source: dispatcher disables nothing');
  eq((await getSched(store, 'sch_cloud')).enabled, 1, 'wrong-source: cloud schedule untouched by dispatcher');
  const c = await cloudTick(store);
  eq(c.executed, 1, 'wrong-source: cloud executes only the cloud check');
  eq(c.disabledSchedules, 0, 'wrong-source: cloud disables nothing');
}

// --- 10. Starvation: stuck rows ahead of a real schedule, budget smaller
// than the stuck count — the real schedule still runs in the SAME tick.
{
  const store = new MemoryStore();
  await seedTarget(store);
  for (let i = 0; i < 3; i++) {
    await seedCheck(store, `chk_stuck${i}`, { probe_source: 'local_agent', enabled: 0 });
    await seedSchedule(store, `sch_stuck${i}`, `chk_stuck${i}`, { next_run_at: NOW - (10 - i) * 60_000 });
  }
  await seedCheck(store, 'chk_real', { probe_source: 'local_agent' });
  await seedSchedule(store, 'sch_real', 'chk_real', { next_run_at: NOW - 1000 });
  const tick = await runDispatcherTick(store, { now: NOW, budget: 2, orgId: ORG });
  eq(tick.disabledSchedules, 3, 'starvation dispatcher: all 3 stuck repaired');
  eq(tick.created, 1, 'starvation dispatcher: real schedule dispatched same tick despite budget=2');
  eq((await getSched(store, 'sch_real')).last_run_at, NOW, 'starvation dispatcher: real schedule ran');
}
{
  const store = new MemoryStore();
  await seedTarget(store);
  for (let i = 0; i < 3; i++) {
    await seedSchedule(store, `sch_stuck${i}`, `chk_missing${i}`, { next_run_at: NOW - (10 - i) * 60_000 });
  }
  await seedCheck(store, 'chk_real');
  await seedSchedule(store, 'sch_real', 'chk_real', { next_run_at: NOW - 1000 });
  const tick = await cloudTick(store, { budget: 2 });
  eq(tick.disabledSchedules, 3, 'starvation cloud: all 3 stuck repaired');
  eq(tick.executed, 1, 'starvation cloud: real schedule executed same tick despite budget=2');
}

// --- 11. Repair cap: bounded per tick, remainder repaired next tick
{
  const store = new MemoryStore();
  const total = MAX_SCHEDULE_REPAIRS_PER_TICK + 5;
  for (let i = 0; i < total; i++) {
    await seedSchedule(store, `sch_cap${i}`, `chk_missing${i}`, { next_run_at: NOW - (total - i) * 1000 });
  }
  const tick = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  eq(tick.disabledSchedules, MAX_SCHEDULE_REPAIRS_PER_TICK, 'cap: repairs bounded per tick');
  const stillDue = await store.listDueSchedules(ORG, NOW, 500, 'local_agent');
  eq(stillDue.length, 5, 'cap: remainder still due (not lost)');
  const tick2 = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  eq(tick2.disabledSchedules, 5, 'cap: remainder repaired on next tick');
}

// --- 12. Cross-org check reads as missing: repaired, never run cross-tenant
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_other', { probe_source: 'local_agent', organization_id: 'org_other' });
  await seedSchedule(store, 'sch_x', 'chk_other');
  const tick = await runDispatcherTick(store, { now: NOW }); // unscoped, production shape
  eq(tick.created, 0, 'cross-org: no job created');
  eq(tick.disabledSchedules, 1, 'cross-org: schedule repaired as check_missing');
  eq((await getSched(store, 'sch_x')).enabled, 0, 'cross-org: schedule disabled');
}

// --- 13. Re-enable path: tick repair -> API patch enabled=1 -> runs again
{
  const store = new MemoryStore();
  await seedTarget(store);
  await seedCheck(store, 'chk_re', { enabled: 0 });
  await seedSchedule(store, 'sch_re', 'chk_re');
  const tick = await cloudTick(store);
  eq(tick.disabledSchedules, 1, 're-enable: tick repaired the stuck schedule');
  eq((await getSched(store, 'sch_re')).enabled, 0, 're-enable: schedule disabled before patch');
  const res = await checksCrud.patch({
    store, org: { id: ORG }, params: { id: 'chk_re' },
    body: { enabled: 1 }, now: NOW + 5000, requestId: 'req_lagfix',
    audit: async () => {},
  });
  eq(res.status, 200, 're-enable: API patch succeeds');
  const sch = await getSched(store, 'sch_re');
  eq(sch.enabled, 1, 're-enable: afterUpdate re-enabled the schedule');
  eq(sch.next_run_at, NOW - 60_000,
    're-enable: stale-past next_run_at left as-is (due immediately, deliberate)');
  const tick2 = await cloudTick(store, { now: NOW + 6000 });
  eq(tick2.executed, 1, 're-enable: check executes on the next tick');
  eq((await getSched(store, 'sch_re')).next_run_at, NOW + 6000 + 3600_000,
    're-enable: schedule advances from the executing tick (no catch-up burst)');
}

// --- 14. D1 due-scan SQL shape: LEFT JOIN surfaces missing-check schedules
{
  const calls = [];
  const fakeDb = {
    prepare(sql) {
      return {
        bind(...binds) {
          calls.push({ sql, binds });
          return { all: async () => ({ results: [] }) };
        },
      };
    },
  };
  const d1 = new D1Store(fakeDb);
  await d1.listDueSchedules(ORG, NOW, 11, 'cloud_probe');
  ok(calls[0].sql.includes('LEFT JOIN monitoring_checks'),
    'D1 SQL: LEFT JOIN monitoring_checks (missing check surfaces)');
  ok(calls[0].sql.includes('c.id IS NULL OR c.probe_source = ?'),
    'D1 SQL: missing OR matching probe_source');
  eq(JSON.stringify(calls[0].binds), JSON.stringify([NOW, 'cloud_probe', ORG, 11]),
    'D1 SQL: bind order now, probeSource, org, limit');
}

console.log(`\ntest_scheduler_lag_fix: ${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
