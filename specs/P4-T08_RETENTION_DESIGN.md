# P4-T08 — Retention Design

**Task:** P4-T08 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN DOCUMENT ONLY. No retention sweep runs in Phase 4; no row deleted; no purge executed.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E; A-2 approved) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Sources:** Phase 3 Database Design §10 (retention, aggregation, deletion); Pre-Phase 4 Retention Policy Recommendation §5; Phase 3 Free-Tier Analysis §7.4; Phase 3 Monitoring Engine §4.5; Phase 4 Execution Register P4-T08, P4-T85, P4-T86, P4-T112; Phase 4 Test and Acceptance Plan (T-PG-01–T-PG-05, Phase 7).
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. The approved policy (A-2)

| Tier | Retention | Mechanism |
|---|---|---|
| **(1) Raw detailed results** (`monitoring_results`, `granularity='raw'`) | **7 days initially** | Hourly rollup job; then delete |
| **(2) Aggregated hourly results** (`granularity='hourly'`) | **90 days** | Daily rollup job; then delete |
| **(3) Daily summaries** (`granularity='daily'`) | **365 days** | Delete after 365 days |
| **(4) Incident records** (`incidents`) | **365 days after resolution; open incidents never deleted** | Hard delete after 365 days resolved; pinning rule §3 |

All other rows adopt the Phase 3 Database Design §10.1 figures unchanged (§4 below).

**Conflict recorded, not hidden:** DB §10.1/§10.2 as written say raw **14 days**, and the Retention Policy Recommendation (§5.1) recommends 14 days conditional on the §5.2 measurement gate (S-10 ≤ 1,000 B/row, with automatic fallback to 7 days if the gate fails). The **approved initial window is 7 days** (A-2, per the register). This design implements 7 days initially. The 14-day figure is **not** adopted here — the 14-day upgrade is a separate task (P4-T112, §6). The DB §10.2 text ("raw 14 days") is therefore not followed by this design; the discrepancy is recorded here so the build does not silently follow the wrong number.

---

## 1. Raw results: 7 days (tier 1)

- `monitoring_results` rows with `granularity='raw'` are retained **7 days** from `measured_at` (when the measurement was taken), not `created_at`.
- After 7 days, the hourly rollup job (§5) summarizes them into `hourly` rows and deletes the summarized raw rows.
- **Why 7 days initially:** the owner's 7-day baseline (A-2); the Free-Tier §7.4 proposal; D1Cap §5.3 — 7-day raw retention is *necessary, not optional*, at any scale above ~170 targets for the 500 MB per-database cap (at 14 days, the raw window alone exceeds 500 MB at ~169 targets @450 B effective; at 7 days the ceiling is ~244 targets). Shortening raw retention reduces *storage*, not *writes* — the delete cost is unchanged, only the delete wave moves earlier (D1Cap §4.4; P4-T07 §7).
- At launch scale the storage difference between 7 and 14 days is small (50 MB, 1% of the cap); at full reserve it is 168 MB (3.4%). The UX gain of 14 days (two weekly cycles, week-on-week comparison, covering a 10-day absence) is real but is **not** the approved initial window — it is the P4-T112 upgrade (§6).

## 2. Hourly aggregates: 90 days (tier 2)

- `monitoring_results` rows with `granularity='hourly'` are retained **90 days**.
- One `hourly` row per (target, check, hour) with `value_json` holding `{min, median, p95, max, mean, samples, success, uptime_pct}` and `sample_count` = number of raw rows summarized (DB §10.2).
- After 90 days, the daily rollup job summarizes them into `daily` rows and deletes them.
- Aggregation is **lossy by design and disclosed**: hourly rows keep distribution statistics, not individual samples; the UI labels aggregated history as such and never presents an hourly median as a single measured sample (DB §10.2).

## 3. Daily summaries: 365 days (tier 3)

- `monitoring_results` rows with `granularity='daily'` are retained **365 days**, then deleted.
- Daily rollup groups `hourly` rows older than 90 days by (target, check, day) and inserts one `daily` row per group.

## 4. Incidents and evidence (tier 4)

### 4.1 Resolved incidents: 365 days

- Resolved `incidents` rows are kept **365 days** after resolution, then hard-deleted (they feed availability/SLA reports).

### 4.2 Open incidents are never deleted

- **Open incidents are never auto-deleted.** No retention sweep, rollup, or purge may delete, aggregate away, or close an open incident (DB §6.14; Engine §4.5; Retention §5.4 rule 3).

### 4.3 Evidence materialised at creation

- **Mandatory, independent of the raw window** (Retention §5.4 rule 1): when an incident is created, its `evidence_json` MUST contain the actual first-failure measurement values (not only result IDs) — the field exists (DB §6.14); this design makes populating it mandatory. Without this, a resolved incident older than the raw window has no surviving evidence.
- The same rule applies to `alerts.evidence_json` (Blueprint §15 shape: baseline, current value, samples, source, method): an alert without evidence is not created (API §7.10).

### 4.4 Pinning rule (result rows)

