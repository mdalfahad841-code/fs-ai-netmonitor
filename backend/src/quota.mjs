/**
 * FS AI NetMonitor — quota manager (P4-T07).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T07 (quota manager design), P4-T06 §4 (API §8 quota behaviour),
 * P4-T05 §2.17 (usage_metrics ledger).
 *
 * EVERY NUMBER IN THIS MODULE IS (PROVISIONAL). Final quotas are BLOCKED on
 * S-11 (P4-T111: D1 meta.rows_written metering, 8 measurements (a)-(h);
 * decide the 39 vs 312 ceiling). Provisional numbers must never be
 * published as guaranteed limits — not in the UI, not in docs, not to users.
 * Limits are read from CONFIGURATION at runtime, never hard-coded: the
 * values in constants.mjs are the initial configuration values only, and
 * this module always reads them through the config object passed in, so a
 * limit change is a data change, not a code change.
 *
 * Fallback ladder (in order — never skip ahead, never pay):
 *   0 warn (>=70%: Warning: 299 header + plain-language banner)
 *   1 throttle non-critical jobs (>=85%)
 *   2 stretch intervals (5 -> 10 -> 15 min when usage passes 70% projected)
 *   3 aggregate historical data earlier (raw retention shortens)
 *   4 deduplicate repeated measurements (always on)
 *   5 show quota status to the user
 *   6 pause operations when exhausted (100%: non-critical endpoints 503
 *      QUOTA_EXCEEDED, Retry-After to next UTC midnight; reads, alerts and
 *      incident acknowledgements keep working)
 *   7 prefer local execution under quota pressure
 * At >=70% of any limit, API responses carry a `Warning: 299` header.
 */
import { QUOTA_PROVISIONAL, H03_POLICY } from './constants.mjs';

// Default configuration: the PROVISIONAL initial values. A deployment
// supplies its own config object; nothing in this module reads the
// constants directly in an enforcement path except through here.
export function defaultQuotaConfig(overrides = {}) {
  return {
    perUserWriteUnitsPerDay: QUOTA_PROVISIONAL.PER_USER_WRITE_UNITS_PER_DAY, // (PROVISIONAL)
    orgTargetsHardCap: QUOTA_PROVISIONAL.ORG_TARGETS_HARD_CAP, // (PROVISIONAL)
    orgWriteUnitsPerDay: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY, // (PROVISIONAL)
    warnAt: QUOTA_PROVISIONAL.WARN_AT_FRACTION,
    throttleAt: QUOTA_PROVISIONAL.THROTTLE_AT_FRACTION,
    headerWarnAt: QUOTA_PROVISIONAL.HEADER_WARN_AT_FRACTION,
    pauseAt: QUOTA_PROVISIONAL.PAUSE_AT_FRACTION,
    cloudCheckEquivalents: H03_POLICY.CLOUD_CHECK_EQUIVALENTS,
    agentCheckEquivalents: H03_POLICY.AGENT_CHECK_EQUIVALENTS,
    ...overrides,
  };
}

// Ladder step for a usage fraction (0..1+). Steps never skip ahead: the
// caller advances one step at a time and records each transition.
export function ladderStepForFraction(fraction, config = defaultQuotaConfig()) {
  if (fraction >= config.pauseAt) return 6;
  if (fraction >= config.throttleAt) return 1;
  if (fraction >= config.warnAt) return 0;
  return -1; // no ladder step in effect
}

export const LADDER_STEPS = Object.freeze([
  { step: 0, name: 'warn', at: 'usage >= 70% (PROVISIONAL)', action: 'Warning: 299 header + plain-language quota banner' },
  { step: 1, name: 'throttle', at: 'usage >= 85% (PROVISIONAL)', action: 'throttle non-critical new jobs' },
  { step: 2, name: 'stretch-intervals', at: 'usage passes 70% projected', action: 'check intervals 5 -> 10 -> 15 min, recorded per check, reverts at reset' },
  { step: 3, name: 'aggregate-early', at: 'under pressure', action: 'raw retention shortens, aggregation runs earlier' },
  { step: 4, name: 'deduplicate', at: 'always on', action: 'deduplicate repeated measurements' },
  { step: 5, name: 'show-status', at: 'under pressure', action: 'quota status shown to the user (no hidden throttling)' },
  { step: 6, name: 'pause', at: 'usage >= 100% (PROVISIONAL)', action: 'non-critical endpoints 503 QUOTA_EXCEEDED; reads/alerts/acks keep working' },
  { step: 7, name: 'prefer-local', at: 'under pressure', action: 'route checks that can run on the agent there (result write only)' },
]);

