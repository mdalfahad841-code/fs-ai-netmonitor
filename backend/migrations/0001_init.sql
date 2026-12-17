-- ============================================================================
-- FS AI NetMonitor — D1 migration 0001_init.sql
-- Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
-- GENERATED FILE — NEVER EXECUTED. No wrangler command, no D1 database, no
-- D1 write, no deploy. $0 impact: no paid resource, no new account/token.
-- Binding free-tier limits (design constraints, not targets):
--   Workers 100,000 requests/day (account-wide)
--   D1 100,000 rows written/day (account-wide); D1 500 MB per database
--   Workers AI 10,000 Neurons/day
-- Sources: P4-T05 (D1 schema design draft, 18 tables), OWNER_RESPONSES_57.md
-- (F-4 audit scoped policy, FK-01..FK-49, D-ORG-1/D-RULE-1/D-PURGE-1/D-JOB-1).
--
-- This migration is the T05 draft WITH the decided FK rules applied: every
-- one of the 49 FK relationships carries the ON DELETE action decided in
-- OWNER_RESPONSES_57.md (RESTRICT 21 / SET NULL 24 / CASCADE 4).
-- Verified by migrations/verify_fk_rules.mjs (parses this file and asserts
-- 49/49 against src/fkRules.mjs).
--
-- Differences from the T05 draft, flagged (not silently changed):
-- 1. T05 §7.1 listed the creation order with `alerts` BEFORE `alert_rules`
--    and `incidents`, which it references (FK-48, FK-49). This file uses
--    topological order (parents before children) instead; the T05 order
--    would still work in SQLite (forward FK references are allowed) but is
--    wrong as a creation order. Flagged in backend/README.md.
-- 2. `users.recovery_code_hashes_json` is added (P4-T02 §9.4: recovery-code
--    hashes live on the user row within the 18-table budget; the exact
--    column was a schema-draft matter, now fixed here).
-- 3. `monitoring_targets.idempotency_key` and `alert_rules.idempotency_key`
--    are NOT in this file (T05 §7.1: they ship in 0002). Likewise
--    `payload_hash` / `original_response_json` (OP-03) and
--    `users.session_issued_at` (P4-T02 / M-15) ship in 0002.
-- 4. `agent_tokens.token_type` is 'enrollment' | 'session' |
--    'device_credential' (O-3 wired in Phase 6 Round 1, D-P6-14 (iv)
--    [DELEGATED]; schema code only, production application under A-14).
-- 5. No 19th table: exactly the 18 tables of DB §3. No `sessions` table
--    (OD-3), no `reports` table (OD-6), no separate idempotency table.
-- 6. `agents.revoked_by_user_id` (FK-50) and
--    `alerts.acknowledged_by_user_id` (FK-51) reference users(id)
--    ON DELETE SET NULL (P5-T77, D-P6-14 (ii) [DELEGATED]; schema code
--    only — this migration has never been deployed, so the creation
--    schema carries them; a deployed database would need a table-rebuild
--    migration under A-14).
-- 8. Phase 6 Round 1 columns: agents.authorized_scopes_json (per-agent
--    CIDR scopes, D-P6-10) and users.reset_token_* (hashed reset-token
--    home, D-P6-14 (vii) — no 19th table).
-- 7. Audit retention: NO FIGURE APPROVED (OD-29 reopened, P4-T134). No
--    retention clause for audit_logs is expressed in DDL.
-- Conventions (DB §5): id TEXT PRIMARY KEY (prefixed ULID); created_at /
-- updated_at INTEGER NOT NULL (epoch ms, server-set); deleted_at INTEGER
-- (nullable soft delete) only on monitoring_targets, monitoring_checks,
-- agents, alert_rules, organizations; PRAGMA foreign_keys = ON per
-- connection; D1 enforces declared foreign keys.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- 1. users (DB §6.1) — global identity, not per-organization.
-- User deletion is anonymisation, not row deletion (DB §6.1): status ->
-- suspended immediately; personal data anonymized after a 30-day grace
-- period; audit_logs rows keep the user_id but no personal data.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email_verified_at INTEGER,
  session_token_hash TEXT,
  session_expires_at INTEGER,
  last_login_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  recovery_code_hashes_json TEXT,
  reset_token_hash TEXT,
  reset_token_expires_at INTEGER,
  reset_token_used_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_users_session_token_hash ON users (session_token_hash) WHERE session_token_hash IS NOT NULL;

