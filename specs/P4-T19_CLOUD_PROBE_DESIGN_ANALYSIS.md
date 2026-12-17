# P4-T19 — Cloud-Probe Design Analysis of ALL Options

**Task:** P4-T19 — Cloud-probe design analysis of ALL options (design only, no commitment)
**Date:** 29 November 2026
**Status:** READY — design analysis only. No dispatcher built, no probe executed, no Cron trigger created, no Queues/Containers/service binding provisioned, no production change, no deploy. Final architecture DEFERRED until measurement (P4-T115, BLOCKED — MEASUREMENT). No option is chosen here.
**Sources:** Consolidated V2 A-8, E-6, C-5; Monitoring Engine §§4.1, 4.2, 4.4, 7.2; System Architecture §3B.6, §3B.1; Hardening H-01, H-02, H-03; Implementation Plan WS-4 step A4-1; Register P4-T115, P4-T113.
**Gate status (NOT re-graded):** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
**Resource/cost impact:** $0 — documentation/design work only; no paid service, no card, no subscription, no production resource consumed. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (design work consumes 0 Neurons — no model call). Workers CPU 10 ms/invocation (HTTP and Cron).

---

## 1. The defect (H-01) — three doors, each closed by a different sentence

Hardening H-01, stated verbatim in substance with sources (full text in `design-notes/H-01_CLOUD_PROBE_EXECUTION_PATH.md`):

- Monitoring Engine §4.2 step 4 says a due cloud check is "executed inline by the dispatcher or handed to a Queue — §4.4"; §4.4 then says "**Do not design for Queues in Phase 3**"; §4.2 step 6 forbids the dispatcher from doing "per-target network I/O" or "measurement execution" ("indexed reads + batched writes only").
- System Architecture §3B.6 says the dispatcher "hands them to the Cloud Probe" and "long probes are claimed by … the Cloud Probe with a bounded step" — but **no invocation mechanism for the Cloud Probe is named anywhere**: no endpoint, no queue, no service binding, no second Worker, no fetch-to-self.
- The cost model (Engine §7.2) prices "1 Worker invocation (the check itself)" per cloud check — **an invocation with no trigger**.

Three doors are each closed by a different sentence, and the fourth (the Cloud Probe as a component) has no door at all. This analysis states the defect; it does not paper over it.

## 2. Settled position — defer final architecture until measurement (A-8)

Consolidated V2 A-8 (recommended settled position, owner-approved Section A): **DEFER FINAL ARCHITECTURE UNTIL MEASUREMENT.** Do not commit to a final cloud-probe execution architecture before measurement reports. **Design analysis of all options may be prepared in Phase 4.** This supersedes the package's conditional-choice-now timing (choose the handoff mechanism at Phase 4 design start, conditionally on S-5, with Queues recommended if S-5 allows).

**Label-collision warning (R-6, unresolved in the source files):** the D1 Capacity doc and the Hardening doc both use "S-5" for rows-written metering (Hardening H-02 §6 items 1/8, §7 Q1; D1 doc §9). The register renumbered metering to **S-11** (Register §3 line 214). A reader of the Hardening/D1 docs alone will misread "defer until S-5" as "defer until metering". In this document, **S-5 = dispatcher batch size only; S-11 = D1 rows-written metering.** They are different spikes.

## 3. The five options — analysed, none chosen

### (a) Direct dispatch in-cron (dispatcher performs `fetch` subrequests inline)

