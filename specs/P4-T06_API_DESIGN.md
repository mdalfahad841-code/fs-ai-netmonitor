# P4-T06 — API Design (`/api/v1/`, 15 groups)

**Task:** P4-T06 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN DOCUMENT ONLY. No route built, no endpoint implemented, no production change.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Source:** Phase 3 API Specification (read in full 29 Nov 2026), in particular §7 (endpoint tables), §8 (rate limiting), §9 (error normalisation), §10 (anti-abuse/SSRF), §12 (idempotency), §13 (audit logging), §14 (endpoint inventory).
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. Status

- This document is the Phase 4 design-start restatement of the Phase 3 API design. It adds no endpoint, removes no endpoint, and changes no behaviour. **Endpoint count stays 84.**
- The corrected count **84** (89 with the 5 AI routes) is **acknowledged only** (A-17: "a documentation acknowledgement, not a new architectural approval"). The 5 AI routes are Phase 6 (P4-T128), **not built here**.
- API §14 as written says "A full row-by-row count of §7 is a Phase 4 design-start task; 84 is the corrected audited count". That row-by-row count is §1 of this document.

---

## 1. Full row-by-row count of API §7 (design-start task)

Counted row by row from the §7 tables on 29 Nov 2026. Each row is one method + path.

| # | Group | API § | Endpoints (counted) | Count |
|---|---|---|---|---|
| 1 | Auth | §7.1 | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `POST /auth/refresh`, `GET /auth/me`, `POST /auth/change-password` | 6 |
| 2 | Users | §7.2 | `GET /users/me/preferences`, `PUT /users/me/preferences`, `GET /users/me/organizations`, `DELETE /users/me` | 4 |
| 3 | Organizations and members | §7.3 | `POST /organizations`, `GET /organizations/{orgId}`, `PATCH /organizations/{orgId}`, `DELETE /organizations/{orgId}`, `GET /organizations/{orgId}/members`, `POST /organizations/{orgId}/members`, `PATCH /organizations/{orgId}/members/{userId}`, `POST /organizations/{orgId}/transfer-ownership`, `DELETE /organizations/{orgId}/members/{userId}` | 9 |
| 4 | Projects | §7.4 | `POST …/projects`, `GET …/projects`, `GET …/projects/{projectId}`, `PATCH …/projects/{projectId}`, `DELETE …/projects/{projectId}` | 5 |
| 5 | Targets | §7.5 | `POST …/targets`, `GET …/targets`, `GET …/targets/{targetId}`, `PATCH …/targets/{targetId}`, `DELETE …/targets/{targetId}`, `POST …/targets/{targetId}/probe` | 6 |
| 6 | Devices | §7.6 | `GET …/devices`, `GET …/devices/{deviceId}`, `PATCH …/devices/{deviceId}`, `POST …/devices/{deviceId}/refresh`, `GET …/devices/{deviceId}/metrics` | 5 |
| 7 | Checks | §7.7 | `POST …/checks`, `GET …/checks`, `GET …/checks/{checkId}`, `PATCH …/checks/{checkId}`, `DELETE …/checks/{checkId}`, `POST …/checks/{checkId}/run` | 6 |
| 8 | Measurements | §7.8 | `GET …/measurements`, `GET …/measurements/{resultId}`, `GET …/measurements/summary`, `POST /measurements/quick-run`, `GET …/measurements/export` | 5 |
| 9 | Incidents | §7.9 | `GET …/incidents`, `GET …/incidents/{incidentId}`, `POST …/incidents/{incidentId}/acknowledge`, `POST …/incidents/{incidentId}/resolve` | 4 |
| 10 | Alerts, rules, channels | §7.10 | `GET …/alerts`, `GET …/alerts/{alertId}`, `POST …/alerts/{alertId}/acknowledge`, `POST …/alerts/{alertId}/resolve`, `POST …/alert-rules`, `GET …/alert-rules`, `GET …/alert-rules/{ruleId}`, `PATCH …/alert-rules/{ruleId}`, `DELETE …/alert-rules/{ruleId}`, `POST …/notification-channels`, `GET …/notification-channels`, `PATCH …/notification-channels/{channelId}`, `DELETE …/notification-channels/{channelId}`, `POST …/notification-channels/{channelId}/test` | 14 |
| 11 | Reports | §7.11 | `GET …/reports/availability`, `GET …/reports/performance`, `GET …/reports/incidents`, `GET …/reports/isp`, `POST …/reports/export` | 5 |
| 12 | Agents — user-facing | §7.12 | `POST …/agents`, `GET …/agents`, `GET …/agents/{agentId}`, `DELETE …/agents/{agentId}` | 4 |
| 13 | Agents — agent protocol | §7.13 | `POST /agents/enroll`, `POST /agents/heartbeat`, `GET /agents/jobs`, `POST /agents/jobs/{jobId}/claim`, `POST /agents/results`, `POST /agents/jobs/{jobId}/fail` | 6 |
| 14 | Usage and system | §7.14 | `GET …/usage`, `GET …/usage/history`, `GET /system/health`, `GET /system/version` | 4 |
| 15 | Audit-log read | §13 | `GET /organizations/{orgId}/audit-logs` (read-only view, not a separate resource group) | 1 |
| | **TOTAL** | | | **84** |

