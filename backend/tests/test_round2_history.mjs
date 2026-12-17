#!/usr/bin/env node
/**
 * FS AI NetMonitor — Round 2 history + retention tests (Phase 5).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call, no real D1/Worker. MemoryStore only
 * (plus a fake-db stub for the D1Store SQL shape — the SQL is never run
 * against a real database).
 *
 * Exercises history.mjs (storeResult, writeHourlyUsageLedger) and
 * retention.mjs (aggregateResults / retentionSweep). Every assertion
 * prints PASS/FAIL; the process exits non-zero on any failure.
 *
 * Figures asserted: monitoring_results INSERT k=7 (file 08, S-11);
 * usage_metrics 4 rows written per USAGE row at INSERT (file 08 §(b))
 * — the usage rows are hourly rollups, NOT one per result (P4-T07
 * line 146: one row per user per hour, never one row per check), so
 * storeResult writes NO usage row and charges 7; aggregation shapes
 * hourly 368.64 / daily 409.60 / combined 389.12 B/row (file 14 §10.3,
 * S-10); DELETE 1 flat per row (file 08, S-11); retention windows raw
 * 7d / hourly 90d / daily 365d (retention.mjs).
 *
 * CORRECTED (Round 2 fix, 2026-12-09): the earlier "4 usage rows per
 * result, charge 11" misread file 08 §(b) and is removed — see the
 * history.mjs header for the corrected reading and its citations.
 */
import { MemoryStore } from './memoryStore.mjs';
import { D1Store } from '../src/d1Store.mjs';
import { storeResult, writeHourlyUsageLedger, utcDayStart, utcHourStart, RESULT_INSERT_ROWS_WRITTEN, USAGE_ROW_ROWS_WRITTEN } from '../src/history.mjs';
import { aggregateResults, retentionSweep, AGGREGATION_BYTES_PER_ROW, DAY_MS } from '../src/retention.mjs';
import { writeUnitsForRows } from '../src/quota.mjs';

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

const NOW = 1_700_000_000_000; // 2023-11-14T22:13:20Z
const ORG = 'org_1';
const DAY_START = utcDayStart(NOW);

function validResult(overrides = {}) {
  return {
    target_id: 'tgt_1',
    check_id: 'chk_1',
    project_id: null,
    agent_id: null,
    job_id: 'job_1',
    probe_source: 'cloud_probe',
    execution_location: 'cloud_probe',
    method: 'https',
    measured_at: NOW,
    data_quality: 'MEASURED',
    execution_state: 'SUCCESS',
    confidence: 'low',
    error_code: null,
    error_message: null,
    latency_ms: 42,
    value: { status: 200, ok: true },
    sample_count: 1,
    success_count: 1,
    granularity: 'raw',
    ...overrides,
  };
}

async function usage(store, metric, periodStart = DAY_START, granularity = 'daily') {
  const row = await store.getUsage({ organizationId: ORG, metricName: metric, periodStart, granularity });
  return row ? row.value : 0;
}

// ---------------------------------------------------------------------------
// 1. storeResult: k=7 accounting, attempt_index — NO per-result usage rows
//    (CORRECTED Round 2: file 08 §(b) usage rows are hourly rollups;
//    P4-T07 line 146: never one row per check)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const out = await storeResult({ store, orgId: ORG, result: validResult(), now: NOW });
  eq(out.ok, true, 'history: storeResult ok');
  eq(out.accounting.resultRows, 1, 'history: resultRows 1');
  eq(out.accounting.resultWriteUnits, 7, 'history: resultWriteUnits 7 (INSERT k=7, file 08 §(a))');
  eq(out.accounting.writeUnits, 7, 'history: writeUnits 7 (result only — no per-result usage charge)');
  eq(out.accounting.writeUnits, writeUnitsForRows(7), 'history: writeUnits charged via quota writeUnitsForRows');
  assert(!('usageRows' in out.accounting), 'history: accounting carries NO usageRows (ledger is aggregation, not per result)');
  assert(!('usageWriteUnits' in out.accounting), 'history: accounting carries NO usageWriteUnits');
  eq(RESULT_INSERT_ROWS_WRITTEN, 7, 'history: RESULT_INSERT_ROWS_WRITTEN is 7');
  eq(USAGE_ROW_ROWS_WRITTEN, 4, 'history: USAGE_ROW_ROWS_WRITTEN is 4 (per usage row at INSERT, file 08 §(b))');
  eq(out.result.attempt_index, 0, 'history: attempt_index 0 (initial attempt, D-EB-10 (a))');
  eq(out.result.granularity, 'raw', 'history: granularity raw');
  eq(await store.count('monitoring_results', { organization_id: ORG }), 1, 'history: one result row stored');
  eq(await store.count('usage_metrics', { organization_id: ORG }), 0, 'history: NO usage-ledger row written by storeResult');

  // Second store, attempt_index 1 (first retry): still no usage rows.
  const out2 = await storeResult({ store, orgId: ORG, result: validResult({ execution_state: 'FAILED', confidence: 'none', error_code: 'HTTP_500', error_message: 'HTTP status 500', latency_ms: 120, job_id: 'job_1' }), attemptIndex: 1, now: NOW + 1000 });
  eq(out2.ok, true, 'history: retry storeResult ok');
  eq(out2.result.attempt_index, 1, 'history: attempt_index 1 (first retry, D-EB-10 (a))');
  eq(out2.accounting.writeUnits, 7, 'history: retry storeResult also charges 7');
  eq(await store.count('monitoring_results', { organization_id: ORG }), 2, 'history: two result rows stored (one per attempt)');
  eq(await store.count('usage_metrics', { organization_id: ORG }), 0, 'history: still NO usage-ledger rows after two results');
}

