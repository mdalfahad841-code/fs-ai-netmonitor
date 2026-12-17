/**
 * FS AI NetMonitor — retention rules (P4-T08) + purge procedure (P4-T85 /
 * D-PURGE-1) + job pinning (P4-T86 / D-JOB-1) + org-purge gate (P4-T82 /
 * D-ORG-1).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T08 (retention), P4-T05 §5, OWNER_RESPONSES_57.md
 * (D-ORG-1 (a) retention wins; D-PURGE-1 (a) confirmed as design-start
 * deliverable; D-JOB-1 (a) pin jobs backing open incidents).
 *
 * Decided rules implemented here:
 * - D-ORG-1 (a) RETENTION WINS: the org purge waits for the longest
 *   retention (up to 400 days for daily usage rows). A soft-deleted org
 *   stops all monitoring immediately (deleted_at set); its hard deletion
 *   completes only when the last retained row for that org ages out.
 * - D-JOB-1 (a) PIN JOBS: a job (and its result_summary_json) backing an
 *   open incident is pinned like its result rows, until 7 days after
 *   resolution (mirroring Retention §5.4).
 * - D-PURGE-1 (a): the purge procedure (order, resumability, failure
 *   handling, audit rows for credential/channel deletions) + the Phase 7
 *   purge test + the purge write budget in the quota manager are specified
 *   at Phase 4 design start, alongside the DDL. The matrix alone does not
 *   close G-3. Deletes count as rows written (P4-T07 §7); no source
 *   budgets purge writes — the purge budget is carried here as a
 *   PROVISIONAL figure (see purgeWriteBudget).
 * - Open incidents are NEVER deleted; their evidence is materialised into
 *   evidence_json at creation; raw rows backing an open incident are
 *   pinned until 7 days after resolution.
 */
import { RETENTION } from './constants.mjs';
import { FK_RULES } from './fkRules.mjs';
import { writeUnitsForRows, orgQuotaLadder, chargeRowsWritten } from './quota.mjs';
import { deriveConfidence } from './truth.mjs';
import { buildAuditRow } from './audit.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;

// Retention window per table/row kind, in days. Audit logs: 180 days,
// OWNER-RULED 2026-12-16 (Phase 8 D-P8-3); swept by auditRetentionSweep.
export const RETENTION_WINDOWS = Object.freeze({
  monitoring_results_raw: RETENTION.RESULTS_RAW_DAYS, // 7
  monitoring_results_hourly: RETENTION.RESULTS_HOURLY_DAYS, // 90
  monitoring_results_daily: RETENTION.RESULTS_DAILY_DAYS, // 365
  incidents_resolved: RETENTION.INCIDENTS_RESOLVED_DAYS, // 365; open: never
  alerts_resolved: RETENTION.ALERTS_RESOLVED_DAYS, // 180; firing: never
  agent_jobs_completed: RETENTION.AGENT_JOBS_COMPLETED_DAYS, // 30, unless pinned (D-JOB-1)
  agent_tokens_expired: RETENTION.AGENT_TOKENS_EXPIRED_DAYS, // 30
  alert_rules_soft_deleted: RETENTION.ALERT_RULES_SOFT_DELETED_DAYS, // 90
  agents_revoked: RETENTION.AGENTS_REVOKED_DAYS, // 90
  memberships_revoked: RETENTION.MEMBERSHIPS_REVOKED_DAYS, // 90
  usage_metrics_hourly: RETENTION.USAGE_HOURLY_DAYS, // 30
  usage_metrics_daily: RETENTION.USAGE_DAILY_DAYS, // 400 — longest; D-ORG-1 turns on this
  audit_logs: RETENTION.AUDIT_LOGS_DAYS, // 180, owner-ruled D-P8-3
});

// Is a row past its retention window? `ageMs` is now - relevant timestamp.
export function isPastRetention(kind, ageMs) {
  const days = RETENTION_WINDOWS[kind];
  if (days === null || days === undefined) return false; // no rule -> never delete
  return ageMs > days * DAY_MS;
}

// Is a result row pinned by an open incident? Pinned rows are deleted 7
// days after the incident resolves, never while it is open.
export function isResultPinned({ incidentStatus, incidentResolvedAt }, now = Date.now()) {
  if (incidentStatus && incidentStatus !== 'resolved') return true; // open: pinned
  if (incidentStatus === 'resolved' && incidentResolvedAt) {
    return now - incidentResolvedAt < RETENTION.INCIDENT_PIN_AFTER_RESOLUTION_DAYS * DAY_MS;
  }
  return false;
}

// Is a job pinned by D-JOB-1 (a)? A job backing an open incident is pinned
// until 7 days after resolution. `job` carries `backsOpenIncident` and the
// incident's resolution time (resolvedAtMs, null while open).
export function isJobPinned(job, now = Date.now()) {
  if (!job.backsOpenIncident) return false;
  if (!job.incidentResolvedAtMs) return true; // incident still open
  return now - job.incidentResolvedAtMs < RETENTION.INCIDENT_PIN_AFTER_RESOLUTION_DAYS * DAY_MS;
}

// D-ORG-1 (a) retention wins: an org's hard deletion completes only when
// the last retained row ages out. `latestRetainedAtMs` is the newest
// created_at among the org's retained rows (usage daily rows live 400 days).
// Returns { ready, waitUntilMs, blockingKind }.
export function orgPurgeReadiness({ orgDeletedAtMs, latestRetainedAtMs }, now = Date.now()) {
  if (!orgDeletedAtMs) return { ready: false, reason: 'organization is not soft-deleted' };
  const longestWindowMs = RETENTION.USAGE_DAILY_DAYS * DAY_MS; // 400 days
  const waitUntilMs = Math.max(
    orgDeletedAtMs + RETENTION.ORG_SOFT_DELETED_DAYS * DAY_MS,
    (latestRetainedAtMs || 0) + longestWindowMs,
  );
  if (now >= waitUntilMs) return { ready: true, waitUntilMs, blockingKind: null };
  const blockingKind = latestRetainedAtMs && latestRetainedAtMs + longestWindowMs > orgDeletedAtMs + RETENTION.ORG_SOFT_DELETED_DAYS * DAY_MS
    ? 'usage_metrics daily (400 days)'
    : 'org soft-delete window (90 days)';
  return { ready: false, waitUntilMs, blockingKind };
}

