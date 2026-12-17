# P5-T80 — A-25 vs `admin`-Role Alignment Note

**Task:** P5-T80 (carry-over C-080) · **Phase 5 step:** 8 · **Date:** 29 November 2026
**Authority:** Owner "Start phase 5", 29 Nov 2026 20:23 Dhaka — READY design/preparation work only.
**Status:** DONE — alignment note + stale-reference list only. No API/DB doc edited,
no code edited, no role enforcement built or changed, no deploy, $0.
**Scope of this step:** state the settled role set and list every stale `admin`
reference (file + line). The correction pass itself (editing the docs and the code
listed in §5) is follow-up work, not done here.

## 1. Settled role set — owner / member only (A-25)

**A-25, owner-approved 28 Nov 2026:** "Keep the initial role model limited to Owner
and Member; avoid introducing unnecessary roles until a real requirement exists."
Adding roles later is a **new owner decision**.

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

(Table per `specs/P4-T15_TENANT_MANAGEMENT_DESIGN.md` §3, which follows A-25.)

**Settled consequences of the two-role model** (all from T15 §3 OP-1 and §6 item 6;
to be confirmed by the correction pass, not re-decided here):

- Every `admin+` gate becomes **owner-only**. There is no intermediate privilege tier.
- Audit-log reads are **owner-only** (not "admin+"); members get `404`, not `403`
  (T-ISO-04's pass/fail rule is otherwise unchanged).
- Ownership transfer promotes an existing **member** to owner; the old owner
  becomes a **member** (there is no admin to promote, and no admin to demote to).
- Member-add / role-change are **owner-only**; the role-change endpoint accepts
  `member` only (`owner` only via transfer, `422` otherwise); the add-member
  body carries `"role": "member"` only.
- Agents have no role (unchanged by this reconciliation).

## 2. The tension

API §4 and DB §6.3 define **three** roles (`owner` | `admin` | `member`) and give
`admin` powers (manage targets/channels/agents, read audit logs, acknowledge
alerts). A-25, approved by the owner, says **owner/member only**. The T15 spec
follows A-25 and flags the references stale (T15 §3 OP-1, §10 OP-1). **A-25 governs:**
it is the owner-approved decision; the three-role definitions are stale and must be
corrected, not the other way round.

Note on numbering: in the Phase 5 copy, `specs/P4-T06_API_DESIGN.md` is a
restatement document — its role definition sits under the heading
"## 3. Authentication and authorization (API §3, §4, §5)" (line 68), not under a
`§4` heading. The binding API §4 source is the Phase 3 document
`NETMONITOR_PHASE3_API_SPECIFICATION.md` (§4, lines 73–93 and the §7 endpoint
table). Both are listed below.

## 3. Stale references — Tier A: the two named sources (normative role definitions)

### A1. `specs/P4-T06_API_DESIGN.md` (Phase 5 workspace copy)

| Line | Stale wording | Correction required |
|---|---|---|
| 68 | `**Roles:** \`owner\` \| \`admin\` \| \`member\` … Members cannot read audit logs (admin+ only — §13).` | Role set → `owner` \| `member`; audit reads → owner-only. Note the line already carries the self-contradictory parenthetical "(A-25: owner/member only …; P4-T15 owns the tenant design)" while still defining three roles. |
| 112 | 403 table: "Member calling an admin endpoint" | "Member calling an owner-only endpoint". |
| 146 | "Members cannot read audit logs (admin+ only). Audit reads use `GET …/audit-logs…` (admin+)" | Audit reads owner-only (two `admin+` occurrences on this line). |

### A2. `~/workspace/research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_DATABASE_DESIGN.md` (DB design)

| Line | Stale wording | Correction required |
|---|---|---|
| 127 | §6.3 `memberships.role`: "`owner` \| `admin` \| `member`. Exactly one `owner` per organization … Role powers are defined in the API specification §4." | Role enum → `owner` \| `member`. |
| 549 | §7.6 enums: "`memberships.role`: `owner` \| `admin` \| `member`." | Same enum correction (restatement of §6.3). |
| 626 | §10.3: "Organization ownership transfers to another admin of the organization if one exists; if the user is the sole owner … that organization is soft-deleted" | Transfer target → another **member** (promoted); sole-owner case unchanged. |

### A3. `~/workspace/research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_API_SPECIFICATION.md` (binding API §4 + §7 endpoint table)

This is the source document behind A1; its §4 role model propagates into every
`user / admin` row of the §7 endpoint table. Line numbers verified by grep:

| Lines | Stale wording | Correction required |
|---|---|---|
| 73 | "Roles are per organization, stored in `memberships.role`: `owner` \| `admin` \| `member`." | Role set → `owner` \| `member`. |
| 75–93 | §4 capability table (with an `admin` column) and rules: line 84 "Transfer organization ownership … ✓ (to an admin)"; line 92 "A `member` calling an admin-only endpoint receives `403`"; line 93 "Ownership transfer moves the `owner` role to an existing admin … (old owner becomes `admin`)". | Capability table drops the `admin` column; transfer → to a member, old owner becomes member; "admin-only endpoint" → "owner-only endpoint". |
| 172 | `DELETE /api/v1/users/me` — "`409` sole owner of an organization with no other admin (transfer ownership first)" | "no other member to transfer to". |
| 180, 182 | `PATCH …/organizations/{orgId}`, `GET …/members` — role `user / admin` | `user / owner`. |
| 183, 184 | `POST …/members` (`"role": "admin" \| "member"`), `PATCH …/members/{userId}` (`"role": "admin" \| "member"`) | Role values `member` only. |
| 185 | `POST …/transfer-ownership` — "Transfer `owner` to an existing admin"; error "`422` target is not an admin" | Transfer to an existing member; "`422` target is not a member". |
| 192, 195, 196 | Projects create / update / delete — role `user / admin` | `user / owner`. |
| 202, 205, 206 | Targets create / update / delete — role `user / admin` | `user / owner`. |
| 217, 218 | Devices update / refresh — role `user / admin` | `user / owner`. |
| 225, 228, 229 | Checks create / update / delete — role `user / admin` | `user / owner`. |
| 250, 251 | Incidents acknowledge / resolve — role `user / admin` | `user / owner`. |
| 261, 262, 263, 266, 267 | Alerts acknowledge / resolve; alert-rules create / update / delete — role `user / admin` | `user / owner`. |
| 268–272 | Notification-channels create / list / update / delete / test — role `user / admin` | `user / owner`. |
| 294, 297 | Agents create / revoke — role `user / admin` | `user / owner`. |
| 317 | `GET …/usage/history` — role `user / admin` | `user / owner`. |
| 357 | 403 table: "Member calling an admin endpoint" | "Member calling an owner-only endpoint". |
| 388 | "A user (admin+) calls `POST …/organizations/{orgId}/agents`" | "A user (owner) calls …". |
| 455 | "Members cannot read audit logs (admin+ only — see §4). Audit reads use `GET …/audit-logs…` (admin+)" | Audit reads owner-only. |

## 4. Stale references — Tier B: downstream specs in the Phase 5 copy that repeat `admin+`

These repeat the stale model; they are listed so the correction pass does not miss
them. (T15's own mentions are flags, not stale definitions — see §6.)

| File (Phase 5 copy) | Lines | Stale wording |
|---|---|---|
| `specs/P4-T05_D1_SCHEMA_DESIGN_DRAFT.md` | 91, 437 | `memberships.role` enum `owner` \| `admin` \| `member` (§6.3 table; §7.6 restatement). |
| `specs/P4-T05_D1_SCHEMA_DESIGN_DRAFT.md` | 556 | Seed-data note — see §6 (ambiguous, not a role definition). |
| `specs/P4-T13_PHASE4_TEST_SUITE_SPEC.md` | 174–177, 591, 606 | T-ISO-04 "Audit-log reads are admin+ only"; pass rule "rejected per API §4/§13 (admin+ only)"; §13 audit-read row "(admin+)". Under A-25 the rule is owner-only; the test's reject-a-member behaviour is unchanged. |
| `specs/P4-T14_TARGET_CHECK_DEVICE_DESIGN.md` | 33, 38, 53, 57, 73, 74, 85, 90, 102, 103 | Target / device / check create, update, delete, refresh endpoints gated "(admin+)" / "role admin+". All become owner-only. (Line 143 is OP-1, which *flags* the tension — not stale; see §6.) |
| `specs/P4-T17_NOTIFICATION_INTERFACE_DESIGN.md` | 106 | Channel endpoints "create (admin+), list (admin+), PATCH (admin+), DELETE (admin+), /test (admin+)". All become owner-only. |
| `specs/P4-T03_AGENT_AUTH_CHAIN_DESIGN.md` | 28 | "A user (admin+) calls `POST …/organizations/{orgId}/agents`". Becomes owner. |

## 5. MATERIAL FINDING — the backend code already enforces the three-role set

The task brief states "No role enforcement is built on the unreconciled set."
**That premise is contradicted by the evidence in the Phase 5 workspace copy:
the Phase 4 backend DOES enforce `admin` as a role.** Correcting the documents
alone will not settle the system — the code below implements the stale set and
needs a follow-up correction task (not done here; no code was edited by this step).

| File (Phase 5 copy) | Lines | What enforces the stale set |
|---|---|---|
| `backend/src/constants.mjs` | 118 | `export const ROLES = Object.freeze(['owner', 'admin', 'member']);` |
| `backend/src/router.mjs` | 50, 53, 54, 56, 116, 119 | Route gates `role: 'admin'` (rename org, add / change / remove member, create / revoke agent). Under A-25 these must be owner-only. |
| `backend/src/router.mjs` | 132, 168 | Comment "Audit-log read (1) — admin+ only (T-ISO-04)"; `ROLE_RANK = { member: 1, admin: 2, owner: 3 }`. |
| `backend/src/audit.mjs` | 33, 122, 126 | Audit-log read guard: `return membership.role === 'owner' \|\| membership.role === 'admin';` — under A-25 this must be owner-only. |
| `backend/src/handlers.mjs` | 447, 467–468 | Role validation accepts `'owner', 'admin', 'member'` (error message "role must be owner, admin, or member."). |
| `backend/src/handlers.mjs` | 496 | Ownership transfer demotes the old owner to `{ role: 'admin' }` — under A-25 the old owner becomes a **member**. |
| `backend/src/handlers.mjs` | 1137 | Comment "Audit-log read (admin+ only; members get 404 — T-ISO-04)". |
| `backend/README.md` | 50 | P4-T12 row: "admin+-only reads". |
| `backend/migrations/0001_init.sql` | 91, 99 | `memberships.role TEXT NOT NULL` with **no CHECK constraint** — the three-role set is not enforced at SQL level, so no migration is needed for the enum itself; but the column also permits any value, so the code-level allowlist is the only guard and must be corrected with the code. |

**Consequence if the code is not corrected:** a caller assigned role `admin`
(accepted by the handlers' validation) would pass the router's `admin` gates and
the audit-log guard, exercising a privilege A-25 removed. The follow-up must
change the allowlist, the router gates, the audit guard, and the transfer demotion
together, and re-run the backend tests (notably T-ISO-04 and the member-role tests)
— that is a code task for the coordinator to schedule, outside this note-only step.

## 6. Mentions that are NOT stale references (excluded from the correction list)

| Location | Wording | Why excluded |
|---|---|---|
| `specs/P4-T15_TENANT_MANAGEMENT_DESIGN.md` §3 OP-1 (lines 67, 69), §10 OP-1 (line 137), §11 (line 151), §6 item 6 (line 108), §9 T-ISO-04 (line 129) | OP-1 flagging the discrepancy; audit-read rule stated as owner-only with the API §4 conflict noted | These *record* the tension; they are the correct A-25 position, not stale definitions. |
| T15 lines 39, 86 | "existing admin-equivalent" / "no other admin-equivalent" | Transitional wording, immediately corrected in the same bullet to the two-role rule. Not a role definition — but the correction pass should reword both to "member" for cleanliness. |
| `backend/src/constants.mjs:33`, `backend/src/auth.mjs:32`, `specs/P4-T02_AUTH_DESIGN_BUNDLE.md:106, 109, 129` | A-9 (c)+(b) "admin reset" — password recovery performed by the owner/admin of the system | This is the A-9 *recovery procedure* (owner-mediated reset), not a membership role. Out of scope for the role-set correction; do not conflate. |
| DB design lines 688, 701; P4-T18 line 292 | "without administrator rights" (Windows), "future admin tool" (OD-7), "team admin" (Resend pricing) | OS privilege / generic tooling / vendor wording — not the membership role. |
| `backend/tests/test_backend.mjs:154` | SSRF test URL `http://127.0.0.1/admin` | A URL path in a test, not a role. |
| DB design line 749; P4-T05 line 556 | "The only seed is the `admin` bootstrap for the owner's first organization, created through the normal API, not by SQL." | **Ambiguous — flagged, not classified.** It may mean "the owner's first-organization bootstrap" (no role involved) or an `admin`-role seed row. The correction pass must clarify the wording; if it means a seeded `admin` role row, that row must not be created under A-25. |

## 7. What the correction pass must do (follow-up, not done here)

1. Apply the Tier A + Tier B doc corrections in §3–§4 (role enums, `admin+` →
   owner-only, transfer target/demotion, add/role-change body values).
2. Apply the Tier C code corrections in §5 (allowlist, router gates, audit guard,
   transfer demotion, comments, README row) and re-run the backend test suite.
3. Clarify the two ambiguous seed-bootstrap lines (§6) and reword T15 lines 39/86.
4. Confirm T-ISO-04 still passes with the owner-only rule (member rejected with
   `404`; owner admitted).
5. Do **not** invent any replacement intermediate role. If a future need for one
   arises, it is a new owner decision under A-25.

## 8. Sources read for this note

- `~/workspace/fs-ai-netmonitor-phase5/specs/P4-T06_API_DESIGN.md` (lines 68, 112, 146)
- `~/workspace/research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_DATABASE_DESIGN.md` (§6.3 line 127; lines 549, 626, 749; non-role lines 688, 701)
- `~/workspace/research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_API_SPECIFICATION.md` (§4 lines 73–93; §7 endpoint table; lines 357, 388, 455)
- `~/workspace/fs-ai-netmonitor-phase5/specs/P4-T15_TENANT_MANAGEMENT_DESIGN.md` (read in full — §3 role table + OP-1; §4.2; §6 item 6; §9; §10 OP-1)
- `~/workspace/fs-ai-netmonitor-phase5/specs/P4-T05_D1_SCHEMA_DESIGN_DRAFT.md`, `P4-T13_PHASE4_TEST_SUITE_SPEC.md`, `P4-T14_TARGET_CHECK_DEVICE_DESIGN.md`, `P4-T17_NOTIFICATION_INTERFACE_DESIGN.md`, `P4-T03_AGENT_AUTH_CHAIN_DESIGN.md` (grep for `admin`)
- `~/workspace/fs-ai-netmonitor-phase5/backend/src/constants.mjs`, `router.mjs`, `audit.mjs`, `handlers.mjs`, `backend/README.md`, `backend/migrations/0001_init.sql` (grep for `admin` / `role`)
- `~/workspace/research_notes/fs-ai-netmonitor-phase5-20261129/working/06-READY-TASKS-BRIEF.md` (P5-T80)
- `~/workspace/research_notes/fs-ai-netmonitor-phase5-20261129/PHASE5_IMPLEMENTATION_PLAN.md` (Step 8)

*— End of P5-T80 alignment note (Worker W3, Phase 5, 29 Nov 2026). No API/DB doc
edited; no code edited; no role enforcement built on the unreconciled set by this
step. M-16 NOT ACCEPTED and untouched by this step. —*