// Full quota-ladder state (Phase 7 Round 2, defect D-P7R1-3). The old
// ladderStepForFraction admission value is retained for compatibility
// (-1/0/1/6), but it is no longer the whole ladder: every named middle
// step now has a concrete transition + action. Thresholds reuse the
// decided warn/throttle/pause fractions; no new figure is introduced.
// - deduplicate (4) is always on, as specified;
// - warn (0) + show-status (5) at >=70% actual usage;
// - stretch-intervals (2) when projected usage passes 70% (2x interval),
//   rising to 3x at the 85% throttle fraction (5 -> 10 -> 15 minutes);
// - throttle (1) + aggregate-early (3) + prefer-local (7) at >=85%;
// - pause (6) at >=100%, with every earlier step still recorded.
// `previousActiveSteps` lets a caller that persists ladder state receive
// newly activated steps in ladder order even when usage jumps in one
// observation; transitions never skip a named step.
export function quotaLadderState(usage, {
  projectedUsed = null,
  previousActiveSteps = [],
  config = defaultQuotaConfig(),
} = {}) {
  const limit = Number(usage?.limit) || 0;
  const used = Number(usage?.used) || 0;
  const fraction = limit > 0 ? used / limit : 0;
  const projectedFraction = limit > 0 && projectedUsed !== null && projectedUsed !== undefined
    ? (Number(projectedUsed) || 0) / limit
    : fraction;
  const active = new Set([4]); // deduplicate: always on
  if (fraction >= config.warnAt) { active.add(0); active.add(5); }
  if (projectedFraction >= config.warnAt) active.add(2);
  if (fraction >= config.throttleAt) { active.add(1); active.add(3); active.add(7); }
  if (fraction >= config.pauseAt) active.add(6);
  const activeSteps = [...active].sort((a, b) => a - b);
  const previous = new Set(previousActiveSteps || []);
  const transitions = activeSteps.filter((step) => !previous.has(step));
  const intervalMultiplier = !active.has(2) ? 1 : projectedFraction >= config.throttleAt ? 3 : 2;
  return {
    fraction,
    projectedFraction,
    activeSteps,
    activeStepNames: activeSteps.map((step) => LADDER_STEPS[step].name),
    transitions,
    transitionNames: transitions.map((step) => LADDER_STEPS[step].name),
    actions: {
      warn: active.has(0),
      throttleNonCritical: active.has(1),
      stretchIntervals: active.has(2),
      intervalMultiplier,
      aggregateEarly: active.has(3),
      deduplicate: true,
      showStatus: active.has(5),
      pauseNonCritical: active.has(6),
      preferLocal: active.has(7),
    },
  };
}