// Purge order (D-PURGE-1): explicit deletes in dependency order, children
// before parents, RESTRICT children first (they block the parent delete
// until removed explicitly). CASCADE children (FK-18, FK-25, FK-37, FK-43)
// are deleted by the DB and need no explicit step — but FK-43 tokens and
// FK-13 channels DO need an explicit audit row each (a bare CASCADE cannot
// produce it), so the procedure writes those audit rows BEFORE the delete.
// SET NULL children need no step (the DB nulls them).
// The order below is derived from fkRules.mjs: every RESTRICT child of
// organizations, in an order where no step deletes a row another step
// still references.
export const PURGE_ORDER = Object.freeze([
  // Phase 7 Round 2 correction to the Phase 4 draft order: credential
  // rows (with audit) precede agents; retention-gated history precedes
  // the config parents it RESTRICT-references; organizations last.
  'agent_tokens', // FK-08/FK-43; one audit row per revocation/deletion
  'notification_channels', // FK-13; one audit row per deletion
  'monitoring_schedules', // FK-06/FK-37
  'agent_jobs', // FK-09; completed/failed past 30d, pinned jobs skipped
  'monitoring_results', // FK-05; raw 7d / hourly 90d / daily 365d, pinned skipped
  'alerts', // FK-10; resolved past 180d only, firing never deleted
  'incidents', // FK-12; resolved past 365d only, open never deleted
  'usage_metrics', // FK-15; hourly past 30d, daily past 400d
  'alert_rules', // FK-11/FK-34/FK-40; before checks/targets (D-RULE-1)
  'monitoring_checks', // FK-04/FK-30
  'monitoring_targets', // FK-03; blocked while retained results/incidents reference it
  'agents', // FK-07; after tokens/jobs/results links are cleared/nulled
  'projects', // FK-02; only when no targets remain
  'memberships', // FK-01; only once no retained org history remains
  'organizations', // parent last
  // audit_logs (FK-14 SET NULL) and user_preferences (FK-16 SET NULL)
  // survive with nulled org links — no purge step deletes them.
]);

// Purge write budget (D-PURGE-1, PROVISIONAL): deletes count as rows
// written (P4-T07 §7). No source budgets purge writes. Planning figure:
// the purge runs in batches and never exceeds the platform reserve in a
// single run. (PROVISIONAL — final numbers BLOCKED on S-11.)
export function purgeWriteBudget({ rowsToDelete, batchSize = 1000 }) {
  const batches = Math.ceil(rowsToDelete / batchSize);
  return {
    rowsToDelete,
    batchSize,
    batches,
    writeUnits: rowsToDelete, // 1 delete = 1 row written (planning model, PROVISIONAL)
    note: 'Purge runs in batches with sleeps, inside the write budget, or not at all (P4-T05 §7.3). (PROVISIONAL)',
  };
}

// One resumable purge step. `state` = { orgId, stepIndex, cursor, done }.
// The procedure is resumable: a failure leaves the state at the last
// completed batch, and the next run continues from the cursor. Returns the
// next state; it never deletes a row the rules above forbid.
export function nextPurgeStep(state) {
  if (state.done) return state;
  const table = PURGE_ORDER[state.stepIndex];
  if (!table) return { ...state, done: true };
  return { ...state, table, cursor: state.cursor ?? null };
}

export function fkRulesSummaryForPurge() {
  return FK_RULES.map((r) => `${r.id} ${r.childTable}.${r.childColumn} -> ${r.parentTable} ON DELETE ${r.action}`).join('\n');
}

// ---------------------------------------------------------------------------
// Round 2 additions (Phase 5 engine build, 2026-12-09). These ADD aggregation
// + sweep; they do NOT change any existing rule above.
// BOUNDARY: retentionSweep is the engine's retention application (delete
// rows past their window, skipping pinned rows). The organization purge
// procedure itself is runOrganizationPurge below (Phase 7 Round 2).
// Sources: S-10 (file 14) §10.3 aggregation shapes — hourly 368.64 B/row,
// daily 409.60 B/row, combined 389.12 B/row (the Phase 3 ~50 B/row
// assumption REFUTED ~7.8×; standalone raw 200.2489 B/row); S-11 (file 08)
// DELETE 1 flat per row; retention windows above (raw 7d / hourly 90d /
// daily 365d).
// ---------------------------------------------------------------------------

// S-10.3 measured aggregation row shapes (bytes per aggregated row).
export const AGGREGATION_BYTES_PER_ROW = Object.freeze({
  hourly: 368.64,
  daily: 409.60,
  combined: 389.12, // mean of the hourly + daily shapes, per S-10.3
});

const PERIOD_MS = Object.freeze({ hourly: 60 * 60 * 1000, daily: 24 * 60 * 60 * 1000 });

function periodStartOf(measuredAt, granularity) {
  const period = PERIOD_MS[granularity];
  return Math.floor(measuredAt / period) * period;
}

