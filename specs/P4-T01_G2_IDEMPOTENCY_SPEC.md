# P4-T01 — G-2 Implementation Specification + Test Suite + Agreement Check

**Task:** P4-T01 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN SPECIFICATION ONLY. No code, no endpoint, no migration, no deploy.
**Gate status (NOT re-graded):** G-2 PARTIAL. This deliverable does **not** close G-2 — closure is a gate decision, not a document.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Frozen input:** API Specification §12 (integrated by C-06), read in full 29 Nov 2026.
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. How to read this document

This file is three deliverables in one, per Implementation Plan WS-1:

- **Part A (Step A1-1)** — the G-2 implementation specification: the two-branch idempotency rule written as buildable spec.
- **Part B (Step A1-2)** — the G-2 test suite: T-G2-01–T-G2-06 as executable test specifications. **All PLANNED, NOT RUN. 0 PASS claims.**
- **Part C (Step A1-3)** — the agreement check: spec ↔ suite ↔ API §12, clause by clause, with findings.
- **§7** — the M-02 decision paper (open conflict, recorded verbatim, **not settled**).

No endpoint is added or removed by this spec. **Endpoint count stays 84** (API §14, corrected by Hardening M-01; see P4-T06 for the row-by-row count).

---

## PART A — Implementation specification (Step A1-1)

### A.1 Endpoints that accept `Idempotency-Key` (clause G2-01)

Clients send `Idempotency-Key: <uuid>` on exactly these creation paths (API §12, first bullet):

| # | Endpoint | Created row | Source |
|---|---|---|---|
| 1 | `POST /api/v1/organizations/{orgId}/targets` | `monitoring_targets` | API §12; §7.5 |
| 2 | `POST /api/v1/organizations/{orgId}/checks` | `monitoring_checks` | API §12; §7.7 |
| 3 | `POST /api/v1/organizations/{orgId}/alert-rules` | `alert_rules` | API §12; §7.10 ("Create an alert rule. Idempotency-Key accepted.") |
| 4 | `POST /api/v1/organizations/{orgId}/devices/{deviceId}/refresh` | `agent_jobs` (agent job creation) | API §12; §7.6 |
| 5 | `POST /api/v1/organizations/{orgId}/checks/{checkId}/run` (agent checks only) | `agent_jobs` (agent job creation) | API §12; §7.7 |
| 6 | Manual alert creation | `alerts` | API §12 (named; no dedicated manual-create endpoint exists in §7 — see open point OP-01 in §8) |

No other endpoint accepts the header. Adding idempotency to any further endpoint is a spec change, not an implementation detail.

### A.2 Storage rule (clause G2-02)

- The key is stored on the created row in the `idempotency_key` column (DB Design §12; API §12).
- Uniqueness is enforced by `UNIQUE(organization_id, idempotency_key)` on each table that carries the column: `monitoring_targets` (none — see note below), `monitoring_checks` (§6.6), `agent_jobs` (§6.11, `idempotency_key TEXT NOT NULL`), `monitoring_results` (§6.7, partial unique where not null), `alerts` (§6.12, key column exists for manual alert creation).
- **Note on `monitoring_targets`:** DB §6.5 defines no `idempotency_key` column on `monitoring_targets`, although API §12 names target creation as a key-accepting endpoint and DB §12 says the key "is stored on the created row (`idempotency_key` column)". The column must exist on `monitoring_targets` for G2-01 row 1 to be implementable — record as open point OP-02 (§8). The same applies to `alert_rules` (DB §6.13 defines no `idempotency_key` column; API §7.10 says the endpoint accepts the key). Do not silently add columns here; the schema draft (P4-T05) carries them as design-draft additions flagged to OP-02.
- Keys are scoped per organization **and** per resource type (API §12; DB §12): the same key string used for a target and a check is not a collision.
- Keys are retained for the life of the row they created. There is no separate idempotency table in the 18-table budget (DB §12).
- A key is never reused across organizations (API §12).

### A.3 Branch 1 — same key + same payload → 200 + replay header (clause G2-03)

> "A repeat request with the same key returns the original response with `200 OK` and header `Idempotency-Replayed: true`. It does not create a second row, a second job, or a second alert." (API §12)