- **What it is:** the dispatcher Worker itself performs the probe `fetch` for each due cloud check inside the Cron invocation.
- **What it requires to be justifiable:** a justification against the 10 ms CPU budget — CPU time excludes I/O wait (D1Cap §L6: "Waiting on network requests (such as fetch() calls, KV reads, or database queries) does not count toward CPU time") — plus the per-invocation subrequest limit and wall-clock behaviour; and **deleting the "no network I/O" rule** (Engine §4.2 step 6), since the option contradicts it directly.
- **Invocation count:** 1 Worker invocation per dispatcher tick (the Cron trigger itself); each check is a subrequest inside that invocation, not a separate invocation. The cost model's "1 Worker invocation (the check itself)" does **not** describe this option — under (a) there is no per-check invocation.
- **Handoff-failure mode:** there is no handoff to fail — the failure mode is the dispatcher invocation itself failing or hitting the wall-clock/subrequest limit mid-batch: due checks after the failure point are not executed in that tick and must be picked up by the next tick (cursor-based pagination on `next_run_at`, Engine §4.2 step 6). A slow or hung target fetch blocks the batch behind it unless per-target timeouts (API §10: 10 s default, max 30 s) are enforced inside the dispatcher.
- **Binding constraint:** the 10 ms CPU budget binds the dispatcher's *CPU* (indexed reads + batched writes + result handling), not the I/O wait — but the invocation still has a wall-clock limit, and a batch of sequential fetches can exceed it. Batch size is therefore bounded by wall-clock behaviour, which is what S-5 measures (see §4).
- **Cost:** $0 on free tier (no new product). Free-tier exposure: the dispatcher tick is 1 invocation/minute ≈ 1,440/day against the 100,000/day budget; the binding cost is D1 writes per check (H-02 corrected counts), not invocations.

### (b) Cloudflare Queues (dispatch → probe handoff via Queue)

- **What it is:** the dispatcher enqueues a message per due check; a Queue consumer (the probe Worker) executes it.
- **Gate on this option:** **only if feasibility is confirmed by measurement** (A-8). Queues is not assumed: Engine §4.4 — "Cloudflare Queues is **not** assumed: it adds a second queueing system and its own limits, and the free-tier math in §7 is computed on D1 + Workers alone. Queues may be adopted later if the dispatcher proves too slow — that is an implementation decision, not a design requirement. **Do not design for Queues in Phase 3.**" System Architecture §3B.1: "Queues — Async job handoff between the scheduler dispatcher and probe execution, if volume requires it. Justified only to decouple dispatch from execution; subject to quota. Not a default."
- **Invocation count:** 1 dispatcher invocation per tick + 1 consumer invocation per queued message (per check, or per batch if the consumer processes batches). The cost model's "1 Worker invocation (the check itself)" matches this option's shape — but the Queue delivery itself is a second system with its own limits, which the Phase 3 cost model does not price. **Queues free-tier accounting must be added** if this option is adopted (H-01 fix (b)).
- **Handoff-failure mode:** the handoff itself can fail — message not delivered, consumer unavailable, Queue depth growing unboundedly while the dispatcher keeps enqueueing. The design must state: what happens to an undelivered message (retry policy, dead-letter behaviour, visibility timeout), how Queue depth is monitored against the quota manager, and what the dispatcher does when the Queue is full or unavailable (pause enqueueing — never silently drop due checks, never execute inline as an unrecorded fallback).
- **Cost:** $0 for (a)/(b) on free tier per A-8 §3 — **with the caveat that Queues free-tier accounting is to be verified at design start** (A-8: "Queues free tier to be verified at design start"). No Queues free-tier figures are asserted in this analysis, because no Phase 3 document contains them.
- **Feasibility input:** see §4 — S-5 must NOT be used as the Queues feasibility test.

### (c) Cloudflare Containers

- **What it is:** probe execution inside a Cloudflare Container (a newer compute primitive) rather than a Worker.
- **Gate on this option:** **do not choose without a cost check** (A-8; Register P4-T19). Containers are "new, unpriced at free tier" (A-8 §1).
- **Invocation count:** not statable from the Phase 3 documents — no Container invocation/pricing model is recorded in any Phase 3 or pre-Phase 4 document. Any invocation count asserted for Containers in this analysis would be invented; none is asserted.
- **Handoff-failure mode:** not statable from the sources — same reason. The failure mode (container start latency, cold start, per-container lifecycle) must be defined from the Container documentation at the time of the cost check, not assumed from the Worker model.
- **Cost:** **unknown** — do not choose without a cost check (A-8 §3: "(c) unknown — do not choose without a cost check"). This option is carried in the analysis because A-8 lists it; it is the least evidenced option and must not be selected on the basis of this document.

