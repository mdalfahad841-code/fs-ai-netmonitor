/**
 * FS AI NetMonitor — D1 store implementation (production shape, CODE ONLY).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call. NO WRANGLER COMMAND IS RUN BY THIS
 * FILE; NO D1 DATABASE EXISTS; NO D1 WRITE IS EXECUTED. This module is
 * the SQL the Worker runs when a binding exists — it is never executed here.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 * Sources: P4-T05 (18 tables, §2 column lists), P4-T15 (tenant scoping),
 * P4-T04 §3.1 (atomic lockout increment), P4-T07 §1 (usage upsert).
 *
 * Every query is parameterized (never string-interpolated values) and
 * scoped by organization_id. `PRAGMA foreign_keys = ON` is set per
 * connection (DB §5); D1 enforces declared foreign keys.
 */
import { Store } from './store.mjs';
import { LOCKOUT_UPSERT_SQL } from './ratelimit.mjs';

// Columns per table, in migration order (P4-T05 §2). `id` first; JSON
// columns are stored as TEXT (validated as JSON objects at the API layer).
export const TABLE_COLUMNS = Object.freeze({
  users: ['id', 'email', 'password_hash', 'display_name', 'email_verified_at', 'session_token_hash', 'session_expires_at', 'session_issued_at', 'last_login_at', 'status', 'recovery_code_hashes_json', 'reset_token_hash', 'reset_token_expires_at', 'reset_token_used_at', 'created_at', 'updated_at'],
  organizations: ['id', 'name', 'slug', 'owner_user_id', 'plan', 'created_at', 'updated_at', 'deleted_at'],
  memberships: ['id', 'organization_id', 'user_id', 'role', 'status', 'invited_by_user_id', 'created_at', 'updated_at'],
  projects: ['id', 'organization_id', 'name', 'description', 'created_at', 'updated_at'],
  monitoring_targets: ['id', 'organization_id', 'project_id', 'name', 'target_kind', 'address', 'port', 'scope_json', 'device_json', 'labels_json', 'status', 'last_check_at', 'created_by_user_id', 'idempotency_key', 'payload_hash', 'original_response_json', 'created_at', 'updated_at', 'deleted_at'],
  monitoring_checks: ['id', 'organization_id', 'project_id', 'target_id', 'name', 'check_type', 'probe_source', 'interval_seconds', 'enabled', 'timeout_ms', 'thresholds_json', 'last_run_at', 'idempotency_key', 'payload_hash', 'original_response_json', 'created_at', 'updated_at', 'deleted_at'],
  monitoring_schedules: ['id', 'organization_id', 'check_id', 'interval_seconds', 'enabled', 'next_run_at', 'last_run_at', 'last_job_id', 'created_at', 'updated_at'],
  agents: ['id', 'organization_id', 'name', 'hostname', 'os', 'agent_version', 'status', 'device_fingerprint_hash', 'last_seen_at', 'last_heartbeat_at', 'last_heartbeat_json', 'enrolled_at', 'enrolled_by_user_id', 'revoked_at', 'revoked_by_user_id', 'authorized_scopes_json', 'created_at', 'updated_at', 'deleted_at'],
  agent_tokens: ['id', 'agent_id', 'organization_id', 'token_hash', 'token_type', 'device_binding_hash', 'expires_at', 'used_at', 'revoked_at', 'created_at'],
  agent_jobs: ['id', 'organization_id', 'agent_id', 'check_id', 'target_id', 'job_type', 'payload_json', 'status', 'lease_expires_at', 'retry_count', 'max_retries', 'idempotency_key', 'payload_hash', 'original_response_json', 'result_summary_json', 'created_at', 'updated_at', 'claimed_at', 'completed_at'],
  monitoring_results: ['id', 'organization_id', 'project_id', 'target_id', 'check_id', 'agent_id', 'job_id', 'attempt_index', 'run_id', 'probe_source', 'execution_location', 'method', 'measured_at', 'data_quality', 'execution_state', 'confidence', 'error_code', 'error_message', 'latency_ms', 'value_json', 'sample_count', 'success_count', 'granularity', 'idempotency_key', 'payload_hash', 'original_response_json', 'created_at'],
  alerts: ['id', 'organization_id', 'project_id', 'target_id', 'check_id', 'incident_id', 'alert_rule_id', 'alert_type', 'severity', 'status', 'title', 'message', 'evidence_json', 'dedup_key', 'dedup_count', 'first_fired_at', 'last_fired_at', 'acknowledged_at', 'acknowledged_by_user_id', 'resolved_at', 'idempotency_key', 'payload_hash', 'original_response_json', 'created_at', 'updated_at'],
  alert_rules: ['id', 'organization_id', 'target_id', 'check_id', 'alert_type', 'threshold_json', 'severity', 'cooldown_seconds', 'enabled', 'notify_channel_ids_json', 'created_by_user_id', 'idempotency_key', 'payload_hash', 'original_response_json', 'created_at', 'updated_at', 'deleted_at'],
  incidents: ['id', 'organization_id', 'target_id', 'check_id', 'title', 'status', 'severity', 'started_at', 'last_transition_at', 'resolved_at', 'failure_count', 'evidence_json', 'timeline_json', 'created_at', 'updated_at'],
  notification_channels: ['id', 'organization_id', 'channel_type', 'name', 'config_json', 'bot_token_ciphertext', 'enabled', 'verified_at', 'created_by_user_id', 'created_at', 'updated_at'],
  audit_logs: ['id', 'organization_id', 'user_id', 'agent_id', 'actor_type', 'action', 'resource_type', 'resource_id', 'details_json', 'ip_address', 'created_at'],
  usage_metrics: ['id', 'organization_id', 'metric_name', 'period_start', 'period_end', 'granularity', 'value', 'details_json', 'created_at'],
  user_preferences: ['id', 'user_id', 'organization_id', 'pref_key', 'pref_value_json', 'updated_at'],
});