Implementation rules:

- **G2-03a.** On a repeat request whose key matches an existing row in the same organization and resource type **and** whose payload is identical to the stored original request, the server MUST return `200 OK` with header `Idempotency-Replayed: true` and the original response body.
- **G2-03b.** "Original response" means the response as first returned, including the original `201`-created representation of the row (the replay itself is `200`, not `201`). The replayed body MUST equal the first response body except for the status line (see T-G2-01 pass rule).
- **G2-03c.** No second row, no second job, no second alert is created on this branch — including no duplicate `audit_logs` row for a second creation. (The replay itself is audited per G2-09, not as a second creation.)
- **G2-03d.** "Same payload" means byte-identical request semantics after the API layer's normalisation (field order and insignificant whitespace do not count as different; any difference in a request field value counts as different). The comparison is performed against the stored original request payload, so the implementation MUST persist the original request payload (or its canonical hash) alongside the key. API §12 does not name the storage for the original payload — record as open point OP-03 (§8): the schema draft (P4-T05) must state where the original payload/hash lives; no new table may be added without owner approval (no 19th table).

### A.4 Branch 2 — same key + different payload → 409 + existing reference (clause G2-04)

> "A request with the same `Idempotency-Key` but a **different payload/request** returns **HTTP 409** and does not create a second row, a second job, or a second alert. The 409 response returns the existing row or job reference where one exists, so a conflicting replay is never an error without the existing result." (API §12)

Implementation rules:

- **G2-04a.** On a repeat request whose key matches but whose payload differs, the server MUST return `409 CONFLICT` (error shape per API §9: `code: "CONFLICT"`).
- **G2-04b.** No second row, job, or alert is created on this branch.
- **G2-04c.** The 409 response body MUST carry the existing row or job reference where one exists (at minimum the existing row/job `id` and resource type), so the caller can recover the original result without a second lookup.
- **G2-04d.** The two branches are exhaustive for a key that already exists: same key + same payload → 200 + `Idempotency-Replayed: true`; same key + different payload → 409. There is no third branch.

### A.5 Agent result submission (clause G2-05)

- **G2-05a.** Agent result submission is idempotent on the job's `idempotency_key` (API §12, §11.4): `POST /api/v1/agents/results` with a duplicate key returns the existing `monitoring_results` row with `200`.
- **G2-05b.** The `200` on this path carries the same replay semantics as G2-03 (existing row, no duplicate measurement, no duplicate alert). The incident correlator runs on stored results, and a stored result exists once (Engine §5.4).
- **G2-05c.** The duplicate-vs-conflict question for agent results is the subject of the **open conflict M-02 (§7)**. This spec writes the §12 HTTP branches only and does **not** silently pick the agent-result code. The agent-result branch is a decision paper inside this spec (§7), not a settled rule. Test T-G2-03 records a 409 outcome as BLOCKED-ON-M-02, not as FAIL and not as PASS.
- **G2-05d.** A result submitted after lease expiry is rejected with `409` (API §11.3) — this is a lease rule, not an idempotency branch, and must not be confused with G2-04.

### A.6 Key scoping (clause G2-06)

- **G2-06a.** Keys are scoped per organization and per resource type (API §12). The same key value used in two different organizations creates two independent rows; the same key value used for two different resource types in one organization creates two independent rows.
- **G2-06b.** A key is never reused across organizations: a key presented in organization B that exists only in organization A MUST be treated as a new key (new row), never as a replay of A's row, and never as a 409 against A's row. Cross-tenant access returns `404` per API §9; idempotency must never become a cross-tenant oracle.
- **G2-06c.** Key retention: keys are retained for the life of the row they created (API §12). Deleting the row does not revive the key for reuse within the same organization and resource type — a replay after row deletion is unspecified by §12; record as open point OP-04 (§8).

### A.7 Endpoints that do not accept keys (clause G2-07)

