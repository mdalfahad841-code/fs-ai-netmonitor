# P4-T15 — Tenant Management Design (Organisations, Memberships, Roles, Projects)

**Task:** P4-T15 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — design/specification only. No code, no migration, no production change, no deploy.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E (A-25 APPROVE — owner/member only); owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** Roadmap §5.1 deliverable 4.4; A-25 (approved 28 Nov 2026).

## 0. Status and hard boundaries

- This is a **design document only**. It designs scoping; it does **NOT** write FK rules. FK rules for `organization_id` columns are BLOCKED (P4-T33..P4-T48). No `ON DELETE` clause is declared anywhere in this design. Zero `ON DELETE` clauses exist in the 18-table schema today; the default remains NO ACTION / RESTRICT-equivalent.
- **Tenant isolation is the core security property of this design.** No unscoped read path may exist — in the design, in the API surface, or in any future query.
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
- **All tests in this document are PLANNED, NOT RUN.** No PASS is claimed.

## 1. Design summary

| Entity | Table | Identity | Scope key |
|---|---|---|---|
| Organisation (tenant) | `organizations` | `org_…` | itself |
| Membership (user ↔ org + role) | `memberships` | `mem_…` | `organization_id` |
| Project (target group) | `projects` | `prj_…` | `organization_id` |
| User (global identity — NOT a tenant row) | `users` | `usr_…` | — |
| Preference (per-user, optionally org-scoped) | `user_preferences` | `prf_…` | `user_id` (+ nullable `organization_id`) |

Every tenant-owned table carries `organization_id` (DB §4 rule 1). The only tables without it are `users` (global identity) and `user_preferences` (keyed by `user_id`, optionally scoped to an organization — DB §6.18).

## 2. Organisations

### 2.1 Fields (DB §6.2)

`id` (`org_…`), `name` (NOT NULL), `slug` (NOT NULL UNIQUE — URL-safe, derived from name, used in UI routes only, **never as the authorization key**; authorization always uses `id`), `owner_user_id` (NOT NULL REFERENCES users(id) — the creating user; must agree with the `owner` row in `memberships`), `plan` (NOT NULL DEFAULT `'free'` — the only value in Phase 3; there is no paid plan and no column for one), `created_at`, `updated_at`, `deleted_at` (soft delete).

### 2.2 Lifecycle (API §7.3)

- **Create — `POST /api/v1/organizations`** (authenticated user): `{ "name" }` → `201`. The creator becomes `owner` (a `memberships` row with `role = 'owner'` is created in the same transaction as the organization row). Rate: 5 organizations/hour/user (`429` over). Audit: `organization.create`.
- **Read — `GET /api/v1/organizations/{orgId}`** (member): `200`. Non-member → `404 NOT_FOUND` (not `403`) so organization existence cannot be probed.
- **Rename — `PATCH /api/v1/organizations/{orgId}`** (owner only under the A-25 role model — see §3): `{ "name" }`. Audit: `organization.update`.
- **Delete — `DELETE /api/v1/organizations/{orgId}`** (owner only): soft delete (`deleted_at` set). Stops all monitoring for the organization. Soft-deleted organizations and all their tenant rows age out 90 days after `deleted_at`, **except `audit_logs`** (retained per DB §10). Historical rows (`monitoring_results`, `alerts`, `incidents`, `audit_logs`, `usage_metrics`) are never cascade-deleted; they age out by retention (DB §4 rule 4). Audit: `organization.delete`.
- **Ownership transfer — `POST …/transfer-ownership`** (owner only): `{ "user_id" }` → the `owner` role moves to an existing admin-equivalent in a single transaction (old owner becomes the non-owner role). Under the A-25 two-role model the transfer target is an existing **member** promoted to owner and the old owner becomes a member — see §3 open point OP-1. Target not a member → `422`. Audit: `organization.ownership_transfer`.

## 3. Roles — owner/member only (A-25)

**Approved role model (A-25, owner approval §A-25): owner / member only.** "Keep the initial role model limited to Owner and Member; avoid introducing unnecessary roles until a real requirement exists." Adding roles later is a **new owner decision**.

