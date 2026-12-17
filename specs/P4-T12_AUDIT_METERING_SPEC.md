# P4-T12 — Audit Logging + Usage Metering Spec

**Task:** P4-T12 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN SPECIFICATION ONLY. No audit row written, no metering enforced, no production change.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Sources:** Phase 3 API Specification §13; Phase 3 Database Design §6.16, §6.17, §10.1; Phase 4 Test and Acceptance Plan (T-ISO-04, T-PG-04); Phase 4 Execution Register P4-T12, P4-T133, P4-T134.
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. The rule in one sentence

**A write path with no audit row is incomplete.** Every Phase 4 write path produces its audit row and its usage-metering increment; a path that cannot name both is not a finished design.

---

## 1. The `audit_logs` table (DB §6.16)

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `aud_…` |
| `organization_id` | TEXT REFERENCES organizations(id) | Nullable — global events (login, registration) have no organization. |
| `user_id` | TEXT REFERENCES users(id) | Nullable — agent/system events have no user. |
| `agent_id` | TEXT REFERENCES agents(id) | Nullable — user events have no agent. |
| `actor_type` | TEXT NOT NULL | `user` \| `agent` \| `system`. |
| `action` | TEXT NOT NULL | Dotted action, e.g. `auth.login`, `target.create`, `agent.enroll`, `scan.authorized`, `quota.throttled`. Full list in §2. |
| `resource_type` | TEXT | e.g. `target`, `check`, `agent`, `organization`. Nullable for auth events. |
| `resource_id` | TEXT | The affected row's id. Nullable. |
| `details_json` | TEXT NOT NULL DEFAULT '{}' | Structured detail (old/new values for config changes, rejection reason for denied scans). **Never contains passwords, tokens, or full credentials.** |
| `ip_address` | TEXT | Caller IP as seen by the Worker. Retained 90 days, then set to null by a sweeper (privacy) — Phase 3 text (§6.16); see §5 on retention status. |
| `created_at` | INTEGER NOT NULL | Append-only: no `updated_at`, no updates, no deletes except the retention sweeper. |

Indexes: `(organization_id, created_at)`; `(user_id, created_at)`; `(agent_id, created_at)`; `(action, created_at)`.

**Append-only, never editable through the API.** Audit rows are never editable through the API. Members cannot read audit logs (admin+ only — API §4/§13; test T-ISO-04).

**Audit reads:** `GET /api/v1/organizations/{orgId}/audit-logs?from=&to=&action=&actor=` (admin+), returning `{ "logs": […], "meta": { "next_cursor" } }`, reading `audit_logs`. (`audit-logs` is a read-only view, not a separate resource group — counted as 1 endpoint in P4-T06 §1.)

---

## 2. Write-path → audit-row wiring table

Every mutating endpoint writes an `audit_logs` row (API §13) with `actor_type`, `action`, `resource_type`, `resource_id` and `details_json`. The table below is the complete wiring: each Phase 4 write path, its audit action(s), and its metering increment (§3). **A write path that appears here without an audit action is incomplete by definition; no such path exists in this table.**

