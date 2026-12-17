/**
 * FS AI NetMonitor — history writes (Round 2, Phase 5).
 * Phase 5 engine build, Round 2 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. Local harness only; the D1Store SQL
 * in this path is NEVER executed here (no D1 database exists).
 *
 * Sources:
 * - File 08 (S-11): monitoring_results INSERT k=7 (7 rows written per
 *   INSERT — the k factor); usage_metrics 4 rows written per USAGE row
 *   (file 08 §(b)); DELETE 1 flat per row; steady-state per check cloud
 *   10 / agent 21 (file 08 §(h)).
 * - D-EB-10 (a), DELEGATED 2026-12-09: attempt_index on monitoring_results
 *   (0 = initial attempt, 1+ = retries) distinguishes the attempts of one
 *   job_id. Same convention as handlers.mjs result ingestion
 *   (attempt_index: job.retry_count || 0).
 * - Truth contract (truth.mjs, P4-T11): every stored result carries the
 *   8 truth fields; latency_ms is null when unknown, never 0; a
 *   truth-violating result is NOT stored (validateTruth rejects it here).
 * - Quota planning model (quota.mjs writeUnitsForRows, PROVISIONAL):
 *   1 row written = 1 write-unit.
 *
 * CORRECTED READING (Round 2 fix, 2026-12-09) — the Round 2 "4 usage
 * rows per result, charge 11" misread file 08 §(b) and is REMOVED:
 * - File 08 §(b): usage_metrics costs 4 rows written PER USAGE ROW —
 *   and the usage rows in the fixture are HOURLY rollups (900 usage
 *   rows per 8,100 result rows: 7 metric names x distinct hourly
 *   period_starts), NOT one usage row per result.
 * - File 08 §(h) recomputation: cloud per-check insertion = 7 + 2 = 9;
 *   agent = 7 + 6 + 4 + 3 = 20; steady-state cloud 10 / agent 21.
 *   NEITHER per-check figure includes a per-result usage charge.
 * - P4-T07 line 146: "Usage ledger: writes batched and aggregated (one
 *   row per user per hour), never one row per check."
 * - P4-T07 line 214: "cloud check = 2 writes (result INSERT +
 *   monitoring_schedules.next_run_at UPDATE); agent check = 5 writes
 *   (job INSERT + claim UPDATE + completion UPDATE + result INSERT +
 *   schedule UPDATE)".
 * The 14-vs-10 gap is RESOLVED by this corrected reading: the cloud
 * components are result INSERT 7 + schedule UPDATE 2 = 9 at insertion,
 * steady state 10 (9 + 1 DELETE at retention, file 08 §(h)). There is
 * no per-result usage charge to reconcile. The usage ledger is written
 * by AGGREGATION (hourly), not per result — see writeHourlyUsageLedger.
 *
 * Write accounting for one stored result (storeResult):
 *   resultRows 1,
 *   resultWriteUnits = writeUnitsForRows(7)  [k=7, file 08 §(a)],
 *   writeUnits = 7.
 * No usage-ledger row is written here. Never describe 7 as a measured
 * D1 cost — D1Store SQL is never executed in this workspace; 7 is the
 * S-11 measured rows-written value from file 08, charged here as
 * planning-model write-units.
 */
import { newId } from './store.mjs';
import { writeUnitsForRows } from './quota.mjs';
import { validateTruth } from './truth.mjs';

// S-11 measured costs (file 08): monitoring_results INSERT writes k=7 rows;
// each usage_metrics row INSERT writes 4 rows (file 08 §(b)).
export const RESULT_INSERT_ROWS_WRITTEN = 7;
export const USAGE_ROW_ROWS_WRITTEN = 4;

// UTC day-start (epoch ms) for a timestamp.
export function utcDayStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0);
}

// UTC hour-start (epoch ms) for a timestamp — the hourly ledger period.
export function utcHourStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), 0, 0);
}