// ---------------------------------------------------------------------------
// 1b. writeHourlyUsageLedger: one row per user per hour (P4-T07 line 146),
//     values equal the hour's totals, INSERT cost 4 per usage row
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const hourStart = utcHourStart(NOW);
  eq(hourStart, NOW - (NOW % 3600000), 'ledger: utcHourStart floors to the hour');
  eq(utcHourStart(hourStart + 3599999), hourStart, 'ledger: utcHourStart floors a late-in-hour timestamp to the same hour');

  // Single-metric hour: exactly ONE usage row per user per hour.
  const out = await writeHourlyUsageLedger({ store, orgId: ORG, periodStart: NOW, totals: { rows_written: 27 }, now: NOW });
  eq(out.ok, true, 'ledger: writeHourlyUsageLedger ok');
  eq(out.accounting.usageRows, 1, 'ledger: one usage row for a single-metric hour');
  eq(out.accounting.usageWriteUnits, 4, 'ledger: usageWriteUnits 4 (1 row x 4 rows written, file 08 §(b))');
  eq(out.rows.length, 1, 'ledger: one row returned');
  eq(out.rows[0].metric_name, 'rows_written', 'ledger: metric name is rows_written (the name the router reads, router.mjs line 260)');
  eq(out.rows[0].period_start, hourStart, 'ledger: period_start is the hour start');
  eq(out.rows[0].period_end, hourStart + 3600000, 'ledger: period_end is one hour later');
  eq(out.rows[0].granularity, 'hourly', 'ledger: granularity hourly');
  eq(await usage(store, 'rows_written', hourStart, 'hourly'), 27, 'ledger: rows_written value equals the hour total (27)');
  eq(await store.count('usage_metrics', { organization_id: ORG }), 1, 'ledger: exactly one usage row stored for the hour');

  // Multi-metric hour: one row per metric for the same (user, hour).
  const out2 = await writeHourlyUsageLedger({ store, orgId: ORG, periodStart: NOW + 3600000, totals: { rows_written: 18, results_written: 2 }, now: NOW });
  eq(out2.accounting.usageRows, 2, 'ledger: two usage rows for a two-metric hour');
  eq(out2.accounting.usageWriteUnits, 8, 'ledger: usageWriteUnits 8 (2 rows x 4, file 08 §(b))');
  eq(await usage(store, 'rows_written', hourStart + 3600000, 'hourly'), 18, 'ledger: second hour rows_written equals its total (18)');
  eq(await usage(store, 'results_written', hourStart + 3600000, 'hourly'), 2, 'ledger: second hour results_written equals its total (2)');

  // Re-running the same hour upserts (accumulates), never duplicates rows.
  const out3 = await writeHourlyUsageLedger({ store, orgId: ORG, periodStart: NOW, totals: { rows_written: 5 }, now: NOW });
  eq(out3.accounting.usageRows, 1, 'ledger: re-run writes one row again (upsert)');
  eq(await usage(store, 'rows_written', hourStart, 'hourly'), 32, 'ledger: re-run accumulates value 27 + 5 = 32 (no duplicate row)');
  eq(await store.count('usage_metrics', { organization_id: ORG }), 3, 'ledger: still 3 rows total after the re-run (no duplicates)');

  // Empty totals: nothing written, zero charge.
  const out4 = await writeHourlyUsageLedger({ store, orgId: ORG, periodStart: NOW + 7200000, totals: {}, now: NOW });
  eq(out4.accounting.usageRows, 0, 'ledger: empty totals write no rows');
  eq(out4.accounting.usageWriteUnits, 0, 'ledger: empty totals charge 0');
}