- **Pin open incidents:** the rollup job must never delete a raw row referenced by an *open* incident's failing-results list. Pinned rows are deleted **7 days after the incident resolves** (by which time their values are in `evidence_json` and their statistics are in the hourly aggregates) (Retention §5.4 rule 2).
- Retention cutoffs use `measured_at`, not `created_at`. All times are UTC in storage.

### 4.5 D-JOB-1 pinning gap — RECORDED, NOT CLOSED [DECIDED (a) 29 Nov 2026 — see annotation below; original heading preserved as history]

> **D-JOB-1 (P4-T86, BLOCKED — OWNER DECISION REQUIRED):** A-2/B-R1 pin *result* rows backing an open incident; DB §6.11 hard-deletes `agent_jobs` 30 days after completion with **no pinning rule** — that is the gap. Without pinning, an incident open longer than 30 days loses its agent-side record before it is even resolved. The recommended option is (a) pin jobs (and their `result_summary_json`) until 7 days after resolution, mirroring Retention §5.4; option (b) is no pinning — jobs hard-delete 30 days after completion even for open incidents. Related rows FK-38/FK-44/FK-46/FK-09/FK-32 must respect the pin (org purge included). Pinning is a retention-rule addition, not an FK change.

This design **records the gap and does not close it**. The retention sweeper design in §5 must not be written as if job pinning existed: until D-JOB-1 is answered, the sweeper's job-deletion rule is exactly DB §6.11 as written (completed jobs hard-deleted after 30 days), and the loss of agent-side records for incidents open longer than 30 days is a known, disclosed consequence. No pinning rule is adopted here.

> **Phase 5 annotation — 29 Nov 2026 (P5-T52, Step 4): D-JOB-1 DECIDED (a) — pin jobs.** The gap recorded above is closed by decision, not by rewriting this section: D-JOB-1 was decided (delegated decision under the owner delegation 29 Nov 2026 17:21) as option (a) — a job (and its `result_summary_json`) backing an open incident is pinned like its result rows, until 7 days after resolution (mirroring Retention §5.4). The "BLOCKED — OWNER DECISION REQUIRED" wording and the "records the gap and does not close it" sentence above are preserved as history — they describe the state when this spec was written. Implemented in `backend/src/retention.mjs` (`isJobPinned`, "D-JOB-1 (a) PIN JOBS"), `docs/APPROVED_FK_DELETION_MATRIX.md` (§D-JOB-1), and `docs/PURGE_PROCEDURE_DRAFT.md` (§1 decision table, §5 pinning). The sweeper's job-deletion rule is therefore the flat 30-day rule (DB §6.11) EXCEPT pinned jobs, which are skipped until 7 days after resolution. Related rows FK-38/FK-44/FK-46/FK-09/FK-32 must respect the pin (org purge included).

---

## 5. Other data (adopted unchanged from DB §10.1)

| Data | Retention | Mechanism |
|---|---|---|
| Resolved alerts (`alerts`) | 180 days | Hard delete |
| Audit logs (`audit_logs`) | **UNAPPROVED — OD-29 reopened (P4-T134); Phase 3 text 365 days recorded, not adopted** | — (see P4-T12) |
| Completed agent jobs (`agent_jobs`) | 30 days | Hard delete — D-JOB-1 gap (§4.5) [Phase 5 annotation 29 Nov 2026 (P5-T52): D-JOB-1 DECIDED (a) — pin jobs (and `result_summary_json`) backing an open incident until 7 days after resolution; pinned jobs excepted from the 30-day hard delete (§4.5)] |
| Expired/revoked/used agent tokens | 30 days | Hard delete |
| Usage metrics (`usage_metrics`) | Hourly 30 days; daily 400 days | Hard delete |
| Soft-deleted orgs / agents / rules / memberships | 90 days, then hard delete/purge | Purge; audit logs keep their own retention |
| User deletion | 30-day grace, then anonymize | DB §6.1 |
| `audit_logs.ip_address` | Nulled at 90 days (Phase 3 text, DB §6.16 — recorded, not adopted as policy while OD-29 is open) | Nulling sweeper |

---

## 6. Cleanup schedule (Retention §5.5, designed — not run)

| Job | Cadence | What it does | Budget rule |
|---|---|---|---|
| Hourly rollup | Every hour, inside the dispatcher Worker (DB §10.2) | Reads `raw` rows older than the raw cutoff, groups by (target, check, hour), inserts one `hourly` row per group, deletes the summarized raw rows | Batched deletes, ≤ 1,000 rows per invocation; checks `usage_metrics` before each batch and stops if the write budget is under pressure; counts audit-logged |
| Daily rollup | Daily, **02:00–04:00 Asia/Dhaka** (low-traffic window) | Rolls `hourly` rows older than 90 days into `daily` rows; deletes `daily` rows older than 365 days, resolved alerts older than 180 days, resolved incidents older than 365 days, completed jobs older than 30 days | Same batching; never runs during a quota-critical window (DB §15.2 principle) |
| IP nulling sweeper | Daily, with the daily rollup | Sets `audit_logs.ip_address = NULL` where older than 90 days | — |
| Token / soft-delete sweeper | Daily, with the daily rollup | Hard-deletes expired tokens (30d) and soft-deleted rows (90d) | — |
| Quota-pressure early aggregation | On trigger only (Free-Tier ladder step 4: write budget crosses 90%) | Runs the rollup immediately; raw window shortens for the day | **User notice required** — retention state shown in Settings (Free-Tier §7.4); never deletes incident-pinned rows (§4.4) |

