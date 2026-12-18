/**
 * FS AI NetMonitor — monitoring scheduler + job lifecycle (Round 1, Phase 5).
 * Phase 5 engine build, Round 1 (2026-12-09). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. Local harness only.
 *
 * Sources:
 * - Phase 3 Monitoring Engine §4 (scheduler: one global dispatcher,
 *   due-job batching, next_run_at ordering, budget, no starvation) and
 *   §5 (job lifecycle: states, leases, backoff 30 s / 2 min / 5 min,
 *   what retries vs never retries, idempotency §5.4).
 * - P5-T104 Option A — retry in place (same row), DELEGATED 2026-12-09
 *   (owner "Best ta koro", 16:27 Dhaka; register P5-T104 fold-in):
 *   retry UPDATE sets status -> scheduled, retry_count + 1,
 *   lease_expires_at / agent_id / claimed_at -> NULL, updated_at refreshed;
 *   claimable only after updated_at + backoff[retry_count - 1].
 * - D-EB-9 (a), DELEGATED 2026-12-09: the §6.11 reading of max_retries —
 *   retry_count runs to 3 (3 failures -> terminal). CORRECTION (audit
 *   F-1, Round 1, 2026-12-09): the bundle/register parenthetical "the
 *   5-min backoff is reachable" does NOT hold under this terminal rule.
 *   With backoff[retry_count - 1] 1-indexed (register P5-T104 outcome),
 *   the 5-min step (backoff[2]) would gate a claim only after a 3rd
 *   failure — but the 3rd failure is terminal, so no scheduled
 *   retry_count-3 job arises with the default max_retries 3. The step is
 *   implemented in the schedule (backoffDelayMs(3) = 300,000 ms) and gates
 *   a claim only if a job carries max_retries > 3. The terminal rule is
 *   implemented exactly as specified; changing it (or the register text)
 *   needs a decision — Round 1 does not change it. Engine §5.3's
 *   "initial + 2 retries" sentence is corrected as a spec-text fix.
 * - D-EB-10 (a), DELEGATED 2026-12-09: attempt_index column on
 *   monitoring_results at table creation (see migrations/0001_init.sql
 *   and d1Store.mjs TABLE_COLUMNS).
 *
 * RETRY STATUS DROPPED: the Phase 3 §5.1 RETRY state is superseded for
 * stored status by the P5-T104 pick. A retry is the same-row UPDATE back
 * to 'scheduled' (see retryTransition); 'retry' is no longer a valid
 * stored status (removed from JOB_STATUSES in validate.mjs). This is a
 * spec-text change only — no schema change: agent_jobs.status keeps its
 * existing column and values.
 *
 * Budget: the default dispatch budget of 10 jobs per tick is grounded in
 * the S-5 batch verdict (file 69: the cloud-probe shape fits 10
 * jobs/invocation — L1-N10 4.470/6.799 ms, L2-N10 2.792/4.448 ms).
 *
 * ROUND 2 CORRECTION (2026-12-09) — the dispatcher creates jobs ONLY
 * for checks with probe_source 'local_agent'. Round 1 created an
 * agent_jobs row for EVERY due schedule, including cloud_probe checks;
 * that contradicts the sources: P4-T07 line 214 gives cloud checks NO
 * job lifecycle ("cloud check = 2 writes (result INSERT +
 * monitoring_schedules.next_run_at UPDATE); agent check = 5 writes
 * (job INSERT + claim UPDATE + completion UPDATE + result INSERT +
 * schedule UPDATE)"), handlers.mjs runCheck executes cloud checks
 * directly with no job row and creates job rows ONLY for local_agent
 * checks, and the S-11 cloud model (file 08 §(h): 7 + 2 = 9 insertion,
 * steady state 10) is exactly the no-job-row cloud path. A cloud check
 * routed through a job row would cost job INSERT 6 + result 7 +
 * completion 3 + schedule UPDATE 2 = 18 insertion, vs the measured
 * model 9. Cloud_probe schedules are therefore skipped here WITHOUT
 * advancing next_run_at (the cloud tick — cloudProbe.mjs
 * executeDueCloudJobs — handles them); the skip is counted. This
 * changes Round 1 behaviour deliberately; the Round 1 report is NOT
 * edited (a filed record) — the correction is recorded in the Round 2
 * report.
 *
 * SCHEDULER-LAG SELF-HEAL (2026-12-18, owner-approved investigate+fix):
 * production schedule sch_fe5960b7ddde8d9529632523 stayed enabled=1
 * while its check chk_16f7c32cfea2a1507f3e1c47 was enabled=0 (a
 * throwaway cleanup SQL disabled the check only; the API path syncs
 * schedule.enabled in handlers.mjs checksCrud afterUpdate, so the
 * inconsistency came from a direct/legacy write). Both ticks skipped
 * such schedules WITHOUT advancing or disabling them, so next_run_at
 * froze forever (watch lag breach) and stuck rows at the head of the
 * oldest-first budget window could starve real schedules. Fix: a due
 * schedule whose check is missing, disabled, or soft-deleted
 * (deleted_at set — store.get does NOT filter soft deletes, in either
 * D1Store or MemoryStore) has its schedule row disabled
 * (enabled=0, updated_at=now; next_run_at/last_run_at untouched — the
 * run did not happen) and is counted in `disabledSchedules`, audited
 * as 'scheduler.schedule_disabled'. This is the Engine §4.2 step 5
 * exception: step 5 (do not advance a run that did not happen) still
 * holds, but skip-forever is replaced by disable-the-schedule, so the
 * row leaves the due set instead of freezing in it. Repairs do not
 * consume the execution budget: after a window containing repairs,
 * the tick refetches (seen ids excluded) until the budget fills, no
 * new due rows appear, or MAX_SCHEDULE_REPAIRS_PER_TICK is reached —
 * so stuck rows cannot starve a real schedule behind them in the
 * same tick (up to the repair cap; any remainder is repaired on
 * later ticks). Skip-without-advance is PRESERVED for H-03 pause,
 * scan rejection, SSRF rejection, missing target, and wrong
 * probe_source (the other tick owns that schedule; listDueSchedules
 * filters it out of this tick's window before the limit, except
 * missing-check schedules, which both ticks now see — see
 * d1Store.mjs listDueSchedules LEFT JOIN — and whichever tick runs
 * first disables them). Re-enabling the check through the API
 * (checksCrud afterUpdate) re-enables the schedule; next_run_at is
 * left as-is, so a stale-past value makes it due on the next tick
 * (resume immediately, advance from that tick's now — no catch-up
 * burst). That stale-past choice is deliberate and tested.
 *
 * FOLLOW-UP (documented, NOT implemented here): quota-aware budget
 * computation — reading usage_metrics and shrinking the run budget when
 * the org is near its free-tier ceiling (Engine §7). The dispatcher
 * currently takes a fixed budget; the quota manager degrades intervals
 * separately (§7.3). Do not describe the fixed budget as quota-aware.
 */
