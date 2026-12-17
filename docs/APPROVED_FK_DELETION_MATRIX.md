# FS AI NetMonitor — Approved FK Deletion Matrix (G-3 record)

**Date:** 29 November 2026 (Wave 3C)
**Status:** RECORD OF DECISIONS. Documentation only. No runtime code, no production change, no migration, no schema change, no D1 database creation, no deploy, no spike, no email, no purchase. $0 absolute.
**Source of truth:** `~/workspace/research_notes/fs-ai-netmonitor-owner-decision-round-20261129/OWNER_RESPONSES_57.md` (883 lines) — F-4 owner-answered 29 Nov 2026 17:20; FK-01..FK-49, D-ORG-1, D-RULE-1, D-PURGE-1, D-JOB-1, A-22-PLACE, A-23-PLACE, A-16 delegated decisions under the owner delegation 29 Nov 2026 17:21 ("Tomar kace ja best of best mone hoi ta kore phase 4 complete koro").
**Register tasks recorded here:** P4-T32 (F-4) + P4-T33..P4-T81 (FK-01..FK-49) + P4-T82 (D-ORG-1) + P4-T84 (D-RULE-1) + P4-T85 (D-PURGE-1) + P4-T86 (D-JOB-1). See `PHASE4_EXECUTION_REGISTER.md` (§2 rows; "Current status: READY" per Wave 2, `working/08-REGISTER-STATUS-CHANGE-LOG.md`).

## What this document is — and is not

- This matrix is a **record** of the 49 per-table FK deletion rules plus the 4 cross-cutting FK decisions, exactly as decided on 29 Nov 2026. It **is not itself a migration** and it **authorises no database change**.
- **Zero `ON DELETE` clauses exist in the 18-table D1 schema today** (grep count 0), so the default remains NO ACTION / RESTRICT-equivalent until a migration applies this matrix. Applying it is a later, separately authorised step (A-14: no migration without the matrix; the matrix is now recorded, the migration is not approved here).
- **Basis column:** every FK row below is a DELEGATED DECISION under the 17:21 delegation, **except F-4**, which is OWNER-ANSWERED (17:20 chat tap). No other row may be cited as the owner's own answer. The owner may overrule any delegated decision at any time (see §6).
- **G-3 is NOT re-graded by this document.** The decision inputs to G-3 are complete (F-4 + all 49 per-table rules + D-ORG-1/D-RULE-1/D-PURGE-1/D-JOB-1 decided), but G-3 closure also requires the purge procedure (`PURGE_PROCEDURE_DRAFT.md`, P4-T85) and the Phase 7 purge test (T-PG-01..T-PG-05, PLANNED, NOT RUN). The register header still reads G-3 NOT COMPLETE. Gate re-grading is a later wave's decision, not this one.

## §1 — Governing policy (F-4, OWNER-ANSWERED)

**F-4 — Governing FK policy. Status: OWNER-ANSWERED — 29 Nov 2026 17:20 Dhaka, chat tap. Chosen option: APPROVE RECOMMENDATION (c) Audit scoped policy** as the governing rule, with the per-table proposals FK-01..FK-49 as written:

- **CASCADE** only for dependent child records with no independent value;
- **SET NULL** for audit references that must survive deletion;
- **RESTRICT** where deletion would destroy important historical or operational integrity.

Yields RESTRICT 21 / SET NULL 24 / CASCADE 4 (see §3). The scoped policy accommodates both Register B-G13 and Hardening M-11 per table and is the only one of the three positions that does not need to be overridden anywhere in the per-table proposals. B-G13's CASCADE limb conflicts with DB §4.4/§6.5 (history is never cascade-deleted; results age out by retention, not by cascade). M-11 names only four columns and says nothing about the other 45 relationships.

Standing facts (from Decision Round file 01, carried): A-14 (28 Nov 2026) approved the matrix requirement ONLY — table-by-table matrix before any migration; blanket CASCADE and blanket SET NULL both forbidden; the per-table rule itself was OPEN until this record. All 49 FK relationships were verified against Phase 3 Database Design §6 (49/49 VERIFIED). SET NULL is invalid where the FK column is NOT NULL. CASCADE is invalid where the child row is audit/incident/measurement evidence that must be retained (DB §4.4). Bare SET NULL is invalid for FK-34 and FK-40 (it silently widens alert-rule scope — see §5).

## §2 — The 49 per-table rules

