/**
 * FS AI NetMonitor — in-memory store (TEST ONLY).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 *
 * Used ONLY by tests/test_backend.mjs, with semantics identical to
 * d1Store.mjs: tenant scoping (a read naming the wrong org returns null),
 * idempotency-key lookup, usage upserts, atomic lockout increments
 * (serialised in-process — the D1 single-statement increment is the
 * production guarantee; the test asserts the COUNT, not the concurrency
 * primitive). NEVER production. Never imported by src/index.mjs.
 */
import { Store } from '../src/store.mjs';

function matches(row, filter) {
  return Object.entries(filter).every(([k, v]) => row[k] === v);
}

export class MemoryStore extends Store {
  constructor() {
    super();
    this.tables = new Map();
    for (const t of ['users', 'organizations', 'memberships', 'projects', 'monitoring_targets', 'monitoring_checks', 'monitoring_schedules', 'agents', 'agent_tokens', 'agent_jobs', 'monitoring_results', 'alerts', 'alert_rules', 'incidents', 'notification_channels', 'audit_logs', 'usage_metrics', 'user_preferences', 'login_lockouts']) {
      this.tables.set(t, new Map());
    }
    this.credentials = new Map(); // secretHash -> { agent_id, organization_id, fingerprint_hash, revoked_at }
  }

  rows(table) { return [...this.tables.get(table).values()]; }

  async get(table, id, orgId = null) {
    const row = this.tables.get(table).get(id) || null;
    if (!row) return null;
    if (orgId && row.organization_id !== undefined && row.organization_id !== orgId) return null;
    return { ...row };
  }

  async list(table, filter = {}, { limit = 50, offset = 0 } = {}) {
    return this.rows(table).filter((r) => matches(r, filter)).slice(offset, offset + limit).map((r) => ({ ...r }));
  }

  async insert(table, row) {
    const copy = { ...row };
    // login_lockouts rows are keyed by account_key (no id column).
    this.tables.get(table).set(copy.id ?? copy.account_key, copy);
    return { ...copy };
  }

  // History (Round 2): one monitoring_results row (see history.mjs).
  async insertResult(row) {
    return this.insert('monitoring_results', row);
  }

  // History (Round 2): usage-ledger rows for one aggregation period
  // (hourly — see history.mjs writeHourlyUsageLedger). Upsert semantics
  // mirroring D1Store (UNIQUE (organization_id, metric_name, period_start,
  // granularity), migration 0001 line 432): a second row for the same
  // metric + period adds to value instead of colliding.
  async insertUsageMetrics(rows) {
    const out = [];
    for (const row of rows) {
      const id = row.id ?? `use_${row.organization_id}_${row.metric_name}_${row.granularity}_${row.period_start}`;
      const existing = this.rows('usage_metrics').find((r) => r.organization_id === row.organization_id && r.metric_name === row.metric_name && r.period_start === row.period_start && r.granularity === row.granularity);
      if (existing) {
        existing.value += row.value;
        out.push({ ...existing });
      } else {
        const copy = {
          ...row,
          id,
          period_end: row.period_end ?? (row.granularity === 'daily'
            ? row.period_start + 24 * 60 * 60 * 1000
            : row.period_start + 60 * 60 * 1000),
        };
        this.tables.get('usage_metrics').set(id, copy);
        out.push({ ...copy });
      }
    }
    return out;
  }

  async update(table, id, patch, orgId = null) {
    const existing = await this.get(table, id, orgId);
    if (!existing) return null;
    const merged = { ...existing, ...patch };
    this.tables.get(table).set(id, merged);
    return { ...merged };
  }

  async deleteHard(table, id, orgId = null) {
    const existing = await this.get(table, id, orgId);
    if (!existing) return false;
    this.tables.get(table).delete(id);
    return true;
  }

  async count(table, filter = {}) {
    return this.rows(table).filter((r) => matches(r, filter)).length;
  }

  async getUserByEmail(email) {
    return this.rows('users').find((u) => u.email === email) || null;
  }

  async getUserBySessionTokenHash(tokenHash) {
    return this.rows('users').find((u) => u.session_token_hash === tokenHash) || null;
  }

  async getTokenByHash(tokenHash) {
    return this.rows('agent_tokens').find((t) => t.token_hash === tokenHash) || null;
  }

  async markTokenUsed(tokenId, usedAtMs) {
    return this.update('agent_tokens', tokenId, { used_at: usedAtMs });
  }

  async getMembership(orgId, userId) {
    return this.rows('memberships').find((m) => m.organization_id === orgId && m.user_id === userId) || null;
  }

  async listMemberships(orgId) {
    return this.rows('memberships').filter((m) => m.organization_id === orgId);
  }

  async getScheduleByCheckId(checkId, orgId) {
    return this.rows('monitoring_schedules').find((s) => s.check_id === checkId && s.organization_id === orgId) || null;
  }