### (d) Precompute in dispatcher + separate worker

- **What it is:** the dispatcher precomputes the due-check batch (resolves what is due, validates targets, prepares probe parameters) and hands the prepared batch to a separate probe Worker for execution — the dispatcher does the planning, the probe Worker does the network I/O.
- **Invocation count:** 1 dispatcher invocation per tick + 1 probe-Worker invocation per batch (or per check, depending on the batching design — the design must state which; the Phase 3 cost model's "1 Worker invocation (the check itself)" matches the per-check variant and understates the per-batch variant's dispatcher invocation, which the model does not count separately).
- **Handoff-failure mode:** the handoff is dispatcher → probe Worker (an HTTP call / invocation between Workers). If the probe Worker is unavailable or rejects the batch, the dispatcher must retain the due state (do not advance `next_run_at` for unexecuted checks — otherwise the checks are silently skipped) and retry or defer to the next tick. The failure mode that must be designed: a batch accepted but only partially executed — the probe Worker must report per-check outcomes so the dispatcher can re-queue exactly the unexecuted remainder, with idempotency keys preventing double execution (cf. M-06 dispatcher race).
- **Binding constraint:** the dispatcher's CPU stays within 10 ms (it does indexed reads + batched writes only, per Engine §4.2 step 6 — this option is the only one of the five that preserves that rule without change); the probe Worker's CPU is bounded per invocation in the same way, so batch size per probe invocation is bounded by the same 10 ms CPU rule applied to result handling.
- **Cost:** $0 on free tier (Workers only, no new product). Free-tier exposure: dispatcher tick (1,440/day) + probe invocations (per batch or per check — the design must state the batching before the request budget can be computed; H-03's polling omission is a warning that uncounted invocations are how budgets fail).

### (e) Service binding to a dedicated probe Worker

- **What it is:** the dispatcher calls a dedicated probe Worker through a Cloudflare service binding (Worker-to-Worker invocation without going through the public internet).
- **Why it stays in the list:** Hardening H-01 option (c); Consolidated V2 R-11 — "service binding restored as an explicit B-G2 option — the audit's A-8 list omits it too, so R-11 is **not** cured by the audit". A-8 §1 lists it as option (e). It stays in the option list either way (A-8 §5).
- **Invocation count:** 1 dispatcher invocation per tick + 1 bound-Worker invocation per call (per batch or per check — the design must state which). Unlike (d), the call does not traverse the public edge, so there is no separate public HTTP invocation to price; the bound invocation still counts as a Worker invocation against the account-wide 100,000/day budget.
- **Handoff-failure mode:** the binding call can fail (target Worker error, binding misconfiguration, deployment mismatch between the two Workers). The failure mode must be designed: the dispatcher must distinguish a binding failure (handoff failed — re-queue, do not advance `next_run_at`) from a probe failure (the target is down — record a FAILED result with the truth contract). Conflating the two would record platform errors as target outages.
- **Cost:** $0 on free tier (Workers only, no new product) — subject to the same invocation-count statement as (d): the batching (per batch vs per check) must be stated before the request budget can be computed.
- **Note:** no invocation mechanism for the Cloud Probe is named anywhere in Phase 3 (H-01) — service binding is a *candidate* mechanism, not a recorded one. Naming it here as an option does not make it the implemented mechanism.

## 4. S-5 is dispatcher batch size ONLY — and the dedicated Queues-feasibility input

**S-5 definition (Roadmap §3 line 108; Register C-6):** "How many due jobs can one Cron invocation process within 10 ms CPU?" S-5 is a Phase 5 scheduler spike. Its defined scope is dispatcher batch size / jobs-per-invocation within 10 ms CPU.

**What S-5 must NOT be used for:** S-5 **must NOT be used as a Queue feasibility test** (Consolidated V2 A-8 §1, C-5; Implementation Plan A4-1). S-5 does not by itself prove Queues feasibility, and the audit's gloss ("confirm CPU, execution and runtime feasibility") is broader than S-5's definition. The final architecture choice is deferred until measurement (see A-8); a dedicated feasibility input for Queues must be defined at design start if Queues is to be chosen on evidence.

**Dedicated Queues-feasibility input (defined here at design start, as A-8 requires):** if Queues (option (b)) is to be chosen on evidence, the following must be defined and measured — none of it is S-5:

1. **Queues free-tier accounting** — the free-tier limits for Queue operations (messages/day, deliveries, storage/retention) as published by Cloudflare at the time of the check, added to the cost model alongside Workers/D1. (No figures exist in any Phase 3 document; the check must fetch them.)
2. **Delivery semantics** — at-least-once vs exactly-once; retry policy and dead-letter behaviour; maximum delivery attempts before a message is discarded or dead-lettered.
3. **Handoff failure behaviour** — measured behaviour when the consumer is unavailable: Queue depth growth, dispatcher back-pressure (does enqueueing block or fail?), and the recovery path for undelivered messages.
4. **End-to-end latency** — enqueue-to-execution latency at the expected dispatch rate, against the check-interval requirements (a Queue delay longer than the check interval breaks the schedule).
5. **Cost at the planned scale** — messages/day implied by the target count and check intervals, against the verified free-tier limits from (1).

Until that input is defined and measured, Queues cannot be chosen on evidence. S-5's batch-size result is an input to options (a) and (d) (how much work one dispatcher invocation can do), not to option (b).

**Related measurement dependencies (all BLOCKED — MEASUREMENT, none run):**
- **P4-T115:** final architecture deferred until measurement — the decision this analysis defers to.
- **P4-T113 (S-1):** Cloud TCP feasibility — decides whether cloud TCP checks are possible at all; it does not decide the execution path (H-01: "Spike S-1 (TCP) and S-2 are probe-capability spikes, not this handoff decision — do not confuse them").
- **S-11 (P4-T111):** D1 `meta.rows_written` measurement — settles the per-check write cost that every option's quota math depends on (H-02).

## 5. Comparison table (no ranking — a ranking would be a pick)

| | (a) Inline in-cron | (b) Queues | (c) Containers | (d) Precompute + separate worker | (e) Service binding |
|---|---|---|---|---|---|
| New product? | No | Yes (Queues) | Yes (Containers) | No | No |
| Dispatcher "no network I/O" rule | Must be deleted | Preserved | Preserved | Preserved | Preserved |
| Invocations | 1/tick; checks are subrequests | 1/tick + 1/message (or batch) | Not statable from sources | 1/tick + 1/batch (or check) | 1/tick + 1/call (batch or check) |
| Handoff to fail? | No handoff (batch fails as a unit) | Yes — delivery/consumer | Unknown until cost check | Yes — probe Worker call | Yes — binding call |
| Free-tier cost known? | Yes ($0) | To be verified | **Unknown** | Yes ($0) | Yes ($0) |
| Feasibility gate | S-5 batch size / wall-clock | Dedicated Queues input (§4) | Cost check | S-5 batch size | Binding + batching design |
| SSRF guard location | Dispatcher (same Worker) | Probe consumer | Unknown | Probe Worker | Dedicated probe Worker |

**Recommendation: none stated** (Implementation Plan A4-1: "Recommendation: none stated in this plan — the paper records that the choice is a design-start decision"). The H-01 decision paper (`design-notes/H-01_CLOUD_PROBE_EXECUTION_PATH.md`) records the same position with the verbatim quote table.

## 6. What happens next (not in this task)

1. The dedicated Queues-feasibility input (§4) is defined at design start if Queues is to be chosen on evidence.
2. S-5 (batch size), S-1 (TCP), and S-11 (rows written) report — P4-T111/P4-T113/P4-T115, all BLOCKED — MEASUREMENT.
3. The final architecture is chosen after measurement (P4-T115). No dispatcher or probe code is written until the choice is made (A4-1 exit criteria).

— End of P4-T19 —