Arithmetic: 6 + 4 + 9 + 5 + 6 + 5 + 6 + 5 + 4 + 14 + 5 + 4 + 6 + 4 + 1 = **84**. The count agrees with API §14's corrected figure. No endpoint added, none removed.

**The 5 AI routes (NOT counted, NOT built here):** five proposed AI routes (B-P5) would take the total to **89** if adopted. They are Phase 6 (P4-T128). They are acknowledged here only; no route is specified, no behaviour is designed, no model is called.

---

## 2. API shape and conventions (API §2, §7 header)

- Base path: `/api/v1/`. All 15 groups live under it.
- Conventions for the §7 tables: **Auth** is `none` (public), `user` (Bearer session token), or `agent` (agent session token). **Role** is the minimum membership role for organization-scoped endpoints (`member` means any member). **Idem.** means the endpoint accepts an `Idempotency-Key` header (§12 — see §5 below and P4-T01). **Tables** lists exactly the tables the endpoint reads (R) and writes (W) — these match the database design (P4-T05). **Rate** is the per-endpoint limit class from §8 (see §4).
- Devices are `monitoring_targets` rows with `target_kind = 'device'` (DB §6.5, §14). The `/devices` endpoints are a filtered view over that table — they read and write no other table.
- Reports are generated on demand from stored data. There is no `reports` table (DB §14); nothing is stored and no report is scheduled in Phase 3 (saved/scheduled reports are OD-6).
- PDF export is not in Phase 3 (no free, verified PDF renderer selected for the Worker runtime — open decision; CSV/JSON cover the export requirement).
- Incident lifecycle (`healthy → warning → degraded → down → recovery → resolved`) transitions are made by the incident engine, not by the API — the API only acknowledges and manually resolves. An incident is created only after 2 consecutive failures (default `thresholds_json.consecutive_failures`); a single failure updates `monitoring_targets.status` to `warning` at most and creates no incident and no DOWN alert.
- Alert firing is deduplicated on `dedup_key` with the rule's `cooldown_seconds` (default 900 s); a re-fire while an alert is open updates `last_fired_at` and `dedup_count` instead of creating a new alert. Every alert carries `evidence_json`; an alert without evidence is not created.
- The agent protocol (§7.13) accepts **agent session tokens only** (never user tokens). Every agent endpoint validates: token hash → agent row → `status = 'active'` (or `pending` for enroll only) → organization scope.
- Quick-run (`POST /api/v1/measurements/quick-run`) is **no-account**: it runs one allowlisted browser-safe check (`https_rtt`, `http_status`, `dns_lookup`, `reverse_dns`) from the cloud probe and returns the result. The result is **not stored** (no `organization_id` exists to own it) and no monitoring is created. Anything else → `422`. Platform-wide quick-run counts are recorded in `usage_metrics` under a single platform organization row created at bootstrap (id documented in the deployment record, never exposed) — the only write quick-run performs.