-- 2. organizations (DB §6.2) — one tenant. FK-17: owner_user_id RESTRICT.
-- User hard-delete blocked until ownership transfers or the org is
-- soft-deleted (DB §10.3).
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT, -- FK-17 RESTRICT
  plan TEXT NOT NULL DEFAULT 'free',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_organizations_owner ON organizations (owner_user_id);

-- 3. memberships (DB §6.3). FK-01 RESTRICT, FK-18 CASCADE, FK-19 SET NULL.
CREATE TABLE memberships (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-01 RESTRICT
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- FK-18 CASCADE (DB §6.1: removed at anonymization)
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-19 SET NULL
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_memberships_org_user ON memberships (organization_id, user_id);
CREATE INDEX idx_memberships_user ON memberships (user_id);
CREATE INDEX idx_memberships_org_role ON memberships (organization_id, role);

-- 4. projects (DB §6.4). FK-02 RESTRICT.
-- Deleting a project sets its targets' project_id to NULL (FK-26); projects
-- are hard-deleted only when they contain no targets, else 409 (API layer).
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-02 RESTRICT
  name TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_projects_org_name ON projects (organization_id, name);
CREATE INDEX idx_projects_org ON projects (organization_id);

-- 5. monitoring_targets (DB §6.5). FK-03 RESTRICT, FK-26 SET NULL, FK-20 SET NULL.
-- Targets are soft-deleted, never cascade-deleted (DB §4.4, §6.5).
CREATE TABLE monitoring_targets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-03 RESTRICT
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, -- FK-26 SET NULL (DB §6.4 verbatim)
  name TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  address TEXT NOT NULL,
  port INTEGER,
  scope_json TEXT,
  device_json TEXT,
  labels_json TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_check_at INTEGER,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-20 SET NULL
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_targets_org_project ON monitoring_targets (organization_id, project_id);
CREATE INDEX idx_targets_org_status ON monitoring_targets (organization_id, status);
CREATE INDEX idx_targets_org_kind ON monitoring_targets (organization_id, target_kind);
CREATE INDEX idx_targets_org_address ON monitoring_targets (organization_id, address);

-- 6. monitoring_checks (DB §6.6). FK-04 RESTRICT, FK-27 SET NULL, FK-30 RESTRICT.
CREATE TABLE monitoring_checks (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-04 RESTRICT
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, -- FK-27 SET NULL
  target_id TEXT NOT NULL REFERENCES monitoring_targets(id) ON DELETE RESTRICT, -- FK-30 RESTRICT
  name TEXT NOT NULL,
  check_type TEXT NOT NULL,
  probe_source TEXT NOT NULL,
  interval_seconds INTEGER NOT NULL DEFAULT 300,
  enabled INTEGER NOT NULL DEFAULT 1,
  timeout_ms INTEGER NOT NULL DEFAULT 10000,
  thresholds_json TEXT,
  last_run_at INTEGER,
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_checks_org_target ON monitoring_checks (organization_id, target_id);
CREATE INDEX idx_checks_org_type ON monitoring_checks (organization_id, check_type);
CREATE INDEX idx_checks_org_enabled ON monitoring_checks (organization_id, enabled);
CREATE UNIQUE INDEX idx_checks_org_idem ON monitoring_checks (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 7. agents (DB §6.9). FK-07 RESTRICT, FK-23 SET NULL.
-- Revoked agents kept 90 days, then hard-deleted with their agent_tokens.
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-07 RESTRICT
  name TEXT NOT NULL,
  hostname TEXT,
  os TEXT NOT NULL,
  agent_version TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  device_fingerprint_hash TEXT,
  last_seen_at INTEGER,
  last_heartbeat_at INTEGER,
  last_heartbeat_json TEXT,
  enrolled_at INTEGER,
  enrolled_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-23 SET NULL
  revoked_at INTEGER,
  revoked_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-50 SET NULL
  authorized_scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_agents_org_status ON agents (organization_id, status);
CREATE INDEX idx_agents_org_lastseen ON agents (organization_id, last_seen_at);
CREATE INDEX idx_agents_fingerprint ON agents (device_fingerprint_hash);

-- 8. agent_tokens (DB §6.10). FK-08 RESTRICT, FK-43 CASCADE.
-- No token value is ever stored — only its SHA-256 hash.
-- FK-43 CASCADE is safe per DB §6.9 (revoked agents are hard-deleted with
-- their agent_tokens rows) BUT the cascade alone does not write the
-- per-token revocation audit row — the purge procedure does (D-PURGE-1).
CREATE TABLE agent_tokens (
  id TEXT PRIMARY KEY,
  agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE, -- FK-43 CASCADE (nullable until claimed)
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-08 RESTRICT
  token_hash TEXT NOT NULL UNIQUE,
  token_type TEXT NOT NULL,
  device_binding_hash TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_tokens_agent_type ON agent_tokens (agent_id, token_type);
CREATE INDEX idx_tokens_org_type_expiry ON agent_tokens (organization_id, token_type, expires_at);

-- 9. agent_jobs (DB §6.11). FK-09 RESTRICT, FK-32 SET NULL, FK-38 SET NULL, FK-44 SET NULL.
-- Completed jobs kept 30 days, then hard-deleted; measurements survive in
-- monitoring_results. D-JOB-1 (a): jobs backing an open incident are
-- PINNED (with result_summary_json) until 7 days after resolution.
CREATE TABLE agent_jobs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-09 RESTRICT
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL, -- FK-44 SET NULL
  check_id TEXT REFERENCES monitoring_checks(id) ON DELETE SET NULL, -- FK-38 SET NULL
  target_id TEXT REFERENCES monitoring_targets(id) ON DELETE SET NULL, -- FK-32 SET NULL
  job_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'scheduled',
  lease_expires_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  idempotency_key TEXT NOT NULL,
  result_summary_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  claimed_at INTEGER,
  completed_at INTEGER
);
CREATE INDEX idx_jobs_org_status_created ON agent_jobs (organization_id, status, created_at);
CREATE INDEX idx_jobs_agent_status ON agent_jobs (agent_id, status);
CREATE INDEX idx_jobs_lease ON agent_jobs (lease_expires_at);
CREATE UNIQUE INDEX idx_jobs_org_idem ON agent_jobs (organization_id, idempotency_key);

-- 10. monitoring_schedules (DB §6.8). FK-06 RESTRICT, FK-37 CASCADE, FK-47 SET NULL.
-- One row per enabled check. FK-37 CASCADE is safe per DB §6.8 (rows are
-- deleted when their check is disabled or soft-deleted; no history here).
CREATE TABLE monitoring_schedules (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-06 RESTRICT
  check_id TEXT NOT NULL UNIQUE REFERENCES monitoring_checks(id) ON DELETE CASCADE, -- FK-37 CASCADE
  interval_seconds INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_job_id TEXT REFERENCES agent_jobs(id) ON DELETE SET NULL, -- FK-47 SET NULL
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_schedules_org_enabled_next ON monitoring_schedules (organization_id, enabled, next_run_at);

-- 11. monitoring_results (DB §6.7 — the truth table). FK-05 RESTRICT,
-- FK-28 SET NULL, FK-31 RESTRICT, FK-36 SET NULL, FK-42 SET NULL, FK-46 SET NULL.
-- Historical rows are never cascade-deleted; they age out by retention
-- (§10): raw 7 days initially (A-2), hourly 90 days, daily 365 days.
-- Every row carries the 8-field truth contract (DB §8; P4-T11).
CREATE TABLE monitoring_results (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-05 RESTRICT (D-ORG-1: retention wins)
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, -- FK-28 SET NULL
  target_id TEXT NOT NULL REFERENCES monitoring_targets(id) ON DELETE RESTRICT, -- FK-31 RESTRICT (DB §4.4/§6.5)
  check_id TEXT REFERENCES monitoring_checks(id) ON DELETE SET NULL, -- FK-36 SET NULL
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL, -- FK-42 SET NULL (per M-11)
  job_id TEXT REFERENCES agent_jobs(id) ON DELETE SET NULL, -- FK-46 SET NULL
  attempt_index INTEGER NOT NULL DEFAULT 0, -- D-EB-10 (a), DELEGATED 2026-12-09: attempt number, 0 = initial, 1+ = retries; part of the creation schema (table never deployed), not an A-14 migration
  run_id TEXT,
  probe_source TEXT NOT NULL,
  execution_location TEXT NOT NULL,
  method TEXT NOT NULL,
  measured_at INTEGER NOT NULL,
  data_quality TEXT NOT NULL,
  execution_state TEXT NOT NULL,
  confidence TEXT NOT NULL DEFAULT 'none',
  error_code TEXT,
  error_message TEXT,
  latency_ms REAL,
  value_json TEXT NOT NULL DEFAULT '{}',
  sample_count INTEGER NOT NULL DEFAULT 1,
  success_count INTEGER NOT NULL DEFAULT 1,
  granularity TEXT NOT NULL DEFAULT 'raw',
  idempotency_key TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_results_target_measured ON monitoring_results (target_id, measured_at);
CREATE INDEX idx_results_check_measured ON monitoring_results (check_id, measured_at);
CREATE INDEX idx_results_org_measured ON monitoring_results (organization_id, measured_at);
CREATE INDEX idx_results_org_gran_measured ON monitoring_results (organization_id, granularity, measured_at);
CREATE UNIQUE INDEX idx_results_org_idem ON monitoring_results (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 12. alert_rules (DB §6.13). FK-11 RESTRICT, FK-34 RESTRICT, FK-40 RESTRICT, FK-21 SET NULL.
-- FK-34/FK-40 RESTRICT per D-RULE-1 (a): bare SET NULL would silently
-- widen a target-scoped rule to org-wide (null target_id = all targets)
-- or a check-scoped rule to all checks of the type. The rule must be
-- retargeted or deleted first.
CREATE TABLE alert_rules (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-11 RESTRICT
  target_id TEXT REFERENCES monitoring_targets(id) ON DELETE RESTRICT, -- FK-34 RESTRICT (D-RULE-1, scope hazard)
  check_id TEXT REFERENCES monitoring_checks(id) ON DELETE RESTRICT, -- FK-40 RESTRICT (D-RULE-1, scope hazard)
  alert_type TEXT NOT NULL,
  threshold_json TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  cooldown_seconds INTEGER NOT NULL DEFAULT 900,
  enabled INTEGER NOT NULL DEFAULT 1,
  notify_channel_ids_json TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-21 SET NULL
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_rules_org_enabled ON alert_rules (organization_id, enabled);
CREATE INDEX idx_rules_org_target ON alert_rules (organization_id, target_id);
CREATE INDEX idx_rules_org_type ON alert_rules (organization_id, alert_type);

-- 13. incidents (DB §6.14). FK-12 RESTRICT, FK-35 RESTRICT, FK-41 SET NULL.
-- Resolved incidents kept 365 days; open incidents are NEVER auto-deleted.
-- Evidence is materialised into evidence_json at creation (B-R1).
CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-12 RESTRICT (D-ORG-1: retention wins)
  target_id TEXT NOT NULL REFERENCES monitoring_targets(id) ON DELETE RESTRICT, -- FK-35 RESTRICT
  check_id TEXT REFERENCES monitoring_checks(id) ON DELETE SET NULL, -- FK-41 SET NULL
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'warning',
  severity TEXT NOT NULL DEFAULT 'warning',
  started_at INTEGER NOT NULL,
  last_transition_at INTEGER NOT NULL,
  resolved_at INTEGER,
  failure_count INTEGER NOT NULL DEFAULT 0,
  evidence_json TEXT,
  timeline_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_incidents_org_status ON incidents (organization_id, status);
CREATE INDEX idx_incidents_target_started ON incidents (target_id, started_at);
CREATE INDEX idx_incidents_org_started ON incidents (organization_id, started_at);

-- 14. alerts (DB §6.12). FK-10 RESTRICT, FK-29 SET NULL, FK-33 SET NULL,
-- FK-39 SET NULL, FK-48 SET NULL, FK-49 SET NULL.
-- Resolved alerts kept 180 days; firing alerts never auto-deleted.
-- Every alert carries evidence_json; an alert without evidence is not created.
CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-10 RESTRICT
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, -- FK-29 SET NULL
  target_id TEXT REFERENCES monitoring_targets(id) ON DELETE SET NULL, -- FK-33 SET NULL
  check_id TEXT REFERENCES monitoring_checks(id) ON DELETE SET NULL, -- FK-39 SET NULL
  incident_id TEXT REFERENCES incidents(id) ON DELETE SET NULL, -- FK-49 SET NULL
  alert_rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL, -- FK-48 SET NULL (per M-11)
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'firing',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  evidence_json TEXT,
  dedup_key TEXT NOT NULL,
  dedup_count INTEGER NOT NULL DEFAULT 1,
  first_fired_at INTEGER NOT NULL,
  last_fired_at INTEGER NOT NULL,
  acknowledged_at INTEGER,
  acknowledged_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-51 SET NULL
  resolved_at INTEGER,
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_alerts_org_status ON alerts (organization_id, status);
CREATE INDEX idx_alerts_org_type ON alerts (organization_id, alert_type);
CREATE UNIQUE INDEX idx_alerts_org_dedup_firing ON alerts (organization_id, dedup_key, status) WHERE status = 'firing';
CREATE INDEX idx_alerts_incident ON alerts (incident_id);
CREATE INDEX idx_alerts_target_created ON alerts (target_id, created_at);

-- 15. notification_channels (DB §6.15). FK-13 RESTRICT, FK-22 SET NULL.
-- Deleted channels are hard-deleted immediately with an audit row each
-- (a bare CASCADE cannot produce it — D-PURGE-1).
CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-13 RESTRICT
  channel_type TEXT NOT NULL,
  name TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  bot_token_ciphertext TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  verified_at INTEGER,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- FK-22 SET NULL
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_channels_org_type ON notification_channels (organization_id, channel_type);
CREATE INDEX idx_channels_org_enabled ON notification_channels (organization_id, enabled);

-- 16. audit_logs (DB §6.16). FK-14 SET NULL, FK-24 RESTRICT, FK-45 SET NULL.
-- Append-only; never editable through the API. FK-24 RESTRICT per DB §6.1
-- (audit rows keep their user_id) — deliberately asymmetric with FK-14 /
-- FK-45 (M-11 SET NULL). Retention: NO FIGURE APPROVED (OD-29 reopened).
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL, -- FK-14 SET NULL (per M-11)
  user_id TEXT REFERENCES users(id) ON DELETE RESTRICT, -- FK-24 RESTRICT (per DB §6.1)
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL, -- FK-45 SET NULL (per M-11)
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_org_created ON audit_logs (organization_id, created_at);
CREATE INDEX idx_audit_user_created ON audit_logs (user_id, created_at);
CREATE INDEX idx_audit_agent_created ON audit_logs (agent_id, created_at);
CREATE INDEX idx_audit_action_created ON audit_logs (action, created_at);

-- 17. usage_metrics (DB §6.17 — the quota manager's ledger). FK-15 RESTRICT.
-- Daily rows kept 400 days — the longest retention, and the row on which
-- D-ORG-1 (a) retention wins turns (org hard delete waits up to 400 days).
CREATE TABLE usage_metrics (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT, -- FK-15 RESTRICT (D-ORG-1: retention wins)
  metric_name TEXT NOT NULL,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  granularity TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  details_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_usage_org_metric_period ON usage_metrics (organization_id, metric_name, period_start, granularity);
CREATE INDEX idx_usage_org_metric_start ON usage_metrics (organization_id, metric_name, period_start);

-- 18. user_preferences (DB §6.18). FK-25 CASCADE, FK-16 SET NULL.
-- Deleted with the user (FK-25 CASCADE per DB §6.18: preferences are never
-- shared across users). Org-scoped rows survive org purge with nulled link.
CREATE TABLE user_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- FK-25 CASCADE (DB §6.18)
  organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL, -- FK-16 SET NULL
  pref_key TEXT NOT NULL,
  pref_value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_prefs_user_org_key ON user_preferences (user_id, organization_id, pref_key);
CREATE INDEX idx_prefs_user ON user_preferences (user_id);