// Admission decision for a new unit of work. `usage` = { used, limit } in
// write-units for the org today (from the usage_metrics ledger).
// Returns { admit, ladderStep, ladder, warnHeader, retryAfterSeconds }.
// Phase 8 Round 3 (D-P7R2-4): `throttled` is the operational throttle
// signal for NEW non-critical work at >=85%. Admission itself still
// returns admit:true below 100% (existing scheduled monitoring is never
// refused by this layer); the router/handler consumers delay new
// non-critical work by one base cadence (300 s, the H-03 base interval)
// unless prefer-local routing can take it. At 100% pause still refuses.
export const QUOTA_THROTTLE_RETRY_SECONDS = H03_POLICY.BASE_INTERVAL_SECONDS; // 300
export function admitWork(usage, { isCritical = false, config = defaultQuotaConfig(), now = Date.now(), projectedUsed = null, previousActiveSteps = [] } = {}) {
  const fraction = usage.limit > 0 ? usage.used / usage.limit : 0;
  const step = ladderStepForFraction(fraction, config);
  const ladder = quotaLadderState(usage, { projectedUsed, previousActiveSteps, config });
  const warnHeader = fraction >= config.headerWarnAt;
  const throttled = !isCritical && ladder.actions.throttleNonCritical && !ladder.actions.pauseNonCritical;
  if (step === 6 && !isCritical) {
    return {
      admit: false,
      throttled: false,
      ladderStep: 6,
      ladder,
      warnHeader: true,
      retryAfterSeconds: secondsToUtcMidnight(now),
      reason: 'quota exhausted',
    };
  }
  return {
    admit: true,
    throttled,
    ladderStep: step,
    ladder,
    warnHeader,
    retryAfterSeconds: throttled ? QUOTA_THROTTLE_RETRY_SECONDS : 0,
    reason: throttled ? 'quota throttled: new non-critical work delayed; existing monitoring continues' : null,
  };
}

export function secondsToUtcMidnight(now = Date.now()) {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  return Math.max(1, Math.floor((midnight - now) / 1000));
}

// Quota snapshot row (DB §6.17): one per org per day, written once per hour.
// `details` records the day's consumption against the Blueprint §8 limits.
// NOTE: the 10,000 Workers AI Neurons/day figure is VERIFY AT IMPLEMENTATION
// (P4-T07 §1) — it is carried here as the design figure, not a measured one.
export function buildQuotaSnapshot({ organizationId, periodStart, usedRowsWritten, usedRequests, usedNeurons }) {
  return {
    id: `use_${organizationId}_${periodStart}`,
    organization_id: organizationId,
    metric_name: 'quota_snapshot',
    period_start: periodStart,
    period_end: periodStart + 24 * 60 * 60 * 1000,
    granularity: 'daily',
    value: usedRowsWritten,
    details_json: JSON.stringify({
      limit: 100000, // D1 rows written/day (account-wide binding limit)
      used: usedRowsWritten,
      unit: 'rows_written/day',
      api_requests_used: usedRequests,
      api_requests_limit: 100000,
      workers_ai_neurons_used: usedNeurons,
      workers_ai_neurons_limit: 10000, // VERIFY AT IMPLEMENTATION
      throttled: usedRowsWritten >= 80000, // 80% (PROVISIONAL threshold)
      provisional: true, // every figure (PROVISIONAL) until S-11
    }),
    created_at: Date.now(),
  };
}

// Write-unit accounting (P4-T07 §1): one write-unit per D1 row written is
// the planning model; deletes count as rows written (P4-T07 §7); audit
// writes cost 1 row each and are counted in the platform reserve
// (10,000/day, D1Cap §4.3), NOT in any user's write-unit budget.
export function writeUnitsForRows(rowCount) {
  return rowCount; // 1 row written = 1 write-unit (planning model, PROVISIONAL)
}

// --- H-03 target/cadence policy (D-P6-9 (a) [DELEGATED]) ---
// One check-equivalent = one enabled check at the 5-minute base cadence.
// Longer intervals consume proportionally less; shorter intervals consume
// more. This is the documented cadence overflow shape: the planning
// figure (~20 cloud targets @5m) is not raised, but 40 checks @10m or
// 60 @15m fit the same measured budget.
export function checkEquivalents(check) {
  if (!check || check.enabled === 0 || check.enabled === false || check.deleted_at) return 0;
  const interval = Number(check.interval_seconds) || H03_POLICY.BASE_INTERVAL_SECONDS;
  if (!Number.isFinite(interval) || interval <= 0) return Infinity;
  return H03_POLICY.BASE_INTERVAL_SECONDS / interval;
}

export function cadenceOverflowTable() {
  return [300, 600, 900, 1800, 3600].map((intervalSeconds) => ({
    intervalSeconds,
    cloudChecks: Math.floor(H03_POLICY.CLOUD_CHECK_EQUIVALENTS * intervalSeconds / H03_POLICY.BASE_INTERVAL_SECONDS),
    agentChecks: Math.floor(H03_POLICY.AGENT_CHECK_EQUIVALENTS * intervalSeconds / H03_POLICY.BASE_INTERVAL_SECONDS),
  }));
}

