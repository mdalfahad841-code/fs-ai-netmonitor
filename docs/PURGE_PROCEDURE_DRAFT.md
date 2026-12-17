# FS AI NetMonitor — Purge Procedure Draft (P4-T85 / D-PURGE-1)

**Date:** 29 November 2026 (Wave 3C)
**Status:** DRAFT FOR PHASE 7 TESTING. Documentation only. **Not executed and not tested.** No runtime code, no production change, no migration, no D1 database, no deploy, no spike, no email, no purchase. $0 absolute.
**Authority:** D-PURGE-1 decided (DELEGATED DECISION under the owner delegation 29 Nov 2026 17:21): **(a) Confirm as a Phase 4 design-start deliverable** — the purge procedure (order, resumability, failure handling, audit rows for credential/channel deletions) + the Phase 7 purge test (M-11) + the purge write budget in the quota manager are all specified at Phase 4 design start, alongside the DDL. Source: `OWNER_RESPONSES_57.md` §A.2 D-PURGE-1; `PHASE4_EXECUTION_REGISTER.md` P4-T85 (Current status: READY).
**Companion documents:** `APPROVED_FK_DELETION_MATRIX.md` (the 49 decided rules this procedure executes); Phase 4 test suite spec P4-T13 §B.7 (T-PG-01..T-PG-05, the Phase 7 purge test — PLANNED, NOT RUN); P4-T08 Retention Design (retention windows); P4-T07 Quota Manager Design (purge write budget as a design constraint); P4-T12 Audit/Metering Spec (audit rows on every write path).

## §1 — Scope and governing decisions

This draft specifies **how** deletions happen. The matrix states rules; this procedure executes them. Without a specified procedure, RESTRICT rows fail in production exactly as Hardening M-11 predicts: a purge that deletes a parent before its children hits an FK violation part-way, leaves the database growing, and — for credential/channel rows — deletes silently with no audit row.

Governing decisions (all decided 29 Nov 2026; see the matrix §4 for full text):

| Decision | Outcome | Effect on this procedure |
|---|---|---|
| F-4 (OWNER-ANSWERED 17:20) | (c) Audit scoped policy | RESTRICT 21 / SET NULL 24 / CASCADE 4 — the rules this procedure executes. |
| D-ORG-1 (delegated) | (a) Retention wins | A soft-deleted org's hard deletion waits for the longest retention (up to 400d for daily usage rows). The purge never deletes a row inside its approved retention window. |
| D-RULE-1 (delegated) | (a) RESTRICT | FK-34/FK-40: a target/check delete is blocked while a scoped rule exists; the rule must be retargeted or deleted first. The purge never nulls a rule's scope columns as a side effect. |
| D-JOB-1 (delegated) | (a) Pin jobs | Jobs (and their `result_summary_json`) backing an open incident are pinned until 7 days after resolution. The purge/sweeper must respect the pin. |
| A-2 (approved 28 Nov 2026) | Retention package | Raw results 7d initially; hourly 90d; daily summaries 365d; resolved incidents 365d; open incidents never deleted; evidence materialised into `evidence_json` at creation; raw rows backing an open incident pinned until 7 days after resolution. |
| B-R1 (approved 28 Nov 2026) | Incident-evidence rule | Evidence materialised into `evidence_json` at incident creation; raw rows backing an open incident pinned from rollup deletion until 7 days after resolution. |
| M-11 (Hardening) | Purge order + Phase 7 test | Procedure order (null references → delete tokens → delete parent) and a Phase 7 test (run every purge against a database containing retained referencing rows). |
| A-14 (approved 28 Nov 2026) | Matrix requirement | No migration without the matrix. The matrix is now recorded (`APPROVED_FK_DELETION_MATRIX.md`); the migration itself is not approved here. |

