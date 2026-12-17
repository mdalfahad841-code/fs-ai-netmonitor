# P4-T05 — D1 Schema Design Draft (18 tables, migrations + rollback DESIGNED)

**Task:** P4-T05 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN DRAFT ONLY. No migration executed, no migration file executed, no D1 writes, no D1 database touched.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Source:** Phase 3 Database Design (18 tables, §3–§6, §15), read in full 29 Nov 2026.
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. Status and hard boundaries — read first

1. **This is a draft, not a migration.** Nothing in this file is applied to any database. Migration execution is BLOCKED (register P4-T32..P4-T81, P4-T82..P4-T86): no migration runs until the FK deletion matrix (G-3) is approved by the owner.
2. **Zero `ON DELETE` clauses in this draft.** Verified by grep after writing (count: 0). Every foreign key below is declared as a plain `REFERENCES` with no `ON DELETE` action, so the default is NO ACTION / RESTRICT-equivalent. The G-3 FK matrix (FK-01..FK-49 + F-4 + D-ORG-1/D-RULE-1/D-PURGE-1/D-JOB-1) is unapproved; no delete behaviour is chosen here.
3. **No 19th table.** Exactly the 18 tables of DB §3. No `sessions` table (OD-3), no `reports` table (OD-6), no separate idempotency table (DB §12), no `target_scopes`, `devices`, `agent_heartbeats`, `probes`, `quota_snapshots` tables (DB §14 — each is accounted for by a column or an existing table).
4. **Foreign keys are declared and enforced** (`PRAGMA foreign_keys = ON` per connection; D1 enforces declared foreign keys) — DB §5.
5. **Conventions (DB §5):** `id TEXT PRIMARY KEY` (prefixed ULID); `created_at INTEGER NOT NULL` (epoch ms, server-set, never client-set); `updated_at INTEGER NOT NULL` on every mutable table (append-only tables `monitoring_results`, `audit_logs`, `usage_metrics` have no `updated_at`); `deleted_at INTEGER` (nullable soft delete) only on `monitoring_targets`, `monitoring_checks`, `agents`, `alert_rules`, `organizations`; `organization_id TEXT NOT NULL REFERENCES organizations(id)` on every tenant table; `*_json` columns validated as JSON objects at the API layer before insert.
6. **Additions flagged by P4-T01 (OP-02/OP-03) are carried here as flagged draft additions, not as settled schema:** `monitoring_targets.idempotency_key` and `alert_rules.idempotency_key` columns, and original-payload storage for idempotency comparison. They are marked `[P4-T01-OP]` below. They add columns to existing tables; they do not add a table.

---

## 1. Table inventory (DB §3 — the exact 18)