function mean(values) {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

// Aggregate raw (or hourly) result rows into hourly/daily rollups.
// `rows` are monitoring_results rows; grouping is per
// (organization_id, check_id, target_id, period). Each output row carries
// granularity + period_start + the S-10.3 row shape (bytes_per_row_estimate
// 368.64 hourly / 409.60 daily), sample/success/failure counts, and
// mean/min/max latency over non-null latency_ms (null when no sample
// measured latency — never 0 as a stand-in). Pure function: no store.
export function aggregateResults({ rows, granularity }) {
  if (!PERIOD_MS[granularity]) throw new Error(`unknown granularity: ${granularity}`);
  const groups = new Map();
  for (const row of rows) {
    const measuredAt = row.measured_at ?? row.created_at;
    if (measuredAt === undefined || measuredAt === null) continue;
    const periodStart = periodStartOf(measuredAt, granularity);
    const key = [row.organization_id, row.check_id ?? '', row.target_id ?? '', periodStart].join('|');
    if (!groups.has(key)) {
      groups.set(key, {
        organization_id: row.organization_id,
        check_id: row.check_id ?? null,
        target_id: row.target_id ?? null,
        period_start: periodStart,
        latencies: [],
        sample_count: 0,
        success_count: 0,
        failure_count: 0,
      });
    }
    const g = groups.get(key);
    g.sample_count += 1;
    if (row.execution_state === 'SUCCESS') g.success_count += 1;
    else g.failure_count += 1;
    if (row.latency_ms !== null && row.latency_ms !== undefined) g.latencies.push(row.latency_ms);
  }
  return [...groups.values()].map((g) => ({
    id: `agg_${granularity}_${g.organization_id}_${g.check_id ?? 'none'}_${g.period_start}`,
    organization_id: g.organization_id,
    check_id: g.check_id,
    target_id: g.target_id,
    granularity,
    period_start: g.period_start,
    period_end: g.period_start + PERIOD_MS[granularity],
    sample_count: g.sample_count,
    success_count: g.success_count,
    failure_count: g.failure_count,
    mean_latency_ms: mean(g.latencies),
    min_latency_ms: g.latencies.length ? Math.min(...g.latencies) : null,
    max_latency_ms: g.latencies.length ? Math.max(...g.latencies) : null,
    bytes_per_row_estimate: AGGREGATION_BYTES_PER_ROW[granularity],
    created_at: Date.now(),
  }));
}

// ---------------------------------------------------------------------------
// Aggregate-early consumer (Phase 8 Round 3, defect D-P7R2-4, ladder
// step 3). Under quota pressure (>=85%) the raw window shortens for the
// day: raw rows from completed UTC days (measured before today's UTC
// midnight) are rolled into hourly rows immediately instead of waiting
// for the normal 7-day raw cutoff, and the summarized raw rows are
// deleted. Guardrails, all fail-closed:
// - incident-pinned checks are skipped whole (open incident, or resolved
//   <7 days ago) — pinned evidence is never aggregated away;
// - groups of 1 are left raw (1 -> 1 saves nothing and loses detail);
// - a pre-existing rollup for the same hour is honoured only when its
//   summarized_ids already cover the whole group (partial overlap skips
//   the group, so nothing is double-counted or lost);
// - the rollup row carries the full truth contract with
//   data_quality ESTIMATED (a distribution summary, never presented as a
//   single measured sample) and value_json distribution statistics;
// - bounded scan (<=500 rows, the D1Store page cap); truncated is honest.
// Write accounting: rollup INSERT 6 rows written (measured result-insert
// cost) + 1 per raw DELETE. Aggregation under pressure trades today's
// writes for storage; the bound + counts make that trade visible, and
// the maintenance caller audit-logs it (retention.aggregate_early).
// ---------------------------------------------------------------------------
function percentile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export async function aggregateEarlyResults({ store, now = Date.now(), orgId = null, limit = 500 } = {}) {
  if (!Number.isFinite(limit) || Math.floor(limit) < 1) {
    throw new Error(`aggregateEarlyResults: limit must be a positive integer, got ${limit}`);
  }
  const effectiveLimit = Math.min(Math.floor(limit), 500);
  const d = new Date(now);
  const cutoff = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); // start of today UTC
  const filter = orgId ? { organization_id: orgId } : {};
  const rows = await store.list('monitoring_results', filter, { limit: effectiveLimit });
  const truncated = rows.length >= effectiveLimit;

  const incidents = await store.list('incidents', filter, { limit: 500 });
  const incidentsTruncated = incidents.length >= 500;
  const pinByCheck = new Map();
  for (const inc of incidents) {
    if (!inc.check_id) continue;
    const cur = pinByCheck.get(inc.check_id);
    // Audit H-1: pin if ANY incident pins — an open incident always
    // wins; among resolved, the MOST RECENT resolved_at wins, so a
    // recently-resolved incident pins regardless of list order.
    if (inc.status !== 'resolved') pinByCheck.set(inc.check_id, { incidentStatus: inc.status, incidentResolvedAt: null });
    else if (inc.resolved_at && (!cur || (cur.incidentStatus === 'resolved' && inc.resolved_at > cur.incidentResolvedAt))) {
      pinByCheck.set(inc.check_id, { incidentStatus: 'resolved', incidentResolvedAt: inc.resolved_at });
    }
  }

  const groups = new Map();
  let scanned = 0;
  let skippedPinned = 0;
  for (const row of rows) {
    if (row.granularity && row.granularity !== 'raw') continue;
    const measuredAt = row.measured_at ?? row.created_at;
    if (measuredAt === null || measuredAt === undefined || measuredAt >= cutoff) continue;
    scanned += 1;
    const pin = pinByCheck.get(row.check_id) || { incidentStatus: null, incidentResolvedAt: null };
    if (isResultPinned(pin, now)) { skippedPinned += 1; continue; }
    const periodStart = periodStartOf(measuredAt, 'hourly');
    const key = [row.organization_id, row.check_id ?? '', row.target_id ?? '', row.probe_source, row.method, row.execution_location, periodStart].join('|');
    if (!groups.has(key)) groups.set(key, { periodStart, rows: [] });
    groups.get(key).rows.push(row);
  }

  let rollupsCreated = 0;
  let rawDeleted = 0;
  let skippedSingle = 0;
  let skippedExisting = 0;
  for (const { periodStart, rows: group } of groups.values()) {
    if (group.length < 2) { skippedSingle += group.length; continue; }
    const first = group[0];
    const rollupId = `agg_hourly_${first.organization_id}_${first.check_id ?? 'none'}_${first.target_id ?? 'none'}_${first.probe_source}_${first.method}_${first.execution_location}_${periodStart}`; // audit M-5c: id matches grouping key
    const existing = await store.get('monitoring_results', rollupId, first.organization_id);
    if (existing) {
      let summarized = [];
      try { summarized = JSON.parse(existing.value_json || '{}').summarized_ids || []; } catch { summarized = []; }
      const covered = group.every((r) => summarized.includes(r.id));
      if (!covered) { skippedExisting += group.length; continue; }
      for (const r of group) { await store.deleteHard('monitoring_results', r.id, r.organization_id); rawDeleted += 1; }
      continue;
    }
    const latencies = group.map((r) => r.latency_ms).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
    const success = group.filter((r) => r.execution_state === 'SUCCESS').length;
    const failure = group.length - success;
    const executionState = failure === 0 ? 'SUCCESS' : success > 0 ? 'PARTIAL' : 'FAILED';
    const meanLatency = mean(latencies);
    const rollup = {
      id: rollupId,
      organization_id: first.organization_id,
      project_id: first.project_id ?? null,
      target_id: first.target_id,
      check_id: first.check_id ?? null,
      agent_id: null,
      job_id: null,
      attempt_index: 0,
      run_id: null,
      probe_source: first.probe_source,
      execution_location: first.execution_location,
      method: first.method,
      measured_at: periodStart,
      data_quality: 'ESTIMATED',
      execution_state: executionState,
      confidence: deriveConfidence({ sampleCount: group.length, dataQuality: 'ESTIMATED', executionState }),
      error_code: executionState === 'SUCCESS' ? null : 'AGGREGATED_FAILURES',
      error_message: executionState === 'SUCCESS' ? null : `${failure} of ${group.length} summarized samples did not succeed.`,
      latency_ms: meanLatency,
      value_json: JSON.stringify({
        aggregation: 'hourly',
        period_start: periodStart,
        period_end: periodStart + PERIOD_MS.hourly,
        min: latencies.length ? latencies[0] : null,
        median: latencies.length ? percentile(latencies, 0.5) : null,
        p95: latencies.length ? percentile(latencies, 0.95) : null,
        max: latencies.length ? latencies[latencies.length - 1] : null,
        mean: meanLatency,
        samples: group.length,
        success,
        failure,
        uptime_pct: group.length ? (success / group.length) * 100 : null,
        summarized_ids: group.map((r) => r.id),
      }),
      sample_count: group.length,
      success_count: success,
      granularity: 'hourly',
      idempotency_key: rollupId,
      payload_hash: null,
      original_response_json: null,
      created_at: now,
    };
    await store.insert('monitoring_results', rollup);
    rollupsCreated += 1;
    for (const r of group) { await store.deleteHard('monitoring_results', r.id, r.organization_id); rawDeleted += 1; }
  }

  return {
    cutoff,
    scanned,
    rollupsCreated,
    rawDeleted,
    skippedPinned,
    skippedSingle,
    skippedExisting,
    truncated,
    incidentsTruncated,
    writeUnits: writeUnitsForRows(rollupsCreated * 6 + rawDeleted),
  };
}

