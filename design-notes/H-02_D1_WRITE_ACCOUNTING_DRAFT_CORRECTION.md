# H-02 — D1 Write Accounting: DRAFT CORRECTION (design-only)

**Step:** WS-4 / A4-2 → P4-T07 (also carried in the quota manager design, P4-T07 §8.1)
**Date:** 29 November 2026
**Status:** DRAFT CORRECTION (amendment document). It does **not** edit the Phase 3 files. Adoption needs owner acceptance O-1.
**Source:** Hardening H-02 (Database Design §11.1–§11.2; Free-Tier §3.2–§3.3; Engine §7.1–§7.2); D1Cap §4.2–§4.4 (recomputed ceilings: P=312, P+D=156, I=39, I+D≈19 cloud targets at 5-min); Hardening §8 O-1.
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. What this document is

An amendment draft: old text → new text per clause, for DB §11.1. It changes text and numbers, not behaviour. No migration, no code, no production change. Until O-1 accepts it, the Phase 3 text stands as written and this draft is only a proposal.

---

## 1. The defect (H-02, stated)

DB §11.1's write-cost table is internally inconsistent and omits costs that change every derived ceiling:

1. It counts a cloud-probe check as **1 write** (one `monitoring_results` INSERT) while admitting an agent check costs **2 writes** (result + job status update) — thereby admitting the job row costs a write while silently dropping the schedule UPDATE from the cloud figure. A cloud check also updates a schedule row every run.
2. It says "Deletes are not counted as writes in the same way" (DB §11.1, rollup row) — **false** under Cloudflare D1 pricing: INSERT, UPDATE and DELETE all count as rows written; index maintenance adds rows written.
3. It never states the **500 MB maximum per D1 database** as a constraint (5 GB is the per-account total — a ~10× looser number).
4. Its derived ceilings (347/260/130/200/277) inherit all three errors.

---

## 2. Clause-by-clause correction (old text → new text)

### 2.1 Cloud check cost

| | Old text (DB §11.1) | New text (draft) |
|---|---|---|
| Cloud-probe check (scheduled) | "1 — One `monitoring_results` insert. No `agent_jobs` row — cloud checks do not go through the job queue." | "**2** — One `monitoring_results` INSERT + one `monitoring_schedules.next_run_at` UPDATE. The dispatcher sets `next_run_at = now + interval` on every run; an UPDATE counts as a row written." |

### 2.2 Agent check cost

| | Old text (DB §11.1) | New text (draft) |
|---|---|---|
| Agent check (scheduled) | "2 — One `monitoring_results` insert + one `agent_jobs` status update (claim and completion are updates to the same row, not new rows)." | "**5** — job INSERT + claim UPDATE + completion UPDATE + result INSERT + schedule UPDATE; **4 on the most generous reading** (if the claim and completion updates are counted as one logical write — they are two UPDATE statements against the same row and each counts). 'Updates to the same row, not new rows' is true and irrelevant: an UPDATE counts as a row written." |

Per-statement derivation (D1Cap §4.2):

| Step (agent check) | Statement | Rows written, Model P (logical) | Rows written, Model I (index-aware) |
|---|---|---|---|
| 1 | Dispatcher INSERTs one `agent_jobs` row | 1 | 5 (1 + 4 indexes) |
| 2 | Agent claims: UPDATE `agent_jobs` (status, agent_id, lease, claimed_at) | 1 | 4 (1 + 3 index entries) |
| 3 | INSERT one `monitoring_results` row | 1 | 6 (1 + 5 index entries) |
| 4 | Completion: UPDATE `agent_jobs` (status, completed_at, summary) | 1 | 3 (1 + 2 index entries) |
| 5 | Dispatcher sets `monitoring_schedules.next_run_at` | 1 | 2 (1 + 1 index entry) |
| **Total per agent check** | | **5** (4 most generous) | **18** (range 15–18) |

Per-statement derivation (cloud check, D1Cap §4.2):

| Step (cloud check) | Statement | Model P | Model I |
|---|---|---|---|
| 1 | Dispatcher reads due schedule rows (indexed scan) | 0 (reads only) | 0 |
| 2 | Dispatcher sets `monitoring_schedules.next_run_at = now + interval` | **1** (DB §11.1 counts 0 — the omission) | **2** (1 row + 1 index entry) |
| 3 | Cloud probe executes (fetch — no D1) | 0 | 0 |
| 4 | INSERT one `monitoring_results` row | 1 | 6 (1 row + 5 index entries) |
| **Total per cloud check** | | **2** | **8** |

### 2.3 Rollup-delete cost at steady state

| | Old text (DB §11.1) | New text (draft) |
|---|---|---|
| Rollup (hourly) | "~1 per (target, check, hour). Deletes are not counted as writes in the same way, but the rollup is budgeted as 1 write per aggregate row." | "Rollup INSERT ~1 per (target, check, hour) **plus** the delete cost of the rows it summarizes: at steady state deletes/day ≈ inserts/day, so every stored row costs ~2× its insertion cost (once to write, once to delete). The false sentence 'Deletes are not counted as writes in the same way' is struck: INSERT, UPDATE and DELETE all count as rows written under D1 pricing, and index maintenance adds rows written on each. Shortening raw retention from 14 days to 7 days does **not** reduce delete cost — it only moves the delete wave earlier; it reduces *storage*, not *writes*." |

