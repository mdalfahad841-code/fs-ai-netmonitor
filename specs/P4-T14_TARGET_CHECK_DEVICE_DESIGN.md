# P4-T14 — Target / Check / Device Management Design (CRUD + Validation)

**Task:** P4-T14 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — design/specification only. No code, no migration, no production change, no deploy, no scheduled/cloud monitoring.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E; owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** Roadmap §5.1 deliverable 4.5.

## 0. Status and hard boundaries

- This is a **design document only**. It creates no table, runs no migration, builds no endpoint, starts no scheduler, and executes no probe.
- A Phase 4 **"check" is a configuration, not a running job.** Check rows are created, validated, listed, edited and soft-deleted here; the scheduler that would execute them is Phase 5 work (P4-T124, BLOCKED for build) and no Cloud Probe execution path is built in Phase 4 (P4-T19/P4-T115).
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
- **All tests in this document are PLANNED, NOT RUN.** No PASS is claimed.

## 1. Design summary

Three resource families, all tenant-scoped under `GET/POST /api/v1/organizations/{orgId}/…`:

| Resource | Table | API group | Identity |
|---|---|---|---|
| Target | `monitoring_targets` | API §7.5 | `tgt_…` |
| Device | `monitoring_targets` with `target_kind = 'device'` (filtered view — **no separate devices table**) | API §7.6 | `tgt_…` (same row) |
| Check | `monitoring_checks` (+ one `monitoring_schedules` row per enabled check) | API §7.7 | `chk_…` |

Every read and write is scoped by `organization_id` taken from the path and validated against the caller's membership (DB §4; API §5). There is no unscoped read path. A caller who is not a member of the organization receives `404 NOT_FOUND`, never `403` with an existence signal.

## 2. Targets — CRUD + validation

### 2.1 Fields (DB §6.5)

`id` (`tgt_…`), `organization_id` (NOT NULL), `project_id` (nullable — ungrouped target), `name` (NOT NULL), `target_kind` (`website` | `service` | `device` | `network` | `domain` | `ip`), `address` (NOT NULL — URL, hostname, IP or CIDR per kind), `port` (nullable; `service`/`device` only), `scope_json`, `device_json` (device kind only), `labels_json`, `status` (server-written roll-up, never client-written), `last_check_at`, `created_by_user_id`, `created_at`, `updated_at`, `deleted_at` (soft delete).

### 2.2 Create — `POST /api/v1/organizations/{orgId}/targets` (admin+)

Request: `{ "name", "target_kind", "address", "port?", "project_id?", "scope_json?", "device_json?", "labels_json?" }`.
Validation, in order:

1. **Membership + role** — caller is a member; role admin+ (per API §4; see §6 open point on the A-25 owner/member-only role model). Non-member → `404`; member without admin rights → `403 FORBIDDEN`.
2. **`target_kind` allowlist** — value outside the six kinds → `422 VALIDATION_ERROR`.
3. **Address validation (SSRF rules, API §10)** — `localhost` / `127.0.0.0/8`; private IPv4 (`10/8`, `172.16/12`, `192.168/16`); link-local (`169.254/16`, `fe80::/10`); IPv6 loopback (`::1`) and ULA (`fc00::/7`); cloud-metadata addresses (`169.254.169.254` and equivalents) are **rejected for cloud probes** with `422` (`SSRF_BLOCKED`). DNS resolution is validated: a hostname resolving to any blocked address is rejected outright (mixed public + private = rejected, not "one public address is enough"). Encoded/obfuscated IP forms (decimal, octal, hex, `0x…`, trailing dot, Unicode) must be normalized before the check; any form that cannot be normalized unambiguously is rejected. Non-HTTP(S) schemes are rejected before any DNS or fetch. Private addresses are reachable **only** via a Local Agent inside an authorized scope (Security §4.3 C-PRIV-3) — never via the Cloud Probe.
4. **Safe ports** — cloud TCP checks, if S-1 ever verifies raw TCP from Workers, are limited to 80, 443, 53, 110, 143, 993, 995, 8080, 8443. Port 25 (platform-prohibited), 22, 3306, 5432 are removed (P4-T21). Ports 465/587 stay disabled pending a test plan + separate owner approval (P4-T90, BLOCKED). Until S-1 passes, TCP checks are agent-only.
5. **Scope requirement** — `scope_json` is **required** for `port_scan` / `lan_discovery` targets. `scope_json` shape: `{"allowed_hosts":[…], "allowed_cidr":[…], "max_ports":…, "max_intensity":"low"|"normal", "scan_allowed":true|false}`. Empty/null means "this target only, lowest intensity".
6. **Target cap** — org target cap reached (10, API §7.5) → `409 CONFLICT`.
7. **Idempotency** — `Idempotency-Key` accepted (API §12): same key + same payload → `200` + `Idempotency-Replayed: true` with the original row; same key + different payload → `409`, no second row.