"Decided rule" is the `ON DELETE` action recorded for the relationship. "Decided behaviour" is the procedure-level meaning adopted in OWNER_RESPONSES_57.md (the purge procedure in `PURGE_PROCEDURE_DRAFT.md` implements it; the FK action alone does not). Nullability is as stated in OWNER_RESPONSES_57.md; for FK-37 the register heading (P4-T69) now reads "NOT NULL UNIQUE" (aligned P5-T94, 29 Nov 2026 — it previously said "NOT NULL" and omitted the UNIQUE qualifier stated in the responses and in DB §6.8 ("One schedule row per check")) — the matrix records "NOT NULL, UNIQUE". The four CASCADE rows in this §2 are **FK-37 (schedules), FK-43 (agent tokens), FK-25 (user preferences), and FK-18 (memberships)** — each verified against its §2 table row below and the §3 tally (P5-T84, 29 Nov 2026); no other FK in this §2 is CASCADE.

### Group 1 — Organization-owned rows (`organization_id` → `organizations(id)`): FK-01..FK-16

Parent `organizations(id)` is deleted only by the purge procedure: soft-deleted organisations "and all their tenant rows age out 90 days after `deleted_at`, except `audit_logs` (retained per §10)" (DB §6.2) — as qualified by D-ORG-1 (a) retention wins (§4).

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-01 | `memberships.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes memberships explicitly after the 90-day window. |
| FK-02 | `projects.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes projects explicitly. |
| FK-03 | `monitoring_targets.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes targets explicitly after results retention expires. |
| FK-04 | `monitoring_checks.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes checks explicitly (checks retired before their results). |
| FK-05 | `monitoring_results.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Results age out by retention only, never by org delete. |
| FK-06 | `monitoring_schedules.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes schedules with their checks. |
| FK-07 | `agents.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes agents explicitly after 90 days. |
| FK-08 | `agent_tokens.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge revokes/deletes tokens explicitly with audit rows. |
| FK-09 | `agent_jobs.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes jobs explicitly after 30 days (subject to the D-JOB-1 pin). |
| FK-10 | `alerts.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Alerts age out by retention only. |
| FK-11 | `alert_rules.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes rules explicitly after 90 days. |
| FK-12 | `incidents.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Incidents age out by retention only; open incidents never deleted. |
| FK-13 | `notification_channels.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Purge deletes channels explicitly with an audit row each. |
| FK-14 | `audit_logs.organization_id` | NULLABLE | `organizations(id)` | **SET NULL** | Audit rows survive org purge, org link nulled (per M-11). |
| FK-15 | `usage_metrics.organization_id` | NOT NULL | `organizations(id)` | **RESTRICT** | Usage rows age out by retention only (daily ledger 400d). |
| FK-16 | `user_preferences.organization_id` | NULLABLE | `organizations(id)` | **SET NULL** | Org-scoped preference rows survive with org link nulled. |

Group 1 tally: RESTRICT 14 / SET NULL 2.

### Group 2 — User-owned rows (`users(id)`): FK-17..FK-25

User deletion in the DB doc is **anonymisation, not row deletion**: on a deletion request `status` is set to `suspended` immediately; personal data (`email`, `display_name`, `password_hash`, `session_token_hash`) is anonymised after a 30-day grace period; `audit_logs` rows keep the `user_id` but no personal data; memberships are removed at anonymisation time (DB §6.1). Organisation ownership transfers to another admin if one exists; if the user is the sole owner of an organisation, that organisation is soft-deleted with the user (DB §10.3). The `users` row itself is therefore normally **never hard-deleted** — these ON DELETE rules fire only on a true hard delete (e.g. a future hard-delete procedure after anonymisation + retention expiry).

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-17 | `organizations.owner_user_id` | NOT NULL | `users(id)` | **RESTRICT** | User hard-delete blocked until ownership transfers or the org is soft-deleted. |
| FK-18 | `memberships.user_id` | NOT NULL | `users(id)` | **CASCADE** | Memberships removed when the user row is hard-deleted (DB §6.1). |
| FK-19 | `memberships.invited_by_user_id` | NULLABLE | `users(id)` | **SET NULL** | Membership survives, inviter link nulled. |
| FK-20 | `monitoring_targets.created_by_user_id` | NULLABLE | `users(id)` | **SET NULL** | Target survives, creator link nulled. |
| FK-21 | `alert_rules.created_by_user_id` | NULLABLE | `users(id)` | **SET NULL** | Rule survives, creator link nulled. |
| FK-22 | `notification_channels.created_by_user_id` | NULLABLE | `users(id)` | **SET NULL** | Channel survives, creator link nulled. |
| FK-23 | `agents.enrolled_by_user_id` | NULLABLE | `users(id)` | **SET NULL** | Agent survives, enroller link nulled. |
| FK-24 | `audit_logs.user_id` | NULLABLE | `users(id)` | **RESTRICT** | Audit rows keep their user link; user hard-delete blocked while audit rows reference it (DB §6.1). |
| FK-25 | `user_preferences.user_id` | NOT NULL | `users(id)` | **CASCADE** | Preferences deleted with the user (DB §6.18). |

Group 2 tally: RESTRICT 2 / SET NULL 5 / CASCADE 2.

### Group 3 — Project grouping (`projects(id)`): FK-26..FK-29

DB §6.4 defines project deletion exactly: "deleting a project sets its targets' `project_id` to NULL (targets survive, ungrouped). Projects themselves are hard-deleted only when they contain no targets; otherwise the delete is rejected with `409 CONFLICT`." The SET NULL rules below restate §6.4 for targets and extend the same principle to the three denormalised `project_id` columns, whose rows must survive (history) while losing only their grouping.

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-26 | `monitoring_targets.project_id` | NULLABLE | `projects(id)` | **SET NULL** | Targets survive ungrouped, per §6.4. |
| FK-27 | `monitoring_checks.project_id` | NULLABLE | `projects(id)` | **SET NULL** | Checks survive, project link nulled. |
| FK-28 | `monitoring_results.project_id` | NULLABLE | `projects(id)` | **SET NULL** | Results survive, project link nulled. |
| FK-29 | `alerts.project_id` | NULLABLE | `projects(id)` | **SET NULL** | Alerts survive, project link nulled. |

Group 3 tally: SET NULL 4.

### Group 4 — Target-owned rows (`monitoring_targets(id)`): FK-30..FK-35

Targets are soft-deleted, checks stop, and "their `monitoring_results` age out by the results retention policy (§10), not by cascade" (DB §6.5). A hard DELETE of a target row is a purge event, not a user action.

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-30 | `monitoring_checks.target_id` | NOT NULL | `monitoring_targets(id)` | **RESTRICT** | Target hard-delete blocked while checks exist; purge retires checks first. |
| FK-31 | `monitoring_results.target_id` | NOT NULL | `monitoring_targets(id)` | **RESTRICT** | Results age out by retention only, never by target delete (DB §4.4/§6.5). |
| FK-32 | `agent_jobs.target_id` | NULLABLE | `monitoring_targets(id)` | **SET NULL** | Jobs survive, target link nulled. |
| FK-33 | `alerts.target_id` | NULLABLE | `monitoring_targets(id)` | **SET NULL** | Alerts survive, target link nulled. |
| FK-34 | `alert_rules.target_id` | NULLABLE | `monitoring_targets(id)` | **RESTRICT** | Target delete blocked while a target-scoped rule exists; the rule must be retargeted or deleted first. See §5. |
| FK-35 | `incidents.target_id` | NOT NULL | `monitoring_targets(id)` | **RESTRICT** | Incidents age out by retention only; open incidents never deleted. |

Group 4 tally: RESTRICT 4 / SET NULL 2.

### Group 5 — Check-owned rows (`monitoring_checks(id)`): FK-36..FK-41

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-36 | `monitoring_results.check_id` | NULLABLE | `monitoring_checks(id)` | **SET NULL** | Results survive, check link nulled. |
| FK-37 | `monitoring_schedules.check_id` | NOT NULL, UNIQUE | `monitoring_checks(id)` | **CASCADE** | Schedule row deleted with its check, per §6.8 ("One schedule row per check"; "rows are deleted when their check is disabled or soft-deleted; no history is kept here"). |
| FK-38 | `agent_jobs.check_id` | NULLABLE | `monitoring_checks(id)` | **SET NULL** | Jobs survive, check link nulled. |
| FK-39 | `alerts.check_id` | NULLABLE | `monitoring_checks(id)` | **SET NULL** | Alerts survive, check link nulled. |
| FK-40 | `alert_rules.check_id` | NULLABLE | `monitoring_checks(id)` | **RESTRICT** | Check delete blocked while a check-scoped rule exists. See §5. |
| FK-41 | `incidents.check_id` | NULLABLE | `monitoring_checks(id)` | **SET NULL** | Incidents survive, check link nulled. |

Group 5 tally: RESTRICT 1 / SET NULL 4 / CASCADE 1.

### Group 6 — Agent-owned rows (`agents(id)`): FK-42..FK-45

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-42 | `monitoring_results.agent_id` | NULLABLE | `agents(id)` | **SET NULL** | Results survive, agent link nulled (per M-11). |
| FK-43 | `agent_tokens.agent_id` | NULLABLE | `agents(id)` | **CASCADE** | Tokens deleted with their agent, per §6.9. CASCADE alone does not write the per-token revocation audit row — the purge procedure (D-PURGE-1) writes it. |
| FK-44 | `agent_jobs.agent_id` | NULLABLE | `agents(id)` | **SET NULL** | Jobs survive, agent link nulled. |
| FK-45 | `audit_logs.agent_id` | NULLABLE | `agents(id)` | **SET NULL** | Audit rows survive, agent link nulled (per M-11). |

Group 6 tally: SET NULL 3 / CASCADE 1.

### Group 7 — Job-owned rows (`agent_jobs(id)`): FK-46..FK-47

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-46 | `monitoring_results.job_id` | NULLABLE | `agent_jobs(id)` | **SET NULL** | Results survive, job link nulled. |
| FK-47 | `monitoring_schedules.last_job_id` | NULLABLE | `agent_jobs(id)` | **SET NULL** | Schedule survives, last-job pointer nulled. |

Group 7 tally: SET NULL 2.

### Group 8 — Incident- and rule-owned rows: FK-48..FK-49

| FK | Child table.column | Nullability | References | Decided rule | Decided behaviour |
|---|---|---|---|---|---|
| FK-48 | `alerts.alert_rule_id` | NULLABLE | `alert_rules(id)` | **SET NULL** | Alerts survive, rule link nulled (per M-11). |
| FK-49 | `alerts.incident_id` | NULLABLE | `incidents(id)` | **SET NULL** | Alerts survive, incident link nulled. |

Group 8 tally: SET NULL 2.

## §3 — Tally and verification

| Rule | Count | FK IDs |
|---|---|---|
| RESTRICT | 21 | FK-01, FK-02, FK-03, FK-04, FK-05, FK-06, FK-07, FK-08, FK-09, FK-10, FK-11, FK-12, FK-13, FK-15, FK-17, FK-24, FK-30, FK-31, FK-34, FK-35, FK-40 |
| SET NULL | 24 | FK-14, FK-16, FK-19, FK-20, FK-21, FK-22, FK-23, FK-26, FK-27, FK-28, FK-29, FK-32, FK-33, FK-36, FK-38, FK-39, FK-41, FK-42, FK-44, FK-45, FK-46, FK-47, FK-48, FK-49 |
| CASCADE | 4 | FK-18 (memberships deleted with their user), FK-25 (preferences deleted with their user), FK-37 (schedule row deleted with its check), FK-43 (tokens deleted with their agent) |
| **Total** | **49** | **21 + 24 + 4 = 49** |

Group tallies: FK-01–16 RESTRICT 14 · SET NULL 2; FK-17–25 RESTRICT 2 · SET NULL 5 · CASCADE 2; FK-26–29 SET NULL 4; FK-30–35 RESTRICT 4 · SET NULL 2; FK-36–41 RESTRICT 1 · SET NULL 4 · CASCADE 1; FK-42–45 SET NULL 3 · CASCADE 1; FK-46–47 SET NULL 2; FK-48–49 SET NULL 2. All reproduce the tally recorded in OWNER_RESPONSES_57.md (re-added from file 02's recommended-option lines).

**Verification performed for this matrix (Wave 3C, 29 Nov 2026):**

1. Every FK-01..FK-49 appears exactly once in §2 above (49 rows; script-extracted from OWNER_RESPONSES_57.md `### FK-nn` headings — 49 headings found, 49 "Chosen option" lines found, 0 missing).
2. The tally re-added from the extracted chosen-option lines reproduces RESTRICT 21 / SET NULL 24 / CASCADE 4 = 49.
3. Table/column/nullability cross-checked against the Phase 4 Execution Register task headings (P4-T33..P4-T81): 49/49 match, with one wording-only difference — FK-37: OWNER_RESPONSES_57.md and DB §6.8 state "NOT NULL UNIQUE"; the register heading (P4-T69) states "NOT NULL" and omits UNIQUE. The column is NOT NULL under both wordings; the matrix records the fuller "NOT NULL, UNIQUE". No rule is affected. [Flag P5-T94, 29 Nov 2026 (final-audit F-R2): the P4-T69 heading now reads "NOT NULL UNIQUE" — aligned in this round; this item's "states NOT NULL" wording is stale.]
4. Corrected in Phase 5 (P5-T84, 29 Nov 2026): Decision Round file 04 §2 intro mislabelled the four CASCADE rows with stale FK numbers ("FK-20 schedules, FK-24 agent tokens, FK-49 user preferences" plus "FK-03 memberships"). The correct mapping, followed throughout this matrix, is **FK-37 schedules, FK-43 agent tokens, FK-25 user preferences, FK-18 memberships** (file 04 §2 table and Appendix A tally agree; this matrix §2 states the correct mapping in its intro and its §2 tables). The stale labels appear nowhere as a rule in this matrix — they are quoted here only as the record of the file-04 error that P5-T84 corrected in file 04 §2.

## §4 — Cross-cutting FK decisions (all DELEGATED DECISIONS, 29 Nov 2026 17:21)

### D-ORG-1 — Org purge vs retention: (a) Retention wins

When a soft-deleted org is purged at 90 days, **retention wins** — the org purge waits for the longest retention (up to 400 days for daily usage rows). A soft-deleted org stops all monitoring immediately (`deleted_at` set); its hard deletion completes only when the last retained row for that org ages out. This is the decision the 49 per-table rows assume: RESTRICT on FK-05/FK-12/FK-15 (and by the same logic FK-10, FK-31/FK-35) is what makes "retention wins" true. If D-ORG-1 were overruled to (b) 90-day purge overrides retention, FK-05, FK-12 and FK-15 change to procedure-driven explicit delete at day 90 (and by the same logic FK-10 and FK-31/FK-35), and the overruling must state whether open-incident evidence is excepted, since (b) contradicts A-2 ("open incidents never deleted") for any org with an open incident at day 90. DB §6.2 (90-day purge of "all their tenant rows") and DB §10.1 (365d/400d retentions) are irreconcilable as written — one of them must yield; this decision makes retention yield nothing and the 90-day purge wait.

Retention windows behind this decision (A-2, approved 28 Nov 2026; DB §10.1): raw results 7d initially; hourly aggregates 90d; daily summaries 365d; resolved incidents 365d; open incidents never deleted; resolved alerts 180d; `agent_jobs` completed 30d; `agent_tokens` 30d; soft-deleted `alert_rules`/`agents`/`memberships` 90d; `audit_logs` 365d with `ip_address` nulled at 90d; `usage_metrics` hourly 30d / daily 400d. Audit retention (365d) itself is REOPENED under B-13/OD-29 (privacy review first) — the retention figure is conditional; the FK rules in §2 do not depend on the figure.

### D-RULE-1 — Alert-rule scope on parent delete: (a) RESTRICT

For FK-34 (`alert_rules.target_id`) and FK-40 (`alert_rules.check_id`): **RESTRICT**. Target delete is blocked while a target-scoped rule exists; check delete is blocked while a check-scoped rule exists; the rule must be retargeted or deleted first. The two FKs may differ (the owner answers each); in this delegated outcome both are RESTRICT. See §5 for why bare SET NULL is excluded.

### D-PURGE-1 — Purge procedure + write budget: (a) Confirm as a Phase 4 design-start deliverable

The purge procedure (order, resumability, failure handling, audit rows for credential/channel deletions) + the Phase 7 purge test (M-11) + the purge write budget in the quota manager are all specified at Phase 4 design start, alongside the DDL. The matrix alone, without the procedure and the test, does not close G-3 in any meaningful sense — it only records intentions. The procedure draft is `PURGE_PROCEDURE_DRAFT.md` (P4-T85); the test is specified as T-PG-01..T-PG-05 in the Phase 4 test suite spec (P4-T13 §B.7) — PLANNED, NOT RUN, Phase 7 only. Purge write-budget figures are PROVISIONAL until S-11 reports (see the purge draft §7).

### D-JOB-1 — Jobs backing an open incident: (a) Pin jobs

A job (and its `result_summary_json`) backing an open incident is **pinned like its result rows, until 7 days after resolution** (mirroring Retention §5.4 / B-R1). This is a retention-rule addition, not an FK change: the org purge (and the target/check/agent purge orders) must respect the pin. Jobs not tied to an open incident delete on the flat 30-day rule (DB §6.11), unchanged. Carried verification note: no source states whether `result_summary_json` can contain target addresses, probe payloads, or other sensitive content — if it can, this pinning rule must be revisited alongside OD-29 (privacy review).

## §5 — FK-34 / FK-40 consistency note (alert-rule scope)

This is the safety-critical issue of the whole matrix. It is not a data-loss question; it is a **scope** question, and scope here is authorisation-adjacent: an alert rule decides which measurements turn into alerts and notifications, and for whom. An `alert_rules` row has two nullable scope columns: `target_id` — null means the rule "applies to **all targets of the organization**"; `check_id` — null means the rule "applies to **all checks of the matching type** on the target(s)" (DB §6.13). A null in either column is therefore **not** "no scope" — it is the **widest** scope. That is what makes bare SET NULL dangerous here and nowhere else in the matrix: in every other SET NULL row, nulling a link only loses attribution or grouping; here, nulling a link **changes what the rule does**.

- A rule scoped to one target, if its target is deleted and the FK is bare SET NULL, becomes org-wide and fires alerts (and Telegram/browser-push notifications) on every target, at the rule's severity, through the rule's channels.
- A rule scoped to one check, if its check is deleted and the FK is bare SET NULL, applies to all checks of that type.

RESTRICT is the decided rule (the delete is blocked until a human retargets or deletes the rule); SET NULL + auto-disable (`enabled = 0` in the same operation) is the only safe alternative; CASCADE loses the config; **bare SET NULL must never be adopted on its own**.

**Consistency statement (delegated outcome):** FK-34 = RESTRICT, FK-40 = RESTRICT, D-RULE-1 = (a) RESTRICT. All three agree. **This closes the open inconsistency-handling question for this delegated outcome** — there is no inconsistent pair to handle. **If the owner later overrules any one of the three, consistency must be re-checked** — and the handling mechanism for an inconsistent FK-34/FK-40 vs D-RULE-1 answer pair remains an open question for the coordinator (Decision Round file 01 §A.2 / §E item 2; file 06 §10 item 5): no source states which answer wins, who re-asks, or whether the matrix is held. No mechanism is invented here.

Related deliberate asymmetry, recorded: the three audit FKs differ on purpose — FK-14 (`audit_logs.organization_id`) and FK-45 (`audit_logs.agent_id`) are SET NULL per M-11, while FK-24 (`audit_logs.user_id`) is RESTRICT per DB §6.1 ("`audit_logs` rows keep the `user_id` but no personal data"). If FK-24 or FK-45 is overruled, re-record whether the asymmetry still holds. The non-FK references `agents.revoked_by_user_id` and `alerts.acknowledged_by_user_id` still need their handling confirmed with the FK-24 answer (carried as an open confirmation, not decided here).

## §6 — Overruling

- **F-4 is the owner's own answer.** If the owner later changes it, FK-01..FK-49 must be re-checked against the new governing position, because every per-table rule in this matrix was adopted under (c) audit scoped policy.
- **Every other row is a delegated decision.** The owner may overrule any of them at any time. Overruling one decision affects only what its entry's "Owner may overrule" note in OWNER_RESPONSES_57.md states; the rest of this matrix stands. Where overruling one decision would break consistency with another (FK-34 / FK-40 / D-RULE-1; FK-05 / FK-12 / FK-15 / D-ORG-1), the entry says so explicitly — re-check the pair together, do not overrule one half silently.
- **Bare SET NULL for FK-34 or FK-40 must not be adopted under any overruling** (see §5). Overruling FK-05, FK-12 or FK-15 alone contradicts D-ORG-1 (a) retention wins — the two must be re-checked together.
- A-22-PLACE (B-AI1 stays mandatory) and A-16 (approved narrow wording "(diagnostic evidence of an unresolved incident)" stands) are recorded in OWNER_RESPONSES_57.md §A.3; they are not FK rules and make no change to this matrix. A-23-PLACE (B-AI2+B-AI3 move to Section B / Phase 6) is applied to the Decision Register §9.1/§9.2 by Wave 3C; it makes no change to this matrix.

## §7 — What this matrix does not do

- It does not write, approve, or execute any migration. No `ON DELETE` clause is added to any schema by this document.
- It does not close G-3 (see header) and does not re-grade any gate.
- It does not settle the purge write-budget figures (PROVISIONAL until S-11; see `PURGE_PROCEDURE_DRAFT.md` §7) or the audit-retention figure (REOPENED under B-13/OD-29).
- It does not decide the 21 measurement asks (§B) or the 8 future-phase asks (§C) in OWNER_RESPONSES_57.md — all stay OPEN.

— End of Approved FK Deletion Matrix —