import { newId } from './store.mjs';
import { randomToken } from './auth.mjs';
import { checkScanAuthorization } from './ssrf.mjs';
import { h03AdmissionForChecks, orgIntervalMultiplier } from './quota.mjs';
import { evaluateAgentLiveness } from './alertEngine.mjs';
import { buildAuditRow } from './audit.mjs';

// Engine §5.3 backoff schedule (fixed, not exponential): 30 s, 2 min, 5 min.
// P5-T104 Option A: claimable only after updated_at + backoff[retry_count - 1].
export const BACKOFF_MS = Object.freeze([30000, 120000, 300000]);

// Backoff delay (ms) before the retry_count-th retry becomes claimable.
// retryCount >= 1 -> BACKOFF_MS[retryCount - 1]; anything else -> null.
export function backoffDelayMs(retryCount) {
  if (!Number.isInteger(retryCount) || retryCount < 1) return null;
  return BACKOFF_MS[retryCount - 1] ?? null;
}

// Is this job row claimable at `now` (epoch ms)?
// A job is claimable when its status is 'scheduled' or 'queued' AND either
// it has never failed (retry_count 0) or its backoff window has elapsed:
// now >= updated_at + backoffDelayMs(retry_count).
// 'queued' is a valid stored status (Engine §5.1) though no code path
// writes it today; 'scheduled' is what creators write.
export function isClaimable(job, now) {
  if (job.status !== 'scheduled' && job.status !== 'queued') return false;
  const retryCount = job.retry_count || 0;
  if (retryCount === 0) return true;
  const delay = backoffDelayMs(retryCount);
  if (delay === null) return false;
  return now >= (job.updated_at ?? 0) + delay;
}