### 2.4 The 500 MB per-database cap

| | Old text | New text (draft) |
|---|---|---|
| Storage constraint | DB §11.1/§11.4 cite "5 GB total storage" (per-account total) as the storage figure; DB §11.4 concludes "The 5 GB ceiling is not a Phase 3 risk". | "**500 MB maximum per D1 database** is a first-class constraint (5 GB is the per-account total across up to 10 databases). At the ~300 B/row estimate (unmeasured, U3), the raw 14-day window alone exceeds 500 MB at ~254 targets (row only) / ~169 targets (@450 B effective) / ~127 targets (@600 B effective); at 7-day raw retention the ceilings are ~367 / ~244 / ~183 targets. Storage binds before writes do at the 347-target point under every row-size case with 14-day retention. Sharding across databases raises the storage ceiling toward 5 GB but does nothing for the account-wide write cap — sharding is a storage lever only." |

### 2.5 Heartbeat and alert rows (unchanged, restated for completeness)

- One agent heartbeat: 0 or 1 writes (Worker reads the agent row and writes only if > 5 minutes since the last stored heartbeat or the status changed — at most 288 writes/day/agent at the 60 s cadence, typically far fewer). Unchanged by this correction.
- One alert firing: 1–2 writes (one `alerts` upsert + optionally one `incidents` update; deduplicated). Unchanged.
- One audit event: 1 write. Unchanged.
- Usage counter increment: 1 per period per metric (upserts to the open period row). Unchanged.

---

## 3. Re-derived ceiling table (D1Cap §4.3)

Budget: 100,000 rows written/day, less a 10,000-row/day reserve for users, audit, alerts, incidents, usage counters and config changes → **90,000 rows/day available for measurements** in the "realistic" rows. "Theoretical" rows use the full 100,000 with zero reserve.

| Model | Rows/check (cloud) | Rows/check (agent) | Cloud targets, theoretical (100k, no reserve) | Cloud targets, realistic (90k) | Agent targets, realistic (90k) |
|---|---|---|---|---|---|
| **Blueprint 347** (1 row/check, nothing else) | 1 | — | **347** | — | — |
| **P — Phase 3 model** (1 cloud / 2 agent, no deletes) | 1 | 2 | 347 | **312** | **156** |
| **P-corrected** (2 cloud / 2 agent: schedule UPDATE counted) | 2 | 2 | 173 | 156 | 156 |
| **I — Index-aware** (8 cloud / 18 agent, no deletes) | 8 | 18 | 43 | **39** | **17** |
| **P+D — Phase 3 + steady-state deletes** | 2 eff. | 4 eff. | 173 | 156 | 78 |
| **I+D — Index-aware + steady-state deletes** | 16 eff. | 36 eff. | 21 | **~19** | **~8** |

Reading: **347 survives only in the single most optimistic cell.** Correcting one omission (the schedule UPDATE) halves it to 173. Counting indexes divides it by 8 to 43. Counting the deletes the retention policy itself mandates divides it again to ~19. The honest statement is the range **~19–312 cloud targets at a 5-minute interval**, with the true value decided by Spike S-11. Until S-11 measures it, publish only the conservative end of the range as the planning figure: **~20 cloud targets at 5-min as the launch planning figure** (D1Cap §0).

---

## 4. What this correction does not do

- It does not edit DB §11.1 or any Phase 3 file.
- It does not adopt a ceiling as a product limit. No ceiling in §3 is presented as a product limit; the only planning figure published is the conservative ~20 cloud targets @ 5-min, stated with its condition (until S-11 reports).
- It does not settle the index multiplier: whether D1 counts index entries as rows written is itself part of what S-11 measures (P4-T111, measurements (a)–(h)). Both models are carried until then; the quota manager budgets for the worse model (Model I).

---

## 5. Adoption

Adoption needs owner acceptance **O-1** (Hardening §8). Until O-1 is answered, this draft is a proposal: the quota manager design (P4-T07) references it and budgets for the worse model, but the Phase 3 documents stand as written.

---

## Traceability

| Draft clause | Source section |
|---|---|
| §2.1 cloud check = 2 writes | D1Cap §4.2; DB §11.1 (defect); DB §6.8 (`next_run_at` UPDATE) |
| §2.2 agent check = 5 writes (4 most generous) | D1Cap §4.2; DB §11.1; DB §6.11 |
| §2.3 rollup-delete cost, "deletes count" correction | D1Cap §4.4; DB §11.1 (false sentence); DB §10.2 |
| §2.4 500 MB per-database cap | D1Cap §5; DB §11.4 (5 GB account figure corrected) |
| §3 re-derived ceilings | D1Cap §4.3 |
| Planning figure ~20 cloud targets @ 5-min | D1Cap §0, §9.2 |
