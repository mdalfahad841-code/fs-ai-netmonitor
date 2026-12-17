# H-01 — Cloud-Probe Execution Path: DECISION PAPER (no pick)

**Hardening item:** H-01 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-1 → P4-T19
**Date:** 29 November 2026
**Status:** DECISION PAPER. **Picks nothing.** No dispatcher or probe code is written until the choice is made. Design analysis of all options is in `../specs/P4-T19_CLOUD_PROBE_DESIGN_ANALYSIS.md`.
**Sources:** Hardening H-01 (Monitoring Engine §4.2 step 4 + §4.4; System Architecture §3B.6); Risk Register §5 (PR-03 gates Phase 4 design start); Consolidated V2 A-8, E-6, C-5.
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. The defect, stated

Three doors, each closed by a different sentence — and the Cloud Probe itself has no door at all (Hardening H-01):

| # | Contradictory sentence | Source section |
|---|---|---|
| 1 | A due cloud check is "executed inline by the dispatcher or handed to a Queue — §4.4" | Monitoring Engine §4.2 step 4 |
| 2 | "**Do not design for Queues in Phase 3**" | Monitoring Engine §4.4 |
| 3 | The dispatcher does "no per-target network I/O" or "measurement execution" ("indexed reads + batched writes only") | Monitoring Engine §4.2 step 6 |
| 4 | The dispatcher "hands them to the Cloud Probe" and "long probes are claimed by … the Cloud Probe with a bounded step" — but **no invocation mechanism for the Cloud Probe is named anywhere**: no endpoint, no queue, no service binding, no second Worker, no fetch-to-self | System Architecture §3B.6 |
| 5 | The cost model prices "1 Worker invocation (the check itself)" per cloud check — **an invocation with no trigger** | Monitoring Engine §7.2 |

## 2. The three options, verbatim from H-01

### (a) Dispatcher performs `fetch` subrequests inline
Justify against the 10 ms CPU budget — CPU time excludes I/O wait — plus the per-invocation subrequest limit and wall-clock behaviour, and **delete the "no network I/O" rule**.
- **Invocation count it implies:** 1 Worker invocation per dispatcher tick; each check is a subrequest inside that invocation, not a separate invocation. The cost model's "1 invocation (the check itself)" does not describe this option.
- **Failure mode when the handoff itself fails:** there is no handoff — the failure mode is the dispatcher invocation failing or hitting the wall-clock/subrequest limit mid-batch; due checks after the failure point are not executed that tick and must be picked up next tick (cursor-based pagination on `next_run_at`).

### (b) Adopt Cloudflare Queues as the dispatch → probe handoff
Reversing the Phase 3 "do not design for Queues" rule, with the Queues free-tier accounting added.
- **Invocation count it implies:** 1 dispatcher invocation per tick + 1 consumer invocation per queued message (per check, or per batch if the consumer processes batches). The cost model's "1 invocation (the check itself)" matches this option's shape, but Queue delivery itself is a second system with its own limits, which the Phase 3 cost model does not price.
- **Failure mode when the handoff itself fails:** message not delivered, consumer unavailable, Queue depth growing while the dispatcher keeps enqueueing. The design must state the retry / dead-letter / back-pressure behaviour. **Only if feasibility is confirmed by measurement** (A-8) — and S-5 must NOT be used as the Queues feasibility test (§4).

### (c) A service binding to a dedicated probe Worker
- **Invocation count it implies:** 1 dispatcher invocation per tick + 1 bound-Worker invocation per call (per batch or per check — the design must state which).
- **Failure mode when the handoff itself fails:** binding call fails (target Worker error, binding misconfiguration, deployment mismatch). The dispatcher must distinguish a binding failure (re-queue, do not advance `next_run_at`) from a probe failure (record a FAILED result with the truth contract).

## 3. Recommendation: NONE STATED

This paper records that the choice is a design-start decision (Risk Register §5: "Design documents name the mechanism"). The final architecture is **DEFERRED until measurement** (Consolidated V2 A-8; P4-T115, BLOCKED — MEASUREMENT). No option is picked here, and no ranking in the companion analysis (P4-T19 §5) is a pick.

## 4. What S-5 is and is not

- **S-5 is dispatcher batch size ONLY** (Roadmap §3 line 108; Register C-6): "How many due jobs can one Cron invocation process within 10 ms CPU?" It must NOT be used as a Queue feasibility test (A-8; C-5).
- **A dedicated Queues-feasibility input must be defined at design start** if Queues is to be chosen on evidence: Queues free-tier accounting; delivery semantics; handoff failure behaviour; end-to-end latency; cost at the planned scale (defined in P4-T19 §4).
- **Label-collision warning (R-6):** the Hardening and D1 Capacity docs both use "S-5" for rows-written metering; the register renumbered metering to S-11. In this paper, S-5 = batch size; S-11 = metering.

## 5. Exit criteria (A4-1)

- [x] Decision paper exists.
- [x] It picks nothing.
- [x] It states that no dispatcher or probe code is written until the choice is made.
- [x] Quote table above (each contradictory sentence → its source section).

— End of H-01 decision paper —