| Capability | owner | member |
|---|---|---|
| Read targets, checks, results, incidents, alerts, reports, usage | ✓ | ✓ |
| Run on-demand probes and quick tools | ✓ | ✓ |
| Create / edit / delete targets, checks, alert rules | ✓ | — |
| Create / revoke agents and enrollment tokens | ✓ | — |
| Manage notification channels | ✓ | — |
| Acknowledge / resolve alerts and incidents | ✓ | — |
| Manage members (invite, change role, remove) | ✓ | — |
| Transfer organization ownership | ✓ (to a member) | — |
| Delete the organization | ✓ | — |
| Read audit logs | ✓ | — |
| Change own preferences / password | ✓ (self) | ✓ (self) |

Rules (adapted from API §4 to the two-role model):

- **Membership is checked before the resource.** Every organization-scoped endpoint resolves the caller's `memberships` row for the `organization_id` in the path first. No membership → `404 NOT_FOUND` (not `403`).
- **Role is checked before the action.** A `member` calling an owner-only endpoint receives `403 FORBIDDEN` with code `FORBIDDEN`.
- **Exactly one owner per organization.** The creator is the owner.
- **Agents have no role.** Agent tokens authorize only the agent endpoints in API §7.13, scoped to the agent's single organization. An agent can never call a user endpoint.
- **No role is ever taken from a client-supplied body field.** Role values in requests are validated against the two-role allowlist; `owner` cannot be assigned via the member-role-change endpoint (use transfer).

### Open point OP-1 — `admin` in API §4 / DB §6.3 vs A-25 (recorded, not resolved)

API §4 and DB §6.3 define three roles (`owner` | `admin` | `member`) and give `admin` powers (manage targets/channels/agents, read audit logs, acknowledge alerts). A-25, approved by the owner, says **owner/member only**. This design follows A-25: the table above is the design's role model, and **no `admin` role is created, assigned, or checked**. The `admin` references in API §4 / DB §6.3 are recorded here as stale relative to the approved decision and must be reconciled by the owner/coordinator (a documentation correction, not a silent implementation pick). Consequences of the two-role model that the reconciliation must confirm: audit-log reads are owner-only (not admin+); ownership transfer promotes a member (there is no admin to promote); member-add / role-change are owner-only. **This design does not invent a third role to paper over the discrepancy.**

## 4. Memberships

### 4.1 Fields (DB §6.3)

`id` (`mem_…`), `organization_id` (NOT NULL), `user_id` (NOT NULL), `role` (`owner` | `member` — see §3), `status` (`active` | `invited` | `revoked`; `invited` rows exist only if an invite flow is added — OD-2; in Phase 3 the only writers are organization creation (`owner`) and owner-approved adds), `invited_by_user_id` (nullable), `created_at`, `updated_at`.

Indexes: `UNIQUE(organization_id, user_id)`; `(user_id)` (list "my organizations"); `(organization_id, role)`.

### 4.2 Lifecycle (API §7.3)

- **List — `GET …/members`** (owner only under A-25): `[{ "user_id", "email", "display_name", "role", "status" }]`. Member → `403`.
- **Add — `POST …/members`** (owner only): `{ "email", "role": "member" }` → `201`. The added user **must already have an account** in Phase 3 — no email invite until OD-2 is resolved (no free verified sender selected; Resend investigation is line (i) only, P4-T18). No such user → `404`; already a member → `409`. Audit: `organization.member_add`.
- **Change role — `PATCH …/members/{userId}`** (owner only): `{ "role": "member" }`. Cannot change the owner's own role via this endpoint (`422` for role `owner` — use transfer). Audit: `organization.member_role_change`.
- **Remove — `DELETE …/members/{userId}`** (owner only): revokes membership; owner cannot remove self (`422`). Audit: `organization.member_remove`.
- **Removed membership takes effect immediately:** a removed user loses access to that tenant's data on the next request (Security §9.3 T-TENANT-10). Revoked memberships are kept 90 days for audit, then deleted; `audit_logs` is the permanent record, not this table.
- **Account deletion guard (API §7.2):** `DELETE /api/v1/users/me` returns `409` if the user is the sole owner of an organization with no other admin-equivalent (transfer ownership first).