- **G2-07a.** Reads: the `Idempotency-Key` header is ignored on reads (API §12). A GET with the header behaves exactly as the same GET without it.
- **G2-07b.** Deletes and acknowledges (and other endpoints that do not accept keys): the header returns `422` **if** sent with a value that conflicts with the endpoint's semantics (API §12). API §12 does not enumerate, per endpoint, which values conflict — record as open point OP-05 (§8): the implementation must not invent a per-endpoint 422 list; the enumeration is a design detail for the build phase, and until it exists the rule is "ignored unless the value would change the endpoint's meaning, in which case 422".
- **G2-07c.** The 422 in G2-07b uses the §9 error shape with code `VALIDATION_ERROR` (422 = semantically invalid).

### A.8 Post-update replay (clause G2-08 — specified so T-G2-05 is decidable)

- **G2-08.** If a row created with a key is later updated by a normal (non-idempotent) update (e.g. `PATCH /targets/{id}`), a later replay of the original key + original payload MUST return the **original created row** (the state as created), not the updated state. This follows from "returns the original response" (API §12) read with "keys are retained for the life of the row". The stored original response (G2-03d) is the replay source, not a fresh read of the row.

### A.9 Audit rows for replayed and conflicting cases (clause G2-09)

- **G2-09a.** Every mutating endpoint writes an `audit_logs` row (API §13). A replay (branch 1) and a conflicting replay (branch 2) are both mutating-endpoint invocations and MUST each produce an audit row; the audit action is the endpoint's normal action (e.g. `target.create`), with `details_json` recording `idempotency: "replayed"` or `idempotency: "conflict"` and the key's scope, so a replay is distinguishable from a first creation in the audit trail.
- **G2-09b.** The audit row for a replay MUST NOT be mistaken for a second creation: no second resource row is created (G2-03c/G2-04b); the audit row is the only new row.
- **G2-09c.** Agent-result replay/conflict audit actions are `agent.result_accepted` (accepted replay) and `agent.result_rejected` (rejected/conflicting submission), per API §13.

### A.10 Error-shape and header rules (clause G2-10)

- All errors use the API §9 shape (`error.code`, `error.message`, `error.details`, `request_id`), same fields in the same order.
- The 409 branch uses code `CONFLICT`; the 422 in G2-07b uses code `VALIDATION_ERROR`.
- `Idempotency-Replayed: true` appears ONLY on branch-1 replays. It MUST NOT appear on first creations, on 409s, or on any other response.
- Rate-limit headers (`X-RateLimit-*`) and `Retry-After` behaviour are unchanged by idempotency (API §8).

---

## PART B — Test suite (Step A1-2): T-G2-01–T-G2-06

**Status of every test below: PLANNED, NOT RUN. No test claims PASS.** Fixtures are synthetic (generated UUIDs, synthetic organisations); no live service, no production data. Execution environment: the isolated workspace only, never production.

| ID | What is tested | How (fixture / method) | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-G2-01 | Same key + same payload → 200 + `Idempotency-Replayed: true`, original response, no second row | Synthetic org; create a target with `Idempotency-Key: <uuid>`; repeat the identical request | PASS iff second response is `200`, header `Idempotency-Replayed: true` present, body equals the first response, and exactly one row exists | Both responses verbatim; row count query result |
| T-G2-02 | Same key + different payload → 409, no second row, existing reference returned | Same key as T-G2-01; repeat with a changed field (e.g. different target name) | PASS iff response is `409`, no second row/job/alert is created, and the 409 body carries the existing row or job reference | 409 response verbatim; row count query result |
| T-G2-03 | Agent result duplicate on the job's `idempotency_key` | Fixture agent result submitted twice with the same job key (isolated workspace, synthetic agent) | PASS iff the second submission returns the existing `monitoring_results` row with `200` (the §12 branch) — **with the M-02 409 variant recorded as an open branch, not asserted**: if the implementation returns 409, the test is recorded as BLOCKED-ON-M-02, not as FAIL and not as PASS | Both responses verbatim; row count; M-02 status note |
| T-G2-04 | Key scoping — per organisation and per resource type | Same key value used in two different organisations, and for two different resource types in one organisation | PASS iff each scope creates its own row (no cross-org or cross-type collision) and a key is never reused across organisations | Row IDs per scope; scope table |
| T-G2-05 | Key retention for the life of the row | Re-submit the same key + same payload after the row has been updated by a normal (non-idempotent) update | PASS iff the replay still returns the original created row (not the updated state) — per spec clause G2-08; a behaviour the spec does not state is recorded as a spec gap, not as a PASS | Spec clause cited (G2-08); both responses |
| T-G2-06 | Header on endpoints that do not accept keys | Send `Idempotency-Key` on a read (GET) and on a delete/acknowledge | PASS iff behaviour matches API §12 exactly (header ignored on reads; `422` where §12 says so for semantics-conflicting endpoints) | Responses verbatim; §12 clause cited |