| # | Write path (endpoint / job) | Audit action(s) | Actor | Metering (§3) |
|---|---|---|---|---|
| 1 | `POST /auth/register` | `auth.register` | user | `api_requests` +1 |
| 2 | `POST /auth/login` (success / failure) | `auth.login` / `auth.login_failed` | user | `api_requests` +1 |
| 3 | `POST /auth/logout` | `auth.logout` | user | `api_requests` +1 |
| 4 | `POST /auth/refresh` | `auth.refresh` | user | `api_requests` +1 |
| 5 | `POST /auth/change-password` | `auth.password_change` | user | `api_requests` +1 |
| 6 | `PUT /users/me/preferences` | `user.preferences_update` | user | `api_requests` +1 |
| 7 | `DELETE /users/me` | `user.delete_requested` | user | `api_requests` +1 |
| 8 | `POST /organizations` | `organization.create` | user | `api_requests` +1 |
| 9 | `PATCH /organizations/{orgId}` | `organization.update` | user | `api_requests` +1 |
| 10 | `DELETE /organizations/{orgId}` | `organization.delete` | user | `api_requests` +1 |
| 11 | `POST /organizations/{orgId}/members` | `organization.member_add` | user | `api_requests` +1 |
| 12 | `PATCH /organizations/{orgId}/members/{userId}` | `organization.member_role_change` | user | `api_requests` +1 |
| 13 | `POST /organizations/{orgId}/transfer-ownership` | `organization.ownership_transfer` | user | `api_requests` +1 |
| 14 | `DELETE /organizations/{orgId}/members/{userId}` | `organization.member_remove` | user | `api_requests` +1 |
| 15 | `POST …/projects` / `PATCH …` / `DELETE …` | `project.create` / `project.update` / `project.delete` | user | `api_requests` +1 |
| 16 | `POST …/targets` | `target.create` | user | `api_requests` +1 |
| 17 | `PATCH …/targets/{targetId}` (incl. scope change) | `target.update`, `target.scope_change` | user | `api_requests` +1 |
| 18 | `DELETE …/targets/{targetId}` | `target.delete` | user | `api_requests` +1 |
| 19 | `POST …/targets/{targetId}/probe` | `target.probe` | user | `api_requests` +1; `rows_written` +1 (stored result); `checks_run` +1 |
| 20 | `PATCH …/devices/{deviceId}` | `device.update` | user | `api_requests` +1 |
| 21 | `POST …/devices/{deviceId}/refresh` | `device.refresh` | user | `api_requests` +1 |
| 22 | `POST …/checks` | `check.create` | user | `api_requests` +1 |
| 23 | `PATCH …/checks/{checkId}` | `check.update` | user | `api_requests` +1 |
| 24 | `DELETE …/checks/{checkId}` | `check.delete` | user | `api_requests` +1 |
| 25 | `POST …/checks/{checkId}/run` | `check.run` | user | `api_requests` +1; `rows_written` +1 (cloud/browser result) or job row (agent) |
| 26 | `POST …/alerts/{alertId}/acknowledge` / `/resolve` | `alert.acknowledge` / `alert.resolve` | user | `api_requests` +1 |
| 27 | `POST …/alert-rules` | `alert_rule.create` | user | `api_requests` +1 |
| 28 | `PATCH …/alert-rules/{ruleId}` / `DELETE …` | `alert_rule.update` / `alert_rule.delete` | user | `api_requests` +1 |
| 29 | `POST …/notification-channels` | `notification_channel.create` | user | `api_requests` +1 |
| 30 | `PATCH …/notification-channels/{channelId}` / `DELETE …` | `notification_channel.update` / `notification_channel.delete` | user | `api_requests` +1 |
| 31 | `POST …/notification-channels/{channelId}/test` | `notification_channel.test` | user | `api_requests` +1 |
| 32 | `POST …/incidents/{incidentId}/acknowledge` / `/resolve` | `incident.acknowledge` / `incident.resolve` | user | `api_requests` +1 |
| 33 | `POST …/agents` (enrollment creation) | `agent.create` | user | `api_requests` +1 |
| 34 | `DELETE …/agents/{agentId}` (revoke) | `agent.revoke` | user | `api_requests` +1 |
| 35 | `POST /agents/enroll` (success / failure) | `agent.enroll` / `agent.enroll_failed` | agent | `api_requests` +1 |
| 36 | `POST /agents/heartbeat` (rejected only) | `agent.heartbeat_rejected` (failures only; successful heartbeats write no audit row — see §4) | agent | `api_requests` +1; `agent_heartbeats` +1 |
| 37 | `GET /agents/jobs?claim=true` / `POST /agents/jobs/{jobId}/claim` | `agent.job_claim` | agent | `api_requests` +1 |
| 38 | `POST /agents/results` (accepted / rejected) | `agent.result_accepted` / `agent.result_rejected` | agent | `api_requests` +1; `rows_written` +1 (accepted result); `checks_run` +1 |
| 39 | `POST /agents/jobs/{jobId}/fail` | `agent.job_failed` | agent | `api_requests` +1 |
| 40 | Scan authorization (granted / rejected) | `scan.authorized` / `scan.rejected` | user / system | `api_requests` +1 (where via API) |
| 41 | Quota state changes (throttle / pause / resume) | `quota.throttled` / `quota.paused` / `quota.resumed` | system | — (system event; `quota_snapshot` row updated) |
| 42 | Idempotency replay (branch 1) / conflict (branch 2) | The endpoint's normal action, with `details_json` recording `idempotency: "replayed"` or `idempotency: "conflict"` (P4-T01 G2-09) | as the endpoint | As the endpoint; **no second resource row** is created |
| 43 | Dispatcher: due-check dispatch (job creation / schedule advance) | No per-dispatch audit row (dispatcher runs are system-internal; the created `agent_jobs` rows and `monitoring_schedules` updates are the record). **Exception:** a dispatch that is throttled, paused, or resumed by the quota manager writes `quota.throttled` / `quota.paused` / `quota.resumed` (row 41). | system | `checks_run` +1 per dispatched check; `rows_written` per row written (P4-T07 §1) |
| 44 | Rollup / retention sweeper (hourly/daily rollup, deletes) | No per-row audit row. The sweeper's runs are recorded in `usage_metrics` (`rows_written` for deletes — deletes count as rows written, P4-T07 §7) and a `quota_snapshot` note where the run changes the retention state. **Exception:** credential/channel deletions during a purge each require an audit row (DB §6.15; D-PURGE-1 — see §4). | system | `rows_written` per row written/deleted |
| 45 | `POST /measurements/quick-run` (no account) | No audit row (no `organization_id` exists to own it; no user actor). The only write is the platform-wide quick-run counter in `usage_metrics` (API §7.8 note). | — | Platform `usage_metrics` counter +1 |

