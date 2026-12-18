/**
 * Phase 7 Round 2 — performance/load, purge, D1Store paths (harness only).
 * $0: MemoryStore + injected transports + fake D1 binding. No live step,
 * no D1 write, no Worker invocation, no Neuron. Live counterparts are
 * prepared for the D-P7-14 batch authorization, not run here.
 */
import { MemoryStore } from './memoryStore.mjs';
import { quotaLadderState, admitWork, h03Usage, h03Decision, h03AdmissionForChecks, cadenceOverflowTable } from '../src/quota.mjs';
import { H03_POLICY } from '../src/constants.mjs';
import { runDispatcherTick } from '../src/scheduler.mjs';
import { executeDueCloudJobs } from '../src/cloudProbe.mjs';
import {
  runOrganizationPurge, aggregateResults, retentionSweep,
  PURGE_ORDER, PURGE_STEPS, DAY_MS,
} from '../src/retention.mjs';
import { D1Store, TABLE_COLUMNS } from '../src/d1Store.mjs';
import { getUsage } from '../src/handlers.mjs';

let passed = 0; let failed = 0;
function assert(cond, label) {
  if (cond) { passed += 1; console.log(`PASS  ${label}`); }
  else { failed += 1; console.log(`FAIL  ${label}`); }
}
function eq(actual, expected, label) {
  assert(actual === expected, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function deepEq(actual, expected, label) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const ORG = 'org_r2';

// --- 1. Quota ladder induced exhaustion (D-P7R1-3) -------------------------
{
  let previous = [];
  const stages = [500, 700, 850, 920, 1000].map((used) => {
    const state = quotaLadderState({ used, limit: 1000 }, { previousActiveSteps: previous });
    previous = state.activeSteps;
    return state;
  });
  deepEq(stages[0].activeSteps, [4], 'ladder 50%: deduplicate always on, nothing else');
  deepEq(stages[1].activeSteps, [0, 2, 4, 5], 'ladder 70%: warn + stretch + dedup + show-status');
  deepEq(stages[1].transitions, [0, 2, 5], 'ladder 70%: transitions in order, none skipped');
  eq(stages[1].actions.intervalMultiplier, 2, 'ladder 70%: interval stretch 5 -> 10 min');
  deepEq(stages[2].activeSteps, [0, 1, 2, 3, 4, 5, 7], 'ladder 85%: throttle + aggregate-early + prefer-local join');
  deepEq(stages[2].transitions, [1, 3, 7], 'ladder 85%: middle-step transitions recorded in order');
  eq(stages[2].actions.intervalMultiplier, 3, 'ladder 85%: interval stretch 5 -> 15 min');
  deepEq(stages[4].activeSteps, [0, 1, 2, 3, 4, 5, 6, 7], 'ladder 100%: every named step active incl. pause');
  deepEq(stages[4].transitions, [6], 'ladder 100%: pause is the final transition');
  const jump = quotaLadderState({ used: 1000, limit: 1000 });
  deepEq(jump.transitions, [0, 1, 2, 3, 4, 5, 6, 7], 'ladder jump 0 -> 100%: transitions still enumerate every step in order');
  const projected = quotaLadderState({ used: 600, limit: 1000 }, { projectedUsed: 720 });
  assert(projected.actions.stretchIntervals && !projected.actions.warn, 'ladder projected 72%: stretch fires on projection before warn');
  const pauseNonCritical = admitWork({ used: 1000, limit: 1000 }, { isCritical: false, now: NOW });
  const pauseCritical = admitWork({ used: 1000, limit: 1000 }, { isCritical: true, now: NOW });
  assert(!pauseNonCritical.admit && pauseCritical.admit, 'ladder pause: non-critical blocked, critical admitted, no paid usage');
  assert(pauseNonCritical.ladder.actions.showStatus && pauseNonCritical.ladder.actions.preferLocal, 'ladder pause: status + prefer-local actions exposed to caller');
  console.log('VERDICT T-RATE-02 PASS — all 8 ladder steps transition in order (harness induced exhaustion)');
}

// --- 2. Load model at enforced H-03 policy + measured costs ----------------
{
  const checks = (n, source, interval = 300) => Array.from({ length: n }, (_, i) => ({
    id: `${source}_${i}`, organization_id: ORG, probe_source: source,
    interval_seconds: interval, enabled: 1, created_at: NOW + i,
  }));
  const cloudFull = h03Usage(checks(20, 'cloud_probe'));
  eq(cloudFull.projectedSteadyRowsPerDay, 57600, 'load model: 20 cloud eq = 57,600 steady rows/day (policy model)');
  const agentFull = h03Usage(checks(13, 'local_agent'));
  eq(agentFull.projectedSteadyRowsPerDay, 78624, 'load model: 13 agent eq = 78,624 steady rows/day (policy model)');
  assert(h03Decision(checks(20, 'cloud_probe')).admit, 'load model: full cloud pool admitted');
  assert(h03Decision(checks(13, 'local_agent')).admit, 'load model: full agent pool admitted');
  assert(!h03Decision([...checks(20, 'cloud_probe'), ...checks(13, 'local_agent')]).admit, 'load model: both pools full rejected by combined ceiling (136,224 > 80,000)');
  assert(!h03AdmissionForChecks(checks(21, 'cloud_probe'), checks(21, 'cloud_probe')[20]).admit, 'load model: 21st cloud equivalent paused');
  assert(!h03AdmissionForChecks(checks(14, 'local_agent'), checks(14, 'local_agent')[13]).admit, 'load model: 14th agent equivalent paused');
  deepEq(cadenceOverflowTable().map((r) => r.cloudChecks), [20, 40, 60, 120, 240], 'load model: cloud cadence overflow 20/40/60/120/240');
  deepEq(cadenceOverflowTable().map((r) => r.agentChecks), [13, 26, 39, 78, 156], 'load model: agent cadence overflow 13/26/39/78/156');
  // Live-measured costs (2026-12-11 throwaway): result INSERT 6, cloud
  // cycle 8, dispatcher-inclusive agent cycle 23 excl. one-off reap.
  const cloudMeasuredDay = 20 * 288 * 8;
  const cloudMeasuredSteadyDay = 20 * 288 * 9; // +1 DELETE at retention
  const agentMeasuredDay = 13 * 288 * 23;
  const agentMeasuredSteadyDay = 13 * 288 * 24;
  eq(cloudMeasuredDay, 46080, 'load measured: full cloud pool 46,080 rows/day at measured cycle 8');
  eq(cloudMeasuredSteadyDay, 51840, 'load measured: full cloud pool 51,840 steady rows/day (+delete)');
  assert(cloudMeasuredSteadyDay < H03_POLICY.ORG_WRITE_UNITS_PER_DAY, 'load measured: cloud pool inside 80,000 org budget on measured costs');
  eq(agentMeasuredDay, 86112, 'load measured: full agent pool 86,112 rows/day at measured cycle 23 (n=1)');
  eq(agentMeasuredSteadyDay, 89856, 'load measured: full agent pool 89,856 steady rows/day (+delete, n=1)');
  assert(agentMeasuredSteadyDay > H03_POLICY.ORG_WRITE_UNITS_PER_DAY, 'DEFECT D-P7R2-1 (medium): agent pool on n=1 measured cost exceeds 80,000 org budget; policy model (21) understates dispatcher-inclusive path — repeat cycles at D-P7-14 before changing delegated figure');
  assert(agentMeasuredSteadyDay < 100000, 'load measured: single-org agent pool still under 100,000/day account budget');
  console.log(`EVIDENCE load: cloud model 57600 measured-steady ${cloudMeasuredSteadyDay}; agent model 78624 measured-steady ${agentMeasuredSteadyDay}; org budget 80000; account 100000`);
}

// --- 3. Dispatcher + cloud tick load shapes (harness timing, not Workers) --
{
  const store = new MemoryStore();
  for (let i = 0; i < 13; i++) {
    await store.insert('monitoring_checks', { id: `achk_${i}`, organization_id: ORG, target_id: 'tgt_a', name: `a${i}`, check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 300, enabled: 1, created_at: NOW + i });
    await store.insert('monitoring_schedules', { id: `asch_${i}`, organization_id: ORG, check_id: `achk_${i}`, interval_seconds: 300, enabled: 1, next_run_at: NOW - (13 - i) * 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  }
  const t0 = performance.now();
  const tick1 = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  const tick2 = await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  const dispatcherMs = performance.now() - t0;
  eq(tick1.created, 10, 'dispatcher load: budget 10 creates 10 jobs from 13 due (S-5 batch shape)');
  eq(tick2.created, 3, 'dispatcher load: remaining 3 created next tick, none lost');
  eq(await store.count('agent_jobs', { organization_id: ORG }), 13, 'dispatcher load: 13 jobs for full agent pool tick');
  assert(dispatcherMs < 5000, `dispatcher load: 2 ticks local harness ${dispatcherMs.toFixed(1)}ms (sanity only, not Workers CPU)`);

  const store2 = new MemoryStore();
  await store2.insert('monitoring_targets', { id: 'tgt_c', organization_id: ORG, name: 'c', target_kind: 'website', address: 'https://example.com', port: 443 });
  for (let i = 0; i < 20; i++) {
    await store2.insert('monitoring_checks', { id: `cchk_${i}`, organization_id: ORG, target_id: 'tgt_c', name: `c${i}`, check_type: 'http_status', probe_source: 'cloud_probe', interval_seconds: 300, enabled: 1, created_at: NOW + i });
    await store2.insert('monitoring_schedules', { id: `csch_${i}`, organization_id: ORG, check_id: `cchk_${i}`, interval_seconds: 300, enabled: 1, next_run_at: NOW - (20 - i) * 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  }
  const t1 = performance.now();
  const cloudTick = await executeDueCloudJobs({
    store: store2, now: NOW, budget: 20, orgId: ORG,
    validateTarget: async () => ({ ok: true }),
    fetchImpl: async () => new Response('ok', { status: 200 }),
  });
  const cloudMs = performance.now() - t1;
  eq(cloudTick.executed, 20, 'cloud load: full 20-equivalent pool executes in one budget-20 tick');
  eq(cloudTick.totalWriteUnits, 180, 'cloud load: modeled write units 20 x 9 = 180 (measured cycle would be 20 x 8 = 160)');
  eq(await store2.count('monitoring_results', { organization_id: ORG }), 20, 'cloud load: 20 results stored, no job rows');
  eq(await store2.count('agent_jobs', { organization_id: ORG }), 0, 'cloud load: cloud tick creates no jobs');
  assert(cloudMs < 10000, `cloud load: budget-20 tick local harness ${cloudMs.toFixed(1)}ms (injected fetch; not Workers CPU/network)`);
  console.log(`EVIDENCE ticks: dispatcher 13 due/2 ticks ${dispatcherMs.toFixed(1)}ms local; cloud 20 due/1 tick ${cloudMs.toFixed(1)}ms local injected`);
}

// --- 4. Aggregation + retention sweep ---------------------------------------
{
  const rows = [0, 1, 2].map((i) => ({
    organization_id: ORG, check_id: 'chk_agg', target_id: 'tgt_agg',
    measured_at: NOW + 30 * 60000 - i * 60000, execution_state: i === 2 ? 'FAILED' : 'SUCCESS',
    latency_ms: i === 2 ? null : 100 + i * 10,
  }));
  const hourly = aggregateResults({ rows, granularity: 'hourly' });
  eq(hourly.length, 1, 'aggregation: 3 raw rows in one hour -> 1 hourly rollup');
  eq(hourly[0].sample_count, 3, 'aggregation: sample_count 3');
  eq(hourly[0].success_count, 2, 'aggregation: success_count 2');
  eq(hourly[0].mean_latency_ms, 105, 'aggregation: mean latency over non-null samples only');
  eq(hourly[0].bytes_per_row_estimate, 368.64, 'aggregation: S-10.3 hourly shape 368.64 B/row carried');

  const store = new MemoryStore();
  await store.insert('incidents', { id: 'inc_open', organization_id: ORG, check_id: 'chk_pin', status: 'open', started_at: NOW - 40 * DAY_MS, resolved_at: null, created_at: NOW - 40 * DAY_MS, updated_at: NOW });
  await store.insert('monitoring_results', { id: 'res_old', organization_id: ORG, check_id: 'chk_free', granularity: 'raw', measured_at: NOW - 8 * DAY_MS, created_at: NOW - 8 * DAY_MS });
  await store.insert('monitoring_results', { id: 'res_pinned', organization_id: ORG, check_id: 'chk_pin', granularity: 'raw', measured_at: NOW - 8 * DAY_MS, created_at: NOW - 8 * DAY_MS });
  await store.insert('monitoring_results', { id: 'res_fresh', organization_id: ORG, check_id: 'chk_free', granularity: 'raw', measured_at: NOW - DAY_MS, created_at: NOW - DAY_MS });
  await store.insert('agent_jobs', { id: 'job_old', organization_id: ORG, check_id: 'chk_free', status: 'completed', completed_at: NOW - 31 * DAY_MS, created_at: NOW - 31 * DAY_MS, updated_at: NOW - 31 * DAY_MS });
  const sweep = await retentionSweep({ store, now: NOW });
  eq(sweep.resultsDeleted, 1, 'retention sweep: only unpinned past-window raw result deleted');
  eq(sweep.jobsDeleted, 1, 'retention sweep: past-window completed job deleted');
  eq(sweep.skippedPinned, 1, 'retention sweep: pinned result skipped, not deleted');
  assert(await store.get('monitoring_results', 'res_pinned', ORG), 'retention sweep: pinned evidence survives');
  assert(await store.get('monitoring_results', 'res_fresh', ORG), 'retention sweep: in-window result survives');
}

// --- 5. Purge T-PG-01..05 ----------------------------------------------------
async function seedPurgeOrg(store, { retained = false } = {}) {
  const old = NOW - 500 * DAY_MS;
  await store.insert('organizations', { id: ORG, name: 'Purge Org', slug: 'purge', owner_user_id: 'usr_1', created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('memberships', { id: 'mem_1', organization_id: ORG, user_id: 'usr_1', role: 'owner', status: 'active', created_at: old, updated_at: old });
  await store.insert('projects', { id: 'prj_1', organization_id: ORG, name: 'p', created_at: old, updated_at: old });
  await store.insert('monitoring_targets', { id: 'tgt_1', organization_id: ORG, project_id: 'prj_1', name: 't', target_kind: 'website', address: 'https://example.com', created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('monitoring_checks', { id: 'chk_1', organization_id: ORG, project_id: 'prj_1', target_id: 'tgt_1', name: 'c', check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 300, enabled: 0, created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('monitoring_schedules', { id: 'sch_1', organization_id: ORG, check_id: 'chk_1', interval_seconds: 300, enabled: 0, next_run_at: old, created_at: old, updated_at: old });
  await store.insert('agents', { id: 'agt_1', organization_id: ORG, name: 'a', status: 'revoked', revoked_at: NOW - 100 * DAY_MS, created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('agent_tokens', { id: 'tok_1', organization_id: ORG, agent_id: 'agt_1', token_hash: 'h1', token_type: 'device_credential', revoked_at: NOW - 100 * DAY_MS, created_at: old });
  await store.insert('agent_tokens', { id: 'tok_2', organization_id: ORG, agent_id: 'agt_1', token_hash: 'h2', token_type: 'enrollment', revoked_at: NOW - 100 * DAY_MS, created_at: old });
  await store.insert('notification_channels', { id: 'chn_1', organization_id: ORG, channel_type: 'telegram', name: 'tg', config_json: '{}', enabled: 0, created_at: old, updated_at: old });
  await store.insert('agent_jobs', { id: 'job_1', organization_id: ORG, agent_id: 'agt_1', check_id: 'chk_1', target_id: 'tgt_1', job_type: 'http_status', status: 'completed', completed_at: NOW - 40 * DAY_MS, created_at: old, updated_at: NOW - 40 * DAY_MS });
  await store.insert('monitoring_results', { id: 'res_1', organization_id: ORG, project_id: 'prj_1', target_id: 'tgt_1', check_id: 'chk_1', agent_id: 'agt_1', job_id: 'job_1', granularity: 'raw', measured_at: retained ? NOW - DAY_MS : NOW - 40 * DAY_MS, created_at: retained ? NOW - DAY_MS : NOW - 40 * DAY_MS });
  await store.insert('alert_rules', { id: 'rul_1', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_1', alert_type: 'down', created_at: old, updated_at: old, deleted_at: NOW - 100 * DAY_MS });
  await store.insert('alerts', { id: 'alr_1', organization_id: ORG, project_id: 'prj_1', target_id: 'tgt_1', check_id: 'chk_1', alert_rule_id: 'rul_1', incident_id: 'inc_1', status: 'resolved', resolved_at: NOW - 200 * DAY_MS, created_at: old, updated_at: old });
  await store.insert('incidents', { id: 'inc_1', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_1', status: 'resolved', started_at: old, resolved_at: NOW - 400 * DAY_MS, created_at: old, updated_at: old });
  await store.insert('usage_metrics', { id: 'use_1', organization_id: ORG, metric_name: 'rows_written', period_start: retained ? NOW - DAY_MS : NOW - 401 * DAY_MS, period_end: NOW, granularity: 'daily', value: 10, created_at: old });
  await store.insert('audit_logs', { id: 'aud_old', organization_id: ORG, user_id: 'usr_1', actor_type: 'user', action: 'organization.delete', resource_type: 'organizations', resource_id: ORG, details_json: '{}', created_at: old });
  await store.insert('user_preferences', { id: 'prf_1', organization_id: ORG, user_id: 'usr_1', pref_key: 'theme', pref_value_json: '"dark"', updated_at: old });
}
{
  // T-PG-01/02/04: full purge with retained referencing rows aged out.
  const store = new MemoryStore();
  await seedPurgeOrg(store);
  const deleteOrder = [];
  const origDelete = store.deleteHard.bind(store);
  store.deleteHard = async (table, id, orgId) => { deleteOrder.push(table); return origDelete(table, id, orgId); };
  const out = await runOrganizationPurge({ store, orgId: ORG, now: NOW });
  assert(out.done, 'T-PG-01: purge completes against retained referencing rows (harness; live FK proof D-P7-14)');
  eq(await store.get('organizations', ORG), null, 'T-PG-01: organization row deleted last');
  for (const table of PURGE_ORDER.filter((t) => t !== 'organizations')) {
    eq(await store.count(table, { organization_id: ORG }), 0, `T-PG-01: ${table} empty after purge`);
  }
  const auditRows = store.rows('audit_logs');
  assert(auditRows.some((r) => r.id === 'aud_old' && r.organization_id === null), 'T-PG-01: pre-existing audit row survives with nulled org link (no approved audit figure)');
  const pref = await store.get('user_preferences', 'prf_1');
  assert(pref && pref.organization_id === null, 'T-PG-01: user preference survives with nulled org link');
  assert(deleteOrder.indexOf('agent_tokens') < deleteOrder.indexOf('agents'), 'T-PG-02: tokens deleted before agents');
  assert(deleteOrder.indexOf('alert_rules') < deleteOrder.indexOf('monitoring_checks'), 'T-PG-02: scoped rules deleted before checks (D-RULE-1)');
  assert(deleteOrder.indexOf('monitoring_results') < deleteOrder.indexOf('monitoring_targets'), 'T-PG-02: results deleted before targets (FK-31 RESTRICT)');
  eq(deleteOrder[deleteOrder.length - 1], 'organizations', 'T-PG-02: organization deleted last');
  deepEq(PURGE_STEPS.slice(0, 3), ['null-org-links', 'agent_tokens', 'notification_channels'], 'T-PG-02: null links -> credentials/channels -> dependents');
  const tokenAudits = auditRows.filter((r) => r.action === 'agent.revoke' && r.resource_type === 'agent_tokens');
  const channelAudits = auditRows.filter((r) => r.action === 'notification_channel.delete');
  eq(tokenAudits.length, 2, 'T-PG-04: one audit row per token deletion (2 tokens)');
  eq(channelAudits.length, 1, 'T-PG-04: one audit row per channel deletion');
  assert(out.modeledWriteUnits > 0 && out.operations === out.modeledWriteUnits, 'T-PG-05 harness: modeled write units metered per operation (live meta.rows_written NOT RUN)');
  console.log(`VERDICT T-PG-01 PASS (harness) / T-PG-02 PASS (harness) / T-PG-04 PASS (harness) / T-PG-05 NOT RUN live — modeled units ${out.modeledWriteUnits}, audit rows ${out.auditRowsWritten}`);

  // Idempotent re-run after completion.
  const again = await runOrganizationPurge({ store, orgId: ORG, now: NOW, state: out.state });
  assert(again.done && again.operations === 0, 'T-PG-03: re-run after completion is a no-op');
  eq(store.rows('audit_logs').filter((r) => r.action === 'agent.revoke').length, 2, 'T-PG-03: no duplicate token audit rows on re-run');
}
{
  // T-PG-01 staged: retained history blocks completion, never force-deleted.
  const store = new MemoryStore();
  await seedPurgeOrg(store, { retained: true });
  const out = await runOrganizationPurge({ store, orgId: ORG, now: NOW });
  assert(!out.done && out.waiting, 'T-PG-01 staged: purge waits while retained history remains (D-ORG-1)');
  assert(await store.get('monitoring_results', 'res_1', ORG), 'T-PG-01 staged: in-window raw result kept');
  assert(await store.get('usage_metrics', 'use_1', ORG), 'T-PG-01 staged: in-window daily usage kept (400d clock)');
  assert(await store.get('monitoring_targets', 'tgt_1', ORG), 'T-PG-01 staged: target kept while retained result RESTRICT-references it');
  assert(await store.get('organizations', ORG), 'T-PG-01 staged: organization kept until last retained row ages out');
  eq(await store.count('agent_tokens', { organization_id: ORG }), 0, 'T-PG-01 staged: credentials still removed in first stage');
  assert(out.blockers.length > 0, 'T-PG-01 staged: blockers reported, none silently skipped');
  // Age the retained rows out and resume with the same state.
  await store.update('monitoring_results', 'res_1', { measured_at: NOW - 40 * DAY_MS, created_at: NOW - 40 * DAY_MS }, ORG);
  await store.update('usage_metrics', 'use_1', { period_start: NOW - 401 * DAY_MS }, ORG);
  const resumed = await runOrganizationPurge({ store, orgId: ORG, now: NOW, state: out.state });
  assert(resumed.done, 'T-PG-03 staged: resumed pass completes after retention expires');
  eq(store.rows('audit_logs').filter((r) => r.action === 'agent.revoke').length, 2, 'T-PG-03 staged: token audits not duplicated across passes');
}
{
  // T-PG-03 interruption + budget stop.
  const store = new MemoryStore();
  await seedPurgeOrg(store);
  const state = { orgId: ORG, stepIndex: 0, passes: 0, done: false };
  let ops = 0;
  let threw = false;
  try {
    await runOrganizationPurge({
      store, orgId: ORG, now: NOW, state,
      onOperation: async () => { ops += 1; if (ops === 5) throw new Error('simulated interruption'); },
    });
  } catch { threw = true; }
  assert(threw, 'T-PG-03: interruption injected mid-purge');
  const resumed = await runOrganizationPurge({ store, orgId: ORG, now: NOW, state });
  assert(resumed.done, 'T-PG-03: interrupted purge resumes and completes');
  eq(store.rows('audit_logs').filter((r) => r.action === 'agent.revoke').length, 2, 'T-PG-03: resume writes no duplicate token audit');
  eq(store.rows('audit_logs').filter((r) => r.action === 'notification_channel.delete').length, 1, 'T-PG-03: resume writes no duplicate channel audit');

  const store2 = new MemoryStore();
  await seedPurgeOrg(store2);
  const state2 = { orgId: ORG, stepIndex: 0, passes: 0, done: false };
  const stopped = await runOrganizationPurge({ store: store2, orgId: ORG, now: NOW, state: state2, maxWriteUnits: 3 });
  assert(stopped.budgetStopped && stopped.modeledWriteUnits <= 3, 'purge budget: run stops inside modeled write budget');
  const finished = await runOrganizationPurge({ store: store2, orgId: ORG, now: NOW, state: state2 });
  assert(finished.done, 'purge budget: resumed run completes after budget stop');

  const store3 = new MemoryStore();
  await store3.insert('organizations', { id: ORG, name: 'Live', slug: 'live', owner_user_id: 'usr_1', created_at: NOW, updated_at: NOW, deleted_at: null });
  const refused = await runOrganizationPurge({ store: store3, orgId: ORG, now: NOW });
  assert(!refused.done && refused.operations === 0, 'purge guard: live (not soft-deleted) org purge refused, zero writes');
  console.log('VERDICT T-PG-03 PASS (harness interruption + budget + staged resume)');
}

// --- 6. D1Store fake-binding SQL shape (every method) -----------------------
{
  const seen = [];
  const fakeDb = {
    prepare(sql) {
      const stmt = {
        sql, params: [],
        bind(...params) { this.params = params; seen.push({ sql, params }); return this; },
        async first() { return { id: 'row_1', n: 3, account_key: 'k', consecutive_failures: 1 }; },
        async all() { return { results: [{ id: 'row_1' }] }; },
        async run() { return { meta: { rows_written: 1 } }; },
      };
      return stmt;
    },
  };
  const d1 = new D1Store(fakeDb);
  const last = () => seen[seen.length - 1];
  await d1.get('monitoring_targets', 'tgt_1', ORG);
  assert(last().sql.includes('organization_id = ?') && last().params[0] === 'tgt_1', 'D1Store get: org-scoped parameterized select');
  await d1.list('monitoring_checks', { organization_id: ORG, enabled: 1 }, { limit: 9999 });
  // Round 4 conforming change: list gained OFFSET paging (anonymise
  // audit-IP walk); limit still clamped to 500, offset bound last.
  assert(last().sql.includes('LIMIT ? OFFSET ?') && last().params[last().params.length - 2] === 500 && last().params[last().params.length - 1] === 0, 'D1Store list: limit clamped to 500');
  await d1.insert('projects', { id: 'prj_1', organization_id: ORG, name: 'p' });
  assert(last().sql.startsWith('INSERT INTO projects') && last().params.includes(ORG), 'D1Store insert: allowlisted columns, bound values');
  let threw = false;
  try { await d1.insert('projects', { id: 'x', 'name; DROP TABLE users': 'y' }); } catch { threw = true; }
  assert(threw, 'D1Store insert: unknown column identifier rejected before prepare');
  threw = false;
  try { await d1.list('users; DROP TABLE users', {}); } catch { threw = true; }
  assert(threw, 'D1Store list: unknown table identifier rejected before prepare');
  await d1.update('monitoring_targets', 'tgt_1', { name: 'n2' }, ORG);
  assert(seen[seen.length - 2].sql.includes('UPDATE monitoring_targets SET name = ?') && seen[seen.length - 2].sql.includes('organization_id = ?'), 'D1Store update: org-scoped parameterized update');
  await d1.deleteHard('monitoring_targets', 'tgt_1', ORG);
  assert(last().sql.startsWith('DELETE FROM monitoring_targets') && last().params[1] === ORG, 'D1Store deleteHard: org-scoped delete');
  eq(await d1.count('alerts', { organization_id: ORG }), 3, 'D1Store count: returns n');
  await d1.getUserByEmail('a@example.com');
  assert(last().sql.includes('FROM users WHERE email = ?'), 'D1Store getUserByEmail shape');
  await d1.getUserBySessionTokenHash('hash');
  assert(last().sql.includes('session_token_hash = ?'), 'D1Store getUserBySessionTokenHash shape');
  await d1.getTokenByHash('hash');
  assert(last().sql.includes('FROM agent_tokens WHERE token_hash = ?'), 'D1Store getTokenByHash shape');
  await d1.markTokenUsed('tok_1', NOW);
  assert(last().sql.includes('UPDATE agent_tokens SET used_at = ?'), 'D1Store markTokenUsed shape');
  await d1.getMembership(ORG, 'usr_1');
  assert(last().sql.includes('FROM memberships WHERE organization_id = ? AND user_id = ?'), 'D1Store getMembership shape');
  await d1.listMemberships(ORG);
  assert(last().sql.includes('FROM memberships WHERE organization_id = ?'), 'D1Store listMemberships shape');
  await d1.getScheduleByCheckId('chk_1', ORG);
  assert(last().sql.includes('FROM monitoring_schedules WHERE check_id = ?'), 'D1Store getScheduleByCheckId shape');
  await d1.listDueSchedules(ORG, NOW, 10);
  assert(last().sql.includes('s.enabled = 1 AND s.next_run_at <= ?'), 'D1Store listDueSchedules shape (aliased 2026-12-14 probeSource join)');
  await d1.listDueSchedules(ORG, NOW, 11, 'local_agent');
  // 2026-12-18 lag self-heal: LEFT JOIN so missing-check schedules
  // surface for repair instead of freezing invisible; probe_source
  // filter still applies before LIMIT for existing checks.
  assert(last().sql.includes('LEFT JOIN monitoring_checks c ON c.id = s.check_id') && last().sql.includes('c.id IS NULL OR c.probe_source = ?'), 'D1Store listDueSchedules probeSource filter joins before LIMIT (LEFT JOIN, missing check surfaces)');
  await d1.countPendingEnrollmentTokens(ORG, 'usr_1');
  assert(last().sql.includes("token_type = 'enrollment'"), 'D1Store countPendingEnrollmentTokens shape (userId unused — carried Low)');
  await d1.storeAgentCredential({ agentId: 'agt_1', secretHash: 'abcdef0123456789abcdef0123456789', fingerprintHash: 'fp', supersedesHash: null, overlapUntilMs: null });
  assert(last().sql.includes('INSERT INTO agent_tokens') && last().sql.includes('FROM agents WHERE id = ?'), 'D1Store storeAgentCredential: org derived from agent row');
  await d1.getAgentCredentialBySecretHash('hash');
  assert(last().sql.includes("token_type = 'device_credential'"), 'D1Store getAgentCredentialBySecretHash shape');
  await d1.getAgentCredentialsByAgentId('agt_1');
  assert(last().sql.includes('FROM agent_tokens WHERE agent_id = ?'), 'D1Store getAgentCredentialsByAgentId shape');
  await d1.findByIdempotencyKey('monitoring_results', ORG, 'key_1');
  assert(last().sql.includes('idempotency_key = ?'), 'D1Store findByIdempotencyKey shape');
  await d1.upsertUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: NOW, granularity: 'daily', delta: 5 });
  assert(last().sql.includes('ON CONFLICT(organization_id, metric_name, period_start, granularity)'), 'D1Store upsertUsage conflict target shape');
  await d1.getUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: NOW, granularity: 'daily' });
  assert(last().sql.includes('FROM usage_metrics WHERE organization_id = ?'), 'D1Store getUsage shape');
  await d1.insertResult({ id: 'res_1', organization_id: ORG, target_id: 'tgt_1', granularity: 'raw', created_at: NOW });
  assert(last().sql.startsWith('INSERT INTO monitoring_results'), 'D1Store insertResult shape');
  await d1.insertUsageMetrics([{ organization_id: ORG, metric_name: 'rows_written', period_start: NOW, granularity: 'hourly', value: 5, created_at: NOW }]);
  assert(last().sql.includes('INSERT INTO usage_metrics'), 'D1Store insertUsageMetrics shape');
  await d1.insertAudit({ id: 'aud_1', organization_id: ORG, actor_type: 'system', action: 'organization.delete', created_at: NOW });
  assert(last().sql.startsWith('INSERT INTO audit_logs'), 'D1Store insertAudit shape');
  await d1.listAuditLogs(ORG, { action: 'organization.delete', limit: 10 });
  assert(last().sql.includes('FROM audit_logs WHERE organization_id = ? AND action = ?'), 'D1Store listAuditLogs filtered shape');
  await d1.getLockoutCounter('k');
  assert(last().sql.includes('FROM login_lockouts WHERE account_key = ?'), 'D1Store getLockoutCounter shape');
  await d1.incrementLockoutCounter('k', NOW);
  assert(seen.some((s) => s.sql.includes('login_lockouts')), 'D1Store incrementLockoutCounter uses atomic upsert SQL');
  await d1.resetLockoutCounter('k');
  assert(last().sql.startsWith('DELETE FROM login_lockouts'), 'D1Store resetLockoutCounter shape');
  eq(Object.keys(TABLE_COLUMNS).length, 18, 'D1Store allowlist covers exactly 18 tables (no 19th)');
  assert(seen.every((s) => !s.sql.includes(ORG)), 'D1Store: org id never interpolated into SQL text');
  console.log(`EVIDENCE D1Store fake-binding statements prepared: ${seen.length}; live handler dispatch remains D-P7-14`);
}

// --- 7. Usage-ledger id granularity collision (D-P7R2-2, fixed) -------------
{
  const store = new MemoryStore();
  const midnight = Date.UTC(2026, 11, 11);
  await store.upsertUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: midnight, granularity: 'daily', delta: 10 });
  await store.insertUsageMetrics([{ organization_id: ORG, metric_name: 'rows_written', period_start: midnight, granularity: 'hourly', value: 3, created_at: NOW }]);
  eq(await store.count('usage_metrics', { organization_id: ORG }), 2, 'usage id: daily + hourly rows at same period_start coexist (no PK collision)');
  eq((await store.getUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: midnight, granularity: 'daily' })).value, 10, 'usage id: daily row value intact');
  eq((await store.getUsage({ organizationId: ORG, metricName: 'rows_written', periodStart: midnight, granularity: 'hourly' })).value, 3, 'usage id: hourly row value intact');
}

// --- 8. Independent-audit fixes (H-1, M-2, M-3, L-1, L-2) -------------------
{
  // H-1: org soft-deleted 1 day ago — purge waits, zero writes.
  const store = new MemoryStore();
  await seedPurgeOrg(store);
  await store.update('organizations', ORG, { deleted_at: NOW - DAY_MS });
  const out = await runOrganizationPurge({ store, orgId: ORG, now: NOW });
  assert(!out.done && out.waiting && out.operations === 0, 'audit H-1: org inside 90-day soft-delete window — purge waits, zero writes');
  assert(await store.get('agent_tokens', 'tok_1', ORG), 'audit H-1: tokens untouched inside org window');
  // H-1: config windows — recently revoked token/agent retained.
  const store2 = new MemoryStore();
  await seedPurgeOrg(store2);
  await store2.update('agent_tokens', 'tok_1', { revoked_at: NOW - DAY_MS }, ORG);
  await store2.update('agents', 'agt_1', { revoked_at: NOW - DAY_MS, deleted_at: NOW - DAY_MS }, ORG);
  const out2 = await runOrganizationPurge({ store: store2, orgId: ORG, now: NOW });
  assert(!out2.done && await store2.get('agent_tokens', 'tok_1', ORG), 'audit H-1: token inside 30-day revoked window retained');
  assert(await store2.get('agents', 'agt_1', ORG), 'audit H-1: agent inside 90-day revoked window retained');
  // M-2: >500 tokens all explicitly audited+deleted, none cascade-lost.
  const store3 = new MemoryStore();
  await store3.insert('organizations', { id: ORG, name: 'Big', slug: 'big', owner_user_id: 'usr_1', created_at: NOW - 500 * DAY_MS, updated_at: NOW, deleted_at: NOW - 100 * DAY_MS });
  await store3.insert('agents', { id: 'agt_big', organization_id: ORG, name: 'a', status: 'revoked', revoked_at: NOW - 100 * DAY_MS, created_at: NOW - 500 * DAY_MS, updated_at: NOW, deleted_at: NOW - 100 * DAY_MS });
  for (let i = 0; i < 501; i++) {
    await store3.insert('agent_tokens', { id: `tok_big_${i}`, organization_id: ORG, agent_id: 'agt_big', token_hash: `h${i}`, token_type: 'enrollment', revoked_at: NOW - 100 * DAY_MS, created_at: NOW - 500 * DAY_MS });
  }
  const out3 = await runOrganizationPurge({ store: store3, orgId: ORG, now: NOW, maxWriteUnits: 5000 });
  eq(await store3.count('agent_tokens', { organization_id: ORG }), 0, 'audit M-2: all 501 tokens explicitly deleted past fetch page');
  eq(store3.rows('audit_logs').filter((r) => r.action === 'agent.revoke').length, 501, 'audit M-2: 501 token audit rows, none cascade-lost');
  assert(out3.done, 'audit M-2: large-token purge completes');
  // M-3: retained result keeps check linkage; check waits.
  const store4 = new MemoryStore();
  await seedPurgeOrg(store4, { retained: true });
  await runOrganizationPurge({ store: store4, orgId: ORG, now: NOW });
  const res = await store4.get('monitoring_results', 'res_1', ORG);
  assert(res && res.check_id === 'chk_1' && res.target_id === 'tgt_1', 'audit M-3: retained result linkage preserved (check/target not nulled)');
  assert(await store4.get('monitoring_checks', 'chk_1', ORG), 'audit M-3: check kept while retained history references it');
  // L-2: budget of 1 still progresses.
  const store5 = new MemoryStore();
  await seedPurgeOrg(store5);
  const state5 = { orgId: ORG, stepIndex: 0, passes: 0, done: false };
  const first = await runOrganizationPurge({ store: store5, orgId: ORG, now: NOW, state: state5, maxWriteUnits: 1 });
  assert(first.operations === 1 && first.budgetStopped, 'audit L-2: maxWriteUnits=1 makes progress (no pair-reserve deadlock)');
  // L-1: GET /usage sums daily rows only.
  const store6 = new MemoryStore();
  const dayStart = Date.UTC(2026, 11, 11);
  await store6.insert('usage_metrics', { id: 'use_d', organization_id: ORG, metric_name: 'rows_written', period_start: dayStart, granularity: 'daily', value: 56000, created_at: NOW });
  await store6.insert('usage_metrics', { id: 'use_h', organization_id: ORG, metric_name: 'rows_written', period_start: dayStart, granularity: 'hourly', value: 3000, created_at: NOW });
  const usage = await getUsage({ store: store6, org: { id: ORG }, now: NOW, quotaConfig: undefined });
  eq(usage.body.usage.rows_written_today, 56000, 'audit L-1: usage today is daily-only, hourly ledger not double-counted');
  assert(usage.body.usage.quota_ladder.actions.showStatus, 'usage: quota ladder status exposed at 70% (show-status step)');
}

// Ladder step 2 operational wiring: stretch advances next_run_at.
{
  const store = new MemoryStore();
  const dayStart = Date.UTC(2026, 11, 11);
  await store.insert('usage_metrics', { id: 'use_press', organization_id: ORG, metric_name: 'rows_written', period_start: dayStart, granularity: 'daily', value: 72000, created_at: NOW });
  await store.insert('monitoring_checks', { id: 'achk_s', organization_id: ORG, target_id: 'tgt_a', name: 's', check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 300, enabled: 1, created_at: NOW });
  await store.insert('monitoring_schedules', { id: 'asch_s', organization_id: ORG, check_id: 'achk_s', interval_seconds: 300, enabled: 1, next_run_at: NOW - 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  await runDispatcherTick(store, { now: NOW, budget: 10, orgId: ORG });
  eq((await store.get('monitoring_schedules', 'asch_s', ORG)).next_run_at, NOW + 900 * 1000, 'ladder stretch wired: 90% usage advances next_run_at by 3x interval (5 -> 15 min)');
  const store2 = new MemoryStore();
  await store2.insert('monitoring_checks', { id: 'achk_s', organization_id: ORG, target_id: 'tgt_a', name: 's', check_type: 'http_status', probe_source: 'local_agent', interval_seconds: 300, enabled: 1, created_at: NOW });
  await store2.insert('monitoring_schedules', { id: 'asch_s', organization_id: ORG, check_id: 'achk_s', interval_seconds: 300, enabled: 1, next_run_at: NOW - 1000, last_run_at: null, last_job_id: null, created_at: NOW, updated_at: NOW });
  await runDispatcherTick(store2, { now: NOW, budget: 10, orgId: ORG });
  eq((await store2.get('monitoring_schedules', 'asch_s', ORG)).next_run_at, NOW + 300 * 1000, 'ladder stretch wired: no usage pressure advances by 1x interval');
}

// Re-audit R-1/R-2 regressions.
{
  const store = new MemoryStore();
  await seedPurgeOrg(store, { retained: true });
  // Remove RESTRICT-referencing retained rows; keep only a retained
  // completed job (SET NULL target link) inside its 30d window.
  await store.deleteHard('monitoring_results', 'res_1', ORG);
  await store.deleteHard('incidents', 'inc_1', ORG);
  await store.update('agent_jobs', 'job_1', { completed_at: NOW - DAY_MS, updated_at: NOW - DAY_MS }, ORG);
  await runOrganizationPurge({ store, orgId: ORG, now: NOW });
  const job = await store.get('agent_jobs', 'job_1', ORG);
  assert(job && job.target_id === 'tgt_1', 're-audit R-1: retained job target linkage preserved');
  assert(await store.get('monitoring_targets', 'tgt_1', ORG), 're-audit R-1: target kept while retained job references it');
  const store2 = new MemoryStore();
  await seedPurgeOrg(store2);
  await store2.update('agents', 'agt_1', { deleted_at: NOW - 100 * DAY_MS, revoked_at: NOW - DAY_MS }, ORG);
  await runOrganizationPurge({ store: store2, orgId: ORG, now: NOW });
  assert(await store2.get('agents', 'agt_1', ORG), 're-audit R-2: agent revoked 1d ago retained despite 100d soft-delete');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