Success: `201` with the target, `status: "unknown"`. Audit: `target.create`.

### 2.3 Read / list

- `GET …/targets` (any member) with filters `?target_kind=`, `?status=`, `?project_id=`; cursor pagination.
- `GET …/targets/{targetId}` (any member) returns the target with its latest result summary (`last_result` truth contract, or `null`). Unknown ID or cross-tenant ID → `404` (indistinguishable from "does not exist").

### 2.4 Update — `PATCH …/targets/{targetId}` (admin+)

Editable: `name`, `project_id`, `address`, `scope_json`, `labels_json`, `port`. **Address changes re-run the full SSRF validation of §2.2.** Scope changes are audited separately as `target.scope_change` (in addition to `target.update`). A scope change requires a new explicit authorization confirmation (Security §5.2 step 3 / §5.3) — an agent or user never widens its own scope.

### 2.5 Delete — `DELETE …/targets/{targetId}` (admin+)

Soft delete (`deleted_at` set). Stops its checks: the target's `monitoring_checks` rows are disabled and their `monitoring_schedules` rows deleted. Results are retained under the results retention policy, not cascade-deleted (DB §4 rule 4). Audit: `target.delete`.

**FK note (no rule written here):** the ON DELETE action for `monitoring_targets.id` references is governed by the FK deletion matrix, which does not exist (G-3 NOT complete; P4-T32..P4-T86 BLOCKED). This design declares **no** ON DELETE action. Zero `ON DELETE` clauses exist in the 18-table schema today; the default remains NO ACTION / RESTRICT-equivalent.

### 2.6 On-demand probe — `POST …/targets/{targetId}/probe` (any member)

One-shot probe of a target (cloud probe or browser-safe type). Returns one truth-contract result and **stores it** as a `monitoring_results` row (counts toward the write quota). `check_type` must be a cloud/browser type from the compatibility matrix (DB §7.3); agent types return `422` with guidance to use an agent job. A failed probe still returns `200` with `execution_state: "FAILED"` — the HTTP status describes the API call, the truth contract describes the measurement. Rate class `probe`; `429` on probe rate limit; `503` when quota is paused. Audit: `target.probe`.

## 3. Devices — filtered view, not a second resource

Devices are `monitoring_targets` rows with `target_kind = 'device'`. The `/devices` endpoints (API §7.6) read and write **no other table**.