// NOTE on columns added by migration 0002 (flagged, not in the T05 §2 text
// as written): monitoring_targets.idempotency_key / alert_rules.
// idempotency_key (OP-02), payload_hash on the key-accepting tables (OP-03),
// users.session_issued_at (P4-T02 / M-15, 30-day absolute lifetime).
// login_lockouts is the D1-backed lockout counter row (P4-T04 §3.1); see
// ratelimit.mjs for the 19th-table note.

function placeholders(n) {
  return Array.from({ length: n }, () => '?').join(', ');
}

// SQL-injection defence (checklist point 5): values are always bound with
// ?, and IDENTIFIERS (table/column names) are never interpolated from
// caller input — they must be members of the TABLE_COLUMNS allowlist.
// Anything else throws before a statement is prepared.
export function assertTable(table) {
  if (!Object.prototype.hasOwnProperty.call(TABLE_COLUMNS, table)) {
    throw new Error(`unknown table identifier: ${table}`);
  }
  return table;
}

export function assertColumns(table, columns) {
  assertTable(table);
  const allowed = new Set(TABLE_COLUMNS[table]);
  for (const column of columns) {
    if (!allowed.has(column)) throw new Error(`unknown column identifier: ${table}.${column}`);
  }
  return columns;
}

function boundedLimit(limit) {
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n)) return 50;
  return Math.min(500, Math.max(1, n));
}