// ---------------------------------------------------------------------------
// 2. storeResult rejects a truth-contract violation (nothing stored)
// ---------------------------------------------------------------------------
{
  const store = new MemoryStore();
  const out = await storeResult({ store, orgId: ORG, result: validResult({ method: 'icmp', check_type: 'https_rtt' }), now: NOW });
  eq(out.ok, false, 'history truth: https_rtt with method icmp rejected (honesty rule §2.1)');
  assert(out.errors && out.errors.length > 0, 'history truth: errors reported');
  eq(await store.count('monitoring_results', { organization_id: ORG }), 0, 'history truth: violating result NOT stored');
  const out2 = await storeResult({ store, orgId: ORG, result: validResult({ execution_state: 'FAILED', confidence: 'none', error_code: null }), now: NOW });
  eq(out2.ok, false, 'history truth: non-SUCCESS without error_code rejected');
}

// ---------------------------------------------------------------------------
// 3. D1Store shape: insertResult + insertUsageMetrics SQL (fake db, never run)
// ---------------------------------------------------------------------------
{
  const seen = [];
  const fakeDb = {
    prepare(sql) {
      return {
        bind(...params) {
          seen.push({ sql, params });
          return { run: async () => ({}), first: async () => null, all: async () => ({ results: [] }) };
        },
      };
    },
  };
  const d1 = new D1Store(fakeDb);
  await d1.insertResult({ id: 'res_1', organization_id: ORG, job_id: 'job_1', attempt_index: 1, method: 'https', measured_at: NOW, created_at: NOW });
  assert(seen[0].sql.includes('INSERT INTO monitoring_results'), 'd1 shape: insertResult writes monitoring_results');
  assert(seen[0].sql.includes('attempt_index'), 'd1 shape: insertResult SQL includes attempt_index');
  eq(seen[0].params[seen[0].sql.split('(')[1].split(')')[0].split(', ').indexOf('attempt_index')], 1, 'd1 shape: attempt_index bound as 1');
  seen.length = 0;
  await d1.insertUsageMetrics([
    { organization_id: ORG, metric_name: 'results_written', period_start: DAY_START, granularity: 'daily', value: 1, created_at: NOW },
  ]);
  assert(seen[0].sql.includes('ON CONFLICT(organization_id, metric_name, period_start, granularity)'), 'd1 shape: insertUsageMetrics upserts on the UNIQUE (org, metric, period, granularity)');
  assert(seen[0].sql.includes('DO UPDATE SET value = usage_metrics.value + excluded.value'), 'd1 shape: insertUsageMetrics accumulates value');
}

