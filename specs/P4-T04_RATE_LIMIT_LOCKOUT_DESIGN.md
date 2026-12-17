# P4-T04 — Rate-Limit / Lockout Store Design

**Task:** P4-T04 — Rate-limit / lockout store design
**Date:** 29 November 2026
**Status:** READY — design/spec documentation only. No store built, no counter written, no enforcement shipped, no production change, no deploy. Race-condition test specified now, run against the build. All tests PLANNED, NOT RUN. No PASS claimed.
**Sources:** Consolidated V2 A-10; API Specification §§3.1, 8; System Architecture §3B.1/§3B.5; Security Threat Model §§4.9–4.10 (C-AUTH-1, C-RATE-1/2); Hardening H-06, M-07; Implementation Plan WS-4 step A4-6; Test Plan B.4 (T-AU-02), B.5 (T-Q-06), B.9 (T-HD-05).
**Gate status (NOT re-graded):** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
**Resource/cost impact:** $0 — documentation/design work only; no paid service, no card, no subscription, no production resource consumed. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (design work consumes 0 Neurons — no model call). KV free tier (where cited): 1,000 writes/day, 1 write/second per key, 100,000 reads/day.

---

## 1. The defect — three contradictory stores (Hardening H-06)

Three different stores are specified for rate limiting and lockout. They are stated verbatim with sources; this design does not silently resolve them — the H-06 decision paper (`design-notes/H-06_RATE_LIMIT_LOCKOUT_STORE.md`, WS-4 step A4-6) carries the options, and this spec designs the A-10 recommended direction (§3) while the paper itself picks nothing.

| # | Store as specified | Source | Defect |
|---|---|---|---|
| (i) | Login lockout "counted **in memory per Worker isolate**" | API §3.1 | Unsound in the Workers runtime: isolates are many and memory is not shared, so a per-isolate counter gives an attacker 5 × N attempts (N isolates) and a per-isolate lockout locks nothing globally. |
| (ii) | Limits "counted in `usage_metrics` (`api_requests`) and **in Worker memory for sub-minute windows**" | API §8 | The D1 half is the remaining candidate (see §3); the memory half has the same defect as (i) for any sub-minute window that must be enforced. |
| (iii) | "Rate limiting: per-user + per-endpoint limits, enforced in the Worker (**KV counters**)" | System Architecture §3B.1/§3B.5 | Names the only cross-isolate store in the docs — but KV **cannot work** for counters at free-tier scale (see §2). |

The security doc's C-RATE controls (Security §4.10) assume enforcement that no named store can deliver. The same gap covers the shared Globalping 250/hour platform cap and the global quota monitor (Hardening H-06, final paragraph; M-07).

## 2. Why KV cannot work for counters

Verified against Cloudflare's KV pricing/limits documentation (Hardening H-06): KV free tier allows **1,000 writes/day** (different keys; **1 write/second to the same key**) and 100,000 reads/day. Consequences:

- A KV write per rate-limited request exhausts the daily KV write budget at ~1,000 requests — the platform serves orders of magnitude more requests than that in a day.
- A hot per-user/per-IP counter key is capped at 1 write/second — a single key cannot count concurrent login attempts.
- KV is a cache for infrequently-written data, not a counter store.

**Design rule:** KV counters are **excluded** as an enforcement store. KV remains available for what System Architecture §3B.1 justifies it for — cache only (session tokens short-lived, quota snapshots, probe-result cache with TTL) — and is never the system of record.

## 3. Design direction — D1-backed lockout + per-isolate in-memory rate limiting

Per Consolidated V2 A-10, the register recommends **(a) D1-backed counters for lockout state + (b) per-isolate in-memory approximation for per-request rate limiting**, with the D1 write cost budgeted. This spec designs that direction. The H-06 decision paper records the same options without picking; the owner decision O-6 is required only if Durable Objects (option (c)) is chosen, since it needs a new Cloudflare product or a budget split.