export function insertSql(table, row) {
  assertTable(table);
  assertColumns(table, Object.keys(row));
  const cols = TABLE_COLUMNS[table].filter((c) => row[c] !== undefined);
  if (cols.length === 0) throw new Error(`insert into ${table} has no columns`);
  return {
    sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders(cols.length)})`,
    params: cols.map((c) => row[c] ?? null),
  };
}

export function selectByIdSql(table, orgId) {
  assertTable(table);
  if (orgId) return { sql: `SELECT * FROM ${table} WHERE id = ? AND organization_id = ?`, params: [null, orgId] };
  return { sql: `SELECT * FROM ${table} WHERE id = ?`, params: [null] };
}

export class D1Store extends Store {
  constructor(db) {
    super();
    this.db = db; // env.DB — a D1Database binding. Never present in this workspace.
  }

  async get(table, id, orgId = null) {
    const { sql } = selectByIdSql(table, orgId);
    const params = orgId ? [id, orgId] : [id];
    return this.db.prepare(sql).bind(...params).first();
  }

  async list(table, filter = {}, { limit = 50, offset = 0 } = {}) {
    assertTable(table);
    const keys = assertColumns(table, Object.keys(filter));
    limit = boundedLimit(limit);
    const where = keys.length ? `WHERE ${keys.map((k) => `${k} = ?`).join(' AND ')}` : '';
    const orderColumn = TABLE_COLUMNS[table].includes('created_at') ? 'created_at' : TABLE_COLUMNS[table].includes('updated_at') ? 'updated_at' : 'id';
    const off = Math.max(0, Math.floor(offset) || 0);
    // Secondary id key (audit 51 L-3): equal timestamps must not make
    // offset paging order unstable (duplicate/skip across pages). id is
    // the primary key on every table, so this needs no schema change.
    const orderBy = orderColumn === 'id' ? 'id DESC' : `${orderColumn} DESC, id DESC`;
    const { sql } = { sql: `SELECT * FROM ${table} ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?` };
    return this.db.prepare(sql).bind(...keys.map((k) => filter[k]), limit, off).all().then((r) => r.results);
  }

  async insert(table, row) {
    const { sql, params } = insertSql(table, row);
    await this.db.prepare(sql).bind(...params).run();
    return row;
  }

  // History (Round 2): one monitoring_results row (see history.mjs).
  async insertResult(row) {
    return this.insert('monitoring_results', row);
  }

  // History (Round 2): usage-ledger rows for one aggregation period
  // (hourly — see history.mjs writeHourlyUsageLedger). Upsert semantics
  // (same SQL shape as upsertUsage): the UNIQUE index on
  // (organization_id, metric_name, period_start, granularity) forbids a
  // second plain INSERT for the same metric + period.
  async insertUsageMetrics(rows) {
    for (const row of rows) {
      const periodEnd = row.period_end ?? (row.granularity === 'daily'
        ? row.period_start + 24 * 60 * 60 * 1000
        : row.period_start + 60 * 60 * 1000);
      await this.db.prepare(
        `INSERT INTO usage_metrics (id, organization_id, metric_name, period_start, period_end, granularity, value, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(organization_id, metric_name, period_start, granularity)
         DO UPDATE SET value = usage_metrics.value + excluded.value`,
      ).bind(
        row.id ?? `use_${row.organization_id}_${row.metric_name}_${row.granularity}_${row.period_start}`,
        row.organization_id, row.metric_name, row.period_start, periodEnd,
        row.granularity, row.value, row.details_json ?? null, row.created_at ?? Date.now(),
      ).run();
    }
    return rows;
  }

  async update(table, id, patch, orgId = null) {
    assertTable(table);
    const cols = assertColumns(table, Object.keys(patch));
    if (cols.length === 0) return this.get(table, id, orgId);
    const set = cols.map((c) => `${c} = ?`).join(', ');
    const sql = orgId
      ? `UPDATE ${table} SET ${set} WHERE id = ? AND organization_id = ?`
      : `UPDATE ${table} SET ${set} WHERE id = ?`;
    const params = [...cols.map((c) => patch[c]), id, ...(orgId ? [orgId] : [])];
    await this.db.prepare(sql).bind(...params).run();
    return this.get(table, id, orgId);
  }

  async deleteHard(table, id, orgId = null) {
    assertTable(table);
    const sql = orgId
      ? `DELETE FROM ${table} WHERE id = ? AND organization_id = ?`
      : `DELETE FROM ${table} WHERE id = ?`;
    const params = orgId ? [id, orgId] : [id];
    return this.db.prepare(sql).bind(...params).run();
  }

  async count(table, filter = {}) {
    assertTable(table);
    const keys = assertColumns(table, Object.keys(filter));
    const where = keys.length ? `WHERE ${keys.map((k) => `${k} = ?`).join(' AND ')}` : '';
    const row = await this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).bind(...keys.map((k) => filter[k])).first();
    return row ? row.n : 0;
  }

  async getUserByEmail(email) {
    return this.db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  }

  async getUserBySessionTokenHash(tokenHash) {
    return this.db.prepare('SELECT * FROM users WHERE session_token_hash = ?').bind(tokenHash).first();
  }

  async getTokenByHash(tokenHash) {
    return this.db.prepare('SELECT * FROM agent_tokens WHERE token_hash = ?').bind(tokenHash).first();
  }

  async markTokenUsed(tokenId, usedAtMs) {
    await this.db.prepare('UPDATE agent_tokens SET used_at = ? WHERE id = ?').bind(usedAtMs, tokenId).run();
  }

  async getMembership(orgId, userId) {
    return this.db.prepare('SELECT * FROM memberships WHERE organization_id = ? AND user_id = ?').bind(orgId, userId).first();
  }

  async listMemberships(orgId) {
    return this.db.prepare('SELECT * FROM memberships WHERE organization_id = ? ORDER BY created_at ASC, id ASC').bind(orgId).all().then((r) => r.results);
  }

  async getScheduleByCheckId(checkId, orgId) {
    return this.db.prepare('SELECT * FROM monitoring_schedules WHERE check_id = ? AND organization_id = ?').bind(checkId, orgId).first();
  }

  // Scheduler due-scan (Engine §4.2): enabled schedules whose next_run_at
  // has passed, oldest first. Uses idx_schedules_org_enabled_next
  // (organization_id, enabled, next_run_at). Parameterized; org-scoped
  // when orgId is given.
  async listDueSchedules(orgId, now, limit, probeSource = null) {
    limit = boundedLimit(limit);
    // probeSource filter joins monitoring_checks BEFORE the LIMIT so
    // the other tick's schedules cannot consume this tick's window
    // (Phase 7 final-fix 2026-12-14; see store.mjs). Parameterized.
    // LEFT JOIN (scheduler-lag self-heal, 2026-12-18): a schedule whose
    // check row is MISSING must still surface — with the old inner JOIN
    // it was invisible to both ticks and froze due forever. Missing-check
    // schedules are returned to BOTH ticks; whichever runs first
    // disables the schedule (scheduler.mjs disableScheduleForUnusableCheck).
    // Disabled / soft-deleted checks keep their probe_source, so they
    // surface only in their owning tick, as before.
    const join = probeSource
      ? 'LEFT JOIN monitoring_checks c ON c.id = s.check_id AND c.organization_id = s.organization_id'
      : '';
    const sourceClause = probeSource
      ? 'AND (c.id IS NULL OR c.probe_source = ?)'
      : '';
    const orgClause = orgId ? 'AND s.organization_id = ?' : '';
    const sql = `SELECT s.* FROM monitoring_schedules s ${join}
          WHERE s.enabled = 1 AND s.next_run_at <= ? ${sourceClause} ${orgClause}
          ORDER BY s.next_run_at ASC, s.id ASC LIMIT ?`;
    const binds = [now];
    if (probeSource) binds.push(probeSource);
    if (orgId) binds.push(orgId);
    binds.push(limit);
    return this.db.prepare(sql).bind(...binds).all().then((r) => r.results);
  }

  async countPendingEnrollmentTokens(orgId, userId) {
    const row = await this.db.prepare(
      `SELECT COUNT(*) AS n FROM agent_tokens
        WHERE organization_id = ? AND token_type = 'enrollment'
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    ).bind(orgId, Date.now()).first();
    return row ? row.n : 0;
  }

  // Device-credential row (O-3 wired Round 1): agent_tokens with
  // token_type='device_credential'; only the SHA-256 hash is stored.
  // Rotation inserts a NEW row (unique id) and shortens the superseded
  // row's expires_at to the overlap deadline, after which lookups treat
  // it as revoked.
  async storeAgentCredential({ agentId, secretHash, fingerprintHash, supersedesHash, overlapUntilMs }) {
    const now = Date.now();
    if (supersedesHash && overlapUntilMs) {
      await this.db.prepare(
        `UPDATE agent_tokens SET expires_at = ? WHERE token_hash = ? AND token_type = 'device_credential'`,
      ).bind(overlapUntilMs, supersedesHash).run();
    }
    await this.db.prepare(
      `INSERT INTO agent_tokens (id, agent_id, organization_id, token_hash, token_type, device_binding_hash, expires_at, created_at)
       SELECT ?, ?, organization_id, ?, 'device_credential', ?, ?, ? FROM agents WHERE id = ?`,
    ).bind(`tok_${secretHash.slice(0, 24)}`, agentId, secretHash, fingerprintHash, now + 90 * 24 * 60 * 60 * 1000, now, agentId).run();
  }

  async getAgentCredentialBySecretHash(secretHash) {
    const row = await this.db.prepare(
      `SELECT * FROM agent_tokens WHERE token_hash = ? AND token_type = 'device_credential'`,
    ).bind(secretHash).first();
    if (!row) return null;
    return {
      ...row,
      fingerprint_hash: row.device_binding_hash,
      revoked_at: row.revoked_at || (row.expires_at && Date.now() > row.expires_at ? row.expires_at : null),
      overlap_until_ms: null,
    };
  }

  async getAgentCredentialsByAgentId(agentId) {
    const rows = await this.db.prepare(
      `SELECT * FROM agent_tokens WHERE agent_id = ? AND token_type = 'device_credential' AND revoked_at IS NULL AND expires_at > ?`,
    ).bind(agentId, Date.now()).all().then((r) => r.results);
    return rows.map((row) => ({ ...row, secret_hash: row.token_hash, fingerprint_hash: row.device_binding_hash }));
  }

  async findByIdempotencyKey(table, orgId, key) {
    assertTable(table);
    assertColumns(table, ['organization_id', 'idempotency_key']);
    return this.db.prepare(
      `SELECT * FROM ${table} WHERE organization_id = ? AND idempotency_key = ?`,
    ).bind(orgId, key).first();
  }

  async upsertUsage({ organizationId, metricName, periodStart, granularity, delta, platformWide = false }) {
    const periodEnd = granularity === 'daily' ? periodStart + 24 * 60 * 60 * 1000 : periodStart + 60 * 60 * 1000;
    const org = platformWide ? 'platform' : organizationId;
    await this.db.prepare(
      `INSERT INTO usage_metrics (id, organization_id, metric_name, period_start, period_end, granularity, value, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(organization_id, metric_name, period_start, granularity)
       DO UPDATE SET value = usage_metrics.value + excluded.value`,
    ).bind(`use_${org}_${metricName}_${granularity}_${periodStart}`, org, metricName, periodStart, periodEnd, granularity, delta, Date.now()).run();
  }

  async getUsage({ organizationId, metricName, periodStart, granularity }) {
    return this.db.prepare(
      `SELECT * FROM usage_metrics WHERE organization_id = ? AND metric_name = ? AND period_start = ? AND granularity = ?`,
    ).bind(organizationId, metricName, periodStart, granularity).first();
  }

  async insertAudit(row) {
    return this.insert('audit_logs', row);
  }

  async listAuditLogs(orgId, { from, to, action, actor, limit = 50 } = {}) {
    limit = boundedLimit(limit);
    const conds = orgId ? ['organization_id = ?'] : []; // null org = platform-wide internal scan (AI quota)
    const params = orgId ? [orgId] : [];
    if (from) { conds.push('created_at >= ?'); params.push(from); }
    if (to) { conds.push('created_at <= ?'); params.push(to); }
    if (action) { conds.push('action = ?'); params.push(action); }
    if (actor) { conds.push('actor_type = ?'); params.push(actor); }
    const rows = await this.db.prepare(
      `SELECT * FROM audit_logs ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).bind(...params, limit).all();
    return rows.results;
  }

  async getLockoutCounter(accountKey) {
    return this.db.prepare('SELECT * FROM login_lockouts WHERE account_key = ?').bind(accountKey).first();
  }

  // Atomic single-statement increment (P4-T04 §3.1). Two concurrent failed
  // logins cannot lose an increment: the UPDATE is one statement.
  // G-S4-08 (a) spec [DELEGATED, 2026-12-09]: 3 consecutive failures ->
  // 30-minute lockout. The 30-min duration is set here; the failure-count
  // threshold (>= 3) lives in LOCKOUT_UPSERT_SQL (ratelimit.mjs), updated
  // to the (a) spec in Round 1 with the auth path.
  async incrementLockoutCounter(accountKey, now) {
    const lockUntil = now + 30 * 60 * 1000;
    // Placeholders in order: account_key, updated_at (insert), locked_until (upsert branch).
    await this.db.prepare(LOCKOUT_UPSERT_SQL).bind(accountKey, now, lockUntil).run();
    return this.getLockoutCounter(accountKey);
  }

  async resetLockoutCounter(accountKey) {
    await this.db.prepare('DELETE FROM login_lockouts WHERE account_key = ?').bind(accountKey).run();
  }
}
