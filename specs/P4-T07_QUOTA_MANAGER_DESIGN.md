# P4-T07 — Quota Manager Design

**Task:** P4-T07 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN DOCUMENT ONLY. No quota enforced, no limit published as a guarantee, no production change.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E; A-1 approved, conditional) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Sources:** Phase 3 Free-Tier Analysis §3, §7–§9; Phase 3 Database Design §6.17, §11; Phase 3 Monitoring Engine §7; Pre-Phase 4 D1 Capacity & Quota Analysis (D1Cap) §4–§6, §9; Pre-Phase 4 Fair-Use Policy Proposal §2, §4; Phase 4 Implementation Plan WS-4 steps A4-2 (H-02) and A4-3 (H-03); Phase 4 Test and Acceptance Plan B.5 (T-Q-01–T-Q-07).
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 5,000,000 rows read/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. Provisional-numbers warning — read first

**Every number in §2 is PROVISIONAL.** Final quotas are BLOCKED on S-11 (P4-T111: D1 `meta.rows_written` metering, 8 measurements (a)–(h); decide the 39 vs 312 ceiling). Provisional numbers must never be published as guaranteed limits — not in the UI, not in docs, not to users. They are planning figures for the design only, labelled provisional everywhere they appear.

The provisional figures and their provenance:

| Provisional figure | Value | Provenance |
|---|---|---|
| Per-user daily write budget | **480 write-units/user/day** | Free-Tier §8 ("interval budget"); Fair-Use §2 (budget unit); D1Cap §9.2 |
| Org cap | **20 targets / 1,920 write-units/day** | Fair-Use §4.3 master table (hard cap: 20 targets/org; 1,920 units/org/day = 480 × 4 members max at defaults) |
| Reset | **UTC midnight (00:00 UTC), shown as 06:00 Dhaka** | API §8; D1Cap §9.2 ("the reset is UTC, not Dhaka midnight; the UI must not promise a Dhaka-midnight reset") |
| Launch planning figure (platform) | **~20 cloud targets @ 5-min** | D1Cap §0/§4.3 (conservative end of the ~19–312 range, until S-11 reports) |

**Reset-boundary open point:** Hardening M-13 records a 6-hour disagreement (product reset at Dhaka midnight vs platform reset at 00:00 UTC). This design asserts the UTC-midnight `Retry-After` per API §8 and Cloudflare platform behaviour; the product-reset choice (Roadmap OD-13) remains an open owner decision and is not asserted here.

---

## 1. The `usage_metrics` ledger (DB §6.17)

One row per organization × metric × period × granularity. This is the table the quota manager reads before admitting new work, and the table the usage API returns.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `use_…` |
| `organization_id` | TEXT NOT NULL REFERENCES organizations(id) | |
| `metric_name` | TEXT NOT NULL | `checks_run` \| `rows_written` \| `api_requests` \| `globalping_tests` \| `workers_ai_neurons` \| `agent_heartbeats` \| `quota_snapshot` |
| `period_start`, `period_end` | INTEGER NOT NULL | Epoch ms. Daily rows: UTC day. Hourly rows: UTC hour. |
| `granularity` | TEXT NOT NULL | `hourly` \| `daily` |
| `value` | INTEGER NOT NULL DEFAULT 0 | Counted value for the period. Counters incremented by the Worker that performed the work (single-row upsert per period). |
| `details_json` | TEXT | For `quota_snapshot`: `{"limit":100000,"used":42310,"unit":"rows_written/day","throttled":false}`. For others, breakdowns (e.g. per `check_type`). |
| `created_at` | INTEGER NOT NULL | Append-only in practice; counters updated in place within the open period (the one deliberate exception — a counter row is a ledger balance, not an event). |

Indexes: `UNIQUE(organization_id, metric_name, period_start, granularity)`; `(organization_id, metric_name, period_start)`.
Retention: hourly 30 days, daily 400 days (DB §10.1). Global platform totals computed by summing organizations (no separate global table).

