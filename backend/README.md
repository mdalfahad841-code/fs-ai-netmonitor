# FS AI NetMonitor — Phase 4 Wave 3A: Backend Implementation

**Date:** 29 November 2026
**Status:** IMPLEMENTATION (isolated workspace only). No deploy, no execution
against any database, no production anything, $0.
**Authority:** Owner delegation 29 Nov 2026 17:21 (decide by best judgment,
complete Phase 4); F-4 owner-answered 17:20; Phase 4 authorization 29 Nov 04:46.
**Sources of truth:** `OWNER_RESPONSES_57.md` (decisions),
`PHASE4_EXECUTION_REGISTER.md` (task list), `../specs/` (P4-T01..P4-T29).

**$0 impact:** no paid resource, no new account/token, no production write,
no deploy, no live external call. Binding free-tier limits (design
constraints, not targets): Workers 100,000 requests/day (account-wide);
D1 100,000 rows written/day (account-wide); D1 500 MB per database;
Workers AI 10,000 Neurons/day. Every file carries this header.

## Verification (evidence, not claims)

| Check | Command | Result |
|---|---|---|
| FK verification | `node migrations/verify_fk_rules.mjs` | **49/49 PASS**, 0 failures; 18 tables; 0 bare REFERENCES; tally RESTRICT 21 / SET NULL 24 / CASCADE 4 |
| Syntax | `npm run check` (`node --check` on every `.mjs`) | **ALL SYNTAX OK** (23 files) |
| Tests | `npm test` (`node tests/test_backend.mjs`) | **144 passed, 0 failed** |

No wrangler command was run. No D1 database was created or written to.
No spike was run. No live external call exists anywhere in this tree
(every external probe is a stub returning `NOT_IMPLEMENTED` / `NOT_SUPPORTED`).

## Task IDs attempted (register P4-T32..P4-T89 + implementation tasks)