// Scheduled maintenance consumer for ladder step 3: for each org whose
// daily usage is in aggregate-early pressure, run the early rollup once
// (bounded) and audit-log the counts. Orgs below the throttle fraction
// are untouched — normal retention timing applies to them.
export async function runQuotaLadderMaintenance({ store, now = Date.now(), limit = 500 } = {}) {
  const orgs = await store.list('organizations', {}, { limit: 500 });
  const results = [];
  for (const org of orgs) {
    if (org.deleted_at) continue;
    const ladder = await orgQuotaLadder(store, org.id, now);
    if (!ladder.actions.aggregateEarly) continue;
    const out = await aggregateEarlyResults({ store, now, orgId: org.id, limit });
    await chargeRowsWritten(store, org.id, out.writeUnits, now); // audit H-2 producer
    if (out.rollupsCreated > 0 || out.rawDeleted > 0) {
      await store.insertAudit(buildAuditRow({
        organizationId: org.id,
        actorType: 'system',
        action: 'retention.aggregate_early',
        resourceType: 'organization',
        resourceId: org.id,
        details: {
          ladder_step: 3,
          rollups_created: out.rollupsCreated,
          raw_deleted: out.rawDeleted,
          skipped_pinned: out.skippedPinned,
          write_units: out.writeUnits,
        },
        createdAt: now,
      }));
    }
    results.push({ organization_id: org.id, ...out });
  }
  return { organizationsChecked: orgs.length, organizationsAggregated: results.length, results };
}

function resultRetentionKind(row) {
  if (row.granularity === 'hourly') return 'monitoring_results_hourly';
  if (row.granularity === 'daily') return 'monitoring_results_daily';
  return 'monitoring_results_raw';
}

// Retention sweep: deletes monitoring_results rows past their window
// (raw 7d / hourly 90d / daily 365d) and completed agent_jobs past 30d,
// SKIPPING pinned rows. Pinning: a result/job whose check has an OPEN
// incident is pinned (isResultPinned / isJobPinned) — open incidents are
// NEVER deleted, and their backing rows survive until 7 days after
// resolution. The schema carries no incident link on monitoring_results,
// so pinning is applied conservatively at check level (all results of a
// check with an open incident are pinned, not just the exact backing
// rows) — recorded here, not hidden.
// DELETE cost is 1 flat per row (S-11). Returns { deleted,
// skippedPinned, writeUnits, resultsDeleted, jobsDeleted, scanned,
// truncated }. Single pass, `limit` rows max per table (default 1000);
// truncated: true means rows remain unscanned — call again. The effective
// per-table cap is min(limit, 500): D1Store.list caps every page at 500
// (boundedLimit), so comparing against the raw limit would report
// truncated: false on D1 while rows remain unscanned (audit 51 H-1
// pattern, fixed here too 2026-12-16).
export async function retentionSweep({ store, now = Date.now(), limit = 1000 } = {}) {
  if (!Number.isFinite(limit) || Math.floor(limit) < 1) {
    throw new Error(`retentionSweep: limit must be a positive integer, got ${limit}`);
  }
  const effectiveLimit = Math.min(Math.floor(limit), 500); // D1Store.list cap
  const incidents = await store.list('incidents', {}, { limit: 500 });
  const openByCheck = new Map();
  const resolvedAtByCheck = new Map();
  for (const inc of incidents) {
    if (!inc.check_id) continue;
    if (inc.status !== 'resolved') openByCheck.set(inc.check_id, inc);
    else if (inc.resolved_at && !resolvedAtByCheck.has(inc.check_id)) resolvedAtByCheck.set(inc.check_id, inc.resolved_at);
  }
  const pinStateForCheck = (checkId) => {
    const open = openByCheck.get(checkId);
    if (open) return { incidentStatus: open.status, incidentResolvedAt: null };
    const resolvedAt = resolvedAtByCheck.get(checkId);
    if (resolvedAt) return { incidentStatus: 'resolved', incidentResolvedAt: resolvedAt };
    return { incidentStatus: null, incidentResolvedAt: null };
  };

  let deleted = 0;
  let skippedPinned = 0;
  let resultsDeleted = 0;
  let jobsDeleted = 0;

  const results = await store.list('monitoring_results', {}, { limit: effectiveLimit });
  const resultsTruncated = results.length >= effectiveLimit;
  for (const row of results) {
    const ageMs = now - (row.measured_at ?? row.created_at ?? now);
    if (!isPastRetention(resultRetentionKind(row), ageMs)) continue;
    const pin = pinStateForCheck(row.check_id);
    if (isResultPinned(pin, now)) { skippedPinned += 1; continue; }
    await store.deleteHard('monitoring_results', row.id, row.organization_id);
    deleted += 1;
    resultsDeleted += 1;
  }

  const jobs = await store.list('agent_jobs', {}, { limit: effectiveLimit });
  const jobsTruncated = jobs.length >= effectiveLimit;
  for (const job of jobs) {
    if (job.status !== 'completed' && job.status !== 'failed') continue;
    const ageMs = now - (job.completed_at ?? job.updated_at ?? now);
    if (!isPastRetention('agent_jobs_completed', ageMs)) continue;
    const pin = pinStateForCheck(job.check_id);
    const jobPin = {
      backsOpenIncident: pin.incidentStatus !== null && pin.incidentStatus !== 'resolved',
      incidentResolvedAtMs: pin.incidentResolvedAt,
    };
    if (isJobPinned(jobPin, now)) { skippedPinned += 1; continue; }
    await store.deleteHard('agent_jobs', job.id, job.organization_id);
    deleted += 1;
    jobsDeleted += 1;
  }

  return {
    deleted,
    skippedPinned,
    writeUnits: writeUnitsForRows(deleted), // DELETE 1 flat per row (S-11)
    resultsDeleted,
    jobsDeleted,
    scanned: results.length + jobs.length,
    truncated: resultsTruncated || jobsTruncated,
  };
}

