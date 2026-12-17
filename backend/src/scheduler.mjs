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
// Returns { created, reaped, skipped, dueRemaining }.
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
  // starvation). Fetch budget + 1 rows so dueRemaining is exact.
  const dueRows = await store.listDueSchedules(orgId, now, budget + 1, 'local_agent');
  const dueRemaining = Math.max(0, dueRows.length - budget);
  const due = dueRows.slice(0, budget);
  for (const schedule of due) {
    const check = await store.get('monitoring_checks', schedule.check_id, orgId);
    // Skip (counted, NOT advanced): a missing or disabled check never
    // advances next_run_at — the run did not happen (Engine §4.2 step 5).
    if (!check || !check.enabled) {
      skipped += 1;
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

  return { created, reaped, skipped, dueRemaining, paused, scanRejected };
}