| Tasks | Outcome |
|---|---|
| P4-T32 (F-4 governing policy) + P4-T33..P4-T81 (FK-01..FK-49) | DONE — `src/fkRules.mjs` (single source of truth) + `migrations/0001_init.sql`, verified 49/49 |
| P4-T82 (D-ORG-1 retention wins) | DONE — `src/retention.mjs` `orgPurgeReadiness()` + purge gate |
| P4-T84 (D-RULE-1 RESTRICT FK-34/FK-40) | DONE — FK table + delete guards in `src/handlers.mjs`, tested (409) |
| P4-T85 (D-PURGE-1 purge procedure) | DONE — `src/retention.mjs` (`PURGE_ORDER`, resumable steps, purge write budget (PROVISIONAL), per-token/per-channel audit rows) |
| P4-T86 (D-JOB-1 job pinning) | DONE — `src/retention.mjs` `isJobPinned()` (pin until 7 days after resolution) |
| P4-T87 (A-22 placement: stays mandatory) | DONE — `src/aiStorage.mjs` (Option C + D1, separation rule enforced) |
| P4-T88 (A-23 placement: moves to Phase 6) | DONE as a non-build — Engine B guardrails are NOT implemented; recorded in `src/aiStorage.mjs` + below |
| P4-T89 (A-16 narrow carve-out) | DONE — `src/eviction.mjs` (only diagnostic evidence of an unresolved incident is protected) |
| P4-T01 (idempotency) | DONE — `src/idempotency.mjs` + handlers wiring (200 replay / 409 conflict) |
| P4-T02 (auth) | DONE — `src/auth.mjs` (PBKDF2, 24 h rolling / 30-day absolute, lockout behaviour, recovery codes, CSRF) |
| P4-T03 (agent auth) | DONE with flags — `src/agentAuth.mjs` (HMAC SHA-256(agent_secret), enrollment 24 h, session 1 h, job lease 60 s; session-exchange/rotation as DRAFT ONLY, NOT wired — O-3 outstanding; A-7 "24-hour lease" clarified P5-T93: 24 h is the enrollment-token lifetime only; no 24-hour lease exists) |
| P4-T04 (rate-limit / lockout) | DONE — `src/ratelimit.mjs` (D1-backed lockout, atomic increment SQL; per-isolate in-memory approximation; KV counters excluded) |
| P4-T05 (D1 schema) | DONE — `migrations/0001_init.sql` (18 tables), `0002_idempotency_columns.sql`, `rollback/` (forward-fix semantics) |
| P4-T06 (API, 84 endpoints) | DONE — `src/router.mjs` (ROUTE_COUNT = 84, asserted by test) + `src/handlers.mjs` |
| P4-T07 (quota manager) | DONE — `src/quota.mjs` (all figures labelled (PROVISIONAL); config-driven; fallback ladder 0–7) |
| P4-T08 (retention) | DONE — `src/retention.mjs` (7d raw / 90d hourly / 365d daily; open incidents never deleted; pinning) |
| P4-T11 (Truth System) | DONE — `src/truth.mjs` (8 fields, exact vocabularies, honesty rules, confidence derivation) |
| P4-T12 (audit + metering) | DONE — `src/audit.mjs` (wiring, exceptions, no-secrets rule, admin+-only reads) |
| P4-T13 (test suite) | PARTIAL — `tests/test_backend.mjs` covers the pure-logic + dispatch paths below (144 assertions); system-level security/load tests remain Phase 7 |
| P4-T14 (target/check/device CRUD) | DONE — router + handlers (validation, scope confirmation via audit, SSRF checks) |
| P4-T15 (tenant management) | DONE — org-scoped queries by construction; 404-not-403; no unscoped read path (tested) |
| P4-T17 (notification interface) | DONE — `src/notifications.mjs` (registry, 422 for email/sms, 3 retries, no phone numbers stored) |
| P4-T21 (safe ports) | DONE — `src/ssrf.mjs` + `src/constants.mjs` (allowlist 80/443/53/110/143/993/995/8080/8443; 22/25/3306/5432 removed; 465/587 disabled) |
| P4-T22 (AI storage) | DONE — `src/aiStorage.mjs` (Option C + D1; Q-5 deferred, no AI refs written) |
| P4-T29 (DNS rebinding, partial) | DONE in `src/ssrf.mjs` (`checkDnsRebinding()`: resolve twice, refuse on change) |

### NOT attempted (and why)

- **P4-T09 / P4-T10** — frontend; Wave 3B's area. Not touched.
- **P4-T16** (44-brand router login lookup) — needs the brand data table;
  no source data exists in the specs. Not invented.
- **P4-T18** (Resend investigation line (i)) — investigation, not backend code.
- **P4-T19** (cloud-probe architecture) — design only, no commitment;
  represented by the stub dispatcher in `src/probes.mjs`, which routes nothing live.
- **P4-T20** (doc corrections), **P4-T23** (Engine B guardrails) — doc-only /
  Phase 6. Not built. **P4-T90/91/92** remain BLOCKED (owner decision
  required) — not attempted.
- **P4-T83** is intentionally unused (register numbering gap).

## Files (5,473 lines total)

