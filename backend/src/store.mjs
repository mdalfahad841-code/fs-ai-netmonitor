/**
 * FS AI NetMonitor — store interface (D1 access seam).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T05 (18 tables), P4-T15 (tenant scoping — every query is
 * scoped by organization_id by construction; no unscoped read path).
 *
 * Two implementations exist:
 * - d1Store.mjs — the production shape: real parameterized D1 SQL against
 *   env.DB. NEVER executed in this workspace (no wrangler commands, no D1
 *   database created, no D1 writes). Code only.
 * - tests/memoryStore.mjs — an in-memory implementation used ONLY by the
 *   test script, with identical semantics. Test-only; never production.
 *
 * Every method enforces tenant scoping: a read or write that names an
 * organization_id the caller is not a member of returns null (the router
 * turns that into 404 NOT_FOUND, never 403 — API §5).
 */
import { randomToken } from './auth.mjs';

export function newId(prefix) {
  return `${prefix}_${randomToken(12)}`;
}

export const TABLES = Object.freeze([
  'users', 'organizations', 'memberships', 'projects', 'monitoring_targets',
  'monitoring_checks', 'monitoring_schedules', 'agents', 'agent_tokens',
  'agent_jobs', 'monitoring_results', 'alerts', 'alert_rules', 'incidents',
  'notification_channels', 'audit_logs', 'usage_metrics', 'user_preferences',
]);

// Tables that carry organization_id (all except users; user_preferences is
// keyed by user_id and optionally scoped to an organization).
export const TENANT_TABLES = new Set(TABLES.filter((t) => t !== 'users'));

// The interface. Every method returns a Promise. `filter` is a plain
// object of equality conditions; `orgId` is always required for tenant
// tables (a missing orgId is a caller bug, not an unscoped read).
export class Store {
  async get(table, id, orgId = null) { throw new Error('Store.get not implemented'); }
  async list(table, filter = {}, { limit = 50, cursor = null } = {}) { throw new Error('Store.list not implemented'); }
  async insert(table, row) { throw new Error('Store.insert not implemented'); }
  async update(table, id, patch, orgId = null) { throw new Error('Store.update not implemented'); }
  async deleteHard(table, id, orgId = null) { throw new Error('Store.deleteHard not implemented'); }
  async count(table, filter = {}) { throw new Error('Store.count not implemented'); }
  async getUserByEmail(email) { throw new Error('Store.getUserByEmail not implemented'); }
  async getUserBySessionTokenHash(tokenHash) { throw new Error('Store.getUserBySessionTokenHash not implemented'); }
  async getTokenByHash(tokenHash) { throw new Error('Store.getTokenByHash not implemented'); }
  async markTokenUsed(tokenId, usedAtMs) { throw new Error('Store.markTokenUsed not implemented'); }
  async getMembership(orgId, userId) { throw new Error('Store.getMembership not implemented'); }
  async listMemberships(orgId) { throw new Error('Store.listMemberships not implemented'); }
  // History (Round 2, Phase 5): result + usage-ledger writes. insertResult
  // inserts one monitoring_results row; insertUsageMetrics upserts the
  // usage_metrics ledger rows for one aggregation period (hourly — see
  // history.mjs writeHourlyUsageLedger; P4-T07 line 146: one row per user
  // per hour, never one row per check). The table carries UNIQUE
  // (organization_id, metric_name, period_start, granularity), migration
  // 0001 line 432, so a second upsert for the same metric + period adds
  // to value instead of colliding (ON CONFLICT value += delta in D1).
  async insertResult(row) { throw new Error('Store.insertResult not implemented'); }
  async insertUsageMetrics(rows) { throw new Error('Store.insertUsageMetrics not implemented'); }
  async getScheduleByCheckId(checkId, orgId) { throw new Error('Store.getScheduleByCheckId not implemented'); }
  // Scheduler due-scan (Engine §4.2): enabled schedules with
  // next_run_at <= now, oldest first, capped at limit. Tenant-scoped
  // when orgId is given; null orgId means unscoped (dispatcher use).
  // probeSource (Phase 7 final-fix, 2026-12-14): when given, only
  // schedules whose check has that probe_source are returned. The
  // filter MUST apply before the limit: each tick's budget counts
  // jobs created / checks executed, so a shared unfiltered window
  // lets the other source's schedules consume the window without
  // advancing (skipped, next_run_at untouched) and starve this
  // tick — proven live 2026-12-14 (dispatcher created 5/10, cloud
  // executed 2/12 from a mixed 12+12 seed). Product defect, fixed
  // here; skip-without-advance semantics unchanged for wrong-source
  // rows. EXCEPTION (scheduler-lag self-heal, 2026-12-18): schedules
  // whose check row is missing are returned to BOTH ticks (LEFT JOIN
  // in d1Store.mjs) so a tick can disable them — with an inner join
  // they were invisible forever. Disabled/soft-deleted checks retain
  // probe_source and surface only in their owning tick, which now
  // disables their schedule instead of skipping it forever
  // (scheduler.mjs header).
  async listDueSchedules(orgId, now, limit, probeSource = null) { throw new Error('Store.listDueSchedules not implemented'); }
  async countPendingEnrollmentTokens(orgId, userId) { throw new Error('Store.countPendingEnrollmentTokens not implemented'); }
  // H-04 credential storage row (DRAFT — O-3 outstanding; see agentAuth.mjs).
  async storeAgentCredential({ agentId, secretHash, fingerprintHash, supersedesHash, overlapUntilMs }) { throw new Error('Store.storeAgentCredential not implemented'); }
  async getAgentCredentialBySecretHash(secretHash) { throw new Error('Store.getAgentCredentialBySecretHash not implemented'); }
  async getAgentCredentialsByAgentId(agentId) { throw new Error('Store.getAgentCredentialsByAgentId not implemented'); }
  // Idempotency (G2-02): the key lives on the created row; the original
  // payload hash + original response live alongside it (OP-03 storage).
  async findByIdempotencyKey(table, orgId, key) { throw new Error('Store.findByIdempotencyKey not implemented'); }
  // Usage ledger (DB §6.17): single-row upsert per period.
  async upsertUsage({ organizationId, metricName, periodStart, granularity, delta, platformWide }) { throw new Error('Store.upsertUsage not implemented'); }
  async getUsage({ organizationId, metricName, periodStart, granularity }) { throw new Error('Store.getUsage not implemented'); }
  async insertAudit(row) { throw new Error('Store.insertAudit not implemented'); }
  async listAuditLogs(orgId, { from, to, action, actor, limit, cursor } = {}) { throw new Error('Store.listAuditLogs not implemented'); }
  // D1-backed lockout counter (P4-T04 §3.1). The increment is a single
  // atomic statement in d1Store.mjs (LOCKOUT_UPSERT_SQL).
  async getLockoutCounter(accountKey) { throw new Error('Store.getLockoutCounter not implemented'); }
  async incrementLockoutCounter(accountKey, now) { throw new Error('Store.incrementLockoutCounter not implemented'); }
  async resetLockoutCounter(accountKey) { throw new Error('Store.resetLockoutCounter not implemented'); }
}