- `GET …/devices` — list devices; filters `?status=`, `?group=`. Response exposes the `device` object from `device_json`: `{ "hostname", "ip", "mac", "vendor", "os", "group" }`. MAC/vendor are agent-reported or user-entered, **never inferred**.
- `GET …/devices/{deviceId}` — one device with latest metrics summary (`last_metrics`, or `null`).
- `PATCH …/devices/{deviceId}` (admin+) — rename, regroup, relabel (`name?`, `device_json?`, `labels_json?`). Audit: `device.update`.
- `POST …/devices/{deviceId}/refresh` (admin+) — asks an agent to re-measure now: creates an `agent_jobs` row of type `device_metrics`, returns `202` with the job. The result arrives via the agent, not in this response. `409` if no active agent in the organization (`AGENT_OFFLINE`); `422` if scope forbids it. Audit: `device.refresh`. (Agent build/enrollment/jobs are Phase 5 — P4-T125 — so this endpoint's execution half is not built in Phase 4; the design only is recorded here.)
- `GET …/devices/{deviceId}/metrics` (any member) — metric history from `monitoring_results` (`check_type` in `device_metrics`, `snmp_poll`, `interface_metrics`); `?from=&to=&granularity=raw|hourly|daily`.

## 4. Checks — configuration (not a running job)

### 4.1 Fields (DB §6.6)

`id` (`chk_…`), `organization_id` (denormalized), `project_id` (denormalized from the target), `target_id` (NOT NULL), `name`, `check_type` (enum, DB §7.1 — one value per tool/measurement type), `probe_source` (`browser` | `cloud_probe` | `local_agent` | `external_probe` | `local_calculation`), `interval_seconds` (default 300; **60–86400**), `enabled` (default 1), `timeout_ms` (default 10000; max 30000), `thresholds_json`, `last_run_at`, `idempotency_key`, `created_at`, `updated_at`, `deleted_at` (soft delete).

Default thresholds (DB §6.6): `{"latency_warn_ms":150, "latency_crit_ms":300, "loss_warn_pct":5, "consecutive_failures":2, "ssl_expiry_warn_days":30, "domain_expiry_warn_days":30}`. `consecutive_failures` defaults to 2 — **a single failure never opens an incident** (API §7.9).

### 4.2 Create — `POST …/checks` (admin+)

Request: `{ "target_id", "name", "check_type", "probe_source", "interval_seconds?", "timeout_ms?", "thresholds_json?" }`.
Validation:

1. Membership + admin+ role; target must exist in the same organization (cross-tenant target → `404`).
2. `check_type` / `probe_source` must match the compatibility matrix (DB §7.3) → else `422`.
3. `interval_seconds` outside 60–86400 → `422`. Shorter intervals are allowed only while the organization's quota headroom permits; the quota manager can force-lengthen an interval (P4-T07 design).
4. Checks-per-target cap (5) → `409`.
5. Idempotency per API §12 (same key + same payload → `200` replay; different payload → `409`).

Success: `201` with the check **plus a `monitoring_schedules` row created** for the enabled check (one schedule row per check; `next_run_at` is the dispatcher's scan key). Audit: `check.create`.

### 4.3 Read / list / update / delete

- `GET …/checks` — filters `?target_id=`, `?check_type=`, `?enabled=`.
- `GET …/checks/{checkId}` — check with its schedule (`next_run_at`, `enabled`).
- `PATCH …/checks/{checkId}` (admin+) — `name?`, `interval_seconds?`, `timeout_ms?`, `thresholds_json?`, `enabled?`. Disabling deletes the schedule row; re-enabling recreates it. Audit: `check.update`.
- `DELETE …/checks/{checkId}` (admin+) — soft delete; stops its schedule; **results are retained**. Audit: `check.delete`.

### 4.4 Run once — `POST …/checks/{checkId}/run` (any member)

Cloud/browser checks execute synchronously (≤ 10 s) and return the result (`200`, truth contract). Agent checks create an `agent_jobs` row and return `202` with the job (agent execution is Phase 5). `409` if no active agent; `429` run rate limit; `503` quota paused. Audit: `check.run`.

## 5. Ownership / authorization-confirmation model

- **Ownership verification is explicit confirmation + audit, not cryptographic proof.** (Register P4-T14; Security §5.4 item 5; §10.3 OD-3 residual.) No DNS-TXT or other cryptographic ownership proof is specified in this phase. The limitation is stated honestly here, not hidden.
- **Scope-confirmation flow (Security §5.2) — every scan goes through it:** (1) user defines the scope explicitly (single host/IP, bounded range, or named device set — never inferred from a previous scan, a discovered neighbour, or a default); (2) the system validates the scope (§4.1–§4.4 for cloud, §5.3 for agent); (3) **explicit authorization confirmation** in a dedicated step (not a pre-ticked box, not a toast) naming the scope, the tool, and the intensity — the confirmation **gates execution**; a consent control that does not gate execution is a defect, not a feature (Phase 2 P8/P9 lesson); (4) safe default intensity (least intrusive; higher intensity is an explicit, recorded user choice); (5) concurrent limits + visible Stop control (cancelled job → partial results labelled PARTIAL); (6) audit record (scope, who, when, intensity, start/stop, result — `scan.authorized` / `scan.rejected`); (7) result labelling with the full truth tuple + the scope scanned.
- **Refusal list (Security §5.4, normative):** no unrestricted public port scanner; no internet-wide scanning; no public unrestricted proxy / arbitrary-URL fetch; no scanning without authorization; no scan of a target the user does not own or is not authorized to test; no malware verdict without a trustworthy source (tool 37 stays DISABLED); no complete-subdomain-enumeration claim; no auto-fix from the web; no PCAP upload by default; no silent third-party disclosure.
- **Agent scope (Security §5.3):** an agent's authorized scope is defined per agent/organization by the user, stored server-side, and re-validated on-device. A job outside scope is refused with `PERMISSION REQUIRED` even if the job type is allowlisted. SNMP credentials are scoped to their devices.
- **Quick Tools (no account):** public, rate-limited, non-persistent tools only; no persistent monitoring, no schedule, no agent enrolment, no LAN/private-IP target, no port scan, no discovery scan, no PCAP (Security §5.1).

## 6. FK-34 / FK-40 scope risk — recorded wherever alert-rule work is touched

This design touches alert-rule scope indirectly: checks are the parents of `alert_rules.check_id`, and targets are the parents of `alert_rules.target_id`. The following is recorded, not resolved:

- **Bare SET NULL would widen alert-rule scope:** DB §6.13 — null `target_id` means the rule "applies to all targets of the organization"; null `check_id` means the rule "applies to all checks of the matching type on the target(s)". A bare `ON DELETE SET NULL` on either column would silently widen a rule the user configured narrowly, firing alerts and notifications the user never configured.
- **No rule in this design assumes SET NULL.** Safe options on record (P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1): (a) RESTRICT [recommended] vs (b) SET NULL + auto-disable the rule (with audit row and re-enable path) vs (c) CASCADE. Bare SET NULL must not be adopted. FK-34 (`alert_rules.target_id`) and FK-40 (`alert_rules.check_id`) are BLOCKED owner decisions (P4-T66/P4-T67); until answered, the default is NO ACTION / RESTRICT-equivalent and no migration may declare any action.

## 7. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. Design work consumes 0 Neurons (no model call). Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** Every CRUD write in this design is a D1 row write counted against the 100,000/day account-wide budget by the quota manager (P4-T07); the per-org caps in §2.2/§4.2 (10 targets/org, 5 checks/target) are the design's contribution to staying inside it. No paid overage ever (pause-not-pay).

## 8. Test requirements — PLANNED, NOT RUN

CRUD + validation tests are specified in the Phase 4 test plan (part of the 50 planned tests, P4-T13); none has run and none is claimed PASS:

- Target create validation: valid create; each SSRF blocklist case (T-HD-02 family, Security §9.1 T-SSRF-01–T-SSRF-20); encoded-IP forms; cap `409`; idempotency replay `200` vs conflicting `409`.
- Scope confirmation gating: scan without §5.2 confirmation does not run (Security §9.2 T-PRIV-04/T-PRIV-05/T-PRIV-06 — Phase 2 P8/P9/`subAuth` regressions).
- Check create validation: incompatible type/source `422`; interval out of range `422`; checks-per-target cap `409`; disable deletes schedule row, re-enable recreates it.
- Tenant isolation: T-ISO-01–T-ISO-04 (list/direct-ID/search/audit-read) — cross-tenant target/check/device access returns `404` or empty, never the row.
- Device view: device endpoints return only `target_kind='device'` rows; `device_json` MAC/vendor never inferred.
- Audit: every mutation in §2–§4 writes its `audit_logs` row (`target.create/update/scope_change/delete/probe`, `device.update/refresh`, `check.create/update/delete/run`, `scan.authorized/rejected`); a write path with no audit row is incomplete (P4-T12).

## 9. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | Role model: A-25 approves **owner/member only**, but API §4 and DB §6.3 define an `admin` role with admin powers. This design follows A-25 (owner/member only); the `admin` references in API §4 / DB §6.3 are recorded as stale relative to A-25 and must be reconciled — no `admin` role is created and no admin-only behaviour is designed here. | Reconciliation — not an owner decision taken here; do not implement `admin` until reconciled. |
| OP-2 | ON DELETE actions for all FKs from `monitoring_targets` / `monitoring_checks` (incl. FK-34, FK-40). | BLOCKED — OWNER DECISION REQUIRED (P4-T33..P4-T48, P4-T66/P4-T67, P4-T84, D-RULE-1). |
| OP-3 | Scheduler/dispatcher execution of checks, Cloud Probe execution path, agent jobs. A check is a configuration in Phase 4. | BLOCKED / Phase 5 (P4-T124, P4-T125, P4-T115). |
| OP-4 | Cloud TCP checks (incl. ports 465/587). Agent-only until S-1 passes; 465/587 need a test plan + separate owner approval. | BLOCKED — MEASUREMENT REQUIRED (P4-T113, S-1; P4-T90). |
| OP-5 | Final quota numbers (targets/checks caps as launch defaults) are provisional design values, not published guarantees. | BLOCKED on S-11 (P4-T111). |

## 10. Traceability

| Design clause | Source |
|---|---|
| §2.1 target fields, device as target kind | DB §6.5; API §7.5 |
| §2.2 SSRF validation, blocklists, DNS validation, encoded forms | API §10; Security §4.1 C-SSRF-1–C-SSRF-17; Security §9.1 T-SSRF |
| §2.2 safe ports (25/22/3306/5432 removed; 465/587 disabled) | API §10 rule 5 (as corrected by P4-T21 / A-21); Impl. Plan §A.5 |
| §2.2 scope_json required for port_scan/lan_discovery; shape | API §7.5; DB §6.5; Security §5.2 |
| §2.2 target cap 10; idempotency 200/409 | API §7.5; API §12 |
| §2.4 address change re-runs SSRF validation; scope_change audit | API §7.5; API §13 |
| §2.5 soft delete stops checks, retains results | API §7.5; DB §4 rule 4; DB §6.5 |
| §2.6 on-demand probe stores truth-contract result | API §7.5; API §6 |
| §3 devices = filtered view; device_json never inferred | API §7.6; DB §6.5; DB §14 |
| §4.1 check fields, interval 60–86400, thresholds, 2-failure rule | DB §6.6; API §7.7; API §7.9 |
| §4.2 compatibility matrix; 5 checks/target; schedule row created | DB §7.3; API §7.7; DB §6.8 |
| §4.4 run-once 200 vs 202 | API §7.7 |
| §5 ownership = confirmation + audit, not crypto proof | Register P4-T14; Security §5.4 item 5; Security §10.3 OD-3 |
| §5 scope-confirmation flow; consent must gate execution | Security §5.2; Phase 2 P8/P9 lesson |
| §5 refusal list | Security §5.4 |
| §6 FK-34/FK-40 scope risk; bare SET NULL forbidden | Register §7, P4-T66/P4-T67/P4-T84; DB §6.13 |
| §7 $0 + free-tier limits | Register P4-T14; Impl. Plan §A.5 |
| §8 test families | Test Plan (P4-T13); Security §9.1/§9.2 |

*— End of P4-T14 design —*