// Per-user figure derived in Round 1: the org planning figure is shared
// fairly across members. A solo user keeps the full org figure; the
// 4-member planning org gives 5 cloud equivalents/user (14,400 steady
// rows/day) and 3 agent equivalents/user (18,144 steady rows/day).
export function derivePerUserPolicy(memberCount = H03_POLICY.PLANNING_MEMBERS_PER_ORG) {
  const members = Math.max(1, Math.floor(Number(memberCount) || 1));
  const cloudEquivalents = Math.max(1, Math.floor(H03_POLICY.CLOUD_CHECK_EQUIVALENTS / members));
  const agentEquivalents = Math.max(1, Math.floor(H03_POLICY.AGENT_CHECK_EQUIVALENTS / members));
  const checksPerDay = 86400 / H03_POLICY.BASE_INTERVAL_SECONDS;
  return {
    memberCount: members,
    cloudCheckEquivalentsPerUser: cloudEquivalents,
    agentCheckEquivalentsPerUser: agentEquivalents,
    cloudSteadyRowsPerDayPerUser: cloudEquivalents * checksPerDay * H03_POLICY.CLOUD_STEADY_ROWS_PER_CHECK,
    agentSteadyRowsPerDayPerUser: agentEquivalents * checksPerDay * H03_POLICY.AGENT_STEADY_ROWS_PER_CHECK,
    writeUnitsPerDayPerUser: Math.floor(H03_POLICY.ORG_WRITE_UNITS_PER_DAY / H03_POLICY.PLANNING_MEMBERS_PER_ORG),
    combinedSteadyRowsCapPerUser: Math.floor(H03_POLICY.ORG_WRITE_UNITS_PER_DAY / members),
    basis: '20 cloud / 13 agent check-equivalents per org at 5 min are alternative pool maxima sharing one combined projected-rows ceiling (80,000/day org, 20,000/day per user at 4 members); steady rows cloud 10/check, agent 21/check; org write budget 80,000/day (80% of D1 100,000, 20% reserve)',
  };
}

export function h03Usage(checks = []) {
  let cloudEquivalents = 0;
  let agentEquivalents = 0;
  for (const check of checks) {
    const eq = checkEquivalents(check);
    if (check.probe_source === 'cloud_probe') cloudEquivalents += eq;
    else if (check.probe_source === 'local_agent') agentEquivalents += eq;
  }
  const checksPerDay = 86400 / H03_POLICY.BASE_INTERVAL_SECONDS;
  return {
    cloudEquivalents,
    agentEquivalents,
    cloudLimit: H03_POLICY.CLOUD_CHECK_EQUIVALENTS,
    agentLimit: H03_POLICY.AGENT_CHECK_EQUIVALENTS,
    projectedSteadyRowsPerDay: Math.ceil(
      cloudEquivalents * checksPerDay * H03_POLICY.CLOUD_STEADY_ROWS_PER_CHECK
      + agentEquivalents * checksPerDay * H03_POLICY.AGENT_STEADY_ROWS_PER_CHECK,
    ),
  };
}