// The usage ledger, written by aggregation (P4-T07 line 146: "writes
// batched and aggregated (one row per user per hour), never one row per
// check"). `totals` is the hour's aggregated totals as
// { metricName: value } — one usage_metrics row is written per metric
// for this (user, hour); a single-metric hour writes exactly one row.
// Metric names reuse the ledger names readers already use — 'rows_written'
// is the name the router reads (router.mjs line 260, daily granularity)
// and handlers.mjs reads for quota display; per-source check counts use
// '<probe_source>_checks'. No new metric name is invented here.
// Each usage row INSERT costs 4 rows written (file 08 §(b)) — charged
// in the returned accounting as 4 per row. Rows are upserted through
// store.insertUsageMetrics (ON CONFLICT value += delta in D1, so a
// re-run of the same hour accumulates instead of duplicating rows).
// Returns { ok: true, rows, accounting }.
export async function writeHourlyUsageLedger({ store, orgId, periodStart, totals, now = Date.now() } = {}) {
  const hourStart = utcHourStart(periodStart);
  const rows = Object.entries(totals || {}).map(([metricName, value]) => ({
    id: `use_${orgId}_${metricName}_hourly_${hourStart}`,
    organization_id: orgId,
    metric_name: metricName,
    period_start: hourStart,
    period_end: hourStart + 60 * 60 * 1000,
    granularity: 'hourly',
    value,
    details_json: null,
    created_at: now,
  }));
  if (rows.length > 0) {
    await store.insertUsageMetrics(rows);
  }
  const accounting = {
    usageRows: rows.length,
    usageWriteUnits: writeUnitsForRows(USAGE_ROW_ROWS_WRITTEN * rows.length),
  };
  return { ok: true, rows, accounting };
}

// Store one probe result. ONLY the monitoring_results row is written —
// the usage ledger is aggregation's job (writeHourlyUsageLedger), not
// this function's.
// `result` is the monitoring_results row shape (see handlers.mjs result
// ingestion for the field list); `attemptIndex` defaults to
// result.attempt_index ?? 0 (D-EB-10 (a)).
// Returns { ok: true, result, accounting } or { ok: false, errors } when
// the truth contract fails — a truth-violating result is never stored.
export async function storeResult({ store, orgId, result, attemptIndex = null, now = Date.now() } = {}) {
  const truth = {
    probe_source: result.probe_source,
    execution_location: result.execution_location,
    method: result.method,
    measured_at: result.measured_at,
    data_quality: result.data_quality,
    execution_state: result.execution_state,
    confidence: result.confidence,
    error_code: result.error_code ?? null,
    error_message: result.error_message ?? null,
    sample_count: result.sample_count ?? 1,
  };
  const check = validateTruth(truth, { checkType: result.check_type ?? null });
  if (!check.ok) return { ok: false, errors: check.errors };

  const row = {
    id: result.id || newId('res'),
    organization_id: orgId,
    project_id: result.project_id ?? null,
    target_id: result.target_id,
    check_id: result.check_id ?? null,
    agent_id: result.agent_id ?? null,
    job_id: result.job_id ?? null,
    attempt_index: attemptIndex ?? result.attempt_index ?? 0,
    run_id: result.run_id ?? null,
    probe_source: result.probe_source,
    execution_location: result.execution_location,
    method: result.method,
    measured_at: result.measured_at,
    data_quality: result.data_quality,
    execution_state: result.execution_state,
    confidence: result.confidence,
    error_code: result.error_code ?? null,
    error_message: result.error_message ?? null,
    latency_ms: result.latency_ms ?? null,
    value_json: typeof result.value_json === 'string'
      ? result.value_json
      : JSON.stringify(result.value ?? result.value_json ?? {}),
    sample_count: result.sample_count ?? 1,
    success_count: result.success_count ?? (result.execution_state === 'SUCCESS' ? 1 : 0),
    granularity: result.granularity ?? 'raw',
    idempotency_key: result.idempotency_key ?? null,
    payload_hash: result.payload_hash ?? null,
    original_response_json: result.original_response_json ?? null,
    created_at: result.created_at ?? now,
  };
  await store.insertResult(row);

  const accounting = {
    resultRows: 1,
    resultWriteUnits: writeUnitsForRows(RESULT_INSERT_ROWS_WRITTEN),
    writeUnits: writeUnitsForRows(RESULT_INSERT_ROWS_WRITTEN),
  };
  return { ok: true, result: row, accounting };
}