### 3.1 (a) D1-backed lockout counters — the enforcement store

- **What is enforced in D1:** login lockout state (the 5-consecutive-failure / 15-minute lock, API §3.1) and any other lockout that must actually lock (per-email and per-IP failure counts feeding the lockout decision).
- **Why D1:** it is the only cross-isolate store that works at free-tier scale for lockout — strongly consistent (a locked account is locked on every isolate), unlike KV (eventually consistent) and per-isolate memory (not shared at all).
- **Cost (must be budgeted — this is the H-02 coupling):** D1-backed counting adds a write per request (unpriced anywhere in Phase 3 — see H-02). The write cost of lockout counting is added to H-02's arithmetic and carried in the quota manager's budget (P4-T07). The design does not adopt a per-request D1 upsert for *every* API request — only the lockout-relevant counters (failed logins and the lockout decision path) are D1-backed; see §3.2 for the rest.
- **Race-condition guard (mandatory, audit-added condition in A-10):** D1-backed lockout counters must be protected against race conditions. Two concurrent failed-login requests for the same account must not both read "4 failures", both increment to 5, and both write 5 while the true count is 6 — and, conversely, must not lose an increment so that the 5th failure never locks the account. The counter update must be atomic (conditional UPDATE / single-statement increment / transaction covering read+write, as the P4-T05 schema draft specifies for the counter row). **The race-condition test is mandatory: specified now (§5), run against the build.**
- **Audit:** every lockout decision and every failed login is written to `audit_logs` (`auth.login_failed`, API §3.1/§13). The audit row is not the counter; the counter row is the enforcement state.

### 3.2 (b) Per-isolate in-memory rate limiting — approximation, NEVER enforcement

- **What it covers:** per-request rate limiting (the API §8 classes: `standard` 120/min/user, 600/min/org; `probe`; `quick`; `export`; `agent` heartbeat/poll/results cadences) as a *best-effort, per-isolate* approximation.
- **Wording rule (binding, audit-added condition in A-10):** per-isolate limits must **never be described as globally enforced**. In-memory rate limiting is not globally consistent across Worker isolates. Any user-facing copy, API documentation, or status text that describes these limits must say they are per-isolate approximations (detection / mitigation), not global enforcement. A limit that is exceeded on one isolate and not another is expected behaviour of this design, not a bug.
- **Why this split is acceptable:** for rate limiting, inconsistency is tolerable (a request slowed on one isolate and not another still degrades an abuse flood); for lockout, it is not (a lockout that never locks is a failed security control). The split is the A-10 recommendation precisely because it puts the enforcement-grade store where enforcement matters and the free store where approximation suffices.

### 3.3 What is NOT chosen here

- **Durable Objects (option (c)):** not chosen. Needs a free-tier verification no Phase 3 document contains, and owner decision O-6 if it needs a new Cloudflare product or a budget split (Hardening §8 O-6; Implementation Plan A4-6). Recorded in the H-06 paper, not adopted here.
- **KV counters:** excluded (§2).
- **Per-isolate memory as the lockout store:** excluded — it must not ship as enforcement (Register P4-T04).

## 4. The limits this store must enforce (API §8 — restated, not changed)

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

Every `429` response carries `Retry-After` (seconds) and error code `RATE_LIMITED`; every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (API §8). Security C-RATE-6: the 429 is a hard stop for that caller in that window; clients back off, they do not retry in a tight loop. Rate-limit events are logged to `usage_metrics`/`audit_logs` and surfaced in the user's quota view (C-RATE-7).

**Consistency window per store (as required by A4-6):**
- D1-backed lockout counters: strongly consistent; the lockout decision reads the latest committed count. Cost: a D1 write per counted event + D1 latency on the auth path (H-06) — the latency is accepted on the login path because a wrong lockout decision is worse than a slow one.
- Per-isolate memory: no consistency window can be stated — each isolate sees only its own counts; the "window" is undefined across isolates, which is why the non-global wording rule (§3.2) exists.
- KV (excluded): reads are eventually consistent — recorded here only so the exclusion is understood, not as a live property.

