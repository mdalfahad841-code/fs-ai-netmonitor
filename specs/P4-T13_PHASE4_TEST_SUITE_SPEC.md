# FS AI NetMonitor — Phase 4 Test Suite Specification (P4-T13)

**Task:** P4-T13 — Phase 4 test suite: core API tests, data tests (migration up/down, constraints, idempotency), tenant-isolation tests, auth tests (incl. brute-force/lockout), quota tests (ladder steps 0–2 at least)
**Date:** 29 November 2026
**Register status verified before starting:** READY (Execution Register §1, P4-T13 entry — "All 50 planned tests (T-G2, T-TH, T-ISO, T-AU, T-Q, T-P1, T-PG, T-RG, T-HD) — PLANNED, NOT RUN; 0 PASS claims")
**Authorisation relied on:** Owner instruction "START PHASE 4", 29 Nov 2026 — supersedes the G-7 hold for START only. It answers none of the 57 mandatory decisions and closes no gate.
**Primary source:** `PHASE4_TEST_AND_ACCEPTANCE_PLAN.md` (B.1–B.12) — its tables are reproduced here faithfully; no pass/fail rule has been changed. Secondary sources: `PHASE4_IMPLEMENTATION_PLAN.md` (WS-1 A1-2, WS-3 A3-2, §B sequence summary; acceptance criteria per Test Plan B.11) and Phase 3 `NETMONITOR_PHASE3_API_SPECIFICATION.md` (§7, §13, §14 — for the T-HD-04 count check only).

## Status of every test in this suite: PLANNED, NOT RUN — except the T-HD-04 documentation count

**No test claims PASS.** 49 of the 50 tests are PLANNED, NOT RUN; 0 PASS claims attach to them. The single exception is T-HD-04, and only in its narrow form: a **documentation count check** executed against the API specification text on disk (see §C). That count confirms the document says 84 endpoints; it is **not** an implementation PASS, not a PASS of the endpoint inventory as a built system, and not a PASS of any other test. A passing design check is not an implementation PASS.

**Evidence record (applies to every test when it runs):** test ID, date, executor, environment (isolated workspace project/account, never production), input/fixture, observed output (verbatim status code, headers, body fields, or measured numbers), the binding free-tier limit and the consumption measured against it, and the verdict. A verdict without these fields is not a PASS — it is an unrecorded claim.

**No test runs against a live service, a production database, or the production free tier.** No measurement spike is run by this suite. System-level security/load tests are Phase 7, not here. No live email test send. No agent test (enrollment, impersonation) — Phase 5/7. No Engine B test — Phase 6.

## Binding free-tier limits (design constraints, not targets)

| Resource | Free limit | Where it binds |
|---|---|---|
| Workers requests | 100,000 / day, account-wide | Agent-heavy traffic; T-Q-05, T-Q-06 |
| Workers CPU | 10 ms / invocation | Every Worker invocation; PBKDF2 is spike S-4 (P4-T117), NOT in this suite |
| D1 rows read | 5,000,000 / day | History/list endpoints; binds only via unindexed scans |
| D1 rows written | 100,000 / day, account-wide | **The binding constraint on hosted monitoring.** T-Q-01–T-Q-04, T-PG-05 |
| D1 storage | 500 MB per database (5 GB is the per-account total) | Raw retention / rollup storage |
| Workers AI | 10,000 Neurons / day | Engine B only (Phase 6); Engine A costs 0 Neurons — T-Q-07 |
| Globalping (unauthenticated) | ~250 tests / hour | Global checks — T-P1-07 |
| Quota reset boundary | 00:00 UTC (platform) | T-Q-03 Retry-After; product-reset choice (Roadmap OD-13) stays open |

**$0 absolute.** This file is specifications only. No paid service, no card, no subscription, no production resource consumed. The only execution performed for this file is the T-HD-04 documentation count (grep/count on disk against the API specification text) — nothing else runs.

## How each test entry is written