**Coverage matrix (§12 rule → test ID → fixture):**

| API §12 rule | Test ID | Fixture |
|---|---|---|
| Key-accepting endpoints list | T-G2-01, T-G2-02 | Target creation (representative); each other endpoint in G2-01 is covered by the same two tests when its build lands |
| Same key + same payload → 200 + header, no second row | T-G2-01 | Synthetic org, generated UUID key |
| Same key + different payload → 409 + existing reference | T-G2-02 | Same key as T-G2-01, changed `name` field |
| Agent result idempotent on job key | T-G2-03 | Fixture agent result, same job key twice |
| Keys scoped per org and per resource type | T-G2-04 | Same key value, two orgs; two resource types, one org |
| Keys retained for the life of the row | T-G2-05 | Update between the two submissions |
| Header ignored on reads; 422 where §12 says so | T-G2-06 | GET + DELETE/acknowledge with header |

Every §12 rule has at least one test. Every test states its pass/fail rule and the evidence it will record. No test claims PASS.

---

## PART C — Agreement check (Step A1-3): spec ↔ suite ↔ §12

Line-by-line check. Each §12 sentence has a spec clause and a test; each spec clause traces to §12 or is flagged as an addition; each test traces to a spec clause or is flagged as ungrounded.

| API §12 sentence (paraphrased; full text is the frozen input) | Spec clause | Test ID | Status |
|---|---|---|---|
| Clients send `Idempotency-Key` on: target creation, check creation, alert-rule creation, agent job creation, manual alert creation | G2-01 | T-G2-01, T-G2-02 | AGREE |
| Key stored on the created row, `UNIQUE(organization_id, idempotency_key)` | G2-02 | T-G2-01 (row-count + uniqueness implied) | AGREE, with OP-02 (missing column on `monitoring_targets`/`alert_rules` in DB §6) |
| Same key + same payload → 200 + `Idempotency-Replayed: true`, original response, no second row/job/alert | G2-03 | T-G2-01 | AGREE |
| Same key + different payload → 409, no second row/job/alert, 409 returns existing row/job reference | G2-04 | T-G2-02 | AGREE |
| Agent result submission idempotent on the job's `idempotency_key` (§11.4): retried submission returns existing row with 200 | G2-05 | T-G2-03 | AGREE, with M-02 open (§7) |
| Keys scoped per organization and per resource type | G2-06 | T-G2-04 | AGREE |
| Keys retained for the life of the row; never reused across organizations | G2-06, G2-08 | T-G2-05 | AGREE |
| Endpoints that do not accept keys (reads, deletes, acknowledges) return 422 if the header conflicts with their semantics — in practice ignored on reads | G2-07 | T-G2-06 | AGREE, with OP-05 (no per-endpoint enumeration in §12) |

**Spec clauses flagged as additions (not directly in §12):**

| Spec clause | Nature of addition | Disposition |
|---|---|---|
| G2-03d (persist original request payload or its canonical hash) | §12 requires "same payload" comparison but names no storage for the original payload | ADDITION — flagged; storage location is OP-03, to be stated in the schema draft (P4-T05) |
| G2-08 (post-update replay returns the original created row) | §12 says "returns the original response"; G2-08 pins the reading against the post-update case so T-G2-05 is decidable | ADDITION — flagged; follows from §12's wording, not a new rule |
| G2-09 (audit rows for replay/conflict, with `details_json` markers) | §12 is silent on audit of replays; API §13 requires an audit row on every mutating endpoint | ADDITION — flagged; derived from API §13, not from §12 alone |

**Tests flagged as ungrounded:** none. Every test traces to a spec clause above.

**Findings (disagreements listed, not silently fixed):**