## 5. Race-condition test — specified now, run against the build (MANDATORY)

| Test | Setup | Pass / fail rule | Evidence recorded |
|---|---|---|---|
| **Lockout race (mandatory)** | Isolated workspace, synthetic account. Fire N concurrent wrong-password attempts (N ≥ 10, from distinct isolates/clients where the harness can arrange it, or concurrent in the test harness) against the same account, all arriving before any single attempt's counter write is visible to the others. | PASS iff the recorded failure count equals the number of attempts actually made (no lost increments), the lockout triggers at exactly the designed count (5 consecutive failures, API §3.1), and no attempt after the lockout is admitted as a login attempt (rejected `423` per T-AU-02 / API §3.1). FAIL iff the count is short (lost update), the lockout triggers late, or a post-lockout attempt is processed as a normal login. | Attempt log with per-attempt timestamps, counter reads/writes, lockout trigger point, and responses. |
| **Concurrent-request variant** | Same harness, concurrent *mixed* attempts: wrong passwords interleaved with one correct password arriving at the lockout boundary. | PASS iff the outcome is deterministic per the spec (correct password before lockout → login succeeds and resets the counter; correct password after lockout → rejected until the 15-minute lock expires) and the counter state after the burst is exactly as specified, with no partial-write state visible. | Interleaving order, counter state before/after, responses. |

This test is PLANNED, NOT RUN. It runs against the build (Phase 4 auth build), not against this document. A lockout design without this test is incomplete (A-10 audit-added condition).

Related tests (Test Plan): **T-AU-02** (login rate-limiting and lockout behave as designed — wrong-password attempts per API §8 `strict` class; PASS iff the lockout triggers at the designed count and further attempts are rejected with `423` (lockout, API §3.1) [Corrected P5-T81, 29 Nov 2026: was `429`/`401`; 429 is the strict-cap trip]; generic error messages) and **T-Q-06** (rate-limit classes enforced per API §8 — each class returns `429` with `Retry-After` and code `RATE_LIMITED` at its limit, with `X-RateLimit-*` headers). Both PLANNED, NOT RUN.

## 6. Coupling to the quota read path (M-07 / T-HD-05 — recorded, not solved here)

Hardening M-07: the dispatcher is told to read "current" quota state (Engine §4.2 step 1), but the only defined state is an hourly per-organisation `quota_snapshot` (DB §6.17) — up to 60 minutes stale — and global totals have no writer at all. The lockout/rate-limit store designed here is the *auth-path* store; it does not solve M-07. The quota read path (live per-org counter + hourly snapshot for history + named global aggregator + stated staleness window) is specified by T-HD-05 (Test Plan B.9) in P4-T07's quota-manager design. This spec records the coupling so the two stores are not confused: **lockout counters (this task) count authentication failures; quota counters (P4-T07) count resource consumption.** They may share the D1-backed counting pattern, but they are different counters with different consistency requirements.

## 7. Open points carried out of this design

1. **O-6** (owner decision, Hardening §8): Durable Objects as the enforcement store — needs free-tier verification no Phase 3 doc contains; needs O-6 if it needs a new Cloudflare product or a budget split. Not chosen here.
2. **H-02 coupling:** the D1 write cost of lockout counting must be added to the corrected write arithmetic and budgeted in the quota manager (P4-T07). Until S-11 measures `meta.rows_written`, the cost is carried as the corrected logical count, not a measured one.
3. **Exact counter-row shape** (table/columns for the D1-backed lockout counter): a P4-T05 schema-draft matter; this design specifies the behaviour and the atomicity requirement, not the DDL.
4. **Global quota monitor / Globalping cap enforcement** (M-07): no aggregation path exists yet; T-HD-05 specifies the definition in P4-T07.

— End of P4-T04 —