Every test below carries: **ID** · **What is tested** · **Fixture / method** · **Pass / fail rule** (verbatim in substance from the Test Plan) · **Evidence to record** · **Binding free-tier limit** · **Verifies** (implementation-plan step → register task) · **Status: PLANNED, NOT RUN** (except T-HD-04's documentation count, stated separately). Where a pass/fail rule depends on an unanswered owner decision or an unrun measurement, the dependency is recorded on the test as BLOCKED-ON-<ID>; the rule is not weakened.

---

## B.1 G-2 contract tests — API §12 (6 tests) → P4-T01 (also P4-T13)

Source: Test Plan B.1; Implementation Plan Step WS-1 / A1-2 (G-2 test suite, written not run); API §12; API §9; Gate Matrix G-2 §94–§114. G-2 stays PARTIAL — the agreement check (Step A1-3) does not close G-2; closure is a gate decision.

### T-G2-01 — Same key + same payload → 200 + `Idempotency-Replayed: true`, no second row
- **What is tested:** Idempotency branch 1 (API §12): a repeat of an identical request replays the original response.
- **Fixture / method:** Synthetic org; create a target with `Idempotency-Key: <uuid>`; repeat the identical request.
- **Pass / fail rule:** PASS iff second response is `200`, header `Idempotency-Replayed: true` present, body equals the first response, and exactly one row exists.
- **Evidence to record:** Both responses verbatim; row count query result.
- **Binding free-tier limit:** D1 100,000 rows written/day — the test's writes are 1 row (replay writes 0); the limit binds only at scale, not at this test's size.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN.**

### T-G2-02 — Same key + different payload → 409, no second row, existing reference returned
- **What is tested:** Idempotency branch 2 (API §12): a conflicting replay is a conflict, not a second creation.
- **Fixture / method:** Same key as T-G2-01; repeat with a changed field (e.g. different target name).
- **Pass / fail rule:** PASS iff response is `409`, no second row/job/alert is created, and the 409 body carries the existing row or job reference.
- **Evidence to record:** 409 response verbatim; row count query result.
- **Binding free-tier limit:** D1 100,000 rows written/day — 1 row written by the original creation; the conflicting replay writes 0.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN.**

### T-G2-03 — Agent result duplicate on the job's `idempotency_key`
- **What is tested:** Agent-result submission idempotency (API §11.4 + §12).
- **Fixture / method:** Fixture agent result submitted twice with the same job key (isolated workspace, synthetic agent).
- **Pass / fail rule:** PASS iff the second submission returns the existing `monitoring_results` row with `200` (the §12 branch) — **with the M-02 409 variant recorded as an open branch, not asserted**: if the implementation returns 409, the test is recorded as **BLOCKED-ON-M-02**, not as FAIL and not as PASS.
- **Evidence to record:** Both responses verbatim; row count; M-02 status note.
- **Binding free-tier limit:** D1 100,000 rows written/day — duplicate submission must write 0 additional rows.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN. Dependency: BLOCKED-ON-M-02 if the 409 branch is observed** (Hardening M-02: API §11.4 + §7.13 say 200; Monitoring Engine §5.4, Local Agent §8.4, Diagrams §4 say 409; recommendation on record is 200, per API §12 semantics — a replay is a success, not an error — but the spec does not silently pick the agent-result code).

### T-G2-04 — Key scoping: per organisation and per resource type
- **What is tested:** Idempotency keys are scoped per organisation and per resource type; never reused across organisations.
- **Fixture / method:** Same key value used in two different organisations, and for two different resource types in one organisation.
- **Pass / fail rule:** PASS iff each scope creates its own row (no cross-org or cross-type collision) and a key is never reused across organisations.
- **Evidence to record:** Row IDs per scope; scope table.
- **Binding free-tier limit:** D1 100,000 rows written/day — one row per scope in the fixture.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN.**

### T-G2-05 — Key retention for the life of the row
- **What is tested:** An idempotency key remains valid for the life of the row it created.
- **Fixture / method:** Re-submit the same key + same payload after the row has been updated by a normal (non-idempotent) update.
- **Pass / fail rule:** PASS iff the replay still returns the original created row (not the updated state) or the spec's stated behaviour for post-update replay — whichever Step A1-1 specifies; a behaviour the spec does not state is recorded as a spec gap, not as a PASS.
- **Evidence to record:** Spec clause cited; both responses.
- **Binding free-tier limit:** D1 100,000 rows written/day — replay writes 0 rows.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN.**

### T-G2-06 — Header on endpoints that do not accept keys
- **What is tested:** `Idempotency-Key` behaviour on reads, deletes, and acknowledges (API §12).
- **Fixture / method:** Send `Idempotency-Key` on a read (GET) and on a delete/acknowledge.
- **Pass / fail rule:** PASS iff behaviour matches API §12 exactly (header ignored on reads; `422` where §12 says so for semantics-conflicting endpoints).
- **Evidence to record:** Responses verbatim; §12 clause cited.
- **Binding free-tier limit:** None consumed by the test itself — reads/deletes at fixture scale; D1 100,000 rows written/day is the ambient binding limit for the delete path.
- **Verifies:** WS-1 / A1-2 → P4-T01 (also P4-T13). **Status: PLANNED, NOT RUN.**

---

## B.2 Truth-contract tests — API §6 (6 tests) → P4-T09, P4-T11

Source: Test Plan B.2; Implementation Plan WS-2 Steps A2-2–A2-5 (browser rows carry the 8-field truth contract). The 8 truth fields: Source, Execution location, Method, Timestamp, Data quality, Execution state, Confidence, Error info — values from the specified vocabularies only.

### T-TH-01 — All 8 truth fields present on every stored result
- **What is tested:** Every stored `monitoring_results` row carries the full truth contract.
- **Fixture / method:** Inspect a stored `monitoring_results` row from each P1 browser tool (Steps A2-2–A2-5).
- **Pass / fail rule:** PASS iff Source, Execution location, Method, Timestamp, Data quality, Execution state, Confidence, Error info are all present with values from the specified vocabularies only.
- **Evidence to record:** Row JSON per tool.
- **Binding free-tier limit:** D1 100,000 rows written/day — one stored row per tool in the fixture.
- **Verifies:** WS-2 / A2-2–A2-5 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

> **Phase 5 re-scope note — T-TH-01 (P5-T55, Worker W7, 29 Nov 2026). Resolution: RE-SCOPED, not run as written. The suite test stays NOT RUN as specified.**
>
> **Why the fixture as written cannot run:** the fixture ("Inspect a stored `monitoring_results` row from each P1 browser tool") assumes a per-tool stored row exists for every P1 browser tool. No such row exists, because browser tools never store. Evidence: (1) P4-T11 §5 — Quick Tools (no account) results are returned to the caller and "never inserted into any table" (DB §4.6; API §7.8); LOCAL tools (#2, #15, #16, #20), Auto-fix (#6), Malware URL Check (#37, disabled), WebRTC Leak Test (#31, on-demand only) and IP Lookup (#14, on-demand only) write no result row. (2) `frontend/tools.js` and `frontend/app.js` in this workspace contain no insert/storage path (no `localStorage` / `sessionStorage` / `IndexedDB` / `INSERT`); no `monitoring_results` reference exists anywhere under `frontend/`. (3) The Wave 4A harness already records the same finding (`tests/test_wave4a.mjs` §I: "The per-P1-browser-tool rows the spec fixture wants cannot exist in this build (browser tools never store), so the suite test stays NOT RUN; this verifies the layer.").
>
> **Truth contract preserved:** the 8 fields are stored, not rendered copy (P4-T11 §0–§1; DB §8 validation at insert). The re-scope therefore does NOT substitute a check of rendered or in-memory browser results for the stored-row check — a rendered-copy check would test the UI, not the contract.
>
> **Re-scoped T-TH-01:** a stored-row test, unchanged in its pass/fail rule (all 8 fields present, values from the specified vocabularies only), but with its fixture re-scoped from "one stored row from each P1 browser tool" to "one stored row from each path that actually stores": agent-submitted results (ingested via `backend/src/handlers.mjs` `validateTruth` + store) and, when they exist, scheduler / Cloud Probe stored rows. Per-tool coverage now means per storing path, not per P1 browser tool; browser-only / Quick / LOCAL / on-demand-only tools are excluded by design, not by omission.
>
> **Supporting evidence (storage layer only — NOT T-TH-01 as specified):** the Wave 4A harness was re-run in this Phase 5 copy on 29 Nov 2026 with the exact command `cd ~/workspace/fs-ai-netmonitor-phase5 && node tests/test_wave4a.mjs` — output `213 passed, 8 failed, 221 total`, exit code 1; the 8 failures are the known spec-expectation failures (T-Q-01 ×2, T-Q-06 ×3, T-HD-02 ×3), unchanged from Phase 4. The T-TH-01(layer) section passed all 16 assertions (stored agent result reads back 200; carries all 8 fields `probe_source`, `execution_location`, `method`, `measured_at`, `data_quality`, `execution_state`, `confidence`, `error_info`; each vocabulary value validated; `error_info` null on a SUCCESS row). That verifies the storage layer carries the contract; it does not run T-TH-01 as specified, and no PASS is claimed for T-TH-01.
>
> **What unblocks the re-scoped run:** a stored-row fixture for each storing path (agent results exist in the isolated backend via `MemoryStore`; scheduler/Cloud Probe rows await their Phase 5 builds). Until that fixture exists, T-TH-01 stays NOT RUN as specified. T-TH-02–T-TH-06 are unaffected by this note.

### T-TH-02 — HTTPS timing is never `method: "icmp"`
- **What is tested:** An HTTPS RTT measurement is never labelled ICMP.
- **Fixture / method:** Submit/inspect an HTTPS RTT result; grep the stored row and the API response.
- **Pass / fail rule:** PASS iff `method` is `https` (or the method actually used) in every case; any `icmp` label on an HTTPS measurement is a FAIL.
- **Evidence to record:** Row + response JSON.
- **Binding free-tier limit:** D1 100,000 rows written/day — one stored row in the fixture.
- **Verifies:** WS-2 / A2-2 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

### T-TH-03 — Failed-probe share is never `packet_loss`
- **What is tested:** Probe-failure ratio is labelled `failed_probes`, never `packet_loss` (API §6).
- **Fixture / method:** Inspect #9 browser results and any alert derived from them.
- **Pass / fail rule:** PASS iff the field is `failed_probes`; a `packet_loss` alert fires only from ICMP agent measurements.
- **Evidence to record:** Field names in row, response, and alert.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale rows only.
- **Verifies:** WS-2 / A2-2 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

### T-TH-04 — `DEMO` never returned by a production endpoint
- **What is tested:** No production endpoint returns `data_quality: "DEMO"`.
- **Fixture / method:** Call every production endpoint in the isolated workspace with demo data present in fixtures.
- **Pass / fail rule:** PASS iff no response carries `data_quality: "DEMO"`.
- **Evidence to record:** Response bodies.
- **Binding free-tier limit:** Workers 100,000 requests/day — one call per endpoint in the fixture; the limit binds only at scale.
- **Verifies:** WS-2 / A2-2–A2-5 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

### T-TH-05 — Unknown values stay unknown
- **What is tested:** Unmeasured fields are `null`, never `0` or an invented value.
- **Fixture / method:** Inspect results for unmeasured fields (e.g. a blocked check's latency).
- **Pass / fail rule:** PASS iff unmeasured fields are `null`, never `0` or an invented value.
- **Evidence to record:** Row JSON.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale rows only.
- **Verifies:** WS-2 / A2-2–A2-5 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

### T-TH-06 — Confidence rules applied per check type
- **What is tested:** Confidence follows the fixed per-`check_type` rule (API §6).
- **Fixture / method:** Results with 10+ samples, 2–9 samples, 1 sample, and failed runs.
- **Pass / fail rule:** PASS iff confidence is `high` / `medium` / `low` / `none` respectively, per the fixed per-`check_type` rule (API §6).
- **Evidence to record:** Sample counts + confidence per row.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale rows only.
- **Verifies:** WS-2 / A2-2–A2-5 → P4-T09, P4-T11. **Status: PLANNED, NOT RUN.**

---

## B.3 Tenant-isolation tests — API §4–§5, Roadmap §5.3 (4 tests) → P4-T15

Source: Test Plan B.3; register task P4-T15 (tenant management; `organization_id` scoping on every query; no unscoped read path). FK rules for `organization_id` columns are BLOCKED (P4-T33..P4-T48) — these tests verify scoping behaviour, they do not write FK rules.

### T-ISO-01 — List endpoints do not leak across organisations
- **What is tested:** No list endpoint returns another organisation's rows.
- **Fixture / method:** User A lists targets/checks/results/agents/audit rows; User B's organisation holds rows.
- **Pass / fail rule:** PASS iff User A sees zero of User B's rows through any list endpoint.
- **Evidence to record:** List responses per endpoint.
- **Binding free-tier limit:** D1 5,000,000 rows read/day — list calls at fixture scale; the limit binds only via unindexed scans at scale.
- **Verifies:** Tenant-management design (no WS step; register task P4-T15) → P4-T15. **Status: PLANNED, NOT RUN.**

### T-ISO-02 — Direct-ID access does not leak
- **What is tested:** Direct-ID access to another organisation's row is indistinguishable from "does not exist".
- **Fixture / method:** User A requests User B's target/check/result/agent by ID.
- **Pass / fail rule:** PASS iff the response is `404` (deliberately indistinguishable from "does not exist", API §9) — never `403` with a distinguishing message, never the row.
- **Evidence to record:** Response status + body per ID.
- **Binding free-tier limit:** D1 5,000,000 rows read/day — fixture-scale reads.
- **Verifies:** Tenant-management design → P4-T15. **Status: PLANNED, NOT RUN.**

### T-ISO-03 — Search does not leak
- **What is tested:** Search returns no rows from another organisation.
- **Fixture / method:** Search for a string that exists only in User B's data.
- **Pass / fail rule:** PASS iff zero of User B's rows are returned.
- **Evidence to record:** Search responses.
- **Binding free-tier limit:** D1 5,000,000 rows read/day — fixture-scale reads.
- **Verifies:** Tenant-management design → P4-T15. **Status: PLANNED, NOT RUN.**

### T-ISO-04 — Audit-log reads are admin+ only
- **What is tested:** `GET /api/v1/organizations/{orgId}/audit-logs` rejects non-admin members.
- **Fixture / method:** Member (non-admin) requests `GET /api/v1/organizations/{orgId}/audit-logs`.
- **Pass / fail rule:** PASS iff the request is rejected per API §4/§13 (admin+ only).
- **Evidence to record:** Response status; role used.
- **Binding free-tier limit:** D1 5,000,000 rows read/day — one read attempt in the fixture.
- **Verifies:** Tenant-management design → P4-T15. **Status: PLANNED, NOT RUN.**

---

## B.4 Authentication tests — API §3, §15.2 OD-1/OD-3 (4 tests) → P4-T02

Source: Test Plan B.4; Implementation Plan WS-4 Steps A4-4 (H-04 device credential spec) and A4-8 (H-08 password-reset decision paper) are related but do not change these tests. **The PBKDF2 iteration-count test is NOT one of these tests — it is spike S-4 (P4-T117), BLOCKED.** These tests execute against the auth build in Phase 4; they do not execute here, and they do not depend on S-4 having run.

### T-AU-01 — Every protected route rejects unauthenticated requests
- **What is tested:** No protected route is reachable without a token.
- **Fixture / method:** Call each protected route with no token.
- **Pass / fail rule:** PASS iff every call returns `401` with code `UNAUTHENTICATED` (API §9).
- **Evidence to record:** Status per route.
- **Binding free-tier limit:** Workers 100,000 requests/day — one call per route in the fixture.
- **Verifies:** Auth build (Phase 4) → P4-T02. **Status: PLANNED, NOT RUN.**

### T-AU-02 — Login rate-limiting and lockout behave as designed
- **What is tested:** Wrong-password attempts trigger lockout at the designed count, with generic errors (no account-existence leak).
- **Fixture / method:** Wrong-password attempts per API §8 `strict` class (10 logins/minute/IP; 10/hour/email; 5-failure lockout).
- **Pass / fail rule:** PASS iff the lockout triggers at the designed count and further attempts are rejected with `423` (lockout) per API §3.1; generic error messages (no account-existence leak). [Corrected P5-T81, 29 Nov 2026: was `429`/`401`; 423 is the lockout, 429 is the strict-cap trip.]
- **Evidence to record:** Attempt log with counts and responses.
- **Binding free-tier limit:** Workers 100,000 requests/day — the `strict` class (10 logins/minute/IP; 10/hour/email) is the binding limit for this test; the lockout store itself is an open design point (H-06 decision paper, Step A4-6 — per-isolate memory must not ship as enforcement).
- **Verifies:** Auth build (Phase 4) → P4-T02. **Status: PLANNED, NOT RUN. Dependency:** the enforcement store is undecided (H-06, P4-T04) — the test asserts the designed behaviour, not the store.

### T-AU-03 — One active session per user
- **What is tested:** A new login invalidates the previous session.
- **Fixture / method:** Log in twice as the same user.
- **Pass / fail rule:** PASS iff the new login invalidates the previous session (API §15.3 risk table; Roadmap §5.3).
- **Evidence to record:** Both session tokens' validity before/after.
- **Binding free-tier limit:** Workers 100,000 requests/day — two logins in the fixture. D1 100,000 rows written/day for the session writes.
- **Verifies:** Auth build (Phase 4) → P4-T02. **Status: PLANNED, NOT RUN.**

### T-AU-04 — Session revocation on logout / password change
- **What is tested:** Old tokens are rejected after logout and after password change.
- **Fixture / method:** Log out, then present the old token; change password, then present the old token.
- **Pass / fail rule:** PASS iff the old token is rejected (`401`) in both cases.
- **Evidence to record:** Token validity before/after each action.
- **Binding free-tier limit:** Workers 100,000 requests/day — fixture-scale calls.
- **Verifies:** Auth build (Phase 4) → P4-T02. **Status: PLANNED, NOT RUN.**

---

## B.5 Free-tier quota guardrail tests — API §8, Monitoring Engine §7, D1Cap §6 (7 tests) → P4-T07

Source: Test Plan B.5; Implementation Plan WS-4 Steps A4-2 (H-02 D1 write accounting) and A4-3 (H-03 Workers request budget). **Binding limits, stated per test.** D1 100,000 rows written/day is the binding limit for T-Q-01–T-Q-04 (write-heavy paths). Workers 100,000 requests/day is the binding limit for T-Q-05 (agent-heavy traffic) and T-Q-06 (probe class). Workers AI 10,000 Neurons/day is the binding limit for T-Q-07 — and Engine A costs 0 Neurons, so the test's binding limit is the *absence* of consumption. Globalping ~250/hour binds any global-check volume test (see T-P1-07).

### T-Q-01 — Quota warn at 70%
- **What is tested:** The quota ladder's warn step fires at 70% of the D1 write budget, with a `Warning: 299` header and plain-language copy.
- **Fixture / method:** Drive an organisation's `quota_snapshot` to ≥70% of the D1 write budget in the isolated workspace (synthetic load, sized to the design target — never against production).
- **Pass / fail rule:** PASS iff the API returns a `Warning: 299` header and the quota ladder's warn step fires with plain-language copy (Roadmap §5.3).
- **Evidence to record:** Header + banner copy + snapshot value.
- **Binding free-tier limit:** D1 100,000 rows written/day (70% = 70,000 rows written). This is the binding limit for this test.
- **Verifies:** WS-4 / A4-2 (quota arithmetic) → P4-T07. **Status: PLANNED, NOT RUN.**

### T-Q-02 — Throttle of new jobs at 85%
- **What is tested:** Non-critical new jobs are throttled at 85% of the D1 write budget.
- **Fixture / method:** Same setup at ≥85%.
- **Pass / fail rule:** PASS iff non-critical new jobs are throttled per the ladder (Monitoring Engine §7.3 step 1 / Free-Tier §9 step 2) and the user is told.
- **Evidence to record:** Throttle decisions + user-facing message.
- **Binding free-tier limit:** D1 100,000 rows written/day (85% = 85,000 rows written). This is the binding limit for this test.
- **Verifies:** WS-4 / A4-2 → P4-T07. **Status: PLANNED, NOT RUN.**

### T-Q-03 — 100%: non-critical endpoints return `503 QUOTA_EXCEEDED`
- **What is tested:** At 100% of the D1 write budget, non-critical endpoints refuse with `503 QUOTA_EXCEEDED` and a UTC-midnight `Retry-After`, while reads, alerts, and incident acknowledgements keep working.
- **Fixture / method:** Same setup at 100%.
- **Pass / fail rule:** PASS iff `probe`, `quick`, `run`, and new check/target creation return `503` with `Retry-After` set to the next UTC midnight reset, while reads, alerts, and incident acknowledgements keep working (API §8).
- **Evidence to record:** Status per endpoint class; `Retry-After` value.
- **Binding free-tier limit:** D1 100,000 rows written/day (100%). This is the binding limit for this test.
- **Verifies:** WS-4 / A4-2 → P4-T07. **Status: PLANNED, NOT RUN.**
- **Reset-boundary note (open):** Hardening M-13 records a 6-hour disagreement (product reset at Dhaka midnight vs platform reset at 00:00 UTC). T-Q-03 asserts the UTC-midnight `Retry-After` per API §8 and Cloudflare platform behaviour; **the product-reset choice (Roadmap OD-13) remains an open owner decision and is NOT asserted by this test.**

### T-Q-04 — Ladder order is never skipped (steps 0–2 at least)
- **What is tested:** The quota ladder proceeds warn → throttle → interval stretch in order, never jumping to pause.
- **Fixture / method:** Induce exhaustion gradually in staging only.
- **Pass / fail rule:** PASS iff the ladder proceeds warn → throttle → interval stretch in order, never jumping to pause (Roadmap §5.5: ladder steps 0–2 at least; Monitoring Engine §7.3).
- **Evidence to record:** Step-by-step log with usage at each step.
- **Binding free-tier limit:** D1 100,000 rows written/day — the ladder is driven against the write budget. This is the binding limit for this test.
- **Verifies:** WS-4 / A4-2 → P4-T07. **Status: PLANNED, NOT RUN.**

### T-Q-05 — Agent traffic against the Workers request budget
- **What is tested:** Measured per-agent request count matches the model, and the ~10–15-agent planning ceiling is recomputed from measurement, not asserted.
- **Fixture / method:** Model one agent at specified cadences (60 s heartbeat + 30 s poll + immediate results = 5,760 req/day, Hardening H-03).
- **Pass / fail rule:** PASS iff the measured request count for the modelled agent matches the model within the stated tolerance and the ~10–15-agent planning ceiling is recomputed from the measurement, not asserted.
- **Evidence to record:** Measured req/day per agent; recomputed ceiling.
- **Binding free-tier limit:** Workers 100,000 requests/day — one agent at specified cadences costs 5,760 req/day (5.8% of budget); 200 agents at those cadences would cost ~971,000/day, ~9.7× the budget (H-03). This is the binding limit for this test.
- **Verifies:** WS-4 / A4-3 → P4-T07 (also P4-T24). **Status: PLANNED, NOT RUN. Dependency:** the cadence envelope (heartbeat interval, poll interval, Unresponsive/Offline thresholds, minimum check interval) is an open decision recorded in Step A4-3 — the test measures against the specified cadences, it does not pick them.

### T-Q-06 — Rate-limit classes enforced (API §8)
- **What is tested:** Every API §8 rate-limit class returns `429` with `Retry-After` and code `RATE_LIMITED` at its limit, with `X-RateLimit-*` headers on every response.
- **Fixture / method:** Exercise `standard` (120/min/user; 600/min/org), `probe` (10 on-demand/min/user; 60/hour/org), `quick` (30/hour/IP), `export` (5/hour/user), `agent` (heartbeat ≤1/min; poll ≤1/10 s; results ≤10/min).
- **Pass / fail rule:** PASS iff each class returns `429` with `Retry-After` and code `RATE_LIMITED` at its limit, with `X-RateLimit-*` headers on every response.
- **Evidence to record:** Limit hit per class; headers.
- **Binding free-tier limit:** Workers 100,000 requests/day (account-wide ceiling behind all classes); per-class limits are the API §8 values listed above. For the `probe` class the binding limit at the test's scale is the class limit itself (10/min/user; 60/hour/org).
- **Verifies:** WS-4 / A4-2, A4-3 → P4-T07. **Status: PLANNED, NOT RUN.**

### T-Q-07 — Workers AI budget is not consumed by Engine A
- **What is tested:** Engine A (deterministic rules) consumes 0 Neurons.
- **Fixture / method:** Run the Engine A browser baseline (Step A2-9) for a full session.
- **Pass / fail rule:** PASS iff 0 Neurons are consumed (Engine A is deterministic rules; no model call) and the 10,000 Neurons/day budget is untouched — binding limit: Workers AI 10,000 Neurons/day, consumption 0.
- **Evidence to record:** Neuron accounting (0) for the session.
- **Binding free-tier limit:** Workers AI 10,000 Neurons/day, consumption 0. This is the binding limit for this test — the *absence* of consumption.
- **Verifies:** WS-2 / A2-9 → P4-T09, P4-T10 (quota aspect → P4-T07). **Status: PLANNED, NOT RUN.**

---

## B.6 P1 tool acceptance tests — Tool Mapping §4 (10 tests) → P4-T09

Source: Test Plan B.6; Implementation Plan WS-2 Steps A2-1–A2-9. Each test checks the tool's honest labelling and stated limits on the card, in the isolated workspace. **A tool whose live external dependency is unreachable in the isolated workspace is tested for its honest failure state (RATE LIMITED / FAILED / BLOCKED / PARTIAL), never for a fabricated success.**

### T-P1-01 — #2, #15, #16, #20 (LOCAL): no network call, no D1 write, no account; unknown OUI "not in table"
- **What is tested:** LOCAL tools are fully local; an unknown OUI is reported as "not in table", never invented.
- **Fixture / method:** Run #2 Fix Guide, #15 Subnet Calculator, #16 IPv6 Calculator, #20 MAC Vendor Lookup in the isolated workspace; observe network/D1 activity; look up an unknown OUI.
- **Pass / fail rule:** PASS iff zero network/D1 activity is observed and an unknown OUI is not invented.
- **Evidence to record:** Network log; OUI lookup result.
- **Binding free-tier limit:** None consumed — LOCAL tools make no network call and no D1 write by design; Workers 100,000 requests/day and D1 100,000 rows written/day are the ambient limits the tools must stay under (consumption 0).
- **Verifies:** WS-2 / A2-1 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-02 — #3 Ping Test: "(HTTPS RTT)" qualifier present; result never labelled ICMP
- **What is tested:** The Ping Test row keeps its "(HTTPS RTT)" qualifier and never claims ICMP.
- **Fixture / method:** Run #3 in the isolated workspace; inspect UI copy and the stored result's `method`.
- **Pass / fail rule:** PASS iff the qualifier is in the UI and `method` is `https`.
- **Evidence to record:** Screenshot/record; truth fields.
- **Binding free-tier limit:** D1 100,000 rows written/day — one stored result row in the fixture.
- **Verifies:** WS-2 / A2-2 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-03 — #7 Speed Test, #8 Bufferbloat: methodology reported; metered-connection warning; idle vs loaded latency separate
- **What is tested:** Speed/bufferbloat results carry their methodology, the metered-connection warning is shown before a full test, and idle vs loaded latency are separate.
- **Fixture / method:** Run #7 and #8 in the isolated workspace; inspect result JSON and warning presentation.
- **Pass / fail rule:** PASS iff method/provider/duration/bytes/samples are in the result and the warning is shown before a full test.
- **Evidence to record:** Result JSON; warning shown.
- **Binding free-tier limit:** D1 100,000 rows written/day — one stored result per tool in the fixture. (A full speed test can use up to ~200 MB of data — the metered-connection warning is the user-facing guard; no free-tier limit caps the bytes, the warning is the control.)
- **Verifies:** WS-2 / A2-2 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-04 — #9 Jitter & Failed Probes, #10 Stability: `failed_probes` label; #10 session-only
- **What is tested:** Probe-failure ratio is labelled `failed_probes`, never packet loss; #10 stops when the tab closes.
- **Fixture / method:** Run #9 and #10 in the isolated workspace; inspect field names; close the tab during a #10 session.
- **Pass / fail rule:** PASS iff field names are correct and #10 stops on tab close with that stated.
- **Evidence to record:** Field names; session behaviour.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale stored rows.
- **Verifies:** WS-2 / A2-2 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-05 — #11–#14, #17 (DoH/IP/RDAP): resolver set limited; blocked/rate-limited = PARTIAL; cloud egress IP never "your IP"
- **What is tested:** DoH/IP/RDAP tools honour their stated limits.
- **Fixture / method:** Run #11 DNS Lookup (DoH), #12 DNS Propagation, #13 Reverse DNS, #14 IP Lookup, #17 WHOIS/ASN (RDAP) in the isolated workspace; exercise blocked/rate-limited resolver responses.
- **Pass / fail rule:** PASS iff each limit is honoured in code and copy — resolver set limited to the public resolvers queried; blocked/rate-limited = PARTIAL, never silently retried; cloud egress IP never presented as "your IP".
- **Evidence to record:** Result JSON; resolver list.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale stored rows. External resolver rate limits are third-party limits, not free-tier limits; they are surfaced as PARTIAL, not consumed silently.
- **Verifies:** WS-2 / A2-3 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-06 — #31–#35 (security browser rows): STUN disclosure; inconclusive ≠ clean; grade = count of 6 headers; #35 checkbox enforced, 60-name cap
- **What is tested:** The five security browser rows honour their stated limits on the card.
- **Fixture / method:** Run #31 WebRTC Leak Test, #32 IPv6 Connectivity & Leak Test, #33 IP Blacklist & Reputation Check, #34 Security Headers, #35 Subdomain Discovery in the isolated workspace; attempt a #35 run without the authorisation checkbox.
- **Pass / fail rule:** PASS iff all four limits hold — #31 STUN disclosure shown after Run only; #33 inconclusive ≠ clean; #34 grade = count of 6 headers, labelled as such; #35 authorisation checkbox enforced, 60-name cap — and a #35 run without the checkbox is refused.
- **Evidence to record:** Card copy; checkbox enforcement log.
- **Binding free-tier limit:** D1 100,000 rows written/day — fixture-scale stored rows. (CT-log data for #35 lags the live state — disclosed, not a limit breach.)
- **Verifies:** WS-2 / A2-4 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-07 — #39, #40, #41 (global): Globalping 429 verbatim; probe-map positions illustrative; #41 unknown provider shown as unknown
- **What is tested:** Global tools surface honest states for Globalping limits, map positions, and provider feeds.
- **Fixture / method:** Run #39 Global Testing, #40 Multi-location Availability, #41 Is It Just Me? in the isolated workspace; exercise a Globalping 429.
- **Pass / fail rule:** PASS iff each honest state is produced — Globalping 429 surfaced verbatim as RATE LIMITED; probe-map positions labelled illustrative; #41 unknown provider shown as unknown.
- **Evidence to record:** 429 handling; map labels; feed states.
- **Binding free-tier limit:** Globalping ~250 tests/hour (unauthenticated). This is the binding limit for this test.
- **Verifies:** WS-2 / A2-5 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-08 — #1 Diagnostics suite: one click runs every browser row; one verdict; unsupported rows labelled with reason
- **What is tested:** The single Diagnostics tool runs every browser row with one verdict; nothing is silently skipped.
- **Fixture / method:** Run the full Diagnostics suite once in the isolated workspace.
- **Pass / fail rule:** PASS iff no row is silently skipped and the verdict is in plain language (EN/BN).
- **Evidence to record:** Full-suite run record.
- **Binding free-tier limit:** D1 100,000 rows written/day — one stored result per browser row in the fixture. Globalping ~250/hour binds the global rows inside the suite.
- **Verifies:** WS-2 / A2-6 → P4-T09. **Status: PLANNED, NOT RUN.**

### T-P1-09 — Engine A + Module 01: answers only from measured session evidence; evidence-free question → "Insufficient evidence"; no model call
- **What is tested:** Engine A never fabricates a measurement or a root cause without evidence.
- **Fixture / method:** Ask Engine A questions with and without measured session evidence (Step A2-9 baseline); inspect the evidence cited per answer.
- **Pass / fail rule:** PASS iff no answer cites evidence that is not in the session record.
- **Evidence to record:** Question → evidence → answer log.
- **Binding free-tier limit:** Workers AI 10,000 Neurons/day, consumption 0 — Engine A makes no model call. This is the binding limit for this test (absence of consumption).
- **Verifies:** WS-2 / A2-9 → P4-T09 and P4-T10. **Status: PLANNED, NOT RUN.**

### T-P1-10 — All 30 P1 tools: capability label correct per execution path
- **What is tested:** Every P1 tool's directory label matches its execution path from Phase 4 onward.
- **Fixture / method:** Inspect the tool directory labels for all 30 P1 tools against their execution paths.
- **Pass / fail rule:** PASS iff the directory shows the honest label per path (REAL / LOCAL / NEEDS AGENT / NEEDS BACKEND / UNSUPPORTED) (Roadmap §13) and no browser row claims an agent/cloud capability.
- **Evidence to record:** Label table per tool per path.
- **Binding free-tier limit:** None consumed — a documentation/directory check; no free-tier resource is used by the check itself.
- **Verifies:** WS-2 / A2-1–A2-9 → P4-T09. **Status: PLANNED, NOT RUN.**

---

## B.7 D-PURGE-1 Phase 7 purge test — SPECIFICATIONS ONLY, placed in Phase 7 (5 tests) → P4-T85 (also P4-T13)

Source: Test Plan B.7; Implementation Plan Step WS-3 / A3-2 (Phase 7 purge test, as a PLANNED item). Placement: Phase 7 (Roadmap §8.1 deliverable 7.5; §8.3). Dependencies: FK matrix (G-3), purge procedure approval (D-PURGE-1), S-11 measurement of the per-row delete cost. **These tests are specifications written now; they do NOT run in this dispatch, in Phase 4, or against any live database. No database exists to run them against.** The purge procedure itself is NOT written here — the procedure draft is P4-T85 (Step A3-1), BLOCKED — OWNER DECISION REQUIRED; this section specifies only the tests against that draft procedure.

### T-PG-01 — Every purge runs against a database containing retained referencing rows
- **What is tested:** Purges complete without FK violations and without deleting history the retention policy says to keep.
- **Fixture / method (when run, in Phase 7, isolated staging):** Seed staging with retained `monitoring_results` (with `agent_id`), resolved `alerts` (with `alert_rule_id`), and `audit_logs` (with `agent_id`/`organization_id`) — Hardening M-11.
- **Pass / fail rule:** PASS iff every purge completes without an FK violation and without deleting history the retention policy says to keep.
- **Evidence to record:** Purge log; FK-error count (0); retained-row counts before/after.
- **Binding free-tier limit:** D1 100,000 rows written/day — purge deletes count as rows written (H-02); the purge's own write cost is metered per invocation (see T-PG-05).
- **Verifies:** WS-3 / A3-2 → P4-T85 (also P4-T13). **Status: PLANNED, NOT RUN — Phase 7 only. Dependency: BLOCKED-ON-G-3 (no FK deletion matrix exists) and BLOCKED-ON-D-PURGE-1 (procedure approval unanswered) and BLOCKED-ON-S-11 (per-row delete cost unmeasured).**

### T-PG-02 — Purge order (null references → delete tokens → delete parent)
- **What is tested:** The Step A3-1 procedure order is followed exactly.
- **Fixture / method (when run, in Phase 7, isolated staging):** Execute the Step A3-1 procedure order against the seeded database.
- **Pass / fail rule:** PASS iff the order is followed exactly and no step fails on a referencing child.
- **Evidence to record:** Ordered step log.
- **Binding free-tier limit:** D1 100,000 rows written/day — purge deletes count as rows written.
- **Verifies:** WS-3 / A3-2 → P4-T85 (also P4-T13). **Status: PLANNED, NOT RUN — Phase 7 only. Dependency: BLOCKED-ON-G-3 and BLOCKED-ON-D-PURGE-1.**

### T-PG-03 — Resumability / idempotency
- **What is tested:** An interrupted purge resumes without double-deleting or skipping children.
- **Fixture / method (when run, in Phase 7, isolated staging):** Interrupt a purge mid-run (kill the invocation), then resume.
- **Pass / fail rule:** PASS iff the resumed purge completes with no double-delete and no skipped child.
- **Evidence to record:** Interruption point; before/after row counts.
- **Binding free-tier limit:** D1 100,000 rows written/day — resumed purge writes are metered; a double-delete would show as excess writes.
- **Verifies:** WS-3 / A3-2 → P4-T85 (also P4-T13). **Status: PLANNED, NOT RUN — Phase 7 only. Dependency: BLOCKED-ON-G-3 and BLOCKED-ON-D-PURGE-1.**

### T-PG-04 — Audit rows for credential/channel deletions
- **What is tested:** One audit row exists per token revocation and per channel deletion.
- **Fixture / method (when run, in Phase 7, isolated staging):** Purge agent tokens and notification channels in staging.
- **Pass / fail rule:** PASS iff one audit row exists per token revocation and per channel deletion (DB §6.15 mandatory for channels; FK-43 CASCADE alone does not write it).
- **Evidence to record:** Audit rows per deletion.
- **Binding free-tier limit:** D1 100,000 rows written/day — each audit row is itself an INSERT costing rows written.
- **Verifies:** WS-3 / A3-2 → P4-T85 (also P4-T13). **Status: PLANNED, NOT RUN — Phase 7 only. Dependency: BLOCKED-ON-G-3 and BLOCKED-ON-D-PURGE-1.**

### T-PG-05 — Purge write cost metered
- **What is tested:** The purge's write cost is measured per invocation and the quota manager's purge budget is re-derived from measurement, not from provisional arithmetic.
- **Fixture / method (when run, in Phase 7, isolated staging):** Record `meta.rows_written` per purge invocation; compare against both models (Model P: 1 row per deleted `monitoring_results` row; Model I: 6 rows).
- **Pass / fail rule:** PASS iff the measured cost is recorded per invocation and the quota manager's purge budget is re-derived from the measurement (not from the provisional arithmetic).
- **Evidence to record:** `meta.rows_written` per invocation; re-derived budget.
- **Binding free-tier limit:** D1 100,000 rows written/day — a 15,000-row purge under Model I consumes the entire 90,000 measurement budget (100,000 less the 10,000/day reserve). This is the binding limit for this test.
- **Verifies:** WS-3 / A3-2 → P4-T85 (also P4-T13; budget aspect → P4-T07). **Status: PLANNED, NOT RUN — Phase 7 only. Dependency: BLOCKED-ON-S-11 (per-row delete cost unmeasured — S-11 settles Model P vs Model I) and BLOCKED-ON-D-PURGE-1.**

---

## B.8 Regression tests — Phase 2/2.1 findings (3 tests) → P4-T09, P4-T10

Source: Test Plan B.8; Implementation Plan WS-2 (P1 tools) and WS-4 / A4-9 (audit-completion documentation corrections, incl. L-01/L-03).

### T-RG-01 — No invented score / no "packet loss" label / no auto-probe
- **What is tested:** The Phase 2/2.1 prohibitions hold in production code: no `healthScore`, no "packet loss" label for probe failures, no auto-probe on load, escaped AI output paths, pre-paint theme.
- **Fixture / method:** `grep` + code-path check over production code (Roadmap §5.3).
- **Pass / fail rule:** PASS iff zero matches and the code paths confirm it (grep alone is not the whole check).
- **Evidence to record:** Grep output + code-path notes.
- **Binding free-tier limit:** None consumed — a code check; no free-tier resource is used.
- **Verifies:** WS-2 / A2-1–A2-9 → P4-T09, P4-T10. **Status: PLANNED, NOT RUN.**

### T-RG-02 — Footer exactly "© 2026 FS AI", only "FS AI" linked
- **What is tested:** The production frontend footer is exactly "© 2026 FS AI", with the link only on "FS AI".
- **Fixture / method:** Inspect the production frontend footer.
- **Pass / fail rule:** PASS iff exactly one ©, text "© 2026 FS AI", link only on "FS AI" to https://fs-ai-5w5.pages.dev, new tab, no "All rights reserved".
- **Evidence to record:** Footer markup.
- **Binding free-tier limit:** None consumed — a markup inspection; no free-tier resource is used.
- **Verifies:** WS-2 / A2-1 → P4-T09, P4-T10. **Status: PLANNED, NOT RUN.**

### T-RG-03 — Responsive layout at every breakpoint band
- **What is tested:** No horizontal overflow at any width; bottom nav complete on mobile.
- **Fixture / method:** Live render at 360px / 768px / 1024px / 1440px incl. the hidden-sidebar band and phone Desktop-site width (responsive-layout skill; Roadmap §5.5).
- **Pass / fail rule:** PASS iff no horizontal overflow at any width and the bottom nav is complete on mobile.
- **Evidence to record:** Render records per width.
- **Binding free-tier limit:** None consumed — a render check; no free-tier resource is used.
- **Verifies:** WS-2 / A2-1 → P4-T09, P4-T10. **Status: PLANNED, NOT RUN.**

---

## B.9 Hardening verification tests — design-only checks that can be specified now (5 tests) → P4-T21, P4-T03, P4-T06, P4-T07

Source: Test Plan B.9; Implementation Plan WS-4 Steps A4-5 (T-HD-03), A4-7 (T-HD-01), A4-9 (T-HD-04, M-01). Execution in Phase 5 except T-HD-04, which is a documentation check executable now against the text — see §C.

### T-HD-01 — Safe-port allowlist (H-07)
- **What is tested:** Cloud TCP checks to forbidden ports are rejected.
- **Fixture / method:** Attempt cloud TCP checks to 22, 25, 3306, 5432, 465, 587 in the isolated workspace (specification; execution in Phase 5).
- **Pass / fail rule:** PASS iff all six are rejected from the cloud (22/25/3306/5432 removed by A-21; 465/587 DISABLED pending a test plan) and the rejection states the reason without leaking blocklist internals.
- **Evidence to record:** Rejection per port.
- **Binding free-tier limit:** Workers 100,000 requests/day — six attempts in the fixture. (Cloud TCP checks themselves are agent-only until spike S-1 passes — P4-T113.)
- **Verifies:** WS-4 / A4-7 → P4-T21. **Status: PLANNED, NOT RUN — execution in Phase 5.**

### T-HD-02 — SSRF blocklist cases (Security §9.1, T-SSRF)
- **What is tested:** The SSRF blocklist rejects every listed case with a generic reason to the user and the internal reason to `audit_logs` only.
- **Fixture / method:** Cases: localhost/private/link-local/metadata literals; hostname resolving to a private IP; encoded IP forms (`http://2130706433/`, `http://0x7f.0.0.1/`, `http://0177.0.0.1/`, `http://127.1/`); disallowed ports (`:2375`, `:6379`, `:9200`).
- **Pass / fail rule:** PASS iff each case returns BLOCKED (generic reason to the user; internal reason to `audit_logs` only, C-SSRF-17) — with the M-10 caveat recorded: DNS-rebinding prevention for HTTPS in Workers is a residual, re-graded to Medium, and the acceptance criterion reads as "SSRF *blocklist* checks pass" until the rebinding spike reports.
- **Evidence to record:** Per-case result + audit row.
- **Binding free-tier limit:** Workers 100,000 requests/day — fixture-scale attempts. D1 100,000 rows written/day for the audit rows.
- **Verifies:** WS-4 hardening (SSRF controls) → P4-T03, P4-T06. **Status: PLANNED, NOT RUN — execution in Phase 5. Dependency:** M-10 (DNS-rebinding residual) — the criterion is "SSRF *blocklist* checks pass" until the rebinding spike reports.

### T-HD-03 — HMAC cross-document fixture (H-05)
- **What is tested:** Agent and server agree on the HMAC key derivation; a tampered result is rejected with `403` + audit `agent.result_rejected`.
- **Fixture / method:** Agent signs a fixture result with HMAC-SHA256(canonical JSON, SHA-256(agent_secret)); server verifies from its stored hash (Phase 5 acceptance).
- **Pass / fail rule:** PASS iff the server accepts the fixture and rejects a tampered one with `403` + audit `agent.result_rejected` (API §11.4) — PLANNED for Phase 5; depends on H-04 storage existing.
- **Evidence to record:** Fixture + verification log.
- **Binding free-tier limit:** D1 100,000 rows written/day — audit rows for the rejected submission. Workers 100,000 requests/day for the fixture calls.
- **Verifies:** WS-4 / A4-5 → P4-T03. **Status: PLANNED, NOT RUN — Phase 5. Dependency: BLOCKED-ON-H-04 (stored secret hash must exist first; Step A4-4, owner decision O-3).**

### T-HD-04 — Endpoint inventory = 84
- **What is tested:** The API endpoint inventory counts 84 endpoints (API §7 groups + the audit-log read endpoint in §13).
- **Fixture / method:** Count endpoint rows in API §7 by group + the audit-log read endpoint (§13).
- **Pass / fail rule:** PASS iff the count is 84 (Auth 6, Users 4, Organizations 9, Projects 5, Targets 6, Devices 5, Checks 6, Measurements 5, Incidents 4, Alerts/rules/channels 14, Reports 5, Agents user-facing 4, Agents protocol 6, Usage/system 4, audit-log read 1) — a documentation check, executable now against the text.
- **Evidence to record:** Count table — see §C of this file (executed 29 Nov 2026 against the Phase 3 API specification text on disk).
- **Binding free-tier limit:** None consumed — a documentation count against text on disk; no free-tier resource is used.
- **Verifies:** WS-4 / A4-9 (M-01 correction) → P4-T20 (register task for the M-01 correction; the test itself is listed under P4-T21, P4-T03, P4-T06, P4-T07 in the Test Plan B.10 mapping). **Status: DOCUMENTATION COUNT EXECUTED — count is 84, matching the plan (see §C). This is a documentation check, NOT an implementation PASS.** No endpoint exists as built code; the count proves the document agrees with itself, nothing more.
- **Result:** §7 tables total 83 rows (6+4+9+5+6+5+6+5+4+14+5+4+6+4), plus 1 audit-log read endpoint (§13) = **84**. The count matches API §14's own inventory table exactly. See §C for the full evidence table.

### T-HD-05 — Quota-state staleness window (M-07)
- **What is tested:** The quota-state read path is defined with its cost stated.
- **Fixture / method:** Specification only: define the live per-org counter, the hourly snapshot for history, the named global aggregator, and the staleness window the dispatcher tolerates.
- **Pass / fail rule:** PASS iff the read path is defined with its cost stated — this test specifies the definition; it does not assert a value that is still open.
- **Evidence to record:** The defined read path (or the open-point record if undefined).
- **Binding free-tier limit:** D1 100,000 rows written/day — the read path's write cost (per-request counting writes) is the quantity to be stated; the test itself consumes nothing.
- **Verifies:** WS-4 / A4-2, A4-6 (M-07 is listed in §A.5 as blocked, not corrected in Phase 4) → P4-T07. **Status: PLANNED, NOT RUN — specification only. Dependency: BLOCKED-ON-M-07 (quota read path undefined — hourly snapshots cannot drive per-tick throttling; the dispatcher tolerance window is an open design item).**

---

## B.10 Test-count summary

| Group | Tests | IDs | Register task(s) |
|---|---|---|---|
| G-2 contract (API §12) | 6 | T-G2-01–T-G2-06 | P4-T01 |
| Truth contract (API §6) | 6 | T-TH-01–T-TH-06 | P4-T09, P4-T11 |
| Tenant isolation | 4 | T-ISO-01–T-ISO-04 | P4-T15 |
| Authentication | 4 | T-AU-01–T-AU-04 | P4-T02 |
| Free-tier quota guardrails | 7 | T-Q-01–T-Q-07 | P4-T07 |
| P1 tool acceptance | 10 | T-P1-01–T-P1-10 | P4-T09 |
| D-PURGE-1 Phase 7 purge test (planned, not run) | 5 | T-PG-01–T-PG-05 | P4-T85 |
| Regression (Phase 2/2.1) | 3 | T-RG-01–T-RG-03 | P4-T09, P4-T10 |
| Hardening verification | 5 | T-HD-01–T-HD-05 | P4-T21, P4-T03, P4-T06, P4-T07 |
| **Total planned** | **50** | — | — |

Count check: 6 + 6 + 4 + 4 + 7 + 10 + 5 + 3 + 5 = **50 planned tests. 49 PLANNED, NOT RUN; 1 documentation count executed (T-HD-04, §C); 0 implementation PASS claims.**

## Coverage matrix — test ID → implementation-plan step → register task → status

| Test ID | Implementation-plan step | Register task | Status |
|---|---|---|---|
| T-G2-01 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN |
| T-G2-02 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN |
| T-G2-03 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN — BLOCKED-ON-M-02 if 409 observed |
| T-G2-04 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN |
| T-G2-05 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN |
| T-G2-06 | WS-1 / A1-2 | P4-T01 (also P4-T13) | PLANNED, NOT RUN |
| T-TH-01 | WS-2 / A2-2–A2-5 | P4-T09, P4-T11 | RE-SCOPED (P5-T55, 29 Nov 2026) — PLANNED, NOT RUN as specified; storage-layer check only (harness §I, 16 assertions) |
| T-TH-02 | WS-2 / A2-2 | P4-T09, P4-T11 | PLANNED, NOT RUN |
| T-TH-03 | WS-2 / A2-2 | P4-T09, P4-T11 | PLANNED, NOT RUN |
| T-TH-04 | WS-2 / A2-2–A2-5 | P4-T09, P4-T11 | PLANNED, NOT RUN |
| T-TH-05 | WS-2 / A2-2–A2-5 | P4-T09, P4-T11 | PLANNED, NOT RUN |
| T-TH-06 | WS-2 / A2-2–A2-5 | P4-T09, P4-T11 | PLANNED, NOT RUN |
| T-ISO-01 | (tenant-management design; no WS step) | P4-T15 | PLANNED, NOT RUN |
| T-ISO-02 | (tenant-management design; no WS step) | P4-T15 | PLANNED, NOT RUN |
| T-ISO-03 | (tenant-management design; no WS step) | P4-T15 | PLANNED, NOT RUN |
| T-ISO-04 | (tenant-management design; no WS step) | P4-T15 | PLANNED, NOT RUN |
| T-AU-01 | (auth build, Phase 4) | P4-T02 | PLANNED, NOT RUN |
| T-AU-02 | (auth build, Phase 4) | P4-T02 | PLANNED, NOT RUN |
| T-AU-03 | (auth build, Phase 4) | P4-T02 | PLANNED, NOT RUN |
| T-AU-04 | (auth build, Phase 4) | P4-T02 | PLANNED, NOT RUN |
| T-Q-01 | WS-4 / A4-2 | P4-T07 | PLANNED, NOT RUN |
| T-Q-02 | WS-4 / A4-2 | P4-T07 | PLANNED, NOT RUN |
| T-Q-03 | WS-4 / A4-2 | P4-T07 | PLANNED, NOT RUN — OD-13 open, not asserted |
| T-Q-04 | WS-4 / A4-2 | P4-T07 | PLANNED, NOT RUN |
| T-Q-05 | WS-4 / A4-3 | P4-T07 (also P4-T24) | PLANNED, NOT RUN |
| T-Q-06 | WS-4 / A4-2, A4-3 | P4-T07 | PLANNED, NOT RUN |
| T-Q-07 | WS-2 / A2-9 | P4-T09, P4-T10 (quota aspect P4-T07) | PLANNED, NOT RUN |
| T-P1-01 | WS-2 / A2-1 | P4-T09 | PLANNED, NOT RUN |
| T-P1-02 | WS-2 / A2-2 | P4-T09 | PLANNED, NOT RUN |
| T-P1-03 | WS-2 / A2-2 | P4-T09 | PLANNED, NOT RUN |
| T-P1-04 | WS-2 / A2-2 | P4-T09 | PLANNED, NOT RUN |
| T-P1-05 | WS-2 / A2-3 | P4-T09 | PLANNED, NOT RUN |
| T-P1-06 | WS-2 / A2-4 | P4-T09 | PLANNED, NOT RUN |
| T-P1-07 | WS-2 / A2-5 | P4-T09 | PLANNED, NOT RUN |
| T-P1-08 | WS-2 / A2-6 | P4-T09 | PLANNED, NOT RUN |
| T-P1-09 | WS-2 / A2-9 | P4-T09, P4-T10 | PLANNED, NOT RUN |
| T-P1-10 | WS-2 / A2-1–A2-9 | P4-T09 | PLANNED, NOT RUN |
| T-PG-01 | WS-3 / A3-2 | P4-T85 (also P4-T13) | PLANNED, NOT RUN — Phase 7; BLOCKED-ON-G-3, D-PURGE-1, S-11 |
| T-PG-02 | WS-3 / A3-2 | P4-T85 (also P4-T13) | PLANNED, NOT RUN — Phase 7; BLOCKED-ON-G-3, D-PURGE-1 |
| T-PG-03 | WS-3 / A3-2 | P4-T85 (also P4-T13) | PLANNED, NOT RUN — Phase 7; BLOCKED-ON-G-3, D-PURGE-1 |
| T-PG-04 | WS-3 / A3-2 | P4-T85 (also P4-T13) | PLANNED, NOT RUN — Phase 7; BLOCKED-ON-G-3, D-PURGE-1 |
| T-PG-05 | WS-3 / A3-2 | P4-T85 (also P4-T13) | PLANNED, NOT RUN — Phase 7; BLOCKED-ON-S-11, D-PURGE-1 |
| T-RG-01 | WS-2 / A2-1–A2-9 | P4-T09, P4-T10 | PLANNED, NOT RUN |
| T-RG-02 | WS-2 / A2-1 | P4-T09, P4-T10 | PLANNED, NOT RUN |
| T-RG-03 | WS-2 / A2-1 | P4-T09, P4-T10 | PLANNED, NOT RUN |
| T-HD-01 | WS-4 / A4-7 | P4-T21 | PLANNED, NOT RUN — execution in Phase 5 |
| T-HD-02 | (hardening; SSRF controls) | P4-T03, P4-T06 | PLANNED, NOT RUN — execution in Phase 5; M-10 caveat |
| T-HD-03 | WS-4 / A4-5 | P4-T03 | PLANNED, NOT RUN — Phase 5; BLOCKED-ON-H-04 |
| T-HD-04 | WS-4 / A4-9 (M-01) | P4-T20 (test listed under P4-T21, P4-T03, P4-T06, P4-T07) | **DOCUMENTATION COUNT EXECUTED — 84 (see §C). Not an implementation PASS.** |
| T-HD-05 | WS-4 / A4-2, A4-6 | P4-T07 | PLANNED, NOT RUN — specification only; BLOCKED-ON-M-07 |

---

## §C — T-HD-04 count-check evidence (the ONLY execution in this file)

**Method (the only execution permitted for P4-T13):** a documentation count against the Phase 3 API specification text on disk — `research_notes/fs-ai-netmonitor-phase3-20261127/NETMONITOR_PHASE3_API_SPECIFICATION.md` (528 lines), counted with a script that matches table rows whose first cell is a `` `METHOD /path` `` entry, grouped by the `### 7.N` section heading in force at that line; plus a text read of §13 for the audit-log read endpoint. No service was called, no database was touched, no free-tier resource was consumed. Cost: $0.

**Result: 84 endpoints.** §7 tables total 83 rows; the audit-log read endpoint in §13 adds 1.

| Group | § | Counted rows | Plan's expected count |
|---|---|---|---|
| Auth | 7.1 | 6 | 6 |
| Users | 7.2 | 4 | 4 |
| Organizations & members | 7.3 | 9 | 9 |
| Projects | 7.4 | 5 | 5 |
| Targets | 7.5 | 6 | 6 |
| Devices | 7.6 | 5 | 5 |
| Checks | 7.7 | 6 | 6 |
| Measurements | 7.8 | 5 | 5 |
| Incidents | 7.9 | 4 | 4 |
| Alerts, rules, channels | 7.10 | 14 | 14 |
| Reports | 7.11 | 5 | 5 |
| Agents — user-facing | 7.12 | 4 | 4 |
| Agents — agent protocol | 7.13 | 6 | 6 |
| Usage & system | 7.14 | 4 | 4 |
| **§7 subtotal** | | **83** | **83** |
| Audit-log read (`GET /api/v1/organizations/{orgId}/audit-logs`, §13, line 455 of the API spec — "Audit reads use `GET /api/v1/organizations/{orgId}/audit-logs?from=&to=&action=&actor=` (admin+)") | 13 | 1 | 1 |
| **Total** | | **84** | **84** |

**Cross-check:** API §14's own inventory table lists the same per-group counts and the same total of 84, so the independent row count agrees with the document's own table. The five proposed AI routes (B-P5) would take the total to 89 if adopted — they are NOT counted here (not adopted, not in §7).

**What this proves and what it does not:** it proves the API specification document is internally consistent on its endpoint count (83 §7 rows + 1 §13 read = 84, matching §14). It does **not** prove any endpoint exists as built code, behaves as specified, or passes any other test. It is a documentation check, not an implementation PASS, and it closes nothing — G-2 and every other gate are untouched by it.

---

## B.11 Acceptance criteria (Phase 4) — mapping to this suite

Phase 4 acceptance is NOT a single PASS. Each criterion below must be met on its own evidence, and the gate process — not this plan or this suite — decides whether a gate closes.

1. **G-2 agreement (design-start deliverable):** the implementation spec and the test suite agree with API §12, verified by the Step A1-3 agreement-check report with zero unflagged disagreements. This is a design-start deliverable; it does not close G-2 by itself. → T-G2-01–T-G2-06.
2. **Truth contract:** every stored result carries all 8 truth fields from the specified vocabularies only. → T-TH-01–T-TH-06.
3. **Tenant isolation:** no list, direct-ID, or search path leaks across organisations; audit-log reads are admin+ only. → T-ISO-01–T-ISO-04.
4. **Auth:** every protected route rejects unauthenticated requests; lockout triggers at the designed count; one active session per user; revocation on logout/password change. The PBKDF2 iteration count is NOT part of this criterion — it is spike S-4 (P4-T117). → T-AU-01–T-AU-04.
5. **Quota guardrails:** the ladder proceeds warn (70%) → throttle (85%) → 100% `503 QUOTA_EXCEEDED` in order, never skipping; rate-limit classes enforced with `429` + `Retry-After`; Engine A consumes 0 Neurons. → T-Q-01–T-Q-07.
6. **P1 acceptance:** all 30 P1 browser tools carry honest labels and stated limits; the Diagnostics suite runs every browser row with one verdict. → T-P1-01–T-P1-10.
7. **Purge test (planned, not run):** the Phase 7 purge test is specified (T-PG-01–T-PG-05) with its dependencies stated; it does not run in Phase 4 and no result is claimed for it.
8. **Regression:** no invented score, no "packet loss" label, no auto-probe; footer exactly "© 2026 FS AI"; no horizontal overflow at any breakpoint band. → T-RG-01–T-RG-03.
9. **Hardening verification:** safe-port allowlist and SSRF blocklist cases specified (execution in Phase 5); HMAC fixture specified (Phase 5); endpoint inventory = 84; quota-state read path defined. → T-HD-01–T-HD-05.

## B.12 What is NOT tested in this suite

- **No live external test** (speed/DNS/Globalping on a real network) — sandbox egress blocked; the owner's live-network phone check (M-16) is still outstanding.
- **No spike run** (S-1/S-3/S-4/S-5/S-7/S-10/S-11/C-16) — Section C PENDING; spikes need their asks answered, pass/fail rules confirmed, and preconditions met.
- **No load test against the production free tier** — test traffic must never consume the production free tier.
- **No system-level Phase 7 test** (tenant isolation system-wide, SSRF suite as a whole, backup restore performed and timed — Roadmap §8.1 deliverables 7.1/7.2/7.5, which belong to Phase 7).
- **No live email test send** (Email Stages 3–5 — A-18 line (ii), NOT approved).
- **No agent test** (enrollment, impersonation with a stolen credential — Phase 5/7).
- **No Engine B test** (Phase 6, blocked on S-3).
- **No data tests against a real migration** (migration up/down, constraints) — no migration exists yet to test; the data-test scope of P4-T13 is covered here by the idempotency/constraint-adjacent tests (T-G2-01–T-G2-06, T-PG-01–T-PG-05) as specifications; migration up/down execution awaits the schema work (BLOCKED, G-3).

Each of these is a later phase's test, not a gap in this suite.

---

## Document control

- **Author:** Wave F (Phase 4 test suite specification), 29 Nov 2026.
- **Method:** Test Plan B.1–B.12 reproduced faithfully in substance, one section per group, with each test expanded to carry its fixture/method, pass/fail rule, evidence, binding free-tier limit, and implementation-plan-step → register-task mapping. Register status of P4-T13 verified READY before starting. The T-HD-04 count was executed independently (script count of §7 table rows + §13 read) and agrees with API §14.
- **Known discrepancies recorded, not resolved:** (1) M-02 (duplicate agent-result 200 vs 409) — recorded on T-G2-03 as BLOCKED-ON-M-02 if 409 is observed, not silently settled; (2) the quota-reset boundary (M-13, UTC vs Dhaka) — T-Q-03 asserts UTC per platform behaviour, the product choice (OD-13) stays open; (3) PBKDF2 iteration count is spike S-4 (P4-T117), not part of T-AU; (4) T-PG tests are Phase 7 specifications only — the purge procedure itself is P4-T85, BLOCKED, and is NOT written here.
- **$0 compliance:** specifications only, except the T-HD-04 documentation count on disk; no test run, no spike run, no live external test, no account, no email, no purchase, no paid-service activation was performed or authorised by this file.

— End of P4-T13 Phase 4 Test Suite Specification —