// ---------------------------------------------------------------------------
// Audit-log retention sweeper (Phase 8 Round 1, 2026-12-16; P-11).
// Owner rulings implemented: D-P8-3 audit logs kept 180 days, then deleted;
// D-P8-4 ip_address null at collection except auth/security actions (audit.mjs
// choke point), retained IPs nulled at 30 days. P-11 discipline: never delete
// silently — one 'retention.audit_swept' notice row records the counts, the
// return value logs them, and a verification re-scan reports anything still
// past either window in the scanned set. Single pass; truncated: true means
// rows remain unscanned — call again. The notice row itself is a normal
// audit row: ip null, swept at 180 days like the rest.
// `limit` is the requested page size; paging reaches the oldest rows (list
// is newest-first), capped at 100 pages per run (truncated: true beyond).
// Deletes/updates count as rows written (writeUnits).
//
// Audit 51 H-1 fix (2026-12-16): D1Store.list caps every page at 500
// (boundedLimit, d1Store.mjs), so paging at the default limit=1000 broke
// after the newest 500 rows on the real store and verification falsely
// reported clean. The effective page size is therefore min(limit, 500) —
// the same store cap PURGE_FETCH_LIMIT mirrors below — and paging breaks
// only on a short page at THAT size. If the two caps ever diverge, this
// constant must move with d1Store.mjs boundedLimit.
// ---------------------------------------------------------------------------
export const AUDIT_SWEEP_MAX_PAGE = 500; // D1Store.list cap (boundedLimit)
const AUDIT_SWEEP_MAX_PAGES = 100;

export async function auditRetentionSweep({ store, now = Date.now(), limit = 1000 } = {}) {
  if (!Number.isFinite(limit) || Math.floor(limit) < 1) {
    throw new Error(`auditRetentionSweep: limit must be a positive integer, got ${limit}`);
  }
  const pageSize = Math.min(Math.floor(limit), AUDIT_SWEEP_MAX_PAGE);
  const auditDays = RETENTION.AUDIT_LOGS_DAYS; // 180 (D-P8-3)
  const ipDays = RETENTION.AUDIT_IP_DAYS; // 30 (D-P8-4)
  // store.list orders newest-first, so page through with offset to reach
  // the oldest rows (the ones past the window); collect before deleting so
  // offsets do not shift under us. Page cap keeps one run bounded.
  const rows = [];
  let truncated = false;
  for (let page = 0; page < AUDIT_SWEEP_MAX_PAGES; page += 1) {
    const batch = await store.list('audit_logs', {}, { limit: pageSize, offset: page * pageSize });
    rows.push(...batch);
    if (batch.length < pageSize) break;
    if (page === AUDIT_SWEEP_MAX_PAGES - 1) {
      // Full last page: probe one row past the cap so `truncated` is
      // honest when the table ends exactly at the page cap.
      const probe = await store.list('audit_logs', {}, { limit: 1, offset: AUDIT_SWEEP_MAX_PAGES * pageSize });
      truncated = probe.length > 0;
    }
  }
  let deleted = 0;
  let ipsNulled = 0;
  for (const row of rows) {
    const ageMs = now - (row.created_at ?? now);
    if (ageMs > auditDays * DAY_MS) {
      await store.deleteHard('audit_logs', row.id, row.organization_id ?? null);
      deleted += 1;
      continue;
    }
    if (row.ip_address !== null && row.ip_address !== undefined && ageMs > ipDays * DAY_MS) {
      await store.update('audit_logs', row.id, { ip_address: null }, row.organization_id ?? null);
      ipsNulled += 1;
    }
  }
  // Verification query (P-11): re-scan and count anything still past a
  // window. This must be 0 after a clean sweep (unless truncated). Same
  // effective page size as the sweep (H-1): paging at the raw `limit`
  // would stop at the newest 500 on D1 and falsely report clean.
  const after = [];
  let verificationTruncated = false;
  for (let page = 0; page < AUDIT_SWEEP_MAX_PAGES; page += 1) {
    const batch = await store.list('audit_logs', {}, { limit: pageSize, offset: page * pageSize });
    after.push(...batch);
    if (batch.length < pageSize) break;
    if (page === AUDIT_SWEEP_MAX_PAGES - 1) {
      const probe = await store.list('audit_logs', {}, { limit: 1, offset: AUDIT_SWEEP_MAX_PAGES * pageSize });
      verificationTruncated = probe.length > 0;
    }
  }
  let remainingPastWindow = 0;
  let remainingIpPastWindow = 0;
  for (const row of after) {
    const ageMs = now - (row.created_at ?? now);
    if (ageMs > auditDays * DAY_MS) remainingPastWindow += 1;
    else if (row.ip_address !== null && row.ip_address !== undefined && ageMs > ipDays * DAY_MS) remainingIpPastWindow += 1;
  }
  let noticeWritten = false;
  if (deleted > 0 || ipsNulled > 0) {
    const notice = buildAuditRow({
      organizationId: null, actorType: 'system', action: 'retention.audit_swept',
      resourceType: 'audit_logs', resourceId: null,
      details: {
        audit_logs_deleted: deleted, ips_nulled: ipsNulled,
        audit_retention_days: auditDays, ip_retention_days: ipDays,
        scanned: rows.length, truncated, verification_truncated: verificationTruncated,
        remaining_past_window: remainingPastWindow,
        remaining_ip_past_window: remainingIpPastWindow,
      },
      createdAt: now,
    });
    await store.insertAudit(notice);
    noticeWritten = true;
  }
  return {
    deleted, ipsNulled, noticeWritten,
    scanned: rows.length, truncated, verificationTruncated, pageSize,
    remainingPastWindow, remainingIpPastWindow,
    writeUnits: writeUnitsForRows(deleted + ipsNulled + (noticeWritten ? 1 : 0)),
  };
}