**Wiring completeness check:** every mutating endpoint in API §7 has at least one audit action in this table. Reads (`GET` endpoints) write no audit row. The two deliberate exceptions to "every write produces an audit row" are rows 36 (successful heartbeats — §4), 43 (routine dispatcher runs — §4), 44 (routine rollup deletes — §4), and 45 (quick-run — no owner). Each exception is justified in §4; no other exception exists.

---

## 3. Usage metering (the `usage_metrics` ledger)

Metering is wired to the same write paths as audit (§2). The ledger is defined in P4-T07 §1 / DB §6.17: one row per organization × metric × period × granularity; counters incremented by the Worker that performed the work (single-row upsert per period).

| Metric (`metric_name`) | Incremented by | Notes |
|---|---|---|
| `checks_run` | Every dispatched or on-demand check run (rows 19, 25, 38, 43) | One per check run, regardless of executor. |
| `rows_written` | Every D1 row written, including INSERTs, UPDATEs, and DELETEs (H-02: all count) | The binding metric for T-Q-01–T-Q-04. Deletes count (P4-T07 §7). |
| `api_requests` | Every API call (all rows) | Counted per caller and per organization (API §8). |
| `globalping_tests` | Every Globalping test issued | Platform cap ~250/hour (verify at implementation). |
| `workers_ai_neurons` | Every Workers AI call (Engine B only; Engine A costs 0) | Budget 10,000 Neurons/day; Engine A consumption is 0 (T-Q-07). |
| `agent_heartbeats` | Every accepted heartbeat (row 36) | Heartbeat *history* is not retained — only state transitions matter (DB §14). |
| `quota_snapshot` | One row per organization per day, written by the quota manager once per hour | The day's consumption against the Blueprint §8 limits (P4-T07 §1). |