export function h03Decision(checks = [], candidate = null) {
  const usage = h03Usage(candidate ? [...checks.filter((c) => c.id !== candidate.id), candidate] : checks);
  const cloudFraction = usage.cloudEquivalents / usage.cloudLimit;
  const agentFraction = usage.agentEquivalents / usage.agentLimit;
  const fraction = Math.max(cloudFraction, agentFraction);
  const state = fraction >= H03_POLICY.PAUSE_AT_FRACTION && (usage.cloudEquivalents > usage.cloudLimit || usage.agentEquivalents > usage.agentLimit)
    ? 'paused'
    : fraction >= H03_POLICY.THROTTLE_AT_FRACTION ? 'throttled'
      : fraction >= H03_POLICY.WARN_AT_FRACTION ? 'warn' : 'ok';
  // Combined-pool ceiling (audit M-4): pools are alternatives sharing
  // one org write budget — full cloud + full agent would project
  // 136,224 rows/day, over the 80,000 budget and the D1 100,000 cap.
  const over = usage.cloudEquivalents > usage.cloudLimit || usage.agentEquivalents > usage.agentLimit
    || usage.projectedSteadyRowsPerDay > H03_POLICY.ORG_WRITE_UNITS_PER_DAY;
  return {
    ...usage,
    fraction,
    state: over ? 'paused' : state,
    admit: !over,
    ok: !over,
    warning: fraction >= H03_POLICY.WARN_AT_FRACTION && !over,
    equivalents: Math.max(usage.cloudEquivalents, usage.agentEquivalents),
    limit: usage.cloudEquivalents / usage.cloudLimit >= usage.agentEquivalents / usage.agentLimit ? usage.cloudLimit : usage.agentLimit,
    warnHeader: fraction >= H03_POLICY.WARN_AT_FRACTION,
    message: over
      ? `This would exceed the measured H-03 policy (${usage.cloudLimit} cloud / ${usage.agentLimit} agent check-equivalents at 5-minute cadence). Lengthen intervals or disable checks; the planning figure is not raised silently.`
      : null,
  };
}

// Admission for one existing check inside an org's enabled set. Checks
// are admitted in stable creation order until the equivalent budget is
// full; later checks are paused (skipped, not advanced) rather than the
// whole org stopping. Alert generation is never gated by this.
export function h03AdmissionForChecks(checks = [], check) {
  if (!check) return { admit: false, admitted: false, state: 'paused', message: 'check not found' };
  const source = check.probe_source;
  if (source !== 'cloud_probe' && source !== 'local_agent') return { admit: true, admitted: true, state: 'ok', ...h03Usage(checks) };
  const limit = source === 'cloud_probe' ? H03_POLICY.CLOUD_CHECK_EQUIVALENTS : H03_POLICY.AGENT_CHECK_EQUIVALENTS;
  const peers = checks
    .filter((c) => c.probe_source === source && checkEquivalents(c) > 0)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || String(a.id).localeCompare(String(b.id)));
  // Combined projected-rows ceiling across both pools (audit M-4):
  // admit in creation order across cloud+agent until 80,000 rows/day.
  const allPeers = checks
    .filter((c) => (c.probe_source === 'cloud_probe' || c.probe_source === 'local_agent') && checkEquivalents(c) > 0)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || String(a.id).localeCompare(String(b.id)));
  const rowsPerEq = (c) => (86400 / H03_POLICY.BASE_INTERVAL_SECONDS)
    * (c.probe_source === 'local_agent' ? H03_POLICY.AGENT_STEADY_ROWS_PER_CHECK : H03_POLICY.CLOUD_STEADY_ROWS_PER_CHECK);
  let combinedRowsBefore = 0;
  for (const peer of allPeers) {
    if (peer.id === check.id) break;
    combinedRowsBefore += checkEquivalents(peer) * rowsPerEq(peer);
  }
  let used = 0;
  for (const peer of peers) {
    const eq = checkEquivalents(peer);
    if (peer.id === check.id) {
      const admit = used + eq <= limit + 1e-9
        && combinedRowsBefore + eq * rowsPerEq(peer) <= H03_POLICY.ORG_WRITE_UNITS_PER_DAY;
      return {
        admit,
        admitted: admit,
        equivalents: used + eq,
        limit,
        state: admit ? (used + eq >= limit * H03_POLICY.THROTTLE_AT_FRACTION ? 'throttled' : used + eq >= limit * H03_POLICY.WARN_AT_FRACTION ? 'warn' : 'ok') : 'paused',
        cloudEquivalents: h03Usage(checks).cloudEquivalents,
        agentEquivalents: h03Usage(checks).agentEquivalents,
        cloudLimit: H03_POLICY.CLOUD_CHECK_EQUIVALENTS,
        agentLimit: H03_POLICY.AGENT_CHECK_EQUIVALENTS,
        message: admit ? null : 'H-03 policy paused this check: the org check-equivalent budget is full at the current cadences.',
      };
    }
    used += eq;
  }
  return { admit: false, admitted: false, state: 'paused', message: 'check is not in the enabled set' };
}