// P5-T104 Option A retry transition (retry in place, same row).
// Returns { patch, terminal }. The caller applies the patch with
// store.update('agent_jobs', job.id, patch, orgId).
// - Non-terminal: status -> 'scheduled', retry_count + 1, lease / agent /
//   claimed -> NULL, updated_at refreshed. result_summary_json is untouched
//   (not in the patch); completed_at is NOT set on a non-terminal retry.
// - Terminal (retryCount >= max_retries, DEFAULT 3, SPECIFIED — D-EB-9 (a)):
//   status -> 'failed', retry_count + 1, completed_at set [DELEGATED].
export function retryTransition(job, now) {
  const retryCount = (job.retry_count || 0) + 1;
  const terminal = retryCount >= (job.max_retries ?? 3);
  if (terminal) {
    return {
      patch: { status: 'failed', retry_count: retryCount, completed_at: now, updated_at: now },
      terminal: true,
    };
  }
  return {
    patch: {
      status: 'scheduled',
      retry_count: retryCount,
      lease_expires_at: null,
      agent_id: null,
      claimed_at: null,
      updated_at: now,
    },
    terminal: false,
  };
}


// --- Scheduler-lag self-heal (2026-12-18; see header) ----------------------
// Max schedule repairs (disable writes + audit rows) per tick invocation.
// Bounds the write burst if a mass direct-write inconsistency ever leaves
// thousands of stuck schedules; the remainder is repaired on later ticks
// (cron runs both ticks every minute in production).
export const MAX_SCHEDULE_REPAIRS_PER_TICK = 50;

// Why a due schedule's check makes the schedule unusable, or null when the
// check is usable. Order: missing > soft-deleted > disabled (a deleted
// check is retired regardless of its enabled flag). store.get returns
// soft-deleted rows (no deleted_at filter in D1Store/MemoryStore), so the
// deleted_at check here is load-bearing — without it a soft-deleted but
// enabled=1 check would still execute.
export function scheduleCheckRepairReason(check) {
  if (!check) return 'check_missing';
  if (check.deleted_at) return 'check_deleted';
  if (!check.enabled) return 'check_disabled';
  return null;
}

// Disable one stuck schedule row and audit it. next_run_at / last_run_at
// are NOT touched: the run did not happen (Engine §4.2 step 5); disabling
// is what removes the row from the due set. Audit follows the cloud tick's
// auditSystem pattern: injected audit fn when provided, otherwise a system
// audit_logs row; an audit failure never undoes the repair or breaks the
// tick. Returns the repair reason.
export async function disableScheduleForUnusableCheck({ store, schedule, check, now, audit = null, tick }) {
  const reason = scheduleCheckRepairReason(check);
  await store.update('monitoring_schedules', schedule.id,
    { enabled: 0, updated_at: now }, schedule.organization_id);
  try {
    const details = { check_id: schedule.check_id, reason, tick };
    if (typeof audit === 'function') {
      await audit('scheduler.schedule_disabled', 'monitoring_schedules', schedule.id, details);
    } else {
      await store.insertAudit(buildAuditRow({
        organizationId: schedule.organization_id, actorType: 'system',
        action: 'scheduler.schedule_disabled',
        resourceType: 'monitoring_schedules', resourceId: schedule.id,
        details, createdAt: now,
      }));
    }
  } catch { /* audit failure must not resurrect a stuck schedule */ }
  return reason;
}