**Metering rules:**
- Counters are upserts to the open period row, never one row per event (Free-Tier §7.5).
- The dispatcher meters itself: `meta.rows_read` / `meta.rows_written` per invocation (D1Cap §9.3 rule 5).
- The purge meters its own writes (`meta.rows_written` per invocation) — P4-T07 §7.
- Quick-run writes only the platform-wide counter (row 45); it writes no audit row and no tenant row.
- **Audit writes themselves cost rows written** (1 per audit event, DB §11.1) and are counted in the platform reserve (10,000/day, D1Cap §4.3), not in any user's write-unit budget (Fair-Use §2).

---

## 4. Deliberate exceptions and special cases

### 4.1 Successful heartbeats write no audit row

`POST /agents/heartbeat` succeeds up to 1,440 times/day/agent. Writing an audit row per heartbeat would add up to 1,440 audit writes/day/agent to the write budget — the audit trail would become the quota problem. Design: **only rejected heartbeats** are audited (`agent.heartbeat_rejected`). Successful heartbeats update `agents.last_seen_at` / `last_heartbeat_at` / `last_heartbeat_json` (and the `agent_heartbeats` metering counter) and nothing else. The liveness record is the agent row, not the audit log.

### 4.2 Routine dispatcher runs write no per-dispatch audit row

The dispatcher runs every minute and dispatches many checks per run. A per-dispatch audit row would multiply the write budget by the check count. Design: the created `agent_jobs` rows and `monitoring_schedules` updates are the dispatch record. Only quota state changes (throttle/pause/resume) are audited (`quota.throttled` / `quota.paused` / `quota.resumed`).

### 4.3 Routine rollup deletes write no per-row audit row

Rollup deletes thousands of rows per run; a per-row audit row would double the delete cost. Design: sweeper runs are metered (`rows_written`) and noted in the `quota_snapshot`; no per-row audit rows. **Exception — credential/channel deletions:** a purge that deletes a `notification_channels` row (credentials hard-deleted immediately, DB §6.15) or revokes an `agent_tokens` row MUST write an audit row per deletion (`notification_channel.delete` / `agent.revoke` semantics; D-PURGE-1 field: "per-token revocation audit row and per-channel deletion audit row"). FK CASCADE alone does not write the audit row — the procedure does. The purge procedure itself is P4-T85 (BLOCKED — OWNER DECISION REQUIRED, D-PURGE-1); this rule constrains its design, it does not authorize the purge.

### 4.4 Idempotency replays are audited, not double-created

Per P4-T01 G2-09: a replay (branch 1) and a conflicting replay (branch 2) each produce an audit row with the endpoint's normal action and `details_json` marking `idempotency: "replayed"` / `"conflict"`. No second resource row is created. The audit row is the only new row.

### 4.5 Scan decisions are always audited

Both grants and refusals: `scan.authorized` on grant, `scan.rejected` on refusal (API §10.6; DB §6.5 scope). There is no unscanned scan — a scan job outside the declared scope is rejected with `422` and logged.

### 4.6 Secrets never enter audit rows

`details_json` never contains passwords, tokens, secrets, or full credentials (API §13; DB §6.16, §9). SNMP credentials are agent-side only and never sent to the API (DB §9.4); any `payload_json` containing a key matching `*community*`, `*password*`, `*secret*`, `*auth*` is rejected at the API layer. Token values are returned exactly once, at creation, in the creation response only — never in an audit row, never in a GET response.

---

## 5. Retention — NO FIGURE APPROVED

> **Q-5 (hash-only AI refs in `audit_logs` for 365 days) is DEFERRED (P4-T133). OD-29 audit retention is REOPENED (P4-T134). No audit-log retention figure is approved.**

What that means for this spec:

- This spec adopts **no** retention figure for `audit_logs`. The Phase 3 text on record — DB §6.16/§10.1: **365 days; `ip_address` nulled at 90 days** — is **recorded, not adopted**. It must not be quoted as the policy, implemented as the policy, or shown in the UI as the policy until OD-29 is answered.
- The retention sweeper design (P4-T08 §6) carries the 90-day IP-nulling and 365-day deletion as *Phase 3 text*, flagged unapproved, for the same reason.
- Q-5 (compact AI explanation references in `audit_logs`: packet ID, evidence hash, text hash, question hash, model identity, validator verdict — pass and fail) is **deferred to a future phase** (P4-T133). AI output is **never** written into `monitoring_results`, `incidents.evidence_json`, or `alerts.evidence_json` (P4-T22, Option C + D1). No AI reference is written into `audit_logs` by this spec.
- Until OD-29 is answered, the only safe statements are: audit rows are append-only; they are never editable through the API; members cannot read them; `details_json` never contains secrets. Any retention number is unapproved.