---

## 3. Authentication and authorization (API §3, §4, §5)

- **User authentication:** opaque session token (Bearer), 30-day absolute lifetime is the auth-bundle design (P4-T02); the API spec's §15.3 risk table records a 24 h expiry with rotation on refresh and single session (new login kills the old). The two figures are reconciled in P4-T02, not here — this document records the API spec's §7.1 behaviour (login issues a token and invalidates any previous session; refresh rotates; logout invalidates; password change invalidates all other sessions).
- **Agent authentication:** separate from user authentication (API §11; P4-T03). Enrollment token (one-time, 24 h) → device-bound credential (`agent_secret`, shown once, stored only as its hash) + short-lived session token (1 h, rolling via heartbeat). No dedicated refresh endpoint for agents; the heartbeat is the rolling-refresh mechanism while the token is alive.
- **Roles:** `owner` | `admin` | `member` (A-25: owner/member only for the role set as designed; P4-T15 owns the tenant design). Members cannot read audit logs (admin+ only — §13).
- **Tenant isolation (API §5, DB §4):** every query scoped by `organization_id` by construction; no unscoped read path; cross-organization joins forbidden; a request naming an `organization_id` the caller is not a member of returns `404 NOT_FOUND` (not `403`) so membership cannot be probed. (Tests T-ISO-01–T-ISO-04, PLANNED, NOT RUN.)
- **Generic error messages:** login failure never says whether the email exists (`401` wrong credentials, generic message); `404` is deliberately indistinguishable from "does not exist" for cross-tenant access.

---

## 4. Rate limiting (API §8)

Limits enforced per caller and per organization, counted in `usage_metrics` (`api_requests`) and in Worker memory for sub-minute windows. Every `429` response carries `Retry-After` (seconds) and the body uses error code `RATE_LIMITED`. Headers on every response: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.

| Class | Limit | Applies to |
|---|---|---|
| `strict` | 5 registrations/hour/IP; 10 logins/minute/IP and 10/hour/email; 5 password changes/hour/user | Auth endpoints (§7.1), ownership transfer, account deletion |
| `standard` | 120 requests/minute per user; 600/minute per organization | All user read/write endpoints |
| `probe` | 10 on-demand probes/minute per user; 60/hour per organization | `targets/{id}/probe`, `checks/{id}/run` |
| `quick` | 30 requests/hour per IP | `POST /api/v1/measurements/quick-run` (no account) |
| `export` | 5 exports/hour per user | Report exports and measurement export |
| `agent` | Heartbeat at most 1/minute per agent; job poll at most 1/10 s per agent; result submission at most 10/minute per agent | Agent endpoints (§7.13) |
| `health` | 60/minute per IP | `system/health`, `system/version` |
| Global | 100,000 Worker requests/day platform-wide (the free-tier limit) | Everything — when the platform approaches it, the quota manager throttles `probe` and `quick` classes first, then `standard` writes, and never admits work that would exceed it |

**Quota-aware behaviour (Blueprint §8; API §8):** when an organization's `quota_snapshot` shows usage ≥ 70% of any limit, the API returns a `Warning: 299` header on responses and the scheduler lengthens that organization's check intervals; at 100%, non-critical endpoints (`probe`, `quick`, `run`, new check/target creation) return `503 QUOTA_EXCEEDED` with `Retry-After` set to the next UTC midnight reset, while reads, alerts and incident acknowledgements keep working. No paid usage is ever created. (Tests T-Q-01–T-Q-07, PLANNED, NOT RUN; see P4-T07. Reset-boundary note: Hardening M-13 records a 6-hour disagreement — product reset at Dhaka midnight vs platform reset at 00:00 UTC. T-Q-03 asserts the UTC-midnight `Retry-After` per API §8 and Cloudflare platform behaviour; the product-reset choice (Roadmap OD-13) remains an open owner decision and is not asserted.)