| # | Finding | Status |
|---|---|---|
| F-01 | DB §6.5 (`monitoring_targets`) and §6.13 (`alert_rules`) define no `idempotency_key` column, although API §12 names target creation and alert-rule creation as key-accepting endpoints | OPEN — OP-02 (§8); schema draft P4-T05 must state the columns |
| F-02 | No storage is named for the original request payload needed by the same/different-payload comparison | OPEN — OP-03 (§8) |
| F-03 | §12 does not enumerate per endpoint which header values "conflict with their semantics" for the 422 rule | OPEN — OP-05 (§8) |
| F-04 | Hardening M-02: duplicate agent-result 200 vs 409 | OPEN — §7; T-G2-03 records a 409 outcome as BLOCKED-ON-M-02 |
| F-05 | M-02 re-read note (see §7.3): the current on-disk texts of Monitoring Engine §5.4, Local Agent §8.4, and Architecture Diagrams §4 state the two-branch rule (200 same-payload / 409 different-payload), which does not match the M-02 location quote. Whether the conflict was already corrected in the text, or the quote describes an earlier version, is **not determined here** | OPEN — verification item for the parent/gate; M-02 stays open regardless |

**Agreement-check verdict:** zero unflagged disagreements. All five findings are flagged above with their open-point IDs. **This check does not close G-2.** G-2 stays PARTIAL until the gate process closes it.

---

## §7 — OPEN DECISION: Hardening M-02 (duplicate agent-result 200 vs 409)

Recorded verbatim. **Not settled. Not picked. The agent-result code is not decided by this spec.**

### §7.1 M-02 as recorded (Hardening Report, verbatim)

> **M-02 — Duplicate result submission: 200 (API) vs 409 (engine/agent/diagrams).**
>
> **Location:** API §11.4 + §7.13 results row ("duplicate `idempotency_key` returns `200` with the existing row") vs Engine §5.4 ("Ingestion rejects a result whose idempotency key already has a stored result (HTTP 409, 'already stored'). The executor treats 409 as success") vs Agent §8.4 ("409 for a duplicate idempotency key") vs Diagrams §4 text ("a duplicate idempotency key returns 409 and the agent discards its copy").
>
> **Evidence:** Three documents say 409; the API document says 200. The agent's retry logic branches on this code, so the two behaviours cannot coexist.
>
> **Fix:** Pick one (recommendation: 200 with the existing row, per API §12's idempotency semantics — a replay is a success, not an error — and correct Engine §5.4, Agent §8.4, Diagrams §4 to match; if 409 is preferred, correct the API doc and define the agent's 409-handling as success in §8.4). Record the choice in API §12.
>
> **Gates:** Phase 5 (agent ingestion).

### §7.2 What this spec does and does not do about M-02

- **Does:** write the G-2 spec for the §12 HTTP branches only (G2-03, G2-04); carry the agent-result branch as this decision paper; record the recommendation on record (200, per API §12 semantics — a replay is a success, not an error) without adopting it.
- **Does not:** pick 200 or 409 for the agent-result duplicate; silently correct any document; treat T-G2-03 as decidable on the 409 variant. A 409 outcome on T-G2-03 is recorded as BLOCKED-ON-M-02, not as FAIL and not as PASS.
- **Blocking:** M-02 gates Phase 5 (agent ingestion). No agent-result ingestion implementation may proceed on a picked code until M-02 is decided by the owner/gate process.

### §7.3 Re-read note (verification item, not a settlement)

When the sources for this spec were re-read on 29 Nov 2026, the current on-disk texts did **not** match the M-02 location quote:

- Monitoring Engine §5.4 (current text): "Ingestion returns the stored result for a result whose idempotency key already has a stored result (HTTP 200 + header `Idempotency-Replayed: true`, 'already stored'). The executor treats 200 as success (its result is safely stored) and discards its copy. A result with the same idempotency key but a different payload returns HTTP 409."
- Local Agent §8.4 (current text): "the cloud returns 200 + the stored `monitoring_results` id, or 200 + header `Idempotency-Replayed: true` for a duplicate idempotency key with the same payload (already stored — agent discards its copy), or 409 for the same idempotency key with a different payload".
- Architecture Diagrams §4 (current text): "Return stored result for duplicate idempotency key — 200 already stored (Idempotency-Replayed: true); 409 only for a different payload" and "a duplicate idempotency key with the same payload returns 200 + `Idempotency-Replayed: true` (409 only for a different payload)".