| File | Lines | What it is |
|---|---|---|
| `src/constants.mjs` | 118 | Free-tier limits, auth/agent/rate/port/retention/quota constants |
| `src/fkRules.mjs` | 104 | The 49 decided FK rules (single source of truth) |
| `src/errors.mjs` | 83 | API §9 error shape |
| `src/truth.mjs` | 164 | Truth System: 8 fields, vocabularies, honesty rules |
| `src/validate.mjs` | 203 | Enums, check_type→probe_source matrix, job/alert enums, validators |
| `src/idempotency.mjs` | 111 | G-2 two-branch rule, canonical payload hash |
| `src/auth.mjs` | 191 | User auth: PBKDF2, sessions, lockout behaviour, recovery codes, CSRF |
| `src/agentAuth.mjs` | 243 | HMAC chain, enrollment, heartbeat, DRAFT session/rotate (unwired) |
| `src/ratelimit.mjs` | 126 | D1 lockout (atomic) + per-isolate approximation; KV excluded |
| `src/quota.mjs` | 149 | Quota manager, ladder 0–7, all figures (PROVISIONAL) |
| `src/audit.mjs` | 127 | Audit wiring, metering, exceptions, no-secrets rule |
| `src/ssrf.mjs` | 159 | SSRF blocklist, DNS rebinding, safe ports, scan authorization |
| `src/probes.mjs` | 132 | Globalping / DoH / RDAP / cloud-probe STUBS (never fake data) |
| `src/retention.mjs` | 160 | Retention windows, D-ORG-1 gate, D-JOB-1 pinning, purge order |
| `src/aiStorage.mjs` | 96 | Option C + D1, separation rule, Q-5 deferred |
| `src/notifications.mjs` | 103 | Channel registry, DeliveryReceipt, 3 retries |
| `src/eviction.mjs` | 81 | 10 MB/store, oldest-completed-first, A-16 carve-out |
| `src/store.mjs` | 75 | Store interface (tenant-scoped by construction) |
| `src/d1Store.mjs` | 230 | D1 implementation — real parameterized SQL, NEVER executed here |
| `src/handlers.mjs` | 1,148 | All 84 endpoint handlers, FK guards, audit wiring |
| `src/router.mjs` | 331 | Route table (84), pipeline: auth → rate → tenant → role → CSRF → quota |
| `src/index.mjs` | 69 | Worker entry point (fetch → dispatch) |
| `migrations/0001_init.sql` | 446 | 18 tables with the 49 decided ON DELETE clauses |
| `migrations/0002_idempotency_columns.sql` | 68 | OP-02/OP-03 columns, M-15 session_issued_at, lockout counter row |
| `migrations/rollback/0001_rollback.sql` | 33 | Compensating forward migration (data-destroying; export-restore preferred) |
| `migrations/rollback/0002_rollback.sql` | 33 | Compensating forward migration for 0002 |
| `migrations/verify_fk_rules.mjs` | 81 | Parses 0001, asserts 49/49 against fkRules.mjs |
| `tests/memoryStore.mjs` | 182 | In-memory store, TEST ONLY (never production) |
| `tests/test_backend.mjs` | 427 | 144 assertions (see below) |
| `package.json` | — | `check` / `test` / `verify-fk` scripts, no dependencies |

## What the tests cover (144 assertions, all passing)

T-G2-01/02/04 (idempotency over HTTP incl. cross-checks), T-TH-01/02/03
(truth contract incl. HTTPS-as-ICMP and packet_loss rejections), T-HD-03
(HMAC fixture: verify from stored hash, tamper/wrong-secret rejected),
T-HD-04 (endpoint inventory = 84; no AI routes; no draft session/rotate
routes), T-HD-01 (six rejected ports), T-AU-02 (5-failure lockout → 423),
T-Q-01..04 (ladder steps, 503 at 100%, reads keep working), T-ISO-01/04
(tenant 404, member audit-log 404), P4-T03 pre-release tests 1 + 3
(token replay 401, fingerprint mismatch 403), FK-34/40 RESTRICT (409),
DB §6.4 project guard (409), DB §7.3 probe matrix (422), D-ORG-1/D-JOB-1
pinning, A-16 eviction, AI separation rule, probe stubs (never fake data),
rate-limiter unit check (120/min exactly).

## Conflicts found (spec vs decision — decision followed, flagged)

1. **T05 §7.1 creation order** lists `alerts` before `alert_rules` and
   `incidents`, which it references (FK-48/FK-49). `0001_init.sql` uses
   topological order instead. Flagged in the migration header.