// ---------------------------------------------------------------------------
// Organization purge procedure (Phase 7 Round 2; D-PURGE-1 / T-PG-01..05).
//
// Executes the decided design against the Store interface (MemoryStore in
// harness, D1Store on a throwaway under D-P7-14): soft-deleted org only;
// SET NULL links nulled explicitly; credential/channel rows deleted with
// one deterministic audit row each; retention-gated history and pinned
// rows are left in place (D-ORG-1 retention wins — the purge stages over
// time and reports `waiting`, it never forces a delete); RESTRICT
// blockers are reported, never skipped silently; the organization row is
// deleted last, only when no org child remains except audit_logs /
// user_preferences (whose org links are nulled; audit rows are never
// deleted here — the owner-ruled 180-day audit retention (D-P8-3,
// 2026-12-16) is enforced by auditRetentionSweep above, not by purge).
//
// Resumability/idempotency: `state` is caller-persisted and mutated in
// place ({ orgId, stepIndex, passes, done }); a budget stop or thrown
// store error leaves stepIndex on the interrupted step, and re-running
// with the same state continues there. Already-deleted rows are absent
// and deterministic audit IDs prevent duplicate audit rows, so a resumed
// or repeated run neither double-deletes nor double-audits. A staged
// (waiting) purge re-runs from step 0 on the next pass so rows whose
// retention expired in the meantime are picked up.
//
// Write accounting: each delete/update/audit insert is charged 1 modeled
// write-unit (DELETE is 1 flat per S-11; update/audit index costs are
// NOT measured here). This is a planning model, not meta.rows_written —
// T-PG-05's measured per-invocation cost remains a D-P7-14 live step.
// `maxWriteUnits` stops the run before the next write; an audit+delete
// pair split by the budget resumes idempotently (deterministic audit id).
// ---------------------------------------------------------------------------

export const PURGE_STEPS = Object.freeze([
  'null-org-links',
  ...PURGE_ORDER,
]);

const PURGE_FETCH_LIMIT = 500; // D1Store list cap; truncation is reported

function purgeAuditId(orgId, table, rowId) {
  return `aud_purge_${orgId}_${table}_${rowId}`.slice(0, 180);
}