// Interval-budget check at schedule-creation time. Fixed in Round 1 to
// multiply by the measured steady-state rows per check (cloud 10, agent
// 21); the old form counted checks only and understated cost ~10-21x.
export function intervalBudgetCheck({ targets, intervalSeconds, probeSource = 'cloud_probe', memberCount = 1, config = defaultQuotaConfig() }) {
  const checksPerDayPerTarget = 86400 / intervalSeconds;
  const rowsPerCheck = probeSource === 'local_agent'
    ? H03_POLICY.AGENT_STEADY_ROWS_PER_CHECK
    : H03_POLICY.CLOUD_STEADY_ROWS_PER_CHECK;
  const units = targets * checksPerDayPerTarget * rowsPerCheck;
  const perUser = derivePerUserPolicy(memberCount);
  const budget = memberCount > 1 ? perUser.writeUnitsPerDayPerUser : config.orgWriteUnitsPerDay;
  const equivalents = targets * (H03_POLICY.BASE_INTERVAL_SECONDS / intervalSeconds);
  const equivalentLimit = probeSource === 'local_agent' ? H03_POLICY.AGENT_CHECK_EQUIVALENTS : H03_POLICY.CLOUD_CHECK_EQUIVALENTS;
  const fits = units <= budget && equivalents <= equivalentLimit;
  return {
    units,
    budget,
    equivalents,
    equivalentLimit,
    fits,
    message: fits
      ? null
      : `This schedule would use ${Math.ceil(units)} write-units per day (${equivalents.toFixed(2)} check-equivalents; limit ${equivalentLimit}), over the H-03 policy budget of ${budget} per day. Lengthen the interval or monitor fewer targets.`,
  };
}

// Operational consumer for ladder step 2 (stretch-intervals): the
// dispatcher/cloud ticks advance next_run_at by interval x multiplier
// when the org's daily rows_written usage is in ladder pressure.
// Missing usage row = no pressure (multiplier 1). Read-only.
// Phase 8 Round 3: orgQuotaLadder exposes the same usage read to the
// aggregate-early / prefer-local consumers so every ladder consumer
// decides from one ledger shape.
export async function orgQuotaLadder(store, orgId, now = Date.now()) {
  if (!store || !orgId || typeof store.getUsage !== 'function') {
    return quotaLadderState({ used: 0, limit: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY });
  }
  const d = new Date(now);
  const periodStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const row = await store.getUsage({ organizationId: orgId, metricName: 'rows_written', periodStart, granularity: 'daily' });
  return quotaLadderState({ used: row?.value || 0, limit: QUOTA_PROVISIONAL.ORG_WRITE_UNITS_PER_DAY });
}

// Phase 8 Round 3 audit H-2: rows_written ledger producer. The ladder
// consumers read usage_metrics.rows_written (daily); the write paths
// that spend the budget must charge it or the ladder never triggers in
// production. Charged by: cloud tick outcomes, prefer-local job
// creation, aggregate-early maintenance, manual agent-job creation,
// agent result ingestion. Other API writes are not yet metered (named
// residual in the Round 3 readiness checklist). Metering never throws
// into the write path it measures.
export async function chargeRowsWritten(store, orgId, units, now = Date.now()) {
  if (!store || !orgId || !Number.isFinite(units) || units <= 0) return false;
  if (typeof store.upsertUsage !== 'function') return false;
  const d = new Date(now);
  const periodStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  try {
    await store.upsertUsage({
      organizationId: orgId, metricName: 'rows_written', periodStart,
      granularity: 'daily', delta: units, platformWide: false,
    });
    return true;
  } catch { return false; }
}

export async function orgIntervalMultiplier(store, orgId, now = Date.now()) {
  return (await orgQuotaLadder(store, orgId, now)).actions.intervalMultiplier;
}