// ---------------------------------------------------------------------------
// 4. aggregateResults: shapes per S-10.3
// ---------------------------------------------------------------------------
{
  eq(AGGREGATION_BYTES_PER_ROW.hourly, 368.64, 'agg: hourly shape 368.64 B/row (S-10.3)');
  eq(AGGREGATION_BYTES_PER_ROW.daily, 409.60, 'agg: daily shape 409.60 B/row (S-10.3)');
  eq(AGGREGATION_BYTES_PER_ROW.combined, 389.12, 'agg: combined shape 389.12 B/row (S-10.3)');
  const h = NOW - (NOW % 3600000);
  const rows = [
    { organization_id: ORG, check_id: 'chk_1', target_id: 'tgt_1', measured_at: h + 1000, execution_state: 'SUCCESS', latency_ms: 10 },
    { organization_id: ORG, check_id: 'chk_1', target_id: 'tgt_1', measured_at: h + 2000, execution_state: 'SUCCESS', latency_ms: 20 },
    { organization_id: ORG, check_id: 'chk_1', target_id: 'tgt_1', measured_at: h + 3000, execution_state: 'FAILED', latency_ms: 30 },
    { organization_id: ORG, check_id: 'chk_1', target_id: 'tgt_1', measured_at: h + 3600000, execution_state: 'SUCCESS', latency_ms: 40 },
  ];
  const hourly = aggregateResults({ rows, granularity: 'hourly' });
  eq(hourly.length, 2, 'agg hourly: two hour buckets');
  const first = hourly.find((r) => r.period_start === h);
  eq(first.sample_count, 3, 'agg hourly: sample_count 3');
  eq(first.success_count, 2, 'agg hourly: success_count 2');
  eq(first.failure_count, 1, 'agg hourly: failure_count 1');
  eq(first.mean_latency_ms, 20, 'agg hourly: mean latency 20');
  eq(first.min_latency_ms, 10, 'agg hourly: min latency 10');
  eq(first.max_latency_ms, 30, 'agg hourly: max latency 30');
  eq(first.bytes_per_row_estimate, 368.64, 'agg hourly: row carries the 368.64 shape');
  eq(first.granularity, 'hourly', 'agg hourly: granularity hourly');
  const daily = aggregateResults({ rows, granularity: 'daily' });
  eq(daily.length, 1, 'agg daily: one day bucket');
  eq(daily[0].sample_count, 4, 'agg daily: sample_count 4');
  eq(daily[0].bytes_per_row_estimate, 409.60, 'agg daily: row carries the 409.60 shape');
  eq(daily[0].period_end - daily[0].period_start, 86400000, 'agg daily: period is 24 h');
  // Null latencies: mean/min/max stay null, never 0.
  const nulls = aggregateResults({ rows: [{ organization_id: ORG, check_id: 'chk_1', target_id: 'tgt_1', measured_at: h, execution_state: 'TIMEOUT', latency_ms: null }], granularity: 'hourly' });
  eq(nulls[0].mean_latency_ms, null, 'agg: mean latency null when no sample measured latency (never 0)');
  eq(nulls[0].min_latency_ms, null, 'agg: min latency null when unmeasured');
  let threw = false;
  try { aggregateResults({ rows: [], granularity: 'weekly' }); } catch { threw = true; }
  assert(threw, 'agg: unknown granularity throws');
}