2. **T05 §2 vs §7.1 on OP-02 columns:** §2's table definitions already
   carry `idempotency_key` on targets/alert_rules while §7.1 puts them in
   0002. Followed §7.1 (0002). Flagged in both migration headers.
3. **OP-03 storage location** was unnamed in every spec. Fixed at build:
   `payload_hash` + `original_response_json` live ON THE CREATED ROW
   (migration 0002). No new table, no 19th table. Flagged in 0002 + handlers.
4. **T02/M-15 `session_issued_at`** is required by the auth bundle but
   absent from the T05 §2.1 column list. Added in 0002. Flagged.
5. **`login_lockouts` counter row (P4-T04 §3.1):** the D1-backed lockout
   counter is a counter row, not a product table. If the gate rules it a
   19th table, it moves into `usage_metrics` (`metric_name='login_failures'`);
   the atomic SQL is unchanged in shape. Flagged in 0002 + ratelimit.mjs.
6. **A-15 transport tension (P4-T02 §11.5):** API §3.1 says Bearer, A-15
   recommends httpOnly cookie. This code implements Bearer (per API §3.1)
   AND the custom-header CSRF check; the cookie transport is a build-time
   amendment. Not silently resolved.
7. **M-02 (duplicate agent-result 200 vs 409)** stays OPEN: the code
   implements the API §12 two-branch rule (same payload → 200 + replayed;
   different → 409). A 409 on the duplicate-same-payload path would be
   recorded as BLOCKED-ON-M-02, not PASS/FAIL.
8. **M-03 (RETRY state-vs-new-row), M-05 (offline threshold), M-12 (job
   lease max(60s, 2×timeout))** are Phase 5 corrections: recorded, not
   adopted. The code implements API §11.3 as written (60 s flat lease,
   `retry` as a status value) and exposes the M-12 figure alongside it.
9. **`users.recovery_code_hashes_json`** is fixed on the user row here
   (P4-T02 §9.4 said "hash storage on the user row or an existing token
   row — the exact column is a schema-draft matter"). Flagged in 0001.

## Open items carried out (decided in code, not silently settled)

- **O-3** (H-04 storage row + session-exchange/rotation endpoints): the
  functions exist in `src/agentAuth.mjs` but are NOT registered in the
  router. Wiring them in needs O-3.
- **A-7 "24-hour lease" wording:** clarified (P5-T93, 29 Nov 2026) in `src/constants.mjs`
  and `src/agentAuth.mjs`; no 24-hour lease of any kind is implemented.
  24 h is the enrollment-token lifetime only.
- **S-1 (P4-T113), S-11 (P4-T111), S-4 (P4-T117):** measurement-blocked.
  Cloud TCP is agent-only until S-1; all quota figures stay (PROVISIONAL)
  until S-11; the PBKDF2 iteration count stays at its 100,000 starting
  point until S-4.
- **OD-29 (audit retention) / Q-5 (AI refs in audit_logs):** no figure
  adopted, nothing written. `audit_logs` retention is null in the code.
- **465/587 ports:** disabled pending a test plan (P4-T90, still blocked).
- **FK-24 note:** `agents.revoked_by_user_id` and
  `alerts.acknowledged_by_user_id` have NO foreign key declared — owner
  confirmation of their handling is still open.
- **OP-01:** manual alert creation is named in API §12 but has no endpoint
  in API §7 — no route was created for it.
- **OP-04:** replay after the created row is deleted is unspecified by
  §12; this code treats it as a new key (recorded, not asserted as the rule).

## How to run (workspace only — nothing here touches a network or a database)

```
cd ~/workspace/fs-ai-netmonitor-phase4/backend
npm run check      # node --check on every .mjs file
npm run verify-fk  # parse 0001_init.sql, assert 49/49 FK rules
npm test           # 144 assertions against the in-memory test store
```

Do NOT run `wrangler` commands, do NOT apply the migrations, do NOT point
`src/index.mjs` at a real D1 binding outside an approved deployment step
(Phase 8 needs separate explicit approval).