**Purge write budget:** deletes count as rows written (P4-T07 §7). The rollup/purge jobs are quota-counted: the quota manager must budget for the worse model (Model I) until S-11 reports, the purge must meter its own writes (`meta.rows_written` per invocation), and the purge must be spread across days or reserve purge headroom so a single purge cannot throttle live monitoring. The purge procedure itself is P4-T85 (BLOCKED — OWNER DECISION REQUIRED, D-PURGE-1); no purge is designed here beyond the budget constraint carried in P4-T07.

---

## 7. The 14-day upgrade is separate (P4-T112)

- **No automatic upgrade.** The raw window does not move from 7 to 14 days on any passing gate, any measurement, or any schedule.
- P4-T112 requires **both**: (a) S-10 proves mean bytes/row ≤ **1,000 B/row** (Retention §5.2 gate: at B = 1,000, raw 14d at full reserve is 1.12 GB — 22% of cap; if B > 1,000, the raw window stays 7 days with no new owner decision needed — that fallback rule itself needs owner approval as part of the policy); **and** (b) a **new owner approval** after S-10 reports.
- Until both conditions are met, the approved window is 7 days. This design implements 7 days and states the upgrade path only.

---

## 8. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| D-JOB-1 (P4-T86) | Job pinning gap: `agent_jobs` backing open incidents have no pinning rule; incidents open > 30 days lose their agent-side record (§4.5) | D-JOB-1 | BLOCKED — OWNER DECISION REQUIRED [Phase 5 annotation 29 Nov 2026 (P5-T52): DECIDED (a) — pin jobs (and `result_summary_json`) until 7 days after resolution; original BLOCKED status preserved as history] |
| P4-T112 | 14-day raw upgrade: needs S-10 ≤ 1,000 B/row AND a new owner approval; no automatic upgrade (§7) | S-10 (P4-T121) + new owner approval | BLOCKED — MEASUREMENT + OWNER DECISION REQUIRED |
| OD-29 (P4-T134) | No audit-log retention figure approved (§5) | OD-29 | OPEN — DEFERRED (privacy review) |
| D-PURGE-1 (P4-T85) | Purge procedure confirmation (order, resumability, failure handling, audit rows) | D-PURGE-1 | BLOCKED — OWNER DECISION REQUIRED |
| S-10 | Mean bytes/row measurement (gates the 14-day upgrade) | S-10 (P4-T121) | BLOCKED — MEASUREMENT REQUIRED |
| S-11 | Per-row delete cost (settles the purge write budget) | S-11 (P4-T111) | BLOCKED — MEASUREMENT REQUIRED |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §0 approved policy (7/90/365/365) | A-2; Retention §5.1 (headline, with the raw window set to the approved 7 days, not the recommended 14) | T-PG-01–T-PG-05 (Phase 7, PLANNED, NOT RUN) |
| §1 raw 7 days | A-2; Free-Tier §7.4; D1Cap §5.3 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §2 hourly 90 days; §3 daily 365 days | DB §10.1–§10.2; Retention §5.1 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §4.1–§4.2 resolved 365 / open never deleted | DB §6.14, §10.1; Engine §4.5 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §4.3 evidence materialised at creation | Retention §5.4 rule 1; DB §6.14; API §7.10 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §4.4 pinning rule (result rows) | Retention §5.4 rule 2 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §4.5 D-JOB-1 gap | Register P4-T86; DB §6.11 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §5 other data | DB §10.1; P4-T12 (audit retention unapproved) | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §6 cleanup schedule | Retention §5.5; DB §10.2, §15.2; P4-T07 §7 | T-PG-01–T-PG-05 (PLANNED, NOT RUN) |
| §7 14-day upgrade separate | Register P4-T112; Retention §5.2 | — (S-10, P4-T121) |

**Test status:** retention behaviour is verified by the Phase 7 purge test spec T-PG-01–T-PG-05 (PLANNED, NOT RUN); no retention sweep runs in Phase 4. 0 PASS claims.

---

## Sources read (29 Nov 2026)

- Phase 3 Database Design §6.11, §6.14, §6.16, §10.1–§10.3, §15.2.
- Pre-Phase 4 Retention Policy Recommendation §1, §3, §5.
- Phase 3 Free-Tier Analysis §7.4; Phase 3 Monitoring Engine §4.5; D1Cap §4.4, §5.3.
- Phase 4 Execution Register P4-T08, P4-T85, P4-T86, P4-T112; Phase 4 Test and Acceptance Plan (T-PG).