**Quota snapshot rule (DB §6.17):** one `quota_snapshot` row per organization per day, written by the quota manager once per hour, recording the day's consumption against the Blueprint §8 limits (100,000 rows written/day, 5,000,000 rows read/day, 100,000 Worker requests/day, 10,000 Workers AI Neurons/day — the last VERIFY AT IMPLEMENTATION). When a snapshot shows usage ≥ 80% of any limit, the organization is throttled; at 100%, non-critical work pauses and resumes on reset. No paid usage is ever created.

**What the ledger records (Free-Tier §7.7):** per hour at minimum: Workers requests, D1 reads, D1 writes, estimated D1 storage, Globalping calls, Workers AI Neurons (when Engine B exists). A daily quota snapshot is stored so yesterday's consumption is visible even after the counters reset. Quota decisions are made from measured consumption, never from guesses. The dispatcher meters itself: `meta.rows_read` / `meta.rows_written` per invocation (D1Cap §9.3 rule 5).

**Per-user metering gap (honest limitation, Fair-Use §5.3):** the ledger is per-organization, not per-user. Per-user enforcement inside an organization is computed from the organization's rows plus per-user attribution recorded in `details_json` where the write path knows the actor; where it does not (dispatcher/agent writes), attribution is to the organization. This gap is recorded, not hidden: a per-user cap inside a multi-user org is enforced at schedule-creation time (the check's owner is known) and at dispatch time by round-robin fairness (§3), not by per-user ledger rows.

---

## 2. Limits — configuration, never hard-coded (PROVISIONAL)

**Design rule (DB §13.3; D1Cap §9.3 rule 1):** the quota manager's limits are data, not constants. Limits are read from configuration at runtime; a limit change is a data change, not a code change. **Never hard-code 347, 312, 39, 480 (PROVISIONAL), or 1,920 (PROVISIONAL) anywhere in code or UI copy.** The provisional numbers in this section are the *initial configuration values* for the design, not constants and not guarantees.

### 2.1 The budget unit: write-units (Fair-Use §2)

> **Per-user daily write budget: 480 units/day (PROVISIONAL).**
> - One cloud-executed scheduled check = **1 unit**.
> - One agent-reported measurement row = **2 units** (result row + job status update, DB §11.1).
> - Heartbeat writes, alert writes, audit writes, and usage-counter writes come from the **platform reserve** (10,000 + 14,400 writes/day in D1Cap §1.2), **not** from the user's budget. A user is never charged budget for the platform's own bookkeeping.
> - Quick Tools (no account) cost **0 units** — they write nothing (DB §4.6).

The Free-Tier §8 figure is preserved exactly for cloud checks (5 targets × 15 min = 480 units (PROVISIONAL)), and extended honestly for agent checks.

**Agent reporting modes (Fair-Use §2, recommended — see open point OP-Q3):**
- **Digest (default):** the agent runs checks locally at its own cadence and reports **state changes immediately + one hourly summary row per check** (24 rows/day/check; shape reuses the hourly-rollup fields in DB §10.2). Cost: 24 × 2 = **48 units/day per check**.
- **Full (opt-in per check):** one reported row per check run (up to 96/day at 15-min cadence). Cost: up to **192 units/day per check**.

### 2.2 Provisional limits table (Fair-Use §4.3 master table, as the initial configuration)