// ---------------------------------------------------------------------------
// 5. retentionSweep: deletes past-window rows, skips pinned rows, DELETE cost
// ---------------------------------------------------------------------------
async function seedResult(store, id, { checkId = 'chk_1', granularity = 'raw', ageDays = 0, measuredAt = null } = {}) {
  await store.insert('monitoring_results', {
    id, organization_id: ORG, project_id: null, target_id: 'tgt_1', check_id: checkId,
    agent_id: null, job_id: 'job_1', attempt_index: 0, run_id: null,
    probe_source: 'cloud_probe', execution_location: 'cloud_probe', method: 'https',
    measured_at: measuredAt ?? (NOW - ageDays * DAY_MS), data_quality: 'MEASURED',
    execution_state: 'SUCCESS', confidence: 'low', error_code: null, error_message: null,
    latency_ms: 10, value_json: '{}', sample_count: 1, success_count: 1,
    granularity, idempotency_key: null, payload_hash: null, original_response_json: null,
    created_at: NOW - ageDays * DAY_MS,
  });
}
{
  const store = new MemoryStore();
  await seedResult(store, 'res_old_raw', { ageDays: 8 }); // raw window 7d -> delete
  await seedResult(store, 'res_new_raw', { ageDays: 1 }); // keep
  await seedResult(store, 'res_old_hourly', { granularity: 'hourly', ageDays: 100 }); // hourly 90d -> delete
  await seedResult(store, 'res_old_daily', { granularity: 'daily', ageDays: 400 }); // daily 365d -> delete
  await seedResult(store, 'res_keep_daily', { granularity: 'daily', ageDays: 100 }); // keep
  const out = await retentionSweep({ store, now: NOW });
  eq(out.resultsDeleted, 3, 'sweep: 3 past-window results deleted');
  eq(out.deleted, 3, 'sweep: deleted 3');
  eq(out.skippedPinned, 0, 'sweep: nothing pinned');
  eq(out.writeUnits, 3, 'sweep: writeUnits = deleted (DELETE 1 flat per row, file 08)');
  eq(out.writeUnits, writeUnitsForRows(3), 'sweep: writeUnits charged via quota writeUnitsForRows');
  eq(await store.get('monitoring_results', 'res_old_raw', ORG), null, 'sweep: old raw row gone');
  assert(await store.get('monitoring_results', 'res_new_raw', ORG), 'sweep: recent raw row kept');
  assert(await store.get('monitoring_results', 'res_keep_daily', ORG), 'sweep: in-window daily row kept');
}
{
  // Pinned rows: open incident pins; resolved < 7d pins; resolved >= 7d frees.
  const store = new MemoryStore();
  await seedResult(store, 'res_pin_open', { checkId: 'chk_open', ageDays: 30 });
  await seedResult(store, 'res_pin_recent', { checkId: 'chk_res', ageDays: 30 });
  await seedResult(store, 'res_pin_free', { checkId: 'chk_old', ageDays: 30 });
  await store.insert('incidents', { id: 'inc_open', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_open', title: 'open', status: 'open', severity: 'critical', started_at: NOW - 5 * DAY_MS, last_transition_at: NOW, resolved_at: null, failure_count: 2, evidence_json: '[]', timeline_json: '[]', created_at: NOW, updated_at: NOW });
  await store.insert('incidents', { id: 'inc_res', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_res', title: 'res', status: 'resolved', severity: 'critical', started_at: NOW - 10 * DAY_MS, last_transition_at: NOW, resolved_at: NOW - 3 * DAY_MS, failure_count: 2, evidence_json: '[]', timeline_json: '[]', created_at: NOW, updated_at: NOW });
  await store.insert('incidents', { id: 'inc_old', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_old', title: 'old', status: 'resolved', severity: 'critical', started_at: NOW - 20 * DAY_MS, last_transition_at: NOW, resolved_at: NOW - 8 * DAY_MS, failure_count: 2, evidence_json: '[]', timeline_json: '[]', created_at: NOW, updated_at: NOW });
  const out = await retentionSweep({ store, now: NOW });
  eq(out.skippedPinned, 2, 'sweep pinned: 2 rows skipped (open incident + resolved 3d ago, inside 7d pin)');
  eq(out.resultsDeleted, 1, 'sweep pinned: only the row behind the 8d-resolved incident deleted');
  assert(await store.get('monitoring_results', 'res_pin_open', ORG), 'sweep pinned: open-incident row NEVER deleted');
  assert(await store.get('monitoring_results', 'res_pin_recent', ORG), 'sweep pinned: recently-resolved row still pinned');
  eq(await store.get('monitoring_results', 'res_pin_free', ORG), null, 'sweep pinned: row freed 7d after resolution deleted');
}
{
  // Completed jobs past 30d are swept; jobs backing an open incident pin.
  const store = new MemoryStore();
  await store.insert('agent_jobs', { id: 'job_old', organization_id: ORG, agent_id: null, check_id: 'chk_1', target_id: 'tgt_1', job_type: 'http_status', payload_json: '{}', status: 'completed', lease_expires_at: null, retry_count: 0, max_retries: 3, idempotency_key: 'k1', result_summary_json: null, created_at: NOW - 40 * DAY_MS, updated_at: NOW - 40 * DAY_MS, claimed_at: null, completed_at: NOW - 40 * DAY_MS });
  await store.insert('agent_jobs', { id: 'job_pin', organization_id: ORG, agent_id: null, check_id: 'chk_open', target_id: 'tgt_1', job_type: 'http_status', payload_json: '{}', status: 'completed', lease_expires_at: null, retry_count: 0, max_retries: 3, idempotency_key: 'k2', result_summary_json: null, created_at: NOW - 40 * DAY_MS, updated_at: NOW - 40 * DAY_MS, claimed_at: null, completed_at: NOW - 40 * DAY_MS });
  await store.insert('agent_jobs', { id: 'job_live', organization_id: ORG, agent_id: null, check_id: 'chk_1', target_id: 'tgt_1', job_type: 'http_status', payload_json: '{}', status: 'scheduled', lease_expires_at: null, retry_count: 0, max_retries: 3, idempotency_key: 'k3', result_summary_json: null, created_at: NOW - 40 * DAY_MS, updated_at: NOW - 40 * DAY_MS, claimed_at: null, completed_at: null });
  await store.insert('incidents', { id: 'inc_open', organization_id: ORG, target_id: 'tgt_1', check_id: 'chk_open', title: 'open', status: 'open', severity: 'critical', started_at: NOW - 5 * DAY_MS, last_transition_at: NOW, resolved_at: null, failure_count: 2, evidence_json: '[]', timeline_json: '[]', created_at: NOW, updated_at: NOW });
  const out = await retentionSweep({ store, now: NOW });
  eq(out.jobsDeleted, 1, 'sweep jobs: 1 completed job past 30d deleted');
  eq(out.skippedPinned, 1, 'sweep jobs: 1 job pinned by open incident (D-JOB-1)');
  eq(await store.get('agent_jobs', 'job_old', ORG), null, 'sweep jobs: old completed job gone');
  assert(await store.get('agent_jobs', 'job_pin', ORG), 'sweep jobs: pinned job kept');
  assert(await store.get('agent_jobs', 'job_live', ORG), 'sweep jobs: non-terminal job never swept');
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