  // Scheduler due-scan (Engine §4.2): enabled schedules whose next_run_at
  // has passed, oldest first, capped at limit. MemoryStore rows use
  // enabled 1/0. Returns copies.
  async listDueSchedules(orgId, now, limit, probeSource = null) {
    return this.rows('monitoring_schedules')
      .filter((s) => s.enabled === 1 && s.next_run_at <= now && (orgId ? s.organization_id === orgId : true))
      .filter((s) => {
        if (!probeSource) return true;
        const check = this.rows('monitoring_checks').find((c) => c.id === s.check_id && c.organization_id === s.organization_id);
        // LEFT JOIN semantics (2026-12-18 lag self-heal, mirrors
        // d1Store.mjs): missing-check schedules surface in both ticks
        // so the first tick to run disables them.
        return !check || check.probe_source === probeSource;
      })
      .sort((a, b) => a.next_run_at - b.next_run_at || String(a.id).localeCompare(String(b.id)))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async countPendingEnrollmentTokens(orgId) {
    const now = Date.now();
    return this.rows('agent_tokens').filter((t) => t.organization_id === orgId && t.token_type === 'enrollment' && !t.used_at && !t.revoked_at && t.expires_at > now).length;
  }

  async storeAgentCredential({ agentId, secretHash, fingerprintHash, supersedesHash, overlapUntilMs }) {
    const agent = await this.get('agents', agentId);
    if (supersedesHash && this.credentials.has(supersedesHash)) {
      this.credentials.get(supersedesHash).overlap_until_ms = overlapUntilMs || null;
    }
    this.credentials.set(secretHash, {
      agent_id: agentId,
      organization_id: agent?.organization_id || null,
      fingerprint_hash: fingerprintHash,
      revoked_at: null,
      supersedes_hash: supersedesHash || null,
      overlap_until_ms: overlapUntilMs || null,
    });
    return true;
  }

  async getAgentCredentialBySecretHash(secretHash) {
    const row = this.credentials.get(secretHash) || null;
    if (!row) return null;
    if (row.overlap_until_ms && Date.now() > row.overlap_until_ms) return { ...row, revoked_at: row.overlap_until_ms };
    return row;
  }

  async getAgentCredentialsByAgentId(agentId) {
    return [...this.credentials.entries()]
      .filter(([, row]) => row.agent_id === agentId && !row.revoked_at && !(row.overlap_until_ms && Date.now() > row.overlap_until_ms))
      .map(([secretHash, row]) => ({ ...row, secret_hash: secretHash }));
  }

  async findByIdempotencyKey(table, orgId, key) {
    return this.rows(table).find((r) => r.organization_id === orgId && r.idempotency_key === key) || null;
  }

  async upsertUsage({ organizationId, metricName, periodStart, granularity, delta, platformWide = false }) {
    const org = platformWide ? 'platform' : organizationId;
    const id = `use_${org}_${metricName}_${granularity}_${periodStart}`;
    const existing = this.rows('usage_metrics').find((r) => r.organization_id === org && r.metric_name === metricName && r.period_start === periodStart && r.granularity === granularity);
    if (existing) {
      existing.value += delta;
      return { ...existing };
    }
    const row = {
      id,
      organization_id: org,
      metric_name: metricName,
      period_start: periodStart,
      period_end: granularity === 'daily' ? periodStart + 24 * 60 * 60 * 1000 : periodStart + 60 * 60 * 1000,
      granularity,
      value: delta,
      details_json: null,
      created_at: Date.now(),
    };
    this.tables.get('usage_metrics').set(id, row);
    return { ...row };
  }

  async getUsage({ organizationId, metricName, periodStart, granularity }) {
    return this.rows('usage_metrics').find((r) => r.organization_id === organizationId && r.metric_name === metricName && r.period_start === periodStart && r.granularity === granularity) || null;
  }

  async insertAudit(row) {
    return this.insert('audit_logs', row);
  }

  async listAuditLogs(orgId, { from, to, action, actor, limit = 50 } = {}) {
    return this.rows('audit_logs')
      .filter((r) => (orgId ? r.organization_id === orgId : true)) // null org = platform-wide internal scan (AI quota)
      .filter((r) => (from ? r.created_at >= from : true) && (to ? r.created_at <= to : true))
      .filter((r) => (action ? r.action === action : true) && (actor ? r.actor_type === actor : true))
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }

  async getLockoutCounter(accountKey) {
    return this.tables.get('login_lockouts').get(accountKey) || null;
  }

  async incrementLockoutCounter(accountKey, now) {
    const existing = await this.getLockoutCounter(accountKey);
    const failures = (existing?.consecutive_failures || 0) + 1;
    const row = {
      account_key: accountKey,
      consecutive_failures: failures,
      // G-S4-08 (a) spec [DELEGATED, 2026-12-09]: 3 consecutive failures
      // -> 30-minute lockout.
      locked_until: failures >= 3 ? now + 30 * 60 * 1000 : (existing?.locked_until ?? null),
      updated_at: now,
    };
    this.tables.get('login_lockouts').set(accountKey, row);
    return { ...row };
  }

  async resetLockoutCounter(accountKey) {
    this.tables.get('login_lockouts').delete(accountKey);
  }
}