## 5. Projects

### 5.1 Fields (DB §6.4)

`id` (`prj_…`), `organization_id` (NOT NULL), `name` (NOT NULL, e.g. "Home network", "Office", "Family"), `description` (nullable), `created_at`, `updated_at`.

### 5.2 Lifecycle (API §7.4)

- **Create — `POST …/projects`** (owner only under A-25): `{ "name", "description?" }` → `201`. Audit: `project.create`.
- **List — `GET …/projects`** (any member): with target counts. **Read — `GET …/projects/{projectId}`** (any member).
- **Update — `PATCH …/projects/{projectId}`** (owner only): rename / re-describe. Audit: `project.update`.
- **Delete — `DELETE …/projects/{projectId}`** (owner only): deleting a project sets its targets' `project_id` to NULL (targets survive, ungrouped). The delete is **rejected with `409 CONFLICT` if the project still contains targets** (DB §6.4) — targets are never cascade-deleted with their project. Audit: `project.delete`.

## 6. `organization_id` scoping — the non-negotiable rule (API §5; DB §4)

1. **Every organization-scoped query includes `WHERE organization_id = ?`.** The value comes from the path, validated against the caller's membership — **never from a client-supplied body field**. A body that contains a different `organization_id` is rejected with `422 VALIDATION_ERROR`.
2. **Denormalized tenancy.** `monitoring_results`, `monitoring_checks`, `agent_jobs`, `alerts` and `incidents` all carry `organization_id` directly, so no endpoint needs a join to establish tenancy (DB §4 rule 3: cross-organization joins are forbidden).
3. **No cross-tenant reads.** There is no endpoint that lists resources across organizations. `GET /api/v1/users/me/organizations` lists only organizations the caller is a member of.
4. **Agents are tenant-bound.** An agent's session token resolves to one `agents` row and therefore one `organization_id`. Job claim queries are filtered to that organization; result submissions are rejected if the job's `organization_id` differs.
5. **IDs are unguessable but not authorization.** Prefixed ULIDs are not secrets; every endpoint still checks membership. Knowing an ID is never sufficient.
6. **Audit-log reads are owner-only** (under the A-25 two-role model; API §4 says admin+, see OP-1): `GET /api/v1/organizations/{orgId}/audit-logs?from=&to=&action=&actor=` returns `{ "logs": […], "meta": { "next_cursor" } }` reading `audit_logs`. Members cannot read audit logs.
7. **Quick Tools (no account) write nothing.** Unauthenticated quick-run results are returned to the caller and never inserted into any table (DB §4 rule 6). The one exception is the platform-wide quick-run counter in `usage_metrics` under a single platform organization row created at bootstrap (id documented in the deployment record, never exposed) — the only write quick-run performs, so the quota manager can see total load (API §7.8 note).
8. **Cascades are soft, not destructive** (DB §4 rule 4). Deleting an organization, target, check or agent sets `deleted_at` (where the table has one) and stops new work; historical rows age out by retention instead.

## 7. FK-34 / FK-40 scope risk — not engaged by this design

This design writes **no** FK rule and touches no alert-rule scope. For the record (per the wave brief): bare `ON DELETE SET NULL` on `alert_rules.target_id` would widen a rule to all targets org-wide, and on `alert_rules.check_id` to all checks of that type (DB §6.13; Register §7; P4-T66/P4-T67/P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1). Nothing in this tenant design assumes SET NULL anywhere; the tenant scoping in §6 is enforced at the API/query layer, independent of any FK action. The FK decisions remain BLOCKED and are not answered here.

## 8. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. Design work consumes 0 Neurons (no model call). Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** Membership/organization/project writes are ordinary D1 row writes counted by the quota manager against the 100,000/day account-wide budget (P4-T07); the per-user org-creation rate limit (5/hour) is the design's contribution to staying inside it. No paid overage ever (pause-not-pay).

## 9. Test requirements — PLANNED, NOT RUN