export async function runOrganizationPurge({
  store,
  orgId,
  now = Date.now(),
  state = null,
  maxWriteUnits = 1000,
  onOperation = null,
} = {}) {
  if (!store || !orgId) throw new Error('runOrganizationPurge requires store and orgId');
  const org = await store.get('organizations', orgId);
  const st = state || { orgId, stepIndex: 0, passes: 0, done: false };
  if (st.orgId !== orgId) throw new Error('purge state orgId mismatch');
  const out = {
    done: false,
    waiting: false,
    budgetStopped: false,
    truncated: false,
    state: st,
    deletedByTable: {},
    nulledByTable: {},
    auditRowsWritten: 0,
    auditRowIds: [],
    operations: 0,
    modeledWriteUnits: 0,
    blockers: [],
    retainedByTable: {},
  };
  if (st.done) { out.done = true; return out; }
  if (!org) { st.done = true; out.done = true; out.alreadyPurged = true; return out; }
  if (!org.deleted_at) {
    out.blockers.push({ table: 'organizations', id: orgId, reason: 'organization is not soft-deleted; purge refused' });
    out.waiting = true;
    return out;
  }
  // Draft §4 org purge step 1 + D-ORG-1: hard purge starts only after
  // the 90-day org soft-delete window. Before that: zero writes, waiting.
  if (now - org.deleted_at < RETENTION.ORG_SOFT_DELETED_DAYS * DAY_MS) {
    out.blockers.push({ table: 'organizations', id: orgId, reason: 'inside 90-day org soft-delete window; purge waits' });
    out.waiting = true;
    return out;
  }
  if (st.stepIndex >= PURGE_STEPS.length) { st.stepIndex = 0; } // new staged pass
  st.passes = (st.passes || 0) + 1;
  st.lastRunAt = now;

  const budgetLeft = (units) => out.modeledWriteUnits + units <= maxWriteUnits;
  async function write(kind, table, id, fn, units = 1) {
    if (!budgetLeft(units)) { out.budgetStopped = true; return false; }
    await fn();
    out.operations += 1;
    out.modeledWriteUnits += units;
    if (kind === 'delete') out.deletedByTable[table] = (out.deletedByTable[table] || 0) + 1;
    if (kind === 'null') out.nulledByTable[table] = (out.nulledByTable[table] || 0) + 1;
    if (kind === 'audit') out.auditRowsWritten += 1;
    if (typeof onOperation === 'function') await onOperation({ kind, table, id, modeledWriteUnits: out.modeledWriteUnits });
    return true;
  }
  async function listOrg(table) {
    const rows = await store.list(table, { organization_id: orgId }, { limit: PURGE_FETCH_LIMIT });
    if (rows.length >= PURGE_FETCH_LIMIT) out.truncated = true;
    return rows;
  }
  function retain(table, row, reason) {
    out.retainedByTable[table] = (out.retainedByTable[table] || 0) + 1;
    if (out.blockers.length < 50) out.blockers.push({ table, id: row.id, reason });
  }
  async function auditOnce(action, table, row, details) {
    const id = purgeAuditId(orgId, table, row.id);
    const existing = await store.get('audit_logs', id);
    if (existing) { if (!out.auditRowIds.includes(id)) out.auditRowIds.push(id); return true; } // idempotent resume: already audited
    const auditRow = buildAuditRow({
      organizationId: orgId, actorType: 'system', action,
      resourceType: table, resourceId: row.id,
      // organization_id also in details: the org link column is nulled
      // before the parent delete (FK-14 SET NULL design), so without
      // this the retained row is untraceable to its org — live final
      // round 2026-12-14 counted 0 by organization_id after writing 1.
      details: { ...details, organization_id: orgId }, createdAt: now,
    });
    auditRow.id = id;
    const ok = await write('audit', 'audit_logs', id, () => store.insertAudit(auditRow));
    if (ok && !out.auditRowIds.includes(id)) out.auditRowIds.push(id);
    return ok;
  }
  // Explicitly null SET NULL child links pointing at a parent row before
  // deleting it (T-PG-02 order), rather than relying on DB SET NULL.
  async function nullLinksTo(parentTable, parentId) {
    for (const rule of FK_RULES) {
      if (rule.parentTable !== parentTable || rule.action !== 'SET NULL') continue;
      const children = await store.list(rule.childTable, { [rule.childColumn]: parentId }, { limit: PURGE_FETCH_LIMIT });
      for (const child of children) {
        if (child.organization_id !== undefined && child.organization_id !== null && child.organization_id !== orgId) continue;
        const ok = await write('null', rule.childTable, child.id,
          () => store.update(rule.childTable, child.id, { [rule.childColumn]: null }));
        if (!ok) return false;
      }
    }
    return true;
  }
  async function restrictReferences(parentTable, parentId) {
    const refs = [];
    for (const rule of FK_RULES) {
      if (rule.parentTable !== parentTable || rule.action !== 'RESTRICT') continue;
      const children = await store.list(rule.childTable, { [rule.childColumn]: parentId }, { limit: 5 });
      for (const child of children) refs.push({ rule: rule.id, table: rule.childTable, id: child.id });
    }
    return refs;
  }
  // History-linkage guard (audit M-3): deleting a config parent would
  // SET NULL the link on retained history rows (results/jobs/alerts/
  // incidents), destroying evidence linkage and corrupting pinning.
  // Such parents wait until the referencing history ages out. Cascade
  // children (tokens/schedules) likewise block until explicitly cleared
  // with their audit rows (audit M-2: never let FK CASCADE delete
  // unaudited credential rows beyond a fetch page).
  const HISTORY_TABLES = new Set(['monitoring_results', 'agent_jobs', 'alerts', 'incidents']);
  async function linkageReferences(parentTable, parentId) {
    const refs = [];
    for (const rule of FK_RULES) {
      if (rule.parentTable !== parentTable) continue;
      if (rule.action === 'CASCADE' || (rule.action === 'SET NULL' && HISTORY_TABLES.has(rule.childTable))) {
        const children = await store.list(rule.childTable, { [rule.childColumn]: parentId }, { limit: 5 });
        for (const child of children) refs.push({ rule: rule.id, table: rule.childTable, id: child.id });
      }
    }
    return refs;
  }
  async function deleteGuarded(table, rows, opts = {}) {
    for (const row of rows) {
      const refs = [...await restrictReferences(table, row.id), ...await linkageReferences(table, row.id)];
      if (refs.length) { retain(table, row, `references remain (${refs.map((r) => `${r.rule}:${r.table}`).join(', ')})`); continue; }
      if (!(await deleteRows(table, [row], opts))) return false;
    }
    return true;
  }
  // Loop unconditional config steps past the 500-row fetch page so a
  // large table completes in one pass (subject to write budget).
  async function deleteAllPages(table, opts = {}) {
    for (;;) {
      const rows = await listOrg(table);
      if (!rows.length) return true;
      const before = out.deletedByTable[table] || 0;
      if (!(await deleteRows(table, rows, opts))) return false;
      if ((out.deletedByTable[table] || 0) === before) return true; // no progress (all retained)
      if (rows.length < PURGE_FETCH_LIMIT) return true;
    }
  }

  // Pin state from incidents (open pins; resolved pins for 7 days).
  const incidents = await listOrg('incidents');
  const pinForCheck = (checkId) => {
    const open = incidents.find((i) => i.check_id === checkId && i.status !== 'resolved');
    if (open) return { incidentStatus: open.status, incidentResolvedAt: null };
    const resolved = incidents
      .filter((i) => i.check_id === checkId && i.status === 'resolved' && i.resolved_at)
      .sort((a, b) => b.resolved_at - a.resolved_at)[0];
    return { incidentStatus: resolved ? 'resolved' : null, incidentResolvedAt: resolved?.resolved_at ?? null };
  };

  const age = (row, fields) => {
    for (const f of fields) if (row[f]) return now - row[f];
    return 0;
  };

  async function deleteRows(table, rows, { auditAction = null, auditDetails = null } = {}) {
    for (const row of rows) {
      if (auditAction) {
        // Audit first, then delete: a budget stop between the pair is
        // resumable (deterministic audit id), so even maxWriteUnits=1
        // makes progress instead of deadlocking on a pair reserve.
        if (!(await auditOnce(auditAction, table, row, auditDetails ? auditDetails(row) : { purge: true }))) return false;
      }
      if (!(await nullLinksTo(table, row.id))) return false;
      const ok = await write('delete', table, row.id, () => store.deleteHard(table, row.id, orgId));
      if (!ok) return false;
    }
    return true;
  }

  const stepHandlers = {
    'null-org-links': async () => {
      for (const table of ['audit_logs', 'user_preferences']) {
        for (const row of await listOrg(table)) {
          const ok = await write('null', table, row.id,
            () => store.update(table, row.id, { organization_id: null }));
          if (!ok) return false;
        }
      }
      return true;
    },
    agent_tokens: async () => {
      // 30-day expired/revoked/used window (draft §5). A token with no
      // revocation/expiry/use timestamp in an org past the 90-day gate
      // is treated as revoked at soft-delete (draft §2 step 2).
      const eligible = [];
      for (const row of await listOrg('agent_tokens')) {
        const stamp = row.revoked_at || row.used_at || (row.expires_at && row.expires_at < now ? row.expires_at : null);
        if (stamp && now - stamp < RETENTION.AGENT_TOKENS_EXPIRED_DAYS * DAY_MS) { retain('agent_tokens', row, 'inside 30-day expired/revoked token window'); continue; }
        eligible.push(row);
      }
      return deleteRows('agent_tokens', eligible, {
        auditAction: 'agent.revoke',
        auditDetails: (row) => ({ purge: true, kind: row.token_type || 'unknown' }),
      });
    },
    notification_channels: async () => deleteAllPages('notification_channels', {
      auditAction: 'notification_channel.delete',
      auditDetails: (row) => ({ purge: true, channel_type: row.channel_type || 'unknown' }),
    }),
    monitoring_schedules: async () => deleteAllPages('monitoring_schedules'),
    agent_jobs: async () => {
      const eligible = [];
      for (const job of await listOrg('agent_jobs')) {
        if (job.status !== 'completed' && job.status !== 'failed') { retain('agent_jobs', job, `job status ${job.status} is not terminal`); continue; }
        if (!isPastRetention('agent_jobs_completed', age(job, ['completed_at', 'updated_at', 'created_at']))) { retain('agent_jobs', job, 'inside 30-day completed-job retention'); continue; }
        const pin = pinForCheck(job.check_id);
        if (isJobPinned({ backsOpenIncident: pin.incidentStatus !== null && pin.incidentStatus !== 'resolved', incidentResolvedAtMs: pin.incidentResolvedAt }, now)) { retain('agent_jobs', job, 'pinned by incident (D-JOB-1)'); continue; }
        eligible.push(job);
      }
      return deleteGuarded('agent_jobs', eligible);
    },
    monitoring_results: async () => {
      const eligible = [];
      for (const row of await listOrg('monitoring_results')) {
        if (!isPastRetention(resultRetentionKind(row), age(row, ['measured_at', 'created_at']))) { retain('monitoring_results', row, `inside ${row.granularity || 'raw'} retention`); continue; }
        if (isResultPinned(pinForCheck(row.check_id), now)) { retain('monitoring_results', row, 'pinned by incident evidence rule'); continue; }
        eligible.push(row);
      }
      return deleteRows('monitoring_results', eligible);
    },
    alerts: async () => {
      const eligible = [];
      for (const row of await listOrg('alerts')) {
        if (row.status !== 'resolved') { retain('alerts', row, `alert status ${row.status} is never auto-deleted`); continue; }
        if (!isPastRetention('alerts_resolved', age(row, ['resolved_at', 'updated_at', 'created_at']))) { retain('alerts', row, 'inside 180-day resolved-alert retention'); continue; }
        eligible.push(row);
      }
      return deleteRows('alerts', eligible);
    },
    incidents: async () => {
      const eligible = [];
      for (const row of incidents) {
        if (row.status !== 'resolved') { retain('incidents', row, 'open incident is never deleted'); continue; }
        if (!isPastRetention('incidents_resolved', age(row, ['resolved_at', 'updated_at', 'created_at']))) { retain('incidents', row, 'inside 365-day resolved-incident retention'); continue; }
        eligible.push(row);
      }
      return deleteGuarded('incidents', eligible);
    },
    usage_metrics: async () => {
      const eligible = [];
      for (const row of await listOrg('usage_metrics')) {
        const kind = row.granularity === 'daily' ? 'usage_metrics_daily' : 'usage_metrics_hourly';
        if (!isPastRetention(kind, age(row, ['period_start', 'created_at']))) { retain('usage_metrics', row, `inside ${row.granularity} usage retention`); continue; }
        eligible.push(row);
      }
      return deleteRows('usage_metrics', eligible);
    },
    alert_rules: async () => {
      const eligible = [];
      for (const row of await listOrg('alert_rules')) {
        if (row.deleted_at && now - row.deleted_at < RETENTION.ALERT_RULES_SOFT_DELETED_DAYS * DAY_MS) { retain('alert_rules', row, 'inside 90-day soft-deleted rule window'); continue; }
        eligible.push(row);
      }
      return deleteGuarded('alert_rules', eligible);
    },
    monitoring_checks: async () => deleteGuarded('monitoring_checks', await listOrg('monitoring_checks')),
    // Targets go through the same linkage guard as checks (re-audit
    // R-1): a retained job/alert target link must not be nulled.
    monitoring_targets: async () => deleteGuarded('monitoring_targets', await listOrg('monitoring_targets')),
    agents: async () => {
      const eligible = [];
      for (const row of await listOrg('agents')) {
        const stamp = Math.max(row.deleted_at || 0, row.revoked_at || 0) || null; // latest of both (re-audit R-2)
        if (stamp && now - stamp < RETENTION.AGENTS_REVOKED_DAYS * DAY_MS) { retain('agents', row, 'inside 90-day revoked-agent window'); continue; }
        eligible.push(row);
      }
      return deleteGuarded('agents', eligible);
    },
    projects: async () => {
      for (const row of await listOrg('projects')) {
        const targets = await store.list('monitoring_targets', { project_id: row.id }, { limit: 5 });
        if (targets.length) { retain('projects', row, 'project still contains targets (409 rule)'); continue; }
        if (!(await deleteGuarded('projects', [row]))) return false;
      }
      return true;
    },
    memberships: async () => {
      // Memberships go only once no retained org history remains, so a
      // staged purge keeps its ownership record until the final pass.
      for (const table of PURGE_ORDER) {
        if (['memberships', 'organizations'].includes(table)) continue;
        const rows = await listOrg(table);
        if (rows.length) { retain('memberships', { id: orgId }, `retained ${table} rows remain; memberships kept until final pass`); return true; }
      }
      const eligible = [];
      for (const row of await listOrg('memberships')) {
        if (row.status === 'revoked' && row.updated_at && now - row.updated_at < RETENTION.MEMBERSHIPS_REVOKED_DAYS * DAY_MS) { retain('memberships', row, 'inside 90-day revoked-membership window'); continue; }
        eligible.push(row);
      }
      return deleteRows('memberships', eligible);
    },
    organizations: async () => {
      for (const table of PURGE_ORDER) {
        if (table === 'organizations') continue;
        const rows = await listOrg(table);
        if (rows.length) { retain('organizations', { id: orgId }, `${rows.length} ${table} row(s) remain`); return true; }
      }
      // Final null of audit/preference org links (incl. purge audit rows),
      // then the parent delete last.
      if (!(await stepHandlers['null-org-links']())) return false;
      const auditId = purgeAuditId(orgId, 'organizations', orgId);
      if (!(await store.get('audit_logs', auditId))) {
        const auditRow = buildAuditRow({
          organizationId: null, actorType: 'system', action: 'organization.delete',
          resourceType: 'organizations', resourceId: orgId,
          details: { purge: true, organization_id: orgId }, createdAt: now,
        });
        auditRow.id = auditId;
        if (!(await write('audit', 'audit_logs', auditId, () => store.insertAudit(auditRow)))) return false;
      }
      if (!out.auditRowIds.includes(auditId)) out.auditRowIds.push(auditId);
      const ok = await write('delete', 'organizations', orgId, () => store.deleteHard('organizations', orgId));
      if (ok) st.done = true;
      return ok;
    },
  };

  // Internal staged passes: linkage guards may keep a parent in an early
  // step while its referencing history is deleted later in the same run
  // (e.g. job -> result). Repeat passes while progress is made; a pass
  // with no deletions is genuinely waiting on retention/blockers.
  for (let pass = 0; pass < 10 && !st.done && !out.budgetStopped; pass++) {
    const deletedBefore = Object.values(out.deletedByTable).reduce((a, b) => a + b, 0);
    while (st.stepIndex < PURGE_STEPS.length) {
      const step = PURGE_STEPS[st.stepIndex];
      const completed = await stepHandlers[step]();
      if (!completed) break; // budget stop: resume on this step
      st.stepIndex += 1;
    }
    if (st.done || out.budgetStopped) break;
    const deletedAfter = Object.values(out.deletedByTable).reduce((a, b) => a + b, 0);
    if (deletedAfter === deletedBefore) break; // waiting: no progress possible now
    st.stepIndex = 0;
  }
  out.done = st.done === true;
  out.waiting = !out.done;
  return out;
}
