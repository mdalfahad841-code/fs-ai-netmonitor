/**
 * FS AI NetMonitor — quota-ladder operational consumers (Phase 8 Round 3,
 * defect D-P7R2-4). Harness/documents only in this round: no live call, no
 * deploy, no new resource.
 *
 * Prefer-local (ladder step 7): under quota pressure (>=85%) a cloud check
 * that the DB §7.3 compatibility matrix also allows on the local agent is
 * routed to an agent job instead of spending a cloud probe invocation.
 * Today that overlap is exactly one check type — dns_lookup
 * (cloud_probe / external_probe / local_agent). Every other cloud type
 * stays cloud; routing an incompatible type to the agent would fabricate
 * a capability the matrix does not grant.
 *
 * Routing never mutates the check's stored probe_source: it is a per-run
 * decision recorded in the job payload, and it reverts automatically when
 * usage falls below the throttle fraction. An agent is eligible only when
 * it is active, not deleted/revoked, heartbeat-fresh (<=3 min, the
 * unresponsive threshold), and the existing server-side scope gate
 * (validateAgentScope) allows the job for that agent + target. The claim
 * and submit gates re-check scope again — this pre-check only decides
 * routing, it never widens authorization.
 */
import { CHECK_PROBE_SOURCES, JOB_TYPES } from './validate.mjs';
import { validateAgentScope } from './agentTools.mjs';

export const PREFER_LOCAL_HEARTBEAT_MAX_MS = 3 * 60 * 1000; // unresponsive threshold

export function preferLocalCompatible(check) {
  if (!check || check.probe_source !== 'cloud_probe') return false;
  const sources = CHECK_PROBE_SOURCES[check.check_type] || [];
  return sources.includes('local_agent') && JOB_TYPES.includes(check.check_type);
}

function parseScope(target) {
  try { return target?.scope_json ? JSON.parse(target.scope_json) : null; } catch { return null; }
}

// Returns { agent, scope } for the first eligible agent, or null with a
// machine-readable reason in `reason` when routing must stay cloud.
export async function findPreferLocalAgent({ store, orgId, check, target, now = Date.now() }) {
  if (!preferLocalCompatible(check)) {
    return { agent: null, reason: 'check_type_not_local_compatible' };
  }
  if (!target) return { agent: null, reason: 'target_missing' };
  const agents = await store.list('agents', { organization_id: orgId }, { limit: 50 });
  let sawFresh = false;
  for (const agent of agents) {
    if (agent.deleted_at || agent.revoked_at || agent.status !== 'active') continue;
    const heartbeat = agent.last_heartbeat_at ?? agent.last_seen_at ?? null;
    if (heartbeat === null || now - heartbeat > PREFER_LOCAL_HEARTBEAT_MAX_MS) continue;
    sawFresh = true;
    const scope = validateAgentScope({
      agent,
      job: { job_type: check.check_type, target: target.address ?? null, parameters: {} },
      targetScope: parseScope(target),
    });
    if (scope.decision === 'allowed') return { agent, scope, reason: 'routed_local' };
  }
  return { agent: null, reason: sawFresh ? 'no_agent_in_scope' : 'no_fresh_agent' };
}

// Agent-job row for a prefer-local run. Same shape as handlers.runCheck /
// dispatcher jobs; payload records the routing decision honestly.
export function preferLocalJobRow({ id, orgId, check, now, idempotencyKey, payloadHash = null }) {
  return {
    id,
    organization_id: orgId,
    agent_id: null,
    check_id: check.id,
    target_id: check.target_id,
    job_type: check.check_type,
    payload_json: JSON.stringify({ prefer_local: true, quota_ladder_step: 7, routed_from: 'cloud_probe' }),
    status: 'scheduled',
    lease_expires_at: null,
    retry_count: 0,
    max_retries: 3,
    idempotency_key: idempotencyKey,
    payload_hash: payloadHash,
    result_summary_json: null,
    created_at: now,
    updated_at: now,
    claimed_at: null,
    completed_at: null,
  };
}