Tenant-isolation tests T-ISO-01–T-ISO-04 (Test Plan §B.3; API §4–§5; Roadmap §5.3), all PLANNED, NOT RUN; no PASS claimed:

| ID | Case | Pass criterion |
|---|---|---|
| T-ISO-01 | List endpoints do not leak across organisations | User A lists targets/checks/results/agents/audit rows; User B's organisation holds rows — PASS iff User A sees zero of User B's rows through any list endpoint |
| T-ISO-02 | Direct-ID access does not leak | User A requests User B's target/check/result/agent by ID — PASS iff the response is `404` (deliberately indistinguishable from "does not exist", API §9), never `403` with a distinguishing message, never the row |
| T-ISO-03 | Search does not leak | Search for a string that exists only in User B's data — PASS iff zero of User B's rows are returned |
| T-ISO-04 | Audit-log reads are admin+ only (owner-only under A-25 — see OP-1) | Member (non-admin) requests `GET /api/v1/organizations/{orgId}/audit-logs` — PASS iff the request is rejected per API §4/§13 |

Supporting cases from Security §9.3 (T-TENANT-01–T-TENANT-10, PLANNED, NOT RUN): forged `organization_id` in body/query ignored/rejected (T-TENANT-04); agent in tenant A cannot claim a job in tenant B (T-TENANT-05); SQL injection in user-influenced fields handled by parameterization (T-TENANT-07); removed membership loses access on the next request (T-TENANT-10); database-dump inspection — tokens hashed only, no SNMP credential in any D1 table, no plaintext secret in any ordinary field (T-TENANT-09).

## 10. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | `admin` role in API §4 / DB §6.3 vs A-25 owner/member only. This design follows A-25; the `admin` references are stale until reconciled. Audit-read and transfer-target rules in this design assume the two-role model. | Reconciliation — recorded, not resolved; do not implement `admin`. |
| OP-2 | FK rules for every `organization_id` column (incl. what happens to tenant rows when an organization is deleted beyond the 90-day soft-delete ageing). | BLOCKED — OWNER DECISION REQUIRED (P4-T33..P4-T48; G-3 NOT complete). |
| OP-3 | Email invite flow (OD-2) — member-add requires an existing account until a free verified sender is selected. | BLOCKED (P4-T92, A-18 line (ii)); investigation only P4-T18. |
| OP-4 | Adding roles later (e.g. a read-only or billing role) is a new owner decision. | Future owner decision (A-25). |
| OP-5 | Recycle bin / restore for soft-deleted rows (API §15.2 OD-7) — schema supports it; the API does not specify it yet. | Open decision OD-7; not designed here. |

## 11. Traceability

| Design clause | Source |
|---|---|
| §2 organisation fields, slug never the auth key, plan `free` only | DB §6.2; API §7.3 |
| §2 lifecycle, 90-day ageing, audit actions | API §7.3; API §13; DB §6.2 |
| §3 roles owner/member only; adding roles = new owner decision | A-25 (Consolidated V2; Owner Approval §A-25 APPROVE); Register P4-T15 |
| §3 membership-before-resource; role-before-action; 404 not 403 | API §4; API §5; DB §4 |
| §3 OP-1 admin discrepancy | API §4 vs A-25 (recorded, not resolved) |
| §4 membership fields, UNIQUE(org,user), invite only with OD-2 | DB §6.3; API §7.3; API §15.2 OD-2 |
| §4 removed membership loses access immediately | Security §9.3 T-TENANT-10 |
| §5 project fields; delete 409 if targets remain; targets ungrouped | DB §6.4; API §7.4 |
| §6 scoping rules 1–8 | API §5; DB §4; API §7.8 note (quick-run counter) |
| §7 FK-34/FK-40 scope risk, bare SET NULL forbidden | Register §7, P4-T66/P4-T67/P4-T84; DB §6.13 |
| §8 $0 + free-tier limits | Register P4-T15; Impl. Plan §A.5 |
| §9 T-ISO-01–T-ISO-04 | Test Plan §B.3; Security §9.3 |

*— End of P4-T15 design —*
