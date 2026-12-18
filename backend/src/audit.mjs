/**
 * FS AI NetMonitor — audit logging + usage metering (P4-T12).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T12 (audit/metering spec), P4-T06 §7 (API §13), P4-T05 §2.16.
 *
 * THE RULE: a write path with no audit row is incomplete. Every mutating
 * endpoint writes an audit_logs row with actor_type, action, resource_type,
 * resource_id and details_json. details_json NEVER contains passwords,
 * tokens, secrets, or full credentials.
 *
 * Deliberate exceptions (P4-T12 §4) — the ONLY exceptions:
 * - Successful heartbeats write no audit row (up to 1,440/day/agent would
 *   make the audit trail the quota problem); only rejections are audited.
 * - Routine dispatcher runs write no per-dispatch audit row (the created
 *   agent_jobs rows and monitoring_schedules updates are the record);
 *   only quota state changes (throttle/pause/resume) are audited.
 * - Routine rollup deletes write no per-row audit row; EXCEPTION —
 *   credential/channel deletions during a purge each require an audit row
 *   (DB §6.15; D-PURGE-1). A bare FK CASCADE cannot produce it.
 * - Quick-run writes no audit row (no organization_id exists to own it).
 * - Idempotency replays/conflicts ARE audited (the endpoint's normal
 *   action, details_json marking idempotency "replayed"/"conflict").
 *
 * Retention: OWNER-RULED 2026-12-16 (Phase 8 D-P8-3/D-P8-4): audit logs
 * kept 180 days then swept (retention.mjs auditRetentionSweep, P-11);
 * ip_address null at collection except auth/security actions (see
 * IP_RETAINED_ACTIONS), those IPs nulled at 30 days. Phase 6 Round 3
 * hash-only AI references (D-P6-6 (a)) unchanged.
 * Audit rows are append-only and never editable through the API. Members
 * cannot read audit logs (admin+ only).
 */
import { randomToken } from './auth.mjs';

// Audited action groups (API §13). The full list; a write path whose action
// is not in this list is incomplete by definition.
export const AUDIT_ACTIONS = Object.freeze([
  'auth.register', 'auth.login', 'auth.login_failed', 'auth.logout', 'auth.refresh', 'auth.password_change', 'auth.recovery_reset', 'auth.recovery_reset_failed', 'auth.reset_token_issued',
  'user.preferences_update', 'user.delete_requested',
  'organization.create', 'organization.update', 'organization.delete',
  'organization.member_add', 'organization.member_role_change', 'organization.member_remove', 'organization.ownership_transfer',
  'project.create', 'project.update', 'project.delete',
  'target.create', 'target.update', 'target.scope_change', 'target.delete', 'target.probe',
  'device.update', 'device.refresh',
  'check.create', 'check.update', 'check.delete', 'check.run',
  'alert.acknowledge', 'alert.resolve', 'alert.fired', 'alert.recovered', 'alert.suppressed', 'alert.flapping', 'notification.read',
  'alert_rule.create', 'alert_rule.update', 'alert_rule.delete',
  'notification_channel.create', 'notification_channel.update', 'notification_channel.delete', 'notification_channel.test',
  'notification.delivered', 'notification.delivery_failed', 'push_subscription.create', 'push_subscription.delete',
  'incident.acknowledge', 'incident.resolve',
  'agent.create', 'agent.enroll', 'agent.enroll_failed', 'agent.heartbeat_rejected', 'agent.scope_change', 'agent.session_exchange', 'agent.session_exchange_failed', 'agent.credential_rotate', 'agent.credential_rotate_failed',
  'agent.job_claim', 'agent.job_failed', 'agent.result_accepted', 'agent.result_rejected', 'agent.revoke',
  'scan.authorized', 'scan.rejected', 'security.ssrf_blocked',
  'quota.throttled', 'quota.paused', 'quota.resumed', 'quota.warned', 'scheduler.lease_reaped', 'scheduler.schedule_disabled', // 2026-12-18 lag self-heal: stuck schedule disabled by a tick
  'ai.explanation_created', 'ai.engine_b_invocation', 'ai.validator_rejected', 'ai.quota_exhausted', 'ai.explanation_deleted',
  'retention.audit_swept', // P-11 sweeper notice (counts only, never silent)
  'retention.aggregate_early', // Phase 8 Round 3 ladder step 3 notice (counts only)
]);