All three currently state the two-branch rule, i.e. they agree with API §12 as written. Possibilities: (a) the documents were corrected after the Hardening Report quoted them; (b) the Hardening Report quoted an earlier version; (c) a different passage in those documents still says 409 and was not the passage re-read here. **This note determines none of those.** M-02 remains OPEN until the gate process verifies which text is authoritative and records the decision. This spec does not treat the re-read as a resolution.

---

## §8 — Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| OP-01 | Manual alert creation is named in API §12 as a key-accepting endpoint, but no manual alert-creation endpoint exists in API §7 (alerts are created by the alert engine; §7.10 has acknowledge/resolve only) | None — needs a design clarification at build; no endpoint is added here | OPEN |
| OP-02 | `idempotency_key` column missing on `monitoring_targets` (DB §6.5) and `alert_rules` (DB §6.13) although §12 names both creations as key-accepting | Schema draft P4-T05 must state the columns; no 19th table | OPEN |
| OP-03 | Storage for the original request payload (or canonical hash) needed by the same/different-payload comparison is not named in §12 or DB §12 | Schema draft P4-T05 must state the location; no new table without owner approval | OPEN |
| OP-04 | Replay behaviour after the created row is deleted is unspecified by §12 | None — needs a build-phase ruling; do not invent one here | OPEN |
| OP-05 | Per-endpoint enumeration of which header values "conflict with their semantics" (422 rule) does not exist in §12 | None — needs a build-phase enumeration; do not invent one here | OPEN |
| M-02 | Duplicate agent-result submission: 200 vs 409 | M-02 (Hardening); gates Phase 5 agent ingestion | OPEN — §7 |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| G2-01 (key-accepting endpoints) | API §12; API §7.5/§7.6/§7.7/§7.10 | T-G2-01, T-G2-02 |
| G2-02 (storage rule, UNIQUE) | API §12; DB §12; DB §6.6/§6.7/§6.11/§6.12 | T-G2-01 |
| G2-03 (branch 1: 200 + header) | API §12 | T-G2-01 |
| G2-04 (branch 2: 409 + reference) | API §12 | T-G2-02 |
| G2-05 (agent result submission) | API §12; API §11.4; API §7.13 | T-G2-03 |
| G2-06 (key scoping) | API §12; DB §12; API §9 (404 indistinguishability) | T-G2-04 |
| G2-07 (non-key endpoints) | API §12; API §9 (422) | T-G2-06 |
| G2-08 (post-update replay) | API §12 ("original response", "retained for the life of the row") — addition, flagged | T-G2-05 |
| G2-09 (audit rows for replay/conflict) | API §13; API §12 — addition, flagged | T-G2-01, T-G2-02, T-G2-03 (evidence includes audit rows) |
| G2-10 (error shape, headers) | API §9; API §8 | T-G2-01, T-G2-02, T-G2-06 |
| M-02 decision paper (§7) | Hardening Report M-02; API §11.4/§7.13; Engine §5.4; Agent §8.4; Diagrams §4 | T-G2-03 (BLOCKED-ON-M-02 variant) |

---

## Sources read (29 Nov 2026)

- Phase 3 API Specification §7 (endpoint tables, `Idem.` column), §8 (rate limiting), §9 (error normalisation), §11.3–§11.4 (job retries, signed results), §12 (idempotency — frozen input), §13 (audit), §14 (endpoint inventory, 84).
- Phase 3 Database Design §6.6, §6.7, §6.11, §6.12, §12 (idempotency).
- Phase 3 Monitoring Engine §5.4 (idempotency); Phase 3 Local Agent §8.4 (result submission); Phase 3 Architecture Diagrams §4.
- Pre-Phase 4 Architecture Hardening Report, M-02 (verbatim in §7.1).
- Phase 4 Implementation Plan WS-1 (Steps A1-1, A1-2, A1-3); Phase 4 Test and Acceptance Plan B.1 (T-G2-01–T-G2-06) and the M-02 note; Phase 4 Execution Register P4-T01.