// One global-dispatcher tick (Engine §4.1/§4.2).
// - `store`: a Store (D1Store in production, MemoryStore in tests).
// - `now`: epoch ms for this tick (the dispatcher passes its own clock).
// - `budget`: max jobs created this tick (default 10 — S-5 batch verdict,
//   see header). Due schedules beyond the budget stay due; their
//   next_run_at is NOT advanced (Engine §4.2 step 5).
// - `orgId`: tenant scope; null means unscoped (dispatcher-internal use).
// - `audit`: optional fn(action, resourceType, resourceId, details) —
//   called for each reaped lease as
//   audit('scheduler.lease_reaped', 'agent_jobs', job.id, { retry_count, terminal }).
// Returns { created, reaped, skipped, dueRemaining, paused, scanRejected,
// disabledSchedules }. `skipped` counts only skip-without-advance rows
// (wrong probe_source, H-03 pause, scan rejection, repair-cap overflow);
// repaired rows are counted in `disabledSchedules`, not `skipped`.
// `dueRemaining` is the number of due rows seen beyond the processed
// window in the final fetch (fetch-size capped, as before).
export async function runDispatcherTick(store, { now, budget = 10, orgId = null, audit = null, notify = null } = {}) {
  let created = 0;
  let reaped = 0;
  let skipped = 0;
  let paused = 0;
  let scanRejected = 0;
  const orgChecksCache = new Map();
  const pausedAudited = new Set();

  // (a) Reap stale leases FIRST: a claimed job whose lease expired without
  // a result is retried in place (Engine §5.2 expiry sweeper + P5-T104
  // Option A). A late result for the reassigned job is rejected by
  // idempotency key at ingestion (Engine §5.2) — never overwrites.
  const claimedFilter = { status: 'claimed' };
  if (orgId) claimedFilter.organization_id = orgId;
  const claimed = await store.list('agent_jobs', claimedFilter, { limit: 100 });
  for (const job of claimed) {
    if (job.lease_expires_at == null || job.lease_expires_at > now) continue;
    const { patch, terminal } = retryTransition(job, now);
    await store.update('agent_jobs', job.id, patch, orgId);
    reaped += 1;
    if (typeof audit === 'function') {
      await audit('scheduler.lease_reaped', 'agent_jobs', job.id, { retry_count: patch.retry_count, terminal });
    }
  }

  // (a2) Agent liveness sweep (audit M-5): silent active agents fire
  // agent_offline (unresponsive at 3 min, offline at 10 min) through
  // the alert engine. Alert generation is never quota-gated.
  {
    const agentFilter = { status: 'active' };
    if (orgId) agentFilter.organization_id = orgId;
    const agents = await store.list('agents', agentFilter, { limit: 200 });
    for (const agent of agents) {
      if (!agent.deleted_at) {
        await evaluateAgentLiveness({ store, orgId: agent.organization_id, agent, now, notify });
      }
    }
  }

  // (b) Select due schedules, oldest first (Engine §4.2: due-order, no
  // starvation). Each window fetches (remaining budget + already-seen + 1)
  // rows: the +1 makes dueRemaining visible beyond the window, and the
  // seen count keeps refetches (after repairs free window slots) from
  // re-processing skip-without-advance rows that are still due.
  let disabledSchedules = 0;
  let dueRemaining = 0;
  const seenScheduleIds = new Set();
  for (;;) {
    const dueRows = await store.listDueSchedules(
      orgId, now, (budget - created) + seenScheduleIds.size + 1, 'local_agent');
    const unseen = dueRows.filter((row) => !seenScheduleIds.has(row.id));
    const due = unseen.slice(0, Math.max(0, budget - created));
    dueRemaining = Math.max(0, unseen.length - due.length);
    let repairedThisWindow = 0;
    for (const schedule of due) {
      seenScheduleIds.add(schedule.id);
      // Tenant-scoped by the SCHEDULE's org (not the tick's optional
      // orgId): a check row in another org reads as missing here and
      // the schedule is repaired, never executed cross-tenant.
      const check = await store.get('monitoring_checks', schedule.check_id, schedule.organization_id);
      // Scheduler-lag self-heal (2026-12-18): missing / disabled /
      // soft-deleted check -> disable the schedule row instead of
      // skip-forever. next_run_at is NOT advanced (the run did not
      // happen, Engine §4.2 step 5); enabled=0 removes it from the
      // due set. Repairs do not consume the creation budget.
      if (scheduleCheckRepairReason(check)) {
        if (disabledSchedules >= MAX_SCHEDULE_REPAIRS_PER_TICK) {
          skipped += 1; // repair cap reached: stays due, next tick repairs
          continue;
        }
        await disableScheduleForUnusableCheck({ store, schedule, check, now, audit, tick: 'dispatcher' });
        disabledSchedules += 1;
        repairedThisWindow += 1;
        continue;
      }
      // Round 2 correction: jobs are created ONLY for local_agent checks
      // (P4-T07 line 214; handlers.mjs runCheck precedent; file 08 §(h)).
      // A cloud_probe schedule is skipped WITHOUT advancing next_run_at —
      // the cloud tick (cloudProbe.mjs executeDueCloudJobs) executes it
      // directly, with no job row. Any other probe_source is likewise
      // skipped: this dispatcher only ever creates agent jobs.
      if (check.probe_source !== 'local_agent') {
        skipped += 1;
        continue;
      }
      // H-03 (Phase 6 Round 1): agent check-equivalents are capped at 13
      // per org; checks beyond the admitted set pause — skipped WITHOUT
      // advancing next_run_at, never silently dropped. Alert generation
      // is not gated by this.
      if (!orgChecksCache.has(schedule.organization_id)) {
        orgChecksCache.set(schedule.organization_id,
          await store.list('monitoring_checks', { organization_id: schedule.organization_id }, { limit: 500 }));
      }
      const admission = h03AdmissionForChecks(orgChecksCache.get(schedule.organization_id), check);
      if (!admission.admitted) {
        paused += 1;
        skipped += 1;
        if (typeof audit === 'function' && !pausedAudited.has(schedule.organization_id)) {
          pausedAudited.add(schedule.organization_id);
          await audit('quota.paused', 'monitoring_checks', check.id, { reason: 'H03 agent check-equivalent budget reached', equivalents: admission.equivalents, limit: admission.limit });
        }
        continue;
      }
      // Ownership confirmation gates scheduled scans too: a scheduled scan
      // needs standing scan_allowed + ownership_confirmed on the target.
      if (['port_scan', 'lan_discovery', 'snmp_poll'].includes(check.check_type)) {
        const target = check.target_id ? await store.get('monitoring_targets', check.target_id, schedule.organization_id) : null;
        let scope = {};
        try { scope = JSON.parse(target?.scope_json || '{}'); } catch { scope = {}; }
        const scan = checkScanAuthorization({ jobType: check.check_type, target: { scope_json: scope }, confirmed: false });
        if (!scan.ok) {
          scanRejected += 1;
          skipped += 1;
          if (typeof audit === 'function') {
            await audit('scan.rejected', 'monitoring_checks', check.id, { check_type: check.check_type, reason: scan.reason });
          }
          continue;
        }
      }
      // One agent_jobs row per due agent check (same shape as handlers.runCheck).
      const job = {
        id: newId('job'),
        organization_id: schedule.organization_id,
        agent_id: null,
        check_id: check.id,
        target_id: check.target_id,
        job_type: check.check_type,
        payload_json: '{}',
        status: 'scheduled',
        lease_expires_at: null,
        retry_count: 0,
        max_retries: 3,
        // DB §6.11: agent_jobs.idempotency_key is NOT NULL — generated per
        // scheduled run (same pattern as handlers.runCheck).
        idempotency_key: `job_${randomToken(12)}`,
        result_summary_json: null,
        created_at: now,
        updated_at: now,
        claimed_at: null,
        completed_at: null,
      };
      await store.insert('agent_jobs', job);
      await store.update('monitoring_schedules', schedule.id, {
        next_run_at: now + schedule.interval_seconds * 1000 * (await orgIntervalMultiplier(store, schedule.organization_id, now)), // ladder step 2 stretch
        last_run_at: now,
        last_job_id: job.id,
        updated_at: now,
      }, orgId);
      created += 1;
    }
    // Refetch only when repairs freed window slots and budget remains:
    // stuck rows must not starve a real schedule behind them. A window
    // with no repairs keeps the old single-window semantics exactly
    // (H-03 / scan skips stay due and are not re-scanned this tick).
    if (repairedThisWindow === 0 || created >= budget
        || disabledSchedules >= MAX_SCHEDULE_REPAIRS_PER_TICK) break;
  }

  return { created, reaped, skipped, dueRemaining, paused, scanRejected, disabledSchedules };
}
