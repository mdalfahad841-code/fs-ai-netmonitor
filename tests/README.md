# Wave 4A test harness — `tests/test_wave4a.mjs`

**What it is:** the Wave 4A (test execution, 29 Nov 2026) node-only harness for
FS AI NetMonitor Phase 4. It closes the gaps the Wave 3A backend suite
(`backend/tests/test_backend.mjs`, 144 tests) leaves against the 50-test suite
spec (`specs/P4-T13_PHASE4_TEST_SUITE_SPEC.md`), and it records the
spec-expectation failures the isolated build actually has.

**What it covers (by suite test ID):**

| Section | Suite IDs | Kind |
|---|---|---|
| A. Replay body equality | T-G2-01 | HTTP + unit (Wave 3A had status/header/one-row only) |
| B. Key scoping per org + type | T-G2-04 | HTTP |
| C. Post-update replay = original row | T-G2-05 | HTTP + unit |
| D. Key on non-key endpoints | T-G2-06 | HTTP (GET/DELETE/acknowledge) |
| E. Unauthenticated sweep | T-AU-01 | All 84 routes, no token |
| F. One session + revocation | T-AU-03, T-AU-04 | HTTP |
| G. Strict-class finding probe | T-AU-02 (finding only) | Observation, not asserted |
| H. Direct-ID isolation + no-search | T-ISO-02, T-ISO-03 | HTTP + route-table check |
| I. Stored-row 8 truth fields | T-TH-01 (storage layer only) | HTTP |
| J. DEMO never returned | T-TH-04 | HTTP (422) + GET sweep |
| K. Unknown stays null | T-TH-05 | HTTP + unit |
| L. Confidence boundary table | T-TH-06 | Unit (boundaries Wave 3A did not cover) |
| M. failed_probes labelling | T-TH-03 | Unit (#9-shaped value) |
| N. Warn at 70% | T-Q-01 | Unit + HTTP — **fails by design (see below)** |
| O. Throttle at 85% (layer only) | T-Q-02 (partial) | Unit |
| P. 100% quota 503 | T-Q-03 | HTTP |
| Q. Ladder order sweep | T-Q-04 (partial) | Unit (0–100% in 1% steps) |
| R. Agent-traffic arithmetic | T-Q-05 (partial) | Arithmetic only, no measurement |
| S. Rate-limit classes | T-Q-06 | Unit + HTTP — **per-org caps + agent poll fail (see below)** |
| T. Safe-port reasons | T-HD-01 | Unit |
| U. SSRF blocklist cases | T-HD-02 | Unit — **encoded IPs + URL ports fail (see below)** |
| V. HMAC + audit row | T-HD-03 | HTTP (audit condition is new) |
| W. Purge pure functions | T-PG-02/03/05 (partial) | Unit — no purge ran |
| X. Frontend pure functions | T-P1-01, T-TH-06, T-P1-09, T-Q-07 | tools.js loaded in a stubbed DOM |

**Run:** from `~/workspace/fs-ai-netmonitor-phase4/`:

```
node tests/test_wave4a.mjs
```

Exit code is non-zero when any assertion fails. No network, no D1, no
production, no deploy, $0.

**Expected failures (spec expectations the isolated build does not meet —
these are findings, not harness bugs; full discussion in
`~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/working/10-WAVE-4A-TEST-EVIDENCE.md`):**

1. **T-Q-01 (2 assertions):** the `Warning: 299` header fires at ≥80%
   (API §8 / `HEADER_WARN_AT_FRACTION` 0.8), not at the 70% the test as
   written requires. The ladder step itself fires at 70%. `quota.mjs`
   `LADDER_STEPS` step 0 claims the header at ≥70%, contradicting the
   router — finding F-W4A-1.
2. **T-Q-06 (3 assertions):** the per-org caps (standard 600/min/org,
   probe 60/hour/org) exist only as constants, never as limiter keys; the
   agent poll class (≤1/10 s) has no `rateLimitCheck` case — findings
   F-W4A-4 / F-W4A-5.
3. **T-HD-02 (3 assertions):** disallowed URL ports (`:2375`, `:6379`,
   `:9200`) are not blocked — `validateTargetAddress` never checks ports
   (finding F-W4A-6, Phase 5 execution item). The encoded IP forms the spec
   names (`2130706433`, `0x7f.0.0.1`, `0177.0.0.1`, `127.1`) *do* pass:
   Node's WHATWG URL parser normalises them to `127.0.0.1` before the
   literal checks run.

**What this harness does NOT do:** it does not run the tests that need a
live network, a live browser, a D1 database, a Phase 5/6/7 system, an owner
decision, or a spike. Those stay NOT RUN in the evidence file with the
exact blocker stated. A passing design check is not an implementation PASS.