| # | Table | Purpose |
|---|---|---|
| 1 | `users` | One human identity (login). Global, not per-organization. |
| 2 | `organizations` | One tenant (workspace). All tenant data hangs off this row. |
| 3 | `memberships` | Which users belong to which organization, and with which role. |
| 4 | `projects` | A named group of targets inside an organization. |
| 5 | `monitoring_targets` | Anything monitored: website, service, device, network, domain, IP. Devices live here. |
| 6 | `monitoring_checks` | One configured recurring check on one target. |
| 7 | `monitoring_results` | One stored measurement — the only table that holds measured values. Every row carries the 8-field truth contract (§4). |
| 8 | `monitoring_schedules` | The scheduler's durable queue: one row per enabled check. |
| 9 | `agents` | One enrolled Local Agent (Go, Windows first) belonging to an organization. |
| 10 | `agent_tokens` | Hashed credential records for agents: one-time enrollment tokens and short-lived session tokens. |
| 11 | `agent_jobs` | One unit of agent work: created by the scheduler, claimed by an agent, completed with a signed result. |
| 12 | `alerts` | One fired alert (deduplicated, with evidence). |
| 13 | `alert_rules` | User-configured thresholds that turn measurements into alerts. |
| 14 | `incidents` | One confirmed incident on one target (only after 2 consecutive failures). |
| 15 | `notification_channels` | Where alerts go: in-app, browser push, Telegram bot (user-authorized). |
| 16 | `audit_logs` | Append-only security audit trail. |
| 17 | `usage_metrics` | Counted resource consumption per organization per period (the quota manager's ledger). |
| 18 | `user_preferences` | Per-user settings keyed by name. |

---

## 2. Table definitions

### 2.1 `users` (DB §6.1)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `usr_…` |
| `email` | TEXT NOT NULL UNIQUE | Lowercased and trimmed at the API layer before insert. Unique across the whole platform. |
| `password_hash` | TEXT NOT NULL | PBKDF2-SHA256, `pbkdf2-sha256$<iterations>$<salt-b64>$<hash-b64>`. Iteration count set at implementation after measuring Worker CPU against the 10 ms limit (OD-1). |
| `display_name` | TEXT NOT NULL | Shown in the UI. Not unique. |
| `email_verified_at` | INTEGER | Null until verified. Verification delivery is OD-2; the column exists regardless. |
| `session_token_hash` | TEXT | SHA-256 hash of the single active opaque session token. Null when logged out. **One active session per user** — consequence of the 18-table budget (no sessions table). A new login invalidates the previous session. Multi-session is OD-3 (19th table, owner approval). |
| `session_expires_at` | INTEGER | 24 hours after login. Expired sessions rejected without a database write. |
| `last_login_at` | INTEGER | |
| `status` | TEXT NOT NULL DEFAULT 'active' | `active` \| `suspended`. Suspended users cannot log in; existing session rejected. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `UNIQUE(email)`; `UNIQUE(session_token_hash)` (partial — only when not null; SQLite unique indexes treat NULLs as distinct).
Retention: on deletion request, `status` → `suspended` immediately; personal data anonymized after a 30-day grace period; `audit_logs` rows keep `user_id` but no personal data. Memberships removed at anonymization.

### 2.2 `organizations` (DB §6.2)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `org_…` |
| `name` | TEXT NOT NULL | |
| `slug` | TEXT NOT NULL UNIQUE | URL-safe, derived from name, UI routes only — never the authorization key. Authorization always uses `id`. |
| `owner_user_id` | TEXT NOT NULL REFERENCES users(id) | The creating user. The owner role is also recorded in `memberships` (role `owner`); the two must agree. |
| `plan` | TEXT NOT NULL DEFAULT 'free' | Only value in Phase 3: `free`. No paid plan, no column for one. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `deleted_at` | INTEGER | Soft delete; stops all monitoring for the organization. |

Indexes: `UNIQUE(slug)`; `owner_user_id`.
Retention: soft-deleted organizations and all their tenant rows age out 90 days after `deleted_at`, except `audit_logs` (own retention).

### 2.3 `memberships` (DB §6.3)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `mem_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `user_id` | TEXT NOT NULL REFERENCES users(id) | |
| `role` | TEXT NOT NULL | `owner` \| `admin` \| `member`. Exactly one `owner` per organization (the creator). |
| `status` | TEXT NOT NULL DEFAULT 'active' | `active` \| `invited` \| `revoked`. `invited` only if an invite flow is added (OD-2). |
| `invited_by_user_id` | TEXT REFERENCES users(id) | Nullable. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `UNIQUE(organization_id, user_id)`; `(user_id)`; `(organization_id, role)`.
Retention: revoked memberships kept 90 days for audit, then deleted. `audit_logs` is the permanent record.

### 2.4 `projects` (DB §6.4)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `prj_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `name` | TEXT NOT NULL | |
| `description` | TEXT | Nullable. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `(organization_id, name)`; `(organization_id)`.
Retention: deleting a project sets its targets' `project_id` to NULL (targets survive, ungrouped). Projects hard-deleted only when they contain no targets; otherwise delete rejected with `409`.

### 2.5 `monitoring_targets` (DB §6.5)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `tgt_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `project_id` | TEXT REFERENCES projects(id) | Nullable — a target may be ungrouped. |
| `name` | TEXT NOT NULL | User-given display name. |
| `target_kind` | TEXT NOT NULL | `website` \| `service` \| `device` \| `network` \| `domain` \| `ip`. **Devices are targets with `target_kind = 'device'`** — no separate devices table. |
| `address` | TEXT NOT NULL | URL, hostname, IP or CIDR. Validated at the API layer (SSRF rules). |
| `port` | INTEGER | Nullable. Only for `service` / `device` targets. |
| `scope_json` | TEXT | Authorized scope (Blueprint §11 `target_scopes` — no separate table): `{"allowed_hosts":[…], "allowed_cidr":[…], "max_ports":…, "max_intensity":"low"\|"normal", "scan_allowed":true\|false}`. Empty/null means "this target only, lowest intensity". Every agent job payload validated against this scope before dispatch. |
| `device_json` | TEXT | Only for `target_kind = 'device'`: `{"hostname":…, "ip":…, "mac":…, "vendor":…, "os":…, "group":…}`. Null for other kinds. MAC/vendor agent-reported or user-entered, never inferred. |
| `labels_json` | TEXT | Free-form user labels. |
| `status` | TEXT NOT NULL DEFAULT 'unknown' | `healthy` \| `warning` \| `degraded` \| `down` \| `unknown` \| `maintenance`. Updated by the incident engine; never written by the client. |
| `last_check_at` | INTEGER | Last completed check of any kind, or null if never checked. |
| `created_by_user_id` | TEXT REFERENCES users(id) | |
| `idempotency_key` | TEXT | **[P4-T01-OP-02 — flagged draft addition]** Client-supplied on create; unique per organization (API §12 names target creation as key-accepting; DB §6.5 defines no such column). See §6. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `deleted_at` | INTEGER | Soft delete. |

Indexes: `(organization_id, project_id)`; `(organization_id, status)`; `(organization_id, target_kind)`; `(organization_id, address)`; `UNIQUE(organization_id, idempotency_key)` (NULLs distinct) **[P4-T01-OP-02]**.
Retention: soft-deleted targets stop all checks immediately; their `monitoring_results` age out by the results retention policy (§5), not by cascade.

### 2.6 `monitoring_checks` (DB §6.6)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `chk_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | Denormalized for tenant-scoped scheduler queries. |
| `project_id` | TEXT REFERENCES projects(id) | Denormalized from the target. |
| `target_id` | TEXT NOT NULL REFERENCES monitoring_targets(id) | |
| `name` | TEXT NOT NULL | |
| `check_type` | TEXT NOT NULL | Enum in §3.1 — one value per tool/measurement type (43 tools mapped in DB §7.2). |
| `probe_source` | TEXT NOT NULL | `browser` \| `cloud_probe` \| `local_agent` \| `external_probe` \| `local_calculation`. Must be compatible with `check_type` (matrix §3.3). |
| `interval_seconds` | INTEGER NOT NULL DEFAULT 300 | Minimum 60, maximum 86400. 5-minute default is the quota-math baseline. |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | Disabled checks have no `monitoring_schedules` row. |
| `timeout_ms` | INTEGER NOT NULL DEFAULT 10000 | Per-attempt timeout. Maximum 30000. |
| `thresholds_json` | TEXT | `{"latency_warn_ms":150, "latency_crit_ms":300, "loss_warn_pct":5, "consecutive_failures":2, "ssl_expiry_warn_days":30, "domain_expiry_warn_days":30}`. `consecutive_failures` defaults to 2 — the incident rule. |
| `last_run_at` | INTEGER | |
| `idempotency_key` | TEXT | Client-supplied on create; unique per organization (DB §12). Null when the client did not supply one. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `deleted_at` | INTEGER | Soft delete. |

Indexes: `(organization_id, target_id)`; `(organization_id, check_type)`; `(organization_id, enabled)`; `UNIQUE(organization_id, idempotency_key)` (NULLs distinct).
Retention: soft-deleted checks keep their results until the results retention policy removes them.

### 2.7 `monitoring_results` (DB §6.7 — the truth table)

Highest-write table; the only table that holds measured values. Every row carries the full 8-field truth contract (§4) — a result without those fields cannot be inserted.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `res_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | Denormalized — history queries never join for tenancy. |
| `project_id` | TEXT REFERENCES projects(id) | Denormalized. |
| `target_id` | TEXT NOT NULL REFERENCES monitoring_targets(id) | |
| `check_id` | TEXT REFERENCES monitoring_checks(id) | Nullable — ad-hoc/one-off agent job with no check stores null. |
| `agent_id` | TEXT REFERENCES agents(id) | Nullable — null for browser/cloud/external results. |
| `job_id` | TEXT REFERENCES agent_jobs(id) | Nullable — null for cloud-probe and browser results. |
| `run_id` | TEXT | Nullable — groups sub-probe rows of one composite run (e.g. one-click Diagnostics suite: one row per sub-probe sharing a `run_id`). |
| `probe_source` | TEXT NOT NULL | `browser` \| `cloud_probe` \| `local_agent` \| `external_probe` \| `local_calculation`. |
| `execution_location` | TEXT NOT NULL | `browser` \| `cloud_probe` \| `local_agent` \| `external_probe`. Distinct from `probe_source` when a cloud worker calls an external service. |
| `method` | TEXT NOT NULL | `https` \| `http` \| `dns_over_https` \| `icmp` \| `tcp_connect` \| `tls_handshake` \| `snmp` \| `resource_timing` \| `webrtc_ice` \| `local_os_metric` \| `ct_log` \| `rdap` \| `globalping`. The method must be the method actually used — an HTTPS timing row must never carry `method = 'icmp'`. |
| `measured_at` | INTEGER NOT NULL | When measured (epoch ms). Distinct from `created_at` (when stored) — agent results arrive after execution. |
| `data_quality` | TEXT NOT NULL | `MEASURED` \| `ESTIMATED` \| `INFERRED` \| `DEMO` \| `STALE`. `DEMO` rows are never inserted by production code paths. |
| `execution_state` | TEXT NOT NULL | `SUCCESS` \| `PARTIAL` \| `FAILED` \| `TIMEOUT` \| `BLOCKED` \| `PERMISSION_REQUIRED` \| `AGENT_OFFLINE` \| `RATE_LIMITED` \| `NOT_SUPPORTED`. |
| `confidence` | TEXT NOT NULL DEFAULT 'none' | `high` \| `medium` \| `low` \| `none`. Per-check-type rule in API §6: 10+ samples with a defined method → `high`; 2–9 → `medium`; 1 sample or inferred → `low`; any failed run → `none`. |
| `error_code` | TEXT | Nullable machine code, e.g. `FETCH_TIMEOUT`, `DNS_NXDOMAIN`, `CORS_BLOCKED`, `AGENT_OFFLINE`. Null on success. |
| `error_message` | TEXT | Nullable human-readable detail. Never secrets, credentials, or full response bodies. |
| `latency_ms` | REAL | Nullable. Null when the check does not measure latency or the run failed. |
| `value_json` | TEXT NOT NULL DEFAULT '{}' | Measurement payload; shape depends on `check_type`. |
| `sample_count` | INTEGER NOT NULL DEFAULT 1 | How many samples the value aggregates. |
| `success_count` | INTEGER NOT NULL DEFAULT 1 | `success_count < sample_count` is a partial result, never silently a success. |
| `granularity` | TEXT NOT NULL DEFAULT 'raw' | `raw` \| `hourly` \| `daily`. Aggregation reuses this table (§5): rollup inserts `hourly`/`daily` rows and deletes the `raw` rows they summarize. No separate aggregate table exists. |
| `idempotency_key` | TEXT | Agent result submissions carry the job's key; duplicate submission returns the existing row instead of inserting a second one (DB §12; P4-T01 G2-05, M-02 open). |
| `created_at` | INTEGER NOT NULL | Append-only: no `updated_at`, no updates. Corrections are new rows; the old row stands. |

Indexes: `(target_id, measured_at)`; `(check_id, measured_at)`; `(organization_id, measured_at)`; `(organization_id, granularity, measured_at)`; `UNIQUE(organization_id, idempotency_key)` where not null.
Retention: §5 — raw 7 days initially (A-2 approved; P4-T08), hourly 90 days, daily 365 days. **Note:** DB §10.1/§10.2 as written say raw 14 days; the approved initial window is 7 days (P4-T08). The 14-day upgrade is separate (P4-T112: needs S-10 ≤ 1,000 B/row AND a new owner approval).

### 2.8 `monitoring_schedules` (DB §6.8)

One row per enabled check. The single global dispatcher scans this table for due rows — never one Cron trigger per target.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `sch_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `check_id` | TEXT NOT NULL UNIQUE REFERENCES monitoring_checks(id) | One schedule row per check. |
| `interval_seconds` | INTEGER NOT NULL | Mirrors the check's interval; the dispatcher reads this table, not the check, so a quota-forced interval change is a single-row update here. |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | |
| `next_run_at` | INTEGER NOT NULL | The dispatcher's scan key. |
| `last_run_at` | INTEGER | |
| `last_job_id` | TEXT REFERENCES agent_jobs(id) | Nullable; only for agent-dispatched checks. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `UNIQUE(check_id)`; `(organization_id, enabled, next_run_at)` — dispatcher query: `WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at LIMIT ?`.
Retention: rows deleted when their check is disabled or soft-deleted; no history kept here.

### 2.9 `agents` (DB §6.9)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `agt_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `name` | TEXT NOT NULL | |
| `hostname` | TEXT | Reported by the agent at enrollment. |
| `os` | TEXT NOT NULL | `windows` \| `linux` \| `macos` \| `docker`. Windows first. |
| `agent_version` | TEXT | Last reported version. |
| `status` | TEXT NOT NULL DEFAULT 'pending' | `pending` \| `active` \| `unresponsive` \| `offline` \| `revoked`. `unresponsive` derived: `active` + `last_seen_at` older than 3 heartbeat intervals (3 min at 60 s cadence); `offline` derived: `unresponsive` + `last_seen_at` older than 10 minutes. Revocation is explicit and permanent for that row. |
| `device_fingerprint_hash` | TEXT | SHA-256 of the enrollment device fingerprint. Raw fingerprint never stored. |
| `last_seen_at` | INTEGER | Last accepted heartbeat or result. |
| `last_heartbeat_at` | INTEGER | Last accepted heartbeat specifically. |
| `last_heartbeat_json` | TEXT | Last heartbeat payload. Local IP only — never a public scan result. |
| `enrolled_at` | INTEGER | |
| `enrolled_by_user_id` | TEXT REFERENCES users(id) | |
| `revoked_at`, `revoked_by_user_id` | INTEGER / TEXT | Set on revocation. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `deleted_at` | INTEGER | Soft delete (after revocation). |

Indexes: `(organization_id, status)`; `(organization_id, last_seen_at)`; `(device_fingerprint_hash)`.
Retention: revoked agents kept 90 days, then hard-deleted with their `agent_tokens` rows.

### 2.10 `agent_tokens` (DB §6.10)

No token value is ever stored — only its SHA-256 hash.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `tok_…` |
| `agent_id` | TEXT REFERENCES agents(id) | Nullable until claimed: an enrollment token is created before the agent row exists. Session tokens always carry an `agent_id`. |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `token_hash` | TEXT NOT NULL UNIQUE | SHA-256 hex of the token value. Value shown to the caller exactly once at creation, then never again. |
| `token_type` | TEXT NOT NULL | `enrollment` \| `session`. |
| `device_binding_hash` | TEXT | For session tokens: hash binding the token to the enrolled device fingerprint. |
| `expires_at` | INTEGER NOT NULL | Enrollment: creation + 24 h. Session: issue + 1 h (rolling — refreshed on heartbeat). |
| `used_at` | INTEGER | Enrollment tokens single-use: set on first successful enrollment; second use rejected and audited. |
| `revoked_at` | INTEGER | Set when the agent is revoked or the token is rotated. |
| `created_at` | INTEGER NOT NULL | Append-only in practice; no `updated_at`. |

Indexes: `UNIQUE(token_hash)`; `(agent_id, token_type)`; `(organization_id, token_type, expires_at)` (expiry sweeper).
Retention: expired/revoked/used tokens hard-deleted after 30 days.

### 2.11 `agent_jobs` (DB §6.11)

Lifecycle (Blueprint §9): `SCHEDULED → QUEUED → CLAIMED → RUNNING → SUCCESS | FAILED | TIMEOUT | RETRY`. Stored `status` values use lowercase forms.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `job_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `agent_id` | TEXT REFERENCES agents(id) | Nullable until claimed. |
| `check_id` | TEXT REFERENCES monitoring_checks(id) | Nullable — ad-hoc jobs have no check. |
| `target_id` | TEXT REFERENCES monitoring_targets(id) | Nullable for agent-maintenance jobs (none defined in Phase 3 — column exists for future use, stays null). |
| `job_type` | TEXT NOT NULL | Allowlisted only (Blueprint §10; §3.4). Any other value rejected at creation. No remote shell, no script execution. |
| `payload_json` | TEXT NOT NULL DEFAULT '{}' | Job parameters, already validated against the target's `scope_json`. Never contains credentials. |
| `status` | TEXT NOT NULL DEFAULT 'scheduled' | See lifecycle above. |
| `lease_expires_at` | INTEGER | Set on claim (claim time + 60 s). Expired-lease jobs return to `queued` by the stale-lease reaper; the holding agent may no longer submit a result. |
| `retry_count` | INTEGER NOT NULL DEFAULT 0 | Attempts so far. |
| `max_retries` | INTEGER NOT NULL DEFAULT 3 | After this many failures the job is terminal `failed` and no new attempt is created. Backoff: fixed schedule 30 s, 2 min, 5 min (Engine §5.3). **Note:** Hardening M-03 records that DB §6.11, Engine §5.1–§5.4, and API §11.3 disagree on whether RETRY is a state or a new row and whether 3 means attempts or retries — recorded, not resolved here (gates Phase 5). |
| `idempotency_key` | TEXT NOT NULL | Unique per organization. Re-submitting a job creation with the same key returns the existing job instead of creating a duplicate. |
| `result_summary_json` | TEXT | Nullable; set on completion: `{"state":"SUCCESS","latency_ms":42,"samples":4}` — summary only; the full measurement is the `monitoring_results` row linked by `job_id`. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `claimed_at`, `completed_at` | INTEGER | |

Indexes: `(organization_id, status, created_at)` (claim query); `(agent_id, status)`; `(lease_expires_at)` (stale-lease reaper); `UNIQUE(organization_id, idempotency_key)`.
Retention: completed jobs kept 30 days, then hard-deleted. Measurements survive in `monitoring_results`. **D-JOB-1 gap (recorded, not closed):** DB §6.11 has no pinning rule — an incident open longer than 30 days loses its agent-side record. Pinning is decision D-JOB-1 (P4-T86, BLOCKED — OWNER DECISION REQUIRED); see P4-T08.

### 2.12 `alerts` (DB §6.12)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `alr_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `project_id` | TEXT REFERENCES projects(id) | Denormalized. |
| `target_id` | TEXT REFERENCES monitoring_targets(id) | Nullable — agent-offline and security alerts may have no target. |
| `check_id` | TEXT REFERENCES monitoring_checks(id) | Nullable. |
| `incident_id` | TEXT REFERENCES incidents(id) | Nullable — set when attached to a confirmed incident. |
| `alert_rule_id` | TEXT REFERENCES alert_rules(id) | Nullable — system-generated alerts have no rule. |
| `alert_type` | TEXT NOT NULL | Enum §3.5 (11 types, Blueprint §14). |
| `severity` | TEXT NOT NULL | `info` \| `warning` \| `critical`. |
| `status` | TEXT NOT NULL DEFAULT 'firing' | `firing` \| `acknowledged` \| `resolved` \| `suppressed`. |
| `title` | TEXT NOT NULL | Short, e.g. "example.com is DOWN". |
| `message` | TEXT NOT NULL | Plain-language detail, EN stored; translation at display time. |
| `evidence_json` | TEXT | Measurements behind the alert (Blueprint §15 shape). An alert without evidence is not created. |
| `dedup_key` | TEXT NOT NULL | `rule_id:target_id:type` or `system:agent_id:type`. A firing alert with the same key is updated (`last_fired_at`, count) rather than duplicated. |
| `dedup_count` | INTEGER NOT NULL DEFAULT 1 | |
| `first_fired_at`, `last_fired_at` | INTEGER NOT NULL | |
| `acknowledged_at`, `acknowledged_by_user_id` | INTEGER / TEXT | |
| `resolved_at` | INTEGER | |
| `idempotency_key` | TEXT | Alert creation idempotent on `dedup_key`; the key column exists for API-level idempotency on manual alert creation. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `(organization_id, status)`; `(organization_id, alert_type)`; `UNIQUE(organization_id, dedup_key, status)` — enforced only for `status = 'firing'` via application logic (SQLite partial unique index: `WHERE status = 'firing'`); `(incident_id)`; `(target_id, created_at)`.
Retention: resolved alerts kept 180 days, then hard-deleted. Firing alerts never auto-deleted.

### 2.13 `alert_rules` (DB §6.13)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `rul_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `target_id` | TEXT REFERENCES monitoring_targets(id) | Nullable — null means the rule applies to all targets of the organization. |
| `check_id` | TEXT REFERENCES monitoring_checks(id) | Nullable — null means all checks of the matching type on the target(s). |
| `alert_type` | TEXT NOT NULL | Enum §3.5. |
| `threshold_json` | TEXT NOT NULL | e.g. `{"latency_ms":150}`, `{"loss_pct":5}`, `{"days":30}`, `{"consecutive_failures":2}`. Defaults: latency > 150 ms, loss > 5%. |
| `severity` | TEXT NOT NULL DEFAULT 'warning' | `info` \| `warning` \| `critical`. |
| `cooldown_seconds` | INTEGER NOT NULL DEFAULT 900 | Minimum time between two firings of the same rule on the same target. Prevents alert storms. |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | |
| `notify_channel_ids_json` | TEXT | JSON array of `notification_channels.id`. Empty/null means "all enabled channels of the organization". |
| `created_by_user_id` | TEXT REFERENCES users(id) | |
| `idempotency_key` | TEXT | **[P4-T01-OP-02 — flagged draft addition]** Client-supplied on create; unique per organization (API §7.10 says alert-rule creation accepts `Idempotency-Key`; DB §6.13 defines no such column). See §6. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `deleted_at` | INTEGER | Soft delete. |

Indexes: `(organization_id, enabled)`; `(organization_id, target_id)`; `(organization_id, alert_type)`; `UNIQUE(organization_id, idempotency_key)` (NULLs distinct) **[P4-T01-OP-02]**.
Retention: soft-deleted rules kept 90 days, then hard-deleted.

### 2.14 `incidents` (DB §6.14)

Created only after the configured number of consecutive failures (default 2). A single failed check never creates an incident and never sends a DOWN alert.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `inc_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `target_id` | TEXT NOT NULL REFERENCES monitoring_targets(id) | |
| `check_id` | TEXT REFERENCES monitoring_checks(id) | Nullable. |
| `title` | TEXT NOT NULL | e.g. "example.com unreachable — 2 consecutive failures". |
| `status` | TEXT NOT NULL DEFAULT 'warning' | `healthy` \| `warning` \| `degraded` \| `down` \| `recovery` \| `resolved`. Full history is `timeline_json`. |
| `severity` | TEXT NOT NULL DEFAULT 'warning' | `info` \| `warning` \| `critical`. |
| `started_at` | INTEGER NOT NULL | First failure in the sequence. |
| `last_transition_at` | INTEGER NOT NULL | Last status change. |
| `resolved_at` | INTEGER | Set when status becomes `resolved`. |
| `failure_count` | INTEGER NOT NULL DEFAULT 0 | Consecutive failures at last update. |
| `evidence_json` | TEXT | First-failure and latest-failure measurements (same evidence shape as alerts). **Must be materialised at creation** (Retention §5.4; P4-T08) — actual first-failure values, not only result IDs. |
| `timeline_json` | TEXT NOT NULL DEFAULT '[]' | Append-only array of `{"state":…, "at":…, "note":…}` transitions. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `(organization_id, status)`; `(target_id, started_at)`; `(organization_id, started_at)`.
Retention: resolved incidents kept 365 days, then hard-deleted. **Open incidents are never auto-deleted.**

### 2.15 `notification_channels` (DB §6.15)

Free-first only: in-app, browser push, Telegram bot. Email/SMS are **not** in this enum — added only when a reliable free delivery option is verified (OD-4).

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `nch_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `channel_type` | TEXT NOT NULL | `in_app` \| `browser_push` \| `telegram`. |
| `name` | TEXT NOT NULL | User-given. |
| `config_json` | TEXT NOT NULL DEFAULT '{}' | `browser_push`: `{"endpoint":…, "p256dh":…, "auth":…}`. `telegram`: `{"chat_id":…}` — the bot token is **not** stored here. `in_app`: `{}`. |
| `bot_token_ciphertext` | TEXT | Telegram only. AES-256-GCM ciphertext under a key held in a Worker environment secret (never in D1, never in the frontend). Null for other channel types. If the encryption key is unavailable, Telegram channels cannot be created — API returns `503`, never stores the token in plaintext. |
| `enabled` | INTEGER NOT NULL DEFAULT 1 | |
| `verified_at` | INTEGER | Set when a test notification succeeds. Unverified channels never receive real alerts. |
| `created_by_user_id` | TEXT REFERENCES users(id) | |
| `created_at`, `updated_at` | INTEGER NOT NULL | |

Indexes: `(organization_id, channel_type)`; `(organization_id, enabled)`.
Retention: deleted channels hard-deleted immediately (they hold credentials); an `audit_logs` row records the deletion.

### 2.16 `audit_logs` (DB §6.16)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `aud_…` |
| `organization_id` | TEXT REFERENCES organizations(id) | Nullable — global events (login, registration) have no organization. |
| `user_id` | TEXT REFERENCES users(id) | Nullable — agent/system events have no user. |
| `agent_id` | TEXT REFERENCES agents(id) | Nullable — user events have no agent. |
| `actor_type` | TEXT NOT NULL | `user` \| `agent` \| `system`. |
| `action` | TEXT NOT NULL | Dotted action, e.g. `auth.login`, `target.create`, `agent.enroll`, `scan.authorized`, `quota.throttled`. Full list in API §13. |
| `resource_type` | TEXT | e.g. `target`, `check`, `agent`, `organization`. Nullable for auth events. |
| `resource_id` | TEXT | The affected row's id. Nullable. |
| `details_json` | TEXT NOT NULL DEFAULT '{}' | Structured detail. Never passwords, tokens, or full credentials. |
| `ip_address` | TEXT | Caller IP as seen by the Worker. Retained 90 days, then set to null by a sweeper (privacy). |
| `created_at` | INTEGER NOT NULL | Append-only: no `updated_at`, no updates, no deletes except the retention sweeper. |

Indexes: `(organization_id, created_at)`; `(user_id, created_at)`; `(agent_id, created_at)`; `(action, created_at)`.
Retention: **UNAPPROVED — OD-29 reopened (P4-T134).** Phase 3 text on record (365 days; `ip_address` nulled at 90 days) is recorded, not adopted. See P4-T12. Audit rows are never editable through the API.

### 2.17 `usage_metrics` (DB §6.17 — the quota manager's ledger)

One row per organization × metric × period × granularity.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `use_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `metric_name` | TEXT NOT NULL | `checks_run` \| `rows_written` \| `api_requests` \| `globalping_tests` \| `workers_ai_neurons` \| `agent_heartbeats` \| `quota_snapshot`. `quota_snapshot` rows hold the computed daily position against the free-tier limits. |
| `period_start`, `period_end` | INTEGER NOT NULL | Period boundaries, epoch ms. Daily rows: UTC day. Hourly rows: UTC hour. |
| `granularity` | TEXT NOT NULL | `hourly` \| `daily`. |
| `value` | INTEGER NOT NULL DEFAULT 0 | Counted value for the period. Counters incremented by the Worker that performed the work (single-row upsert per period). |
| `details_json` | TEXT | For `quota_snapshot`: `{"limit":100000,"used":42310,"unit":"rows_written/day","throttled":false}`. For others, breakdowns (e.g. per `check_type`). |
| `created_at` | INTEGER NOT NULL | Append-only in practice; counters updated in place within the open period (the one deliberate exception to append-only — a counter row is a ledger balance, not an event). |

Indexes: `UNIQUE(organization_id, metric_name, period_start, granularity)`; `(organization_id, metric_name, period_start)`.
Retention: hourly 30 days, daily 400 days. Global platform totals computed by summing organizations (no separate global table).
**Quota snapshot rule:** one `quota_snapshot` row per organization per day, written by the quota manager once per hour, recording the day's consumption against the Blueprint §8 limits. When a snapshot shows usage ≥ 80% of any limit, the organization is throttled; at 100%, non-critical work pauses and resumes on reset. No paid usage is ever created.

### 2.18 `user_preferences` (DB §6.18)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `prf_…` |
| `user_id` | TEXT NOT NULL REFERENCES users(id) | |
| `organization_id` | TEXT REFERENCES organizations(id) | Nullable — null means the preference is global to the user (theme, language); set means it applies only inside that organization (dashboard layout, ISP plan). |
| `pref_key` | TEXT NOT NULL | `theme` (`light`\|`dark`\|`system`) \| `language` (`en`\|`bn`) \| `dashboard_layout` \| `isp_plan_mbps` \| `notification_mute_until` \| `default_project_id` \| `speed_test_size` \| `data_retention_days`. New keys are added by appending to this list in both documents — never by inventing a column. |
| `pref_value_json` | TEXT NOT NULL | The value, JSON-encoded. |
| `updated_at` | INTEGER NOT NULL | No `created_at`; the row is upserted. |

Indexes: `UNIQUE(user_id, organization_id, pref_key)`; `(user_id)`.
Retention: deleted with the user. Preferences never shared across users, never readable by another organization.

---

## 3. Enums

### 3.1 `check_type` (DB §7.1)

`https_rtt` · `http_status` · `http_check` · `dns_lookup` · `dns_propagation` · `reverse_dns` · `tcp_connect` · `icmp_ping` · `traceroute` · `mtu_discovery` · `tls_check` · `speed_download` · `speed_upload` · `bufferbloat` · `jitter_loss` · `connection_stability` · `ssl_tls` · `ssl_expiry` · `domain_expiry` · `http_headers` · `redirect_chain` · `security_headers` · `subdomain_ct` · `ip_reputation` · `webrtc_leak` · `ipv6_check` · `dns_leak_probe` · `port_scan` · `lan_discovery` · `snmp_poll` · `interface_metrics` · `device_metrics` · `pcap_capture` · `wifi_survey` · `global_ping` · `global_http` · `global_dns` · `global_traceroute` · `multi_location` · `service_status` · `diagnostics_suite`

### 3.2 Other enums (DB §7.6)

- `memberships.role`: `owner` | `admin` | `member`.
- `monitoring_targets.target_kind`: `website` | `service` | `device` | `network` | `domain` | `ip`.
- `monitoring_targets.status`: `healthy` | `warning` | `degraded` | `down` | `unknown` | `maintenance`.
- `monitoring_results.data_quality`: `MEASURED` | `ESTIMATED` | `INFERRED` | `DEMO` | `STALE`.
- `monitoring_results.execution_state`: `SUCCESS` | `PARTIAL` | `FAILED` | `TIMEOUT` | `BLOCKED` | `PERMISSION_REQUIRED` | `AGENT_OFFLINE` | `RATE_LIMITED` | `NOT_SUPPORTED`.
- `monitoring_results.confidence`: `high` | `medium` | `low` | `none`.
- `monitoring_results.method`: `https` | `http` | `dns_over_https` | `icmp` | `tcp_connect` | `tls_handshake` | `snmp` | `resource_timing` | `webrtc_ice` | `local_os_metric` | `ct_log` | `rdap` | `globalping`.
- `monitoring_results.probe_source` / `execution_location`: `browser` | `cloud_probe` | `local_agent` | `external_probe` | `local_calculation`.
- `agent_jobs.status`: `scheduled` | `queued` | `claimed` | `running` | `success` | `failed` | `timeout` | `retry`.
- `agents.status`: `pending` | `active` | `offline` | `revoked`. (DB §7.6 lists three; `unresponsive` is the derived fourth state per §6.9.)
- `agents.os`: `windows` | `linux` | `macos` | `docker`.
- `incidents.status`: `healthy` | `warning` | `degraded` | `down` | `recovery` | `resolved`.
- `alerts.status`: `firing` | `acknowledged` | `resolved` | `suppressed`.
- `alerts.severity` / `alert_rules.severity` / `incidents.severity`: `info` | `warning` | `critical`.
- `notification_channels.channel_type`: `in_app` | `browser_push` | `telegram`.
- `usage_metrics.metric_name`: `checks_run` | `rows_written` | `api_requests` | `globalping_tests` | `workers_ai_neurons` | `agent_heartbeats` | `quota_snapshot`.
- `users.status`: `active` | `suspended`.
- `organizations.plan`: `free` (only value).

### 3.3 `check_type` → allowed `probe_source` (DB §7.3 — compatibility matrix)

| `check_type` | Allowed `probe_source` |
|---|---|
| `https_rtt`, `http_status`, `http_headers`, `security_headers`, `ssl_tls`, `ssl_expiry`, `domain_expiry`, `connection_stability`, `ipv6_check` | `browser`, `cloud_probe` |
| `dns_lookup`, `dns_propagation`, `reverse_dns`, `ip_reputation` | `cloud_probe`, `external_probe` |
| `speed_download`, `speed_upload`, `bufferbloat`, `jitter_loss` | `browser`, `cloud_probe` |
| `redirect_chain` | `cloud_probe` only |
| `subdomain_ct` | `external_probe` |
| `global_ping`, `global_http`, `global_dns`, `global_traceroute`, `multi_location`, `service_status` | `external_probe` |
| `icmp_ping`, `tcp_connect`, `http_check`, `dns_lookup`, `dns_leak_probe`, `tls_check`, `traceroute`, `port_scan`, `lan_discovery`, `snmp_poll`, `interface_metrics`, `device_metrics`, `wifi_survey`, `mtu_discovery`, `pcap_capture` | `local_agent` only |
| `diagnostics_suite` | `browser` (composite of browser sub-probes; agent sub-probes attach as separate agent jobs under the same `run_id`) |
| `webrtc_leak` | `browser` only, on-demand only |

A check whose `probe_source` is not in this matrix is rejected at creation with `422 VALIDATION_ERROR`. A `check_type` may appear in more than one row; its allowed sources are the union of those rows. This matrix is the database-level expression of the honesty rules: ICMP, traceroute, SNMP and PCAP can only ever be agent rows.

### 3.4 `agent_jobs.job_type` allowlist (DB §7.4 — fixed, no other values)

`icmp_ping` · `tcp_connect` · `http_check` · `dns_lookup` · `dns_leak_probe` · `tls_check` · `traceroute` · `port_scan` · `lan_discovery` · `snmp_poll` · `interface_metrics` · `device_metrics` · `wifi_survey` · `mtu_discovery` · `pcap_capture`

Deliberately no `run_command`, `run_script` or `shell` job type. The agent rejects any job whose type is not in this list, even if the server somehow created it.

### 3.5 `alert_type` enum (DB §7.5 — 11 types, exact)

`target_down` · `device_offline` · `high_latency` · `packet_loss` · `high_jitter` · `ssl_expiry` · `domain_expiry` · `dns_failure` · `service_degradation` · `agent_offline` · `security_finding`

Note: `packet_loss` alerts fire only from ICMP agent measurements (`method = 'icmp'`). An HTTPS probe-failure ratio never fires a `packet_loss` alert; it fires `service_degradation` (Phase 2.1 verdict O1/O7). See P4-T11.

---

## 4. The truth contract (DB §8 — stored on every measurement)

Every `monitoring_results` row carries these 8 fields (see P4-T11 for the full spec):

| # | Field | Column(s) | Rule |
|---|---|---|---|
| 1 | Source | `probe_source` | Where the measurement came from. |
| 2 | Execution location | `execution_location` | Where it actually executed. |
| 3 | Method | `method` | The method actually used. Never `icmp` for an HTTPS timing. |
| 4 | Timestamp | `measured_at` | When measured (not when stored). |
| 5 | Data quality | `data_quality` | `MEASURED` / `ESTIMATED` / `INFERRED` / `DEMO` / `STALE`. |
| 6 | Execution state | `execution_state` | `SUCCESS` / `PARTIAL` / `FAILED` / … (§3.2). |
| 7 | Confidence | `confidence` | `high` / `medium` / `low` / `none`, per-check-type rule in API §6. |
| 8 | Error info | `error_code` + `error_message` | Null on success. Never contains secrets. |

Rows that fail validation of any of these fields are rejected at insert. There is no code path that inserts a measurement without them.

---

## 5. Retention summary (design reference — owned by P4-T08)

| Data | Retention | Mechanism |
|---|---|---|
| `monitoring_results` raw | **7 days initially** (A-2 approved; P4-T08) | Rollup job, then delete |
| `monitoring_results` hourly | 90 days | Rollup job, then delete |
| `monitoring_results` daily | 365 days | Delete after 365 days |
| `agent_jobs` completed | 30 days | Hard delete (measurements survive in `monitoring_results`) — D-JOB-1 pinning gap recorded (§2.11) |
| `agent_tokens` expired/revoked/used | 30 days | Hard delete |
| `alerts` resolved | 180 days | Hard delete |
| `incidents` resolved | 365 days | Hard delete (feeds SLA reports) |
| `alert_rules` soft-deleted | 90 days | Hard delete |
| `agents` revoked | 90 days | Hard delete with tokens |
| `memberships` revoked | 90 days | Hard delete |
| `audit_logs` | UNAPPROVED — OD-29 reopened (P4-T134); Phase 3 text 365 days recorded, not adopted | — |
| `usage_metrics` hourly | 30 days | Hard delete |
| `usage_metrics` daily | 400 days | Hard delete |
| `organizations` soft-deleted | 90 days | Full tenant purge, except `audit_logs` (own retention) |
| `users` deletion requested | 30-day grace, then anonymize | §2.1 |

Aggregation (DB §10.2): the rollup job reads `raw` rows older than the raw cutoff, groups by (`target_id`, `check_id`, `granularity=hourly`, hour bucket), inserts one `hourly` row per group with `value_json` holding `{min, median, p95, max, mean, samples, success, uptime_pct}` and `sample_count` = number of raw rows summarized, then deletes the summarized raw rows. Daily rollup does the same from `hourly` rows older than 90 days. Aggregation is **lossy by design and disclosed**: hourly rows keep distribution statistics, not individual samples; the UI labels aggregated history as such and never presents an hourly median as a single measured sample.

---

## 6. Tenant isolation (DB §4 — non-negotiable)

1. Every tenant-owned table carries `organization_id`. The tables without it are `users` (global identity) and `user_preferences` (keyed by `user_id`, optionally scoped to an organization).
2. Every query is scoped by `organization_id` by construction. The API layer resolves the caller's membership first, then adds `WHERE organization_id = ?` to every read and write. No API path reads a tenant row without an organization scope. A request naming an `organization_id` the caller is not a member of returns `404 NOT_FOUND` (not `403`).
3. Cross-organization joins are forbidden. `monitoring_results` denormalizes `organization_id` and `project_id` so history queries never join back through `monitoring_checks` → `monitoring_targets` for tenancy.
4. Cascades are soft, not destructive. Deleting an organization, target, check or agent sets `deleted_at` (where the table has one) and stops new work; historical rows (`monitoring_results`, `alerts`, `incidents`, `audit_logs`, `usage_metrics`) are never cascade-deleted. They age out by retention (§5) instead.
5. Agents are tenant-bound. An agent belongs to exactly one organization; its session token can only claim jobs and submit results for that organization.
6. Quick Tools (no account) write nothing. Unauthenticated quick-run results are returned to the caller and never inserted into any table.

---

## 7. Migration plan (DESIGNED — not executed)

### 7.1 Migration files (planned names and contents)

| File | Contents |
|---|---|
| `0001_init.sql` | Tables 1–18 (§2) with all columns, `UNIQUE` constraints, and indexes listed in §2, in dependency order: `users`, `organizations`, `memberships`, `projects`, `monitoring_targets`, `monitoring_checks`, `monitoring_schedules`, `agents`, `agent_tokens`, `agent_jobs`, `monitoring_results`, `alerts`, `alert_rules`, `incidents`, `notification_channels`, `audit_logs`, `usage_metrics`, `user_preferences`. Foreign keys declared as plain `REFERENCES` — **zero `ON DELETE` clauses**. |
| `0002_idempotency_columns.sql` | **[P4-T01-OP-02]** Add `idempotency_key` to `monitoring_targets` and `alert_rules` with `UNIQUE(organization_id, idempotency_key)` indexes, plus original-payload storage for idempotency comparison (P4-T01 OP-03 — location to be fixed in this migration's final text; no new table). Filed as a separate migration so that if OP-02/OP-03 are answered differently, `0001` is unaffected. |

No migration file is created, applied, or executed by this draft. The files above are planned names and contents only.

### 7.2 Migration strategy (DB §15.1, designed)

- **Versioned migrations, one per change.** Files named `0001_init.sql`, `0002_….sql`, applied in order with `wrangler d1 migrations apply`. Each migration is a single transaction where D1 permits it; multi-statement migrations are split so a failure leaves the database at the previous version.
- **Additive first (expand/contract).** New columns are added nullable or with a default; code is deployed to tolerate both shapes; only then is the old shape removed in a later migration. Columns are never renamed in place — a rename is an add + backfill + drop across two releases.
- **Indexes with the table.** Every index listed in §2 ships in the same migration as its table. An index added later is its own migration with a measured apply time.
- **Seed data:** no demo/sample rows are ever seeded into production tables. The only seed is the `admin` bootstrap for the owner's first organization, created through the normal API, not by SQL.
- **Pre-migration backup:** `wrangler d1 export` (or the D1 HTTP export) is run and stored before every migration. The export file name and checksum are recorded in the deployment log.
- **Migration log:** every applied migration is recorded with its version, checksum, applier and timestamp. A migration whose checksum differs from the recorded one is never re-applied.

### 7.3 Rollback strategy (DB §15.2, designed)

- **D1 has no transactional DDL rollback and no point-in-time restore on the free tier** (verify at implementation). Rollback therefore means a **forward fix**, not a rewind:
  1. **Additive mistake** (wrong column/index added): a compensating migration drops it. Data written to it is lost — acceptable only if the column held derived data; if it held user data, the migration is not rolled back, it is fixed forward.
  2. **Destructive mistake** (column dropped, data lost): restore from the pre-migration export into a *new* database, verify, then switch the Worker binding. The damaged database is kept, not overwritten, until the restore is verified.
  3. **Bad data, good schema:** a data-fix migration (UPDATE with a WHERE clause and a row-count check) — never a manual edit.
- **Rollback is rehearsed, not assumed.** Before the first production migration, the restore-from-export path is tested on a disposable database and timed. If a restore cannot be completed inside the maintenance window, the migration does not ship.
- **No migration runs during a quota-critical window.** Migrations that rewrite large tables (backfills over `monitoring_results`) run in batches with sleeps, inside the write budget, or not at all.

### 7.4 What blocks execution

| Blocker | ID | Status |
|---|---|---|
| FK deletion matrix (which `ON DELETE` action, if any, per FK) | G-3 / FK-01..FK-49 + F-4 | NOT COMPLETE — unapproved |
| Purge procedure confirmation | D-PURGE-1 (P4-T85) | BLOCKED — OWNER DECISION REQUIRED |
| Job pinning for open incidents | D-JOB-1 (P4-T86) | BLOCKED — OWNER DECISION REQUIRED |
| Org/rule deletion semantics | D-ORG-1 (P4-T82), D-RULE-1 (P4-T84) | BLOCKED — OWNER DECISION REQUIRED |

Until the matrix is approved, `0001_init.sql` must not be executed in any form — the plain-`REFERENCES` draft is the only permitted state.

---

## 8. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| OP-02 (P4-T01) | `idempotency_key` column missing on `monitoring_targets` and `alert_rules` in DB §6; carried here as flagged draft additions (§2.5, §2.13) | None — design clarification; no 19th table | OPEN |
| OP-03 (P4-T01) | Storage location for the original request payload (idempotency same/different comparison) unnamed; planned as part of `0002` (§7.1) | None — design clarification; no new table without owner approval | OPEN |
| M-03 | RETRY state-vs-new-row contradiction (DB §6.11 vs Engine §5.1–§5.4 vs API §11.3) and the 3-attempts-vs-3-retries count | Hardening M-03; gates Phase 5 | OPEN — recorded, not resolved |
| D-JOB-1 | No pinning rule for `agent_jobs` backing open incidents (§2.11) | D-JOB-1 (P4-T86) | BLOCKED — OWNER DECISION REQUIRED |
| OD-29 | No audit-log retention figure approved (§2.16) | OD-29 (P4-T134, DEFERRED) | OPEN — no figure adopted |
| G-3 | Zero `ON DELETE` clauses by design (§0, §7.4) until the FK matrix is approved | FK-01..FK-49 + F-4 | NOT COMPLETE |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §1 table inventory (18 tables) | DB §3 | P4-T13 data tests (PLANNED, NOT RUN) |
| §2.1–§2.18 table definitions | DB §6.1–§6.18 | P4-T13 data tests (migration up/down, constraints, idempotency) — PLANNED, NOT RUN |
| §2.7 truth-table columns | DB §6.7, §8; API §6 | T-TH-01–T-TH-06 (PLANNED, NOT RUN) |
| §2.5/§2.13 `[P4-T01-OP-02]` columns | API §12; P4-T01 OP-02 | T-G2-01, T-G2-02 (PLANNED, NOT RUN) |
| §3 enums and compatibility matrix | DB §7.1–§7.6 | P4-T13 data tests (PLANNED, NOT RUN) |
| §5 retention summary | DB §10.1–§10.2; P4-T08 (7-day raw) | T-PG-01–T-PG-05 (Phase 7, PLANNED, NOT RUN) |
| §6 tenant isolation | DB §4 | T-ISO-01–T-ISO-04 (PLANNED, NOT RUN) |
| §7 migration + rollback design | DB §15.1–§15.2 | P4-T13 data tests (migration up/down) — PLANNED, NOT RUN; no migration exists to test |
| Zero `ON DELETE` | Register (G-3 NOT complete); DB §5 (FKs declared, no action chosen) | — (verified by grep on this draft: 0) |

**Test status:** all tests PLANNED, NOT RUN. No migration exists to test. 0 PASS claims.

---

## Sources read (29 Nov 2026)

- Phase 3 Database Design §2–§17 (tables, conventions, enums, truth contract, secrets, retention, quota arithmetic, idempotency, open decisions, entity map, migration/rollback, ERD).
- Phase 3 API Specification §6 (truth contract), §12 (idempotency), §13 (audit).
- Phase 4 Execution Register P4-T05, P4-T85, P4-T86; Phase 4 Test and Acceptance Plan (P4-T13 data tests, T-PG, T-ISO, T-TH).
- P4-T01 (this wave) OP-02/OP-03.