Out of scope for this draft: agent local-store eviction (A-16 — active jobs and diagnostic evidence of an unresolved incident must never be deleted from the agent's 10 MB local stores; server-side analogue is D-JOB-1, §5); the 14-day raw-retention upgrade (P4-T112 — needs S-10 ≤ 1,000 B/row AND a new owner approval; no automatic upgrade); audit-retention final figure (REOPENED under B-13/OD-29 — the procedure does not depend on the figure, only on the rule that audit rows survive).

## §2 — Preconditions (before any purge step runs)

1. **Soft-delete first, always.** A purge acts only on a row that is already soft-deleted (org: `deleted_at` set; target/check/rule/agent: soft-deleted per DB §6). There is no purge of a live row. A soft-deleted org stops all monitoring immediately.
2. **Revocation is immediate at soft-delete, not at purge.** **Explicit statement (D-ORG-1 / D-PURGE-1): token/channel revocation happens at soft-delete, not at purge.** Token/channel revocation (the security act) happens when the row is soft-deleted; hard deletion at purge time removes the already-revoked row. **Carried verification note (D-ORG-1):** no source states explicitly that revocation happens at soft-delete rather than at purge — this draft states it as a procedure requirement, and the build must confirm it; if revocation were deferred to purge time, retention-wins (D-ORG-1 (a)) would leave revoked-but-present credentials for up to 400 days.
3. **Retention clock checked first.** The purge computes, per org/target, which retained rows still exist inside their retention windows and deletes nothing inside a window. Under D-ORG-1 (a) this means an org purge may complete in stages over up to 400 days, not in a single day-90 run.
4. **Pins checked first.** Open incidents (never deleted) and their pinned rows — pinned result rows (A-2/B-R1) and pinned jobs (D-JOB-1) — are excluded from every delete step until 7 days after the incident resolves.
5. **Alert-rule scope checked first.** A target/check delete is blocked while a target-scoped (FK-34) or check-scoped (FK-40) rule exists. The purge does not null `alert_rules.target_id` / `alert_rules.check_id` — bare SET NULL there is forbidden (§5 of the matrix). The rule must be retargeted or deleted explicitly first.
6. **Write budget checked first.** The purge estimates its rows-written cost against the provisional budget (§7) and never runs a purge wave that would consume the daily budget and throttle live monitoring. If the estimate exceeds the available budget, the purge splits into smaller waves on later days.

## §3 — Procedure order (the purge steps, in order)

The order is the M-11 order, expanded to the full dependency chain: **null references → delete tokens/credentials (with audit rows) → delete dependent config rows explicitly, children before parents → delete the parent last, only when no referencing child remains.** A bare parent DELETE fails under RESTRICT — that is the design, not a bug: the procedure deletes children explicitly in dependency order.

### Step 1 — Null the nullable references (SET NULL rows)

For the parent being purged, null every nullable FK that points at it, children first. The child rows survive; only the link is nulled. (Which links: FK-14 `audit_logs.organization_id`, FK-16 `user_preferences.organization_id`, FK-19/20/21/22/23 creator/inviter/enroller links, FK-26/27/28/29 project links, FK-32/33 job/alert target links, FK-36/38/39/41 check links, FK-42/44/45 agent links, FK-46/47 job links, FK-48/49 rule/incident links — as applicable to the parent.) Audit rows keep their content (`details_json`, `resource_id`); only the link column is nulled.

### Step 2 — Revoke and delete credential rows, with one audit row each

- Agent tokens (FK-08 org-side; FK-43 agent-side, CASCADE): tokens are hard-deleted; **one audit row is written per token revocation**. CASCADE alone does not write it — the procedure writes it.
- Notification channels (FK-13): channels are hard-deleted immediately with **one audit row per channel deletion** (DB §6.15 makes the channel deletion audit row mandatory).
- Credential rows are never deleted silently and never deleted by a bare CASCADE without the accompanying audit row.

### Step 3 — Delete dependent rows with no independent value (CASCADE rows, executed explicitly)

- Schedule rows (FK-37): deleted with their check (DB §6.8 — "One schedule row per check"; no history is kept here). A schedule row is deleted only after its check is retired, never while the check lives (a dead schedule row dispatching a check that no longer exists is a dispatcher fault).
- Memberships on user hard-delete (FK-18) and preferences on user hard-delete (FK-25): removed with the user row (DB §6.1, §6.18).

### Step 4 — Delete config rows explicitly, children before parents (RESTRICT rows)

In dependency order, after their children are cleared or nulled:

- Memberships (FK-01), projects (FK-02), checks (FK-04, after FK-30 is satisfied), schedules (FK-06, with their checks), agents (FK-07, after FK-42..FK-45 are satisfied), alert rules (FK-11, after FK-48 is satisfied), notification channels (FK-13, with audit rows per Step 2).
- A step that finds a referencing child still present **fails that step, logs, and stops that branch** — it does not force the delete and does not skip the child. The purge is resumable (§6).

### Step 5 — Leave retention-gated rows alone until retention expires

Results (FK-05/FK-31), incidents (FK-12/FK-35), alerts (FK-10), usage rows (FK-15) are **never deleted by a purge step while inside their retention window**. They age out by the retention sweeper on their own clocks (§5). A purge that reaches a retention-gated row leaves it and completes the rest; the org/target hard delete waits (D-ORG-1 (a)).

### Step 6 — Delete the parent last

The parent row (org, target, check, agent, project, user, rule, incident) is hard-deleted only when no referencing child remains — every RESTRICT check passes, every nullable link is nulled, every credential deletion has its audit row. The parent delete is the last statement of the purge, not the first.

## §4 — Per-parent purge orders

### Org purge (`organizations(id)`)

1. Confirm soft-delete (`deleted_at` set ≥ 90 days ago) and monitoring stopped.
2. Null SET NULL org links (FK-14 audit rows, FK-16 org-scoped preferences).
3. Revoke/delete tokens (FK-08) and channels (FK-13) with audit rows each.
4. Delete config children explicitly in dependency order: memberships (FK-01), projects (FK-02, subject to the §6.4 409 rule), targets (FK-03, per target order below), checks (FK-04), schedules (FK-06), agents (FK-07), jobs (FK-09, subject to D-JOB-1 pin), alert rules (FK-11).
5. Leave results (FK-05), alerts (FK-10), incidents (FK-12), usage rows (FK-15) until their retentions expire (up to 400d for daily usage rows); the org row itself is hard-deleted only when the last retained row for that org ages out.
6. Audit rows survive with nulled org link (FK-14); `audit_logs.ip_address` is nulled at 90d by the sweeper (DB §6.16).

### Target purge (`monitoring_targets(id)`)

1. Confirm target soft-deleted; checks stopped.
2. Retarget or delete target-scoped alert rules first (FK-34 RESTRICT — never null the scope).
3. Retire checks (FK-30): checks soft-deleted; their schedules deleted with them (FK-37).
4. Null job/alert target links (FK-32, FK-33).
5. Leave results (FK-31) and incidents (FK-35) until retention expires; open incidents never deleted.
6. Hard-delete the target row last.

### Check purge (`monitoring_checks(id)`)

1. Retarget or delete check-scoped alert rules first (FK-40 RESTRICT — never null the scope).
2. Delete the schedule row with the check (FK-37 CASCADE).
3. Null result/job/alert/incident check links (FK-36, FK-38, FK-39, FK-41).
4. Hard-delete the check row last.

### Agent purge (`agents(id)`)

1. Confirm agent soft-deleted after revocation; 90-day revoked-agent window observed.
2. Delete tokens with the agent (FK-43 CASCADE) with one audit row per token revocation.
3. Null result/job/audit agent links (FK-42, FK-44, FK-45).
4. Hard-delete the agent row last.

### User hard-delete (`users(id)`)

Anonymisation first (DB §6.1): `status` → `suspended` immediately; personal data anonymised after the 30-day grace period; `audit_logs` rows keep the `user_id` but no personal data; memberships removed at anonymisation time. Only on a true hard delete (after anonymisation + retention expiry) do the FK rules fire: ownership must transfer or the sole-owner org soft-deletes first (FK-17 RESTRICT); memberships cascade (FK-18); preferences cascade (FK-25); inviter/creator/enroller links null (FK-19..FK-23); audit rows keep the user link and block the hard delete while they reference it (FK-24 RESTRICT).

### Project delete (`projects(id)`)

DB §6.4: deleting a project sets its targets' `project_id` to NULL (targets survive, ungrouped); checks/results/alerts lose only their grouping (FK-27/28/29 SET NULL). Projects are hard-deleted only when they contain no targets; otherwise the delete is rejected with `409 CONFLICT` (API §12).

## §5 — Retention-respecting rules (per D-ORG-1 (a) retention wins)

| Table (rows) | Retention window | What the purge does |
|---|---|---|
| `monitoring_results` raw | 7 days initially (A-2) | Never deleted by purge inside the window; aged out by the rollup/sweeper. |
| `monitoring_results` hourly | 90 days | Same — aged out by the sweeper. |
| `monitoring_results` daily | 365 days | Same — aged out by the sweeper. |
| `incidents` resolved | 365 days after resolution | Never deleted inside the window; hard-deleted by the sweeper after 365d. |
| `incidents` open | Never deleted | Never deleted by any purge; pinning (§5, D-JOB-1) applies to their evidence. |
| `alerts` resolved | 180 days | Aged out by the sweeper; firing alerts never auto-deleted. |
| `usage_metrics` hourly | 30 days | Aged out by the sweeper. |
| `usage_metrics` daily | 400 days | Aged out by the sweeper; the longest clock — an org purge waits up to 400d. |
| `agent_jobs` completed | 30 days | Hard-deleted after 30d, **except** pinned jobs (§5, D-JOB-1). |
| `agent_tokens` | 30 days (expired/revoked/used) | Deleted with audit rows (Step 2). |
| `alert_rules` / `agents` / `memberships` soft-deleted | 90 days | Hard-deleted after 90d by the purge (Steps 3–4). |
| `audit_logs` | 365 days (figure REOPENED under B-13/OD-29) | Never deleted by a purge; org/agent links nulled (FK-14/FK-45); `ip_address` nulled at 90d by the sweeper. |

**Pinning (D-JOB-1 (a) + A-2/B-R1):** raw result rows backing an open incident are pinned until 7 days after resolution; jobs (and their `result_summary_json`) backing an open incident are pinned until 7 days after resolution. The purge/sweeper applies one rule to both halves of the evidence. Pinned rows are excluded from every delete step until the pin lifts. Carried note: no source states whether `result_summary_json` can contain target addresses, probe payloads, or other sensitive content — if it can, the pinning rule must be revisited alongside OD-29 (privacy review).

## §6 — Resumability, idempotency, failure handling

- **Resumable:** a purge interrupted part-way (invocation killed, budget exhausted, step failure) resumes from where it stopped. Each step is recorded (ordered step log) so the resume point is known.
- **Idempotent:** re-running a completed step changes nothing — a child already deleted is not deleted twice; a link already nulled stays nulled; an audit row already written for a deletion is not written twice.
- **Failure handling:** a step that fails on an FK violation (referencing child still present) logs the failure, retries per the sweeper's failure policy, and alerts — it never forces the delete and never silently skips the child. Repeated failure leaves the database growing rather than corrupt; growth under a stuck purge is a monitored condition, not a silent one.
- **Audit on every write path:** every purge delete writes its audit row (P4-T12 — a write path with no audit row is incomplete). Each audit row is itself an INSERT costing rows written (§7).
- **No bare statements:** a purge is a procedure, not a statement. A bare parent DELETE is expected to fail under RESTRICT; no operator runs one.

## §7 — Purge write budget (PROVISIONAL design constraint)

**Every figure in this section is labelled (PROVISIONAL). The final figures are blocked on S-11 (P4-T111), which has not run — no spike has run and no measurement exists. Nothing in this section is a measurement.**

- D1 rows written, free tier: **100,000/day, account-wide (PROVISIONAL)** — resets 00:00 UTC. Less a **10,000/day reserve (PROVISIONAL)** (users, audit, alerts, incidents, usage counters, config changes) = **90,000/day available for measurements (PROVISIONAL)**.
- Deletes count as rows written (D1 Capacity C2). A RESTRICT-driven purge that deletes children one by one is the most write-expensive purge shape, which is why its cost must be budgeted in the quota manager (P4-T07) before the quota numbers are finalised — otherwise the first real purge can consume the daily write budget and throttle live monitoring.
- Per-row delete cost, two models carried (D1 Capacity A10/A11, C1/C2 — secondary-source claims NOT VERIFIED from official documentation text directly, to be settled by S-11; both models carried):
  - **Model P (PROVISIONAL):** one `monitoring_results` row (5 secondary indexes) = 1 row written; one `agent_jobs` row (4 secondary indexes) = 1 row written.
  - **Model I (PROVISIONAL):** one `monitoring_results` row = 6 rows written; one `agent_jobs` row = 5 rows written.
- Illustrative purge arithmetic (assumptions stated, not measured — PROVISIONAL): deleting 10,000 `monitoring_results` rows = 10,000 (Model P, 10% of budget) or 60,000 (Model I, 60%); 15,000 rows = 15,000 or 90,000 (Model I = 100% of the measurement budget); 16,667 rows = 16,667 or 100,002 (Model I ≈ 100% of the entire account-wide daily budget). One org, 5 targets × 288 checks/day × 7 days raw retention = 10,080 raw result rows = 10,080 or 60,480 rows written (PROVISIONAL).
- **Batching saves zero rows written.** Shortening raw retention from 14 days to 7 days does not reduce delete cost; it only moves the delete wave earlier. At steady state every stored row costs ~2× its insertion cost (PROVISIONAL) (D1 Capacity A11 §4.4).
- Under D-ORG-1 (a) retention wins, an org's deletes are spread over up to 400 days; under the rejected (b) they would land in a single day-90 run — same total rows, different daily concentration against the 100,000/day account-wide budget (PROVISIONAL).
- The quota manager (P4-T07) carries this budget as a design constraint; the provisional quota numbers there (480 write-units/user/day, org cap 20 targets / 1,920 units/day) are likewise provisional until S-11. The purge test T-PG-05 (§8) re-derives the budget from measurement, not from this arithmetic.

## §8 — Phase 7 purge test (PLANNED, NOT RUN)

The purge test is specified in the Phase 4 test suite spec (P4-T13 §B.7) as **T-PG-01..T-PG-05 — specifications written now; they do NOT run in this dispatch, in Phase 4, or against any live database. No database exists to run them against.** Placement: Phase 7 (Roadmap §8.1 deliverable 7.5; §8.3). Dependencies: FK matrix (G-3), purge procedure approval (D-PURGE-1), S-11 measurement of the per-row delete cost.

| Test | What it tests | Pass rule (when run, Phase 7, isolated staging) |
|---|---|---|
| T-PG-01 | Every purge runs against a database containing retained referencing rows | PASS iff every purge completes without an FK violation and without deleting history the retention policy says to keep. |
| T-PG-02 | Purge order (null references → delete tokens → delete parent) | PASS iff the §3 order is followed exactly and no step fails on a referencing child. |
| T-PG-03 | Resumability / idempotency | PASS iff an interrupted purge resumes with no double-delete and no skipped child. |
| T-PG-04 | Audit rows for credential/channel deletions | PASS iff one audit row exists per token revocation and per channel deletion (DB §6.15 mandatory for channels; FK-43 CASCADE alone does not write it). |
| T-PG-05 | Purge write cost metered | PASS iff the measured cost is recorded per invocation (`meta.rows_written`) and the quota manager's purge budget is re-derived from the measurement, not from the provisional arithmetic in §7. |

## §9 — Open / carried items (not closed by this draft)

1. **Revocation timing (D-ORG-1 verification note):** no source states explicitly that token/channel revocation happens at soft-delete rather than at purge. This draft requires revocation at soft-delete (§2 step 2); the build must confirm it.
2. **`result_summary_json` sensitivity (D-JOB-1 verification note):** no source states whether it can contain target addresses, probe payloads, or other sensitive content. If it can, the D-JOB-1 pinning rule must be revisited alongside OD-29 (privacy review).
3. **FK-24 non-FK references:** the handling of `agents.revoked_by_user_id` and `alerts.acknowledged_by_user_id` still needs confirming with the FK-24 answer (open confirmation, not decided here).
4. **P4-T08 Retention Design staleness (flagged, not fixed here):** P4-T08 §5 still describes D-JOB-1 as "BLOCKED — OWNER DECISION REQUIRED". D-JOB-1 was decided 29 Nov 2026 (delegated, (a) pin jobs). The P4-T08 text predates the decision; correcting it is a later documentation pass, not this draft. This draft follows the decided rule.
5. **D-RULE-1 handling question (open for the coordinator):** no source states a mechanism for handling an inconsistent FK-34/FK-40 vs D-RULE-1 answer pair. Closed for the current delegated outcome (all three RESTRICT); revives if the owner overrules any one of the three. No mechanism is invented here.

## §10 — What this draft is not

- It is not executed, not tested, and not a migration. No purge has run against any database; no database exists to run one against.
- It does not close G-3 (which also needs the Phase 7 purge test, §8) and does not re-grade any gate.
- It does not settle any write-budget figure (all PROVISIONAL until S-11) or any retention figure that is REOPENED (audit retention under B-13/OD-29).
- It does not authorise any production action. The first real purge runs only under the Phase 7 test (§8) in isolated staging, after the migration applying the matrix is separately approved.

— End of Purge Procedure Draft —