| Resource | Launch default (user-changeable) | Hard cap (owner decision only) | Unit of enforcement |
|---|---|---|---|
| Monitoring targets / user | 5 | 10 | targets |
| Monitoring targets / org | 5 × members | **20** | targets |
| Daily write budget / user | **480 units (PROVISIONAL)** | 480 units (PROVISIONAL) | write-units (§2.1) |
| Daily write budget / org | 480 (PROVISIONAL) × members units | **1,920 units (PROVISIONAL)** | write-units |
| Minimum check interval | 15 min | 300 s (5 min) | seconds |
| Checks per target | 5 | 5 | checks |
| API burst / user | — | 120/min | requests/min |
| API sustained / user | 500/day | 500/day | requests/day |
| On-demand cloud checks / user | 100/day | 100/day | checks/day |
| On-demand burst / user | 10/min | 10/min | checks/min |
| Local agents / user | 3 | 5 | agents |
| Local agents / org | — | 10 | agents |
| Agent heartbeat | 60 s (adaptive above 40 platform agents) | — | seconds |
| Concurrent jobs / agent | 3 in flight | 3 in flight | jobs |
| Concurrent jobs / org | 10 in flight | 10 in flight | jobs |
| Globalping / signed-in user | 50/day | 50/day | tests/day |
| Globalping / platform | 250/hour (shared pool) | 250/hour | tests/hour |
| Engine B questions / user | 5/day | 5/day (until Spike S-3) | questions/day |
| Engine A explanations | unlimited | unlimited | — |
| Alert generation | unlimited | unlimited | — |
| Alert cooldown | 15 min | — (per-rule override) | minutes |
| Alert rules / user | 20 | 20 | rules |
| Notification channels / org | 5 | 5 | channels |
| Reports / user | 20/day | 20/day | reports/day |
| Raw history | 7 days | 7 days | days |
| Hourly rollups | 90 days | 90 days | days |
| Daily rollups | 365 days | 365 days | days |
| Quick Tools | unlimited (session-only) | — (external limits apply) | — |

All figures in this table are **PROVISIONAL** — final numbers BLOCKED on S-11 (P4-T111). Hard caps are changeable by owner decision only, never automatically, never by the quota manager itself.

### 2.3 Worked examples (proving the provisional limits compose — Fair-Use §4.4)

- **Single user, defaults:** 5 cloud targets × 15 min = 5 × 96 = **480 units (PROVISIONAL) = 100% of budget**. Exactly at the budget by design.
- **Two-user org, defaults:** 10 targets, **960 units/day**.
- **Three-user org, defaults:** 15 targets (5 each), **1,440 units/day** — under the 20-target / 1,920-unit (PROVISIONAL) hard cap.
- **Four-user org, defaults:** 20 targets, **1,920 units/day (PROVISIONAL)** — exactly at the hard cap. A 5th member's default is reduced (or the owner raises the cap by decision).
- **Agent-heavy user:** 5 agent targets on digest reporting (5 × 48 = 240 units) + 2 cloud targets at 15 min (192 units) = **432 ≤ 480 (PROVISIONAL)**.
- **Power user (breadth):** 10 targets at 60-min intervals = 10 × 24 = **240 units** — inside the budget; the target hard cap, not the budget, is what stops an 11th.
- **Power user (depth):** 1 target at 5 min (288 units) + 2 targets at 15 min (192 units) = **480 units (PROVISIONAL)**.
- **Platform worst case:** 25 orgs × 20 targets = 500 targets × 96 = **48,000 units/day = 64% of the 75,000 reserve**. Fits (under Model P).
- **Platform pathological case:** 50 single-user orgs × 20 targets = 1,000 targets × 96 = **96,000 > 75,000**. Does not fit — handled by the fallback ladder (§5), which lengthens intervals platform-wide before anything pauses. Disclosed, not hidden. **Under the index-aware model (Model I), the fair-use limits themselves exceed the platform budget by ~4× (D1Cap §4.5) — this is why the final numbers are BLOCKED on S-11 and why the conservative launch planning figure is ~20 cloud targets @ 5-min.**

---

## 3. Per-user fair-use enforcement (four enforcement points, no gaps)

(Fair-Use §5.2; Free-Tier §7.6; Engine §7.5.)