---

## 6. Tests

| ID | What is tested | Status |
|---|---|---|
| T-ISO-04 | Audit-log reads are admin+ only: member (non-admin) requests `GET /api/v1/organizations/{orgId}/audit-logs` | PLANNED, NOT RUN — PASS iff the request is rejected per API §4/§13 |
| T-PG-04 | Audit rows for purge deletions (Phase 7): per-token revocation audit row and per-channel deletion audit row exist after a purge | PLANNED, NOT RUN — Phase 7; depends on the purge procedure (P4-T85, BLOCKED) and the FK matrix (G-3, NOT complete) |
| (wiring completeness) | Every mutating endpoint in API §7 has an audit action in §2 | Design check — verified by inspection in this document; not an implementation PASS |

**Test status:** all tests PLANNED, NOT RUN. 0 PASS claims. A passing design check (the §2 wiring table) is not an implementation PASS.

---

## 7. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| Q-5 (P4-T133) | Hash-only AI refs in `audit_logs` for 365 days — DEFERRED | P4-T133 (DEFERRED, future phase) | DEFERRED — no AI reference written into `audit_logs` by this spec |
| OD-29 (P4-T134) | Audit retention — REOPENED; no audit-log retention figure is approved (§5) | OD-29 | OPEN — no figure adopted |
| D-PURGE-1 (P4-T85) | Purge procedure confirmation (incl. per-token/per-channel audit rows, §4.3) | D-PURGE-1 | BLOCKED — OWNER DECISION REQUIRED |
| A-22-PLACE (P4-T87) | Placement of AI explanation references (content approved; placement open) | A-22-PLACE | BLOCKED — OWNER DECISION REQUIRED |
| S-11 (P4-T111) | Audit-write cost under the index-aware model (1 audit event = 1 logical write; index entries add) — settles the reserve sizing | S-11 | BLOCKED — MEASUREMENT REQUIRED |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §1 `audit_logs` table | DB §6.16 | T-ISO-04 |
| §2 wiring table (rows 1–45) | API §13 (action list); API §7 (endpoints) | T-ISO-04; T-PG-04 (rows 30/34/44) |
| §2 row 42 (idempotency replay audit) | P4-T01 G2-09; API §13 | T-G2-01–T-G2-03 (evidence includes audit rows) |
| §3 usage metering | DB §6.17; Free-Tier §7.7; API §8 | T-Q-01–T-Q-07 |
| §4.1 heartbeat exception | API §7.13; DB §6.9/§14 | — |
| §4.2 dispatcher exception | Engine §4.2; Free-Tier §7.1 | — |
| §4.3 rollup/purge exception + credential audit rule | DB §6.15, §10.2; D-PURGE-1 | T-PG-04 (PLANNED, NOT RUN) |
| §4.5 scan audit | API §10.6; DB §6.5 | — |
| §4.6 secrets never in audit | API §13; DB §6.16, §9 | — |
| §5 retention — no figure approved | Register P4-T12, P4-T133, P4-T134; DB §6.16/§10.1 (text recorded, not adopted) | — |

---

## Sources read (29 Nov 2026)

- Phase 3 API Specification §7, §8, §13.
- Phase 3 Database Design §6.15–§6.17, §9, §10.1, §11.1, §14.
- Phase 4 Execution Register P4-T12, P4-T133, P4-T134; Phase 4 Test and Acceptance Plan (T-ISO-04, T-PG-04).
- P4-T01 (G2-09), P4-T05 (§2.16–§2.17), P4-T07 (§1, §7).