// D-P8-4 (owner-ruled 2026-12-16): the ONLY actions whose audit row may
// carry ip_address at collection — authentication and security events,
// where the IP is the abuse-investigation evidence. Every other action
// stores ip_address = null at collection, whatever the caller passes.
// Retained IPs are nulled at RETENTION.AUDIT_IP_DAYS (30) by the sweeper.
export const IP_RETAINED_ACTIONS = Object.freeze([
  'auth.register', 'auth.login', 'auth.login_failed', 'auth.logout',
  'auth.refresh', 'auth.password_change', 'auth.recovery_reset',
  'auth.recovery_reset_failed', 'auth.reset_token_issued',
  'security.ssrf_blocked', 'scan.rejected',
  'agent.enroll', 'agent.enroll_failed', 'agent.session_exchange',
  'agent.session_exchange_failed', 'agent.credential_rotate',
  'agent.credential_rotate_failed', 'agent.heartbeat_rejected',
]);

export function ipRetainedForAction(action) {
  return IP_RETAINED_ACTIONS.includes(action);
}

// Round 2: 'bearer' added (Round 1 re-audit Low residual — the audit
// pattern lacked the alternative the channel/JSON guards already had).
const SECRET_KEY_PATTERN = /(password|secret|token|community|credential|api[_-]?key|private[_-]?key|bearer)/i;

// Secret-shaped KEYS are refused; values are checked only for obvious
// secret material markers, so a hostname like auth.example.com in an
// SSRF detail no longer 500s a legitimate audit row (audit L-2).
export function assertNoSecretsInDetails(details) {
  const stack = [details];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [key, value] of Object.entries(current)) {
      if (SECRET_KEY_PATTERN.test(key)) {
        throw new Error('audit details_json must never contain secrets, tokens, or credentials');
      }
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return true;
}

// Build an audit_logs row (not yet written). `details` is validated to
// contain no secret-shaped keys. The caller writes it via store.insertAudit.
export function buildAuditRow({ organizationId = null, userId = null, agentId = null, actorType, action, resourceType = null, resourceId = null, details = {}, ipAddress = null, createdAt = null }) {
  if (!AUDIT_ACTIONS.includes(action)) {
    throw new Error(`unknown audit action: ${action}`);
  }
  assertNoSecretsInDetails(details);
  return {
    id: `aud_${randomToken(12)}`,
    organization_id: organizationId,
    user_id: userId,
    agent_id: agentId,
    actor_type: actorType,
    action,
    resource_type: resourceType,
    resource_id: resourceId,
    details_json: JSON.stringify(details),
    // D-P8-4 minimisation at the single choke point: non-auth/security
    // rows never store an IP, even if a caller passes one.
    ip_address: ipRetainedForAction(action) ? ipAddress : null,
    created_at: createdAt ?? Date.now(),
  };
}

// Metering increments per write path (P4-T12 §3): the ledger is
// usage_metrics, one row per org x metric x period x granularity.
// `api_requests` +1 per request; `rows_written` per row written/deleted;
// `checks_run` +1 per dispatched check; `agent_heartbeats` +1 per heartbeat.
export function meteringFor({ action, rowsWritten = 0, isDispatch = false, isHeartbeat = false, isQuickRun = false }) {
  const increments = [{ metric: 'api_requests', delta: 1 }];
  if (rowsWritten > 0) increments.push({ metric: 'rows_written', delta: rowsWritten });
  if (isDispatch) increments.push({ metric: 'checks_run', delta: 1 });
  if (isHeartbeat) increments.push({ metric: 'agent_heartbeats', delta: 1 });
  if (isQuickRun) increments.push({ metric: 'quick_run', delta: 1, platformWide: true });
  return increments;
}

// Write the audit row + metering increments for one write path. This is the
// single choke point the router calls after every mutating handler: a path
// that cannot name both is not finished. Heartbeat success, dispatcher
// runs, rollup deletes and quick-run are routed here with their exceptions
// (audit: null) so the exception is explicit, not accidental.
export async function recordWritePath(store, { audit, metering, periodStart }) {
  if (audit) await store.insertAudit(audit);
  for (const inc of metering || []) {
    await store.upsertUsage({
      organizationId: inc.organizationId || audit?.organization_id || null,
      metricName: inc.metric,
      periodStart,
      granularity: 'daily',
      delta: inc.delta,
      platformWide: !!inc.platformWide,
    });
  }
}

// Audit-log read guard (T-ISO-04): admin+ only. Members get 404, not 403,
// so membership cannot be probed (API §5).
export function canReadAuditLogs(membership) {
  if (!membership) return false;
  return membership.role === 'owner' || membership.role === 'admin';
}