1. **Schedule-creation time:** reject or downgrade a request that would exceed the user's limits, with a plain-language explanation. The scheduler enforces the budget, not the shape (interval budget: the user chooses density vs breadth inside 480 units/day).
2. **Dispatch time:** round-robin fairness across users (Free-Tier §7.2) — one user's 50 targets cannot starve another user's 2. Jobs ordered by (a) overdue age, then (b) user fairness.
3. **Admission time (API):** the quota manager is read before admitting new work; non-critical endpoints return `503 QUOTA_EXCEEDED` at 100% (§5, step 6).
4. **Run time (dispatcher):** the dispatcher reads the current quota state each run and computes the run budget (how many jobs may be enqueued this run); due checks beyond the budget stay due and are picked up next run; their `next_run_at` is **not** advanced (they are late, and the UI shows the lateness — the engine never pretends a skipped run happened).

Limits are **visible** to the user (Settings → Quota): today's consumption, today's limit, and what happens next. Hidden throttling is forbidden (Blueprint §20, rule 12). Caps are visible in Settings before the user hits them, and hitting a cap degrades gracefully (interval stretch, not an error page).

**What the limits deliberately do not do:** they do not cap Quick Tools (no account, no shared quota — only the external services' own limits apply), they do not cap browser-local history, and they do not cap agent-local history or agent-local check frequency. The free tier is *generous where the cost is the user's own device* and *bounded where the cost is shared*.

---

## 4. The quota manager's components (Free-Tier §7)

| Component | Responsibility |
|---|---|
| One global scheduler dispatcher | A single Cron trigger wakes one dispatcher Worker on a fixed tick (proposed: every minute). The dispatcher does **no measurement work itself** — it reads `monitoring_schedules` for due jobs (one indexed query), claims a bounded batch, and enqueues the batch. Never one Cron trigger per target. |
| Due-job batching | Due jobs claimed in batches sized so one invocation stays inside 10 ms CPU. Batch size is a measured tuning parameter, not a guessed constant (OD-8). A claimed job carries a lease; the idempotency key guarantees a re-run never creates a duplicate measurement row or alert. |
| Indexed queries | Every hot query is an indexed lookup: due schedules by `next_run_at`; latest result per target; open incidents by target + state; alert rules by target. No full-table scans on `monitoring_results` in any user-facing or dispatcher path. |
| Retention + aggregation | Raw results: short window (7 days, P4-T08), then aggregated and deleted. Hourly rollups 90 days; daily rollups 1 year. Aggregation runs as a low-priority scheduled job, itself quota-counted, and runs *earlier* when the write budget is under pressure (§5, step 4). Aggregation never deletes raw data the user has explicitly exported or that backs an open incident. PCAP and other bulky artefacts are **never** stored in D1. |
| Duplicate suppression | Measurements: idempotency key per (target, scheduled time, check type) — a duplicate delivery writes nothing (P4-T01). Incidents: one per target per outage episode. Alerts: one alert event per incident per alert rule, plus one recovery notification; cooldown per rule (default 15 min). Usage ledger: writes batched and aggregated (one row per user per hour), never one row per check. |
| Global usage monitoring | §1 — the ledger the dispatcher and the emergency throttle read. An operator-visible alert (to the owner, not a paid channel) fires when consumption crosses 70% and 90% of any daily budget. |
| Emergency throttling | Trigger: any daily budget projected to exhaust before midnight (projection from the current burn rate, recomputed each dispatcher tick). Action order: §5. The throttle state is itself visible to users. Recovery is automatic on quota reset. No manual intervention, no payment, no user action required. |

---

## 5. Fallback ladder (in order — never skip ahead, never pay)

(Free-Tier §9, adopted unchanged; Engine §7.3; Roadmap §5.5: ladder steps 0–2 at least. Tests T-Q-01–T-Q-04 cover steps 0–2+.)

| Step | Action | Trigger | User-visible effect |
|---|---|---|---|
| 0 — Normal | Everything runs at configured intervals. | Consumption < 70% of any budget, projected to finish the day inside budget. | Quota status in Settings shows green. |
| 1 — Warn | Banner + Settings notice; owner alert at 70%. | Any budget crosses 70% (actual or projected). | "You've used 70% of today's free quota." No behaviour change. |
| 2 — Throttle new non-critical jobs | New on-demand cloud checks, new report generations, and new target creation are queued or delayed; existing monitoring untouched. | Any budget crosses 85% (actual or projected). | "New checks are queued — monitoring of your existing targets continues normally." |
| 3 — Increase interval | Dispatcher lengthens intervals for cloud-executed checks (5 min → 15 min → 30 min), longest-interval-first, fairly across users. | Any budget crosses 90% (actual or projected). | "Checks are running every 15 minutes instead of 5 until midnight, to stay inside the free quota." |
| 4 — Aggregate history early | Aggregation job runs immediately; raw window shortens for the day. | Write budget crosses 90%, or storage projection exceeds the retention plan. | Retention notice in Settings. No data the user exported is deleted. |
| 5 — Deduplicate aggressively | Routine agent result batches are digested harder (state changes + hourly digests only); duplicate suppression windows widen. | Write budget crosses 95%. | Agent users see "results are being summarised hourly until midnight". |
| 6 — Pause (non-critical only) | New checks stop; existing schedules pause; **incident detection and alert generation for already-monitored targets continue from the last known state and resume automatically**. | Any budget projected to exhaust before midnight even after steps 2–5. | "Free quota used for today — monitoring pauses until midnight Dhaka time, then resumes automatically. Nothing was charged." |
| 7 — Reset | All budgets reset at midnight (timezone: Asia/Dhaka — the owner's timezone; exact reset boundary is an implementation detail recorded in OD-11). Normal service resumes automatically. | New day. | Banner clears; a one-line summary of yesterday's pause (if any) is shown once. |

**What never happens:** no automatic paid upgrade, no card request, no silent degradation, no deletion of a user's targets/schedules/alert rules to save quota, no loss of an in-flight DOWN alert. A paused target is still a target — it resumes.

**Engine §7.3 ordering (same ladder, engine view):** (1) throttle non-critical jobs; (2) stretch intervals automatically (5 → 10 → 15 min when usage passes 70% projected, recorded per check, reverts at reset, user told); (3) aggregate historical data (raw retention shortens, aggregation runs earlier); (4) deduplicate repeated measurements (always on); (5) show quota status to the user; (6) pause operations when exhausted; (7) prefer local execution under quota pressure (checks that can run on the agent are preferentially routed there — local measurement costs the cloud only the result write, not the probe invocation).

**Never stretch silently (D1Cap §9.3 rule 4):** interval-stretching is never presented as "monitoring running normally" — the stretch, the reason, and the resume condition are shown.

---

## 6. Quota status in Settings (API §7.14 + Free-Tier §7.6)

- `GET /api/v1/organizations/{orgId}/usage` — current quota position: today's consumption vs the free-tier limits, from `usage_metrics` (`quota_snapshot`). Example shape (API §7.14): `{ "usage": { "period": "2026-11-27", "rows_written": { "used": 42310, "limit": 100000 }, "rows_read": { "used": 81200, "limit": 5000000 }, "worker_requests": { "used": 9100, "limit": 100000 }, "globalping_tests": { "used": 41, "limit": 250, "window": "1h" }, "throttled": false } }`.
- `GET /api/v1/organizations/{orgId}/usage/history` — daily usage history (up to 90 days; admin only).
- **Settings → Quota panel shows all four budgets** (writes, reads, requests, storage) with today's usage and the reset time **06:00 Dhaka (00:00 UTC)** (D1Cap §9.2). The UI must not promise a Dhaka-midnight reset (M-13/OD-13 open).
- The panel shows: today's consumption, today's limit, projected exhaustion time, which checks are degraded, and the ladder step in effect. No hidden throttling.
- At ≥ 70% of any limit, API responses carry a `Warning: 299` header (API §8); the banner copy is plain language (Roadmap §5.3).

---

## 7. Purge write budget as a design constraint (WS-3 / A3-3 arithmetic)

**This section is a design constraint only.** The purge procedure itself is P4-T85, **BLOCKED — OWNER DECISION REQUIRED (D-PURGE-1)**. No purge procedure is drafted here, no purge is executed, no row is deleted. The budget below is carried inside the quota manager design because deletes count as rows written and no source budgets purge writes.

Source: Cross-Cutting D-PURGE-1 §4 field (9); D1Cap §4.2–§4.4; Hardening H-02. Each figure cited.

- **Budget:** 100,000 D1 rows written/day, account-wide, resets 00:00 UTC; less 10,000/day reserve (D1Cap §4.3, A8) → **90,000/day available for measurements**.
- **Per-row delete cost — BOTH models carried until S-11 reports:**
  - Model P (Phase 3 model, indexes free): **1 row per deleted `monitoring_results` row**.
  - Model I (index-aware): **6 rows (1 + 5 index entries)** per deleted `monitoring_results` row.
- **Worked consequence (stated plainly):** deleting 15,000 `monitoring_results` rows costs **15,000 under Model P but 90,000 under Model I — the entire 90,000 measurement budget**.
- **Worked example:** one org, 5 targets × 288 checks/day × 7 days raw retention = **10,080 raw rows**; deleted at purge = **10,080 (Model P) / 60,480 (Model I)**.
- **Steady state doubles everything:** every stored row costs ~2× its insertion cost — once to write, once to delete (D1Cap §4.4). Shortening raw retention from 14 days to 7 days does **NOT** reduce delete cost, it only moves the delete wave earlier; it reduces *storage*, not *writes*.
- **Batching DELETEs into one `db.batch()` saves zero rows written.**
- **Every audit row the purge writes is itself an INSERT costing rows written.**
- **Design rules that follow:**
  1. The quota manager must budget for the worse model (Model I) until S-11 reports.
  2. The purge must meter its own writes (`meta.rows_written` per invocation).
  3. The purge must be spread across days (resumability) or reserve purge headroom, so a single purge cannot throttle live monitoring.
- **No single "purge budget" number is adopted as final.** S-11 settles the per-row delete cost (P4-T111).

---

## 8. H-02 and H-03 draft corrections (WS-4, steps A4-2 / A4-3)

The full draft corrections live in the design-notes directory; this section states what they change and their adoption status.

### 8.1 H-02 — D1 write accounting (design-notes `H-02_D1_WRITE_ACCOUNTING_DRAFT_CORRECTION.md`)

- **What it corrects:** DB §11.1's write-cost table. Corrected logical counts: cloud check = **2 writes** (result INSERT + `monitoring_schedules.next_run_at` UPDATE); agent check = **5 writes** (job INSERT + claim UPDATE + completion UPDATE + result INSERT + schedule UPDATE), **4 on the most generous reading**. Rollup-delete cost added at steady state (deletes/day ≈ inserts/day). The false sentence "Deletes are not counted as writes in the same way" is corrected (INSERT, UPDATE and DELETE all count; index maintenance adds rows written). The **500 MB maximum per D1 database** is added as a first-class constraint (5 GB is the per-account total). Every derived ceiling (347/260/130/200/277) is re-derived from the corrected counts and the measured index multiplier — until S-11 measures it, only the conservative end of the range is published as the planning figure (**~20 cloud targets @ 5-min**).
- **Status:** DRAFT CORRECTION — design-only; adoption needs owner acceptance O-1. It does not edit the Phase 3 files. The quota manager design in this document uses the corrected counts (§2.1: agent check = 2 write-units is the *logical* unit count, not the index-aware row count — see open point OP-Q1).

### 8.2 H-03 — Workers request budget (design-notes `H-03_WORKERS_REQUEST_BUDGET_DRAFT_CORRECTION.md`)

- **What it corrects:** Free-Tier §3.4's worked example. The missing polling row is added; recomputed at the specified cadences for 200 agents: heartbeats 288,000/day + polling 576,000/day + results 96,000/day + dispatcher/dashboard/on-demand 11,440 ≈ **971,000/day, ~9.7× the 100,000 budget**. One agent (5 targets @ 5-min) = 1,440 (heartbeat) + 2,880 (poll) + 1,440 (results) = **5,760 req/day (5.8% of budget)**. Honest agent ceiling **~10–15 agents** at specified cadences. The 200-agent scenario is struck as a quotable figure.
- **Status:** DRAFT CORRECTION — design-only; the cadence-envelope decision is written as an UNPICKED decision paper (design-notes `CADENCE_ENVELOPE_DECISION_PAPER.md`). Result-batching is recorded as an open point (either designed as a real endpoint or removed from the arithmetic — OP-Q2).

---

## 9. Test specifications: T-Q-01–T-Q-07 (Test Plan B.5)

**Status: PLANNED, NOT RUN. 0 PASS claims.** Binding limits per test: D1 100,000 rows written/day binds T-Q-01–T-Q-04; Workers 100,000 requests/day binds T-Q-05 and T-Q-06; Workers AI 10,000 Neurons/day binds T-Q-07 (Engine A costs 0 Neurons — the binding limit is the *absence* of consumption). Globalping ~250/hour binds any global-check volume test.

| ID | What is tested | How | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-Q-01 | Quota warn at 70% | Drive an organisation's `quota_snapshot` to ≥70% of the D1 write budget in the isolated workspace (synthetic load, sized to the design target — never against production) | PASS iff the API returns a `Warning: 299` header and the quota ladder's warn step fires with plain-language copy (Roadmap §5.3) | Header + banner copy + snapshot value |
| T-Q-02 | Throttle of new jobs at 85% | Same setup at ≥85% | PASS iff non-critical new jobs are throttled per the ladder (Monitoring Engine §7.3 step 1 / Free-Tier §9 step 2) and the user is told | Throttle decisions + user-facing message |
| T-Q-03 | 100% — non-critical endpoints return `503 QUOTA_EXCEEDED` | Same setup at 100% | PASS iff `probe`, `quick`, `run`, and new check/target creation return `503` with `Retry-After` set to the next UTC midnight reset, while reads, alerts, and incident acknowledgements keep working (API §8) | Status per endpoint class; `Retry-After` value |
| T-Q-04 | Ladder order is never skipped (steps 0–2 at least) | Induce exhaustion gradually in staging only | PASS iff the ladder proceeds warn → throttle → interval stretch in order, never jumping to pause (Roadmap §5.5: ladder steps 0–2 at least; Monitoring Engine §7.3) | Step-by-step log with usage at each step |
| T-Q-05 | Agent traffic against the Workers request budget | Model one agent at specified cadences (60 s heartbeat + 30 s poll + immediate results = 5,760 req/day, Hardening H-03) | PASS iff the measured request count for the modelled agent matches the model within the stated tolerance and the ~10–15-agent planning ceiling is recomputed from the measurement, not asserted | Measured req/day per agent; recomputed ceiling |
| T-Q-06 | Rate-limit classes enforced (API §8) | Exercise `standard` (120/min/user; 600/min/org), `probe` (10 on-demand/min/user; 60/hour/org), `quick` (30/hour/IP), `export` (5/hour/user), `agent` (heartbeat ≤1/min; poll ≤1/10 s; results ≤10/min) | PASS iff each class returns `429` with `Retry-After` and code `RATE_LIMITED` at its limit, with `X-RateLimit-*` headers on every response | Limit hit per class; headers |
| T-Q-07 | Workers AI budget is not consumed by Engine A | Run the Engine A browser baseline for a full session | PASS iff 0 Neurons are consumed (Engine A is deterministic rules; no model call) and the 10,000 Neurons/day budget is untouched — binding limit: Workers AI 10,000 Neurons/day, consumption 0 | Neuron accounting (0) for the session |

---

## 10. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| S-11 (P4-T111) | Final quotas + org cap: run S-11 (D1 `meta.rows_written` metering, 8 measurements (a)–(h)), decide the 39 vs 312 ceiling, publish final quotas only after measurement; fallback ~225 checks/day (not write-units/day; ~112 at steady state) if S-11 proves the index model | S-11 (P4-T111) | BLOCKED — MEASUREMENT REQUIRED |
| M-13 / OD-13 | Reset boundary: product reset at Dhaka midnight vs platform reset at 00:00 UTC | OD-13 (open owner decision) | OPEN |
| O-1 | Adoption of the H-02 draft correction | Owner acceptance O-1 | OPEN |
| O-2 | Cadence envelope decision (heartbeat interval, poll interval, Unresponsive/Offline thresholds, minimum check interval — one decision) | Cadence-envelope decision paper (design-notes); see §8.2 | OPEN — UNPICKED |
| OP-Q1 | Write-unit accounting (§2.1) counts logical rows (cloud 1, agent 2); the index-aware row counts (cloud 8, agent 18) are carried only in the H-02 correction. Which count the quota manager enforces must be settled when S-11 reports — until then the manager budgets for the worse model (Model I) per §7 | S-11 (P4-T111) | OPEN |
| OP-Q2 | Result-batching: either design the batch endpoint the free-tier math assumes (real batch endpoint + agent batching rules + incident-detection consequence of delayed results) or remove batching from the arithmetic | H-03 draft correction | OPEN |
| OP-Q3 | Agent reporting modes (digest default / full opt-in) are Fair-Use recommendations, not approved policy | None — needs owner approval as policy | OPEN |
| D-PURGE-1 (P4-T85) | Purge procedure + write budget confirmation | D-PURGE-1 | BLOCKED — OWNER DECISION REQUIRED (budget carried here as constraint only, §7) |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §1 `usage_metrics` ledger | DB §6.17; Free-Tier §7.7 | T-Q-01–T-Q-03 (snapshot-driven) |
| §2.1 budget unit (write-units) | Fair-Use §2; Free-Tier §8; DB §11.1 | T-Q-01–T-Q-04 |
| §2.2 provisional limits table | Fair-Use §4.3; D1Cap §9.2 | T-Q-01–T-Q-07 |
| §2.3 worked examples | Fair-Use §4.4; D1Cap §4.5 | — (arithmetic, not a test) |
| §3 fair-use enforcement (4 points) | Fair-Use §5.2; Free-Tier §7.6; Engine §7.5 | T-Q-02, T-Q-04, T-Q-06 |
| §4 quota manager components | Free-Tier §7.1–§7.8 | T-Q-01–T-Q-07 |
| §5 fallback ladder | Free-Tier §9; Engine §7.3; Roadmap §5.5 | T-Q-01–T-Q-04 |
| §6 quota status in Settings | API §7.14; Free-Tier §7.6; D1Cap §9.2 | T-Q-01 |
| §7 purge write budget constraint | D-PURGE-1 field (9); D1Cap §4.2–§4.4; H-02 | T-PG-01–T-PG-05 (Phase 7, PLANNED, NOT RUN) |
| §8.1 H-02 correction | Hardening H-02; D1Cap §4.2–§4.4 | T-Q-05 (ceiling recomputed from measurement) |
| §8.2 H-03 correction | Hardening H-03; Free-Tier §3.4; Agent §8.1/§8.3 | T-Q-05 |
| §9 test specifications | Test Plan B.5 | T-Q-01–T-Q-07 (all PLANNED, NOT RUN) |

---

## Sources read (29 Nov 2026)

- Phase 3 Free-Tier Analysis §2–§3, §7–§9; Phase 3 Database Design §6.17, §10–§11; Phase 3 Monitoring Engine §7; Phase 3 API Specification §7.14, §8.
- Pre-Phase 4 D1 Capacity & Quota Analysis §0, §4–§6, §9; Fair-Use Policy Proposal §2, §4–§5.
- Pre-Phase 4 Architecture Hardening Report H-02, H-03.
- Phase 4 Implementation Plan WS-4 steps A4-2, A4-3 and WS-3 step A3-3; Phase 4 Test and Acceptance Plan B.5; Phase 4 Execution Register P4-T07, P4-T85, P4-T111.