---

## 5. Error normalisation (API §9)

Every error uses this shape, with the same fields in the same order:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "interval_seconds must be between 60 and 86400.",
    "details": { "field": "interval_seconds", "value": 30 },
    "request_id": "req_01K…"
  }
}
```

| HTTP | Code | Meaning | When |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | Request body/query failed schema validation | Bad JSON, missing required field, bad enum value, bad range |
| 401 | `UNAUTHENTICATED` | No token, expired token, revoked token | Missing/invalid `Authorization` header; bad agent token |
| 403 | `FORBIDDEN` | Authenticated but not allowed | Member calling an admin endpoint; agent calling a user endpoint; fingerprint mismatch |
| 404 | `NOT_FOUND` | Resource does not exist **or the caller is not a member of its organization** | Unknown id; cross-tenant access attempt (deliberately indistinguishable) |
| 409 | `CONFLICT` | State conflict | Duplicate email; already a member; job already claimed; agent already revoked; project still contains targets; target/check cap reached; idempotency conflicting payload (§12) |
| 422 | `VALIDATION_ERROR` | Semantically invalid (valid JSON, invalid meaning) | Incompatible `check_type`/`probe_source`; SSRF-blocked address; disallowed quick-run type; export range too large |
| 429 | `RATE_LIMITED` | Rate limit exceeded | Any class in §8; includes `Retry-After` |
| 502 | `UPSTREAM_ERROR` | A third-party probe service failed | Globalping/RDAP/DoH failure surfaced honestly (never retried silently into a fake success) |
| 503 | `QUOTA_EXCEEDED` | Free-tier quota exhausted or paused | §8 quota behaviour; includes `Retry-After` to reset |
| 503 | `SERVICE_UNAVAILABLE` | Dependency down (D1, encryption key) | `system/health` reports `degraded` |
| 500 | `INTERNAL_ERROR` | Unexpected server fault | Never leaks a stack trace or SQL; the `request_id` is the only correlation handle |

Rules: error `message` values are stable, user-facing strings (EN; the frontend translates them via its dictionary). `details` never contains passwords, tokens, secrets, or SQL. A measurement failure is **not** an API error (§6 of the API spec) — it is a `200` with a truth contract whose `execution_state` is `FAILED`/`TIMEOUT`/etc.

---

## 6. Idempotency (API §12 — owned in full by P4-T01)

Summary only; the binding spec is `P4-T01_G2_IDEMPOTENCY_SPEC.md`:

- `Idempotency-Key: <uuid>` accepted on: target creation, check creation, alert-rule creation, agent job creation (`devices/{id}/refresh`, `checks/{id}/run` for agent checks), and manual alert creation. Key stored on the created row (`idempotency_key`, `UNIQUE(organization_id, idempotency_key)`).
- Same key + same payload → `200 OK` + header `Idempotency-Replayed: true`, original response, no second row/job/alert.
- Same key + different payload → `409`, no second row/job/alert; the 409 response returns the existing row or job reference.
- Agent result submission is idempotent on the job's `idempotency_key` (§11.4).
- Keys scoped per organization and per resource type; retained for the life of the row; never reused across organizations.
- Endpoints that do not accept keys (reads, deletes, acknowledges) return `422` if the header is sent with a value that conflicts with their semantics — in practice the header is ignored on reads.
- **Open conflict M-02** (duplicate agent-result 200 vs 409) is recorded verbatim in P4-T01 §7 and is **not settled here**. Endpoint count stays 84.

---

## 7. Audit logging (API §13 — owned in full by P4-T12)

Summary only; the binding spec is `P4-T12_AUDIT_METERING_SPEC.md`:

- Every mutating endpoint writes an `audit_logs` row (DB §6.16) with `actor_type`, `action`, `resource_type`, `resource_id` and `details_json`.
- Audited action groups: Auth (`auth.register`, `auth.login`, `auth.login_failed`, `auth.logout`, `auth.refresh`, `auth.password_change`); Users (`user.preferences_update`, `user.delete_requested`); Organizations (`organization.create/update/delete`, `organization.member_add/member_role_change/member_remove/ownership_transfer`); Projects (`project.create/update/delete`); Targets (`target.create/update/scope_change/delete/probe`); Devices (`device.update`, `device.refresh`); Checks (`check.create/update/delete/run`); Alerts (`alert.acknowledge/resolve`, `alert_rule.create/update/delete`, `notification_channel.create/update/delete/test`); Incidents (`incident.acknowledge/resolve`); Agents (`agent.create/enroll/enroll_failed/heartbeat_rejected/job_claim/job_failed/result_accepted/result_rejected/revoke`); Scans (`scan.authorized`, `scan.rejected`); Quota (`quota.throttled`, `quota.paused`, `quota.resumed`).
- Audit rows are append-only and never editable through the API. Members cannot read audit logs (admin+ only). Audit reads use `GET /api/v1/organizations/{orgId}/audit-logs?from=&to=&action=&actor=` (admin+), returning `{ "logs": […], "meta": { "next_cursor" } }`.
- **No audit-log retention figure is approved** (Q-5 DEFERRED, P4-T133; OD-29 REOPENED, P4-T134). See P4-T12.

---

## 8. Anti-abuse and SSRF protection (API §10 — design restatement)

Enforced by the API layer before any probe is created or run. Not optional per-target settings.

1. **No arbitrary URL proxy.** The cloud probe fetches only the target's configured address, only over HTTP/HTTPS.
2. **Blocked destinations:** `localhost` and `127.0.0.0/8`; private IPv4 (`10/8`, `172.16/12`, `192.168/16`); link-local (`169.254/16`, `fe80::/10`); IPv6 loopback (`::1`) and ULA (`fc00::/7`); cloud metadata addresses (`169.254.169.254` and equivalents). DNS resolution is validated: a hostname resolving to a blocked address is rejected with `422 VALIDATION_ERROR` (`SSRF_BLOCKED`).
3. **Redirect re-validation:** every redirect hop is re-validated against the same rules. A redirect to a blocked destination stops the chain and returns `BLOCKED` in the truth contract.
4. **Timeouts and size:** 10 s default timeout (max 30 s); response bodies capped (headers + status only for uptime checks; 1 MB cap where a body is read at all). No response body is stored in `monitoring_results.value_json` — only status, timings and headers the check type requires.
5. **Safe ports:** cloud TCP checks — if Spike S-1 verifies raw TCP from Workers, and only then — are limited to an allowlist of common service ports (80, 443, 53, 110, 143, 993, 995, 8080, 8443). Port 25 is removed (Cloudflare prohibits outbound Worker TCP on port 25); ports 22, 3306 and 5432 are removed (SSRF-forbidden; those checks stay agent-only). Ports 465/587 are not on the allowlist and stay disabled pending a test plan (not in the S-1 test matrix). Until S-1 passes, TCP checks are agent-only (DB §7.3). Other ports require an agent job.
6. **Scan authorization:** `port_scan` and `lan_discovery` jobs require a target whose `scope_json.scan_allowed` is `true` and an explicit authorization confirmation recorded in `audit_logs` (`scan.authorized`). The API rejects scan jobs outside the declared scope with `422` and logs `scan.rejected`. No endpoint scans an arbitrary public IP.
7. **Third-party disclosure:** when a target is sent to an external service (Globalping, ipwho.is, crt.sh, RDAP, DoH resolvers), the response includes `disclosure: { "service": "Globalping", "sent": "target hostname", "purpose": "global latency measurement" }` on the result, and the tool's UI shows it. Local alternatives are named where they exist.
8. **Per-user and per-IP rate limits** (§4) apply to every probe-creating endpoint.

---

## 9. The truth contract on every measurement (API §6 — owned in full by P4-T11)

Summary only; the binding spec is `P4-T11_TRUTH_SYSTEM_SPEC.md`. Every measurement returned by this API carries 8 fields with exactly these names: `probe_source`, `execution_location`, `method`, `measured_at`, `data_quality`, `execution_state`, `confidence`, `error_info` — plus `id`, `target_id`, `check_id`, `agent_id`, `latency_ms`, `value`, `sample_count`, `success_count`. An HTTPS timing is never returned with `method: "icmp"`. HTTPS probe-failure ratio is returned under `failed_probes`, never `packet_loss`, unless `method` is `icmp`. Unknown values stay unknown (`null`, never `0`).

---

## 10. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| M-02 | Duplicate agent-result submission: 200 vs 409 | M-02 (Hardening); gates Phase 5 agent ingestion | OPEN — P4-T01 §7 |
| OP-01 (P4-T01) | Manual alert creation named in §12 but no manual-create endpoint exists in §7 | None — design clarification at build | OPEN |
| OP-02/OP-03 (P4-T01) | `idempotency_key` column missing on `monitoring_targets` / `alert_rules`; original-payload storage unnamed | None — carried in P4-T05 as flagged draft additions | OPEN |
| M-13 | Reset boundary: product reset at Dhaka midnight vs platform reset at 00:00 UTC | Roadmap OD-13 (open owner decision) | OPEN — T-Q-03 asserts UTC per platform behaviour only |
| OD-13 | Product reset timezone choice | OD-13 | OPEN |
| S-1 | Raw TCP from Workers (cloud TCP checks agent-only until S-1 passes) | S-1 (P4-T113, BLOCKED — MEASUREMENT REQUIRED) | OPEN |
| 465/587 | Ports 465/587 disabled pending a test plan; route to that plan undecided | P4-T90 (BLOCKED — OWNER DECISION REQUIRED) | OPEN |
| AI routes | 5 AI routes (89 total if adopted) are Phase 6, not built here | P4-T128 (DEFERRED) | OPEN |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §1 row-by-row count (84) | API §7.1–§7.14, §13; API §14 | T-HD-04 (endpoint inventory = 84) — PLANNED, NOT RUN |
| §2 API shape / conventions | API §2, §7 header; DB §6.5, §14 | — |
| §3 auth / authorization / tenant isolation | API §3, §4, §5; DB §4 | T-AU-01–T-AU-04; T-ISO-01–T-ISO-04 — PLANNED, NOT RUN |
| §4 rate limiting | API §8 | T-Q-06 — PLANNED, NOT RUN |
| §5 error normalisation | API §9 | T-G2-02 (409), T-G2-06 (422) — PLANNED, NOT RUN |
| §6 idempotency | API §12 | T-G2-01–T-G2-06 — PLANNED, NOT RUN |
| §7 audit logging | API §13 | T-ISO-04 — PLANNED, NOT RUN |
| §8 anti-abuse / SSRF | API §10 | T-HD-01, T-HD-02 — PLANNED, NOT RUN |
| §9 truth contract | API §6 | T-TH-01–T-TH-06 — PLANNED, NOT RUN |
| 5 AI routes → 89 (acknowledged only) | API §14; A-17 | — (Phase 6, P4-T128) |

**Test status:** all tests PLANNED, NOT RUN. 0 PASS claims.

---

## Sources read (29 Nov 2026)

- Phase 3 API Specification §2–§16 (full).
- Phase 3 Database Design §4, §6.5, §7.3, §14.
- Phase 4 Execution Register P4-T06; Phase 4 Implementation Plan (WS-1); Phase 4 Test and Acceptance Plan B.1–B.5.
- P4-T01, P4-T05, P4-T07, P4-T11, P4-T12 (this wave, cross-references).
