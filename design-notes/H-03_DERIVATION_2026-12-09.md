# H-03 Derivation Note — the 96,000/day results term (P5-T87)

**Date:** 2026-12-09
**Item:** P5-T87 (HELD — U-04), derived under D-EB-6 (a) [DELEGATED]
**Author:** Round 2 Build Agent B
**Status:** DERIVED — with a correction. The carried figure **96,000/day does
NOT reproduce** under the cadences H-03 itself states, and is CORRECTED
below. The old figure is struck, not deleted; the H-03 §3 honesty note
stays on record (quoted in §5).

**Test requirement (P5-T87):** "Derivation note naming the measurement
source and the arithmetic." Every input figure below cites its source
file + section. Nothing here is measured by this note — the measurements
are S-11, S-5, and C-16, cited, not re-run.

---

## 0. The figure under test

H-03 (design-notes/H-03_WORKERS_REQUEST_BUDGET_DRAFT_CORRECTION.md)
§2.2, the 200-agent recomputed total:

| Source | Requests/day |
|---|---|
| Heartbeats (200 agents × 1,440, 60 s) | 288,000 |
| Polling (200 agents × 2,880, 30 s) | 576,000 |
| Results (200 agents × 480) | **96,000** |
| Dispatcher / dashboard / on-demand | 11,440 |
| **Total** | **≈ 971,000/day — ~9.7× the 100,000 budget** |

H-03 §3 states, of the 96,000 term: it is "200 agents × 480 results/day
— i.e. one result submission per agent per 3 minutes on average, the
figure carried in the Implementation Plan step A4-3 as the recomputed
results term. It sits between the batched and unbatched figures and is
the number the step records; it is **not independently derived here from
a stated cadence**, and it must be re-derived from the cadence envelope
once that decision is picked."

The derivation below tests 96,000 against (a) the cadences H-03 §2.3
itself states, (b) the S-11 measured D1 ceilings, (c) the S-5 measured
batch ceiling, and (d) the C-16 measured account budget.

---

## 1. Measurement sources

| # | Source | Figures used | File + section |
|---|---|---|---|
| M-1 | H-03 draft correction | 200-agent table (§2.2); one-agent table (§2.3); §3 candidates | design-notes/H-03_WORKERS_REQUEST_BUDGET_DRAFT_CORRECTION.md §2.2, §2.3, §3 |
| M-2 | P4-T07 quota design, §2.3 pathological case | "1,000 targets × 96 = 96,000" (write-units/day at 15-min cadence) | specs/P4-T07_QUOTA_MANAGER_DESIGN.md §2.3 |
| M-3 | S-11 run report (file 08) | Agent per-check cost 20 rows insertion / 21 steady; cloud 9 / 10; ceilings agent 15 insertion / 14 steady @ 5-min, cloud 34 / 31; measurement budget 90,000 rows/day (100,000 − 10,000 reserve) | research_notes/fs-ai-netmonitor-phase5-unblock-20261129/08_S11_RUN_REPORT_2026-11-30.md §§(a)–(h), "Recomputed ceilings" |
| M-4 | S-5 run report, attempt 9 (file 69) | Batch verdict 25-49; L2 max passing N=25, L1 N=10; agent shape does NOT fit 10 jobs/invocation (L3-N10 FAIL, L4-N10 FAIL); S-5.4 dispatcher scan PASS median 1.916 ms / max 4.974 ms at 3,240 rows | research_notes/fs-ai-netmonitor-phase5-unblock-20261129/69_S5_RUN_REPORT_2026-12-04.md §0, §3, §4 |
| M-5 | C-16 run report (file 87) | D1 budget 100,000 writes/day account-wide; Dec 7: 434 written, 99,566 remaining; Dec 1–7 total 45.99k; 7-day mean ≈ 6.57k/day; Dec 7 Workers requests 43 / 100,000 | research_notes/fs-ai-netmonitor-phase5-unblock-20261129/87_C16_RUN_REPORT_2026-12-07.md lines 17–20, 188, 202, 231, 254, 261–271, 285–290 |

No other inputs are used. No figure below is invented; every derived
number shows its arithmetic.

---

## 2. Step 1 — the target count

H-03 §2.3 states one agent as "5 targets @ 5-min". At 200 agents:

```
targets = 200 agents × 5 targets/agent = 1,000 targets
```

This is the same 1,000 targets as the P4-T07 §2.3 pathological case
(M-2). No assumption is added here; the target count is H-03's own.

---

## 3. Step 2 — what the stated 5-min cadence gives for results

At a 5-minute check cadence, each target runs:

```
checks/target/day = 24 × 60 / 5 = 288
```

H-03 §2.3's own per-agent table uses immediate results — one
submission per check run — giving 5 × 288 = 1,440 results/day/agent.
At 1,000 targets:

```
results/day (5-min, immediate) = 1,000 × 288 = 288,000
```

**288,000 ≠ 96,000.** The carried figure does not reproduce under the
cadence H-03 §2.3 states.

---

## 4. Step 3 — what cadence DOES give 96,000

```
96,000 / 1,000 targets = 96 results/target/day
96 results/day = one result per 15 minutes (24 × 60 / 96 = 15)
```

Per agent: 480 results/day = 1,440 min/day ÷ 480 = one result per
agent per 3 minutes — exactly the "one result per agent per 3 min on
average" H-03 §3 records without a cadence behind it.

So 96,000 reproduces **exactly** — but as a **15-minute-cadence**
figure, not a 5-minute one. It is the same numeral as the P4-T07 §2.3
pathological case ("1,000 targets × 96 = 96,000"), which counts
**write-units/day at 15-min cadence**, not Worker requests/day at
5-min cadence. The numeral crossed from a 15-min write-units
computation into a 5-min requests table. The arithmetic is exact; the
cadence is mismatched.

---

## 5. Step 4 — internal-consistency check (H-03 §2.3 vs §2.2)

H-03 §2.3's own per-agent total, at the stated cadences, is:

```
one agent = 1,440 (heartbeat) + 2,880 (poll) + 1,440 (results) = 5,760 req/day
```

Scaled to 200 agents, plus the fixed traffic:

```
200 × 5,760 = 1,152,000
1,152,000 + 11,440 = 1,163,440 ≈ 1,163,000/day
```

The §2.2 total (≈ 971,000) is inconsistent with §2.3 by exactly:

```
1,163,440 − 971,440 = 192,000 = 288,000 − 96,000
```

i.e. exactly the understatement of the results term. The per-agent
table (§2.3) was already right; the 200-agent table (§2.2) carried the
wrong results term into its total.

For the record, H-03 §3's honesty note — which this derivation
confirms rather than replaces:

> "The results term is the least certain term in the recomputation. If
> results are truly immediate (288,000), the total is ≈ 1,163,000/day
> (~11.6× budget). If 15-min batching is designed and real (19,200), the
> total is ≈ 894,000/day (~8.9× budget). Either way the conclusion is
> unchanged: **200 agents do not fit; the ceiling is ~10–15.**"

The "truly immediate (288,000)" branch is the one the stated cadences
require — and this derivation now shows it is the derived figure, not
a conditional.

---

## 6. CORRECTED figures (stated cadences, immediate results)

| Term | Carried (struck) | Derived (corrected) | Arithmetic |
|---|---|---|---|
| Results | ~~96,000/day~~ | **288,000/day** | 1,000 targets × 288 checks/day (§3) |
| Heartbeats | 288,000/day | 288,000/day (unchanged) | 200 × 1,440 |
| Polling | 576,000/day | 576,000/day (unchanged) | 200 × 2,880 |
| Dispatcher / dashboard / on-demand | 11,440/day | 11,440/day (unchanged) | 1,440 + 5,000 + 5,000 |
| **Total** | ~~≈ 971,000/day (~9.7×)~~ | **≈ 1,163,000/day (~11.6×)** | 288,000 + 576,000 + 288,000 + 11,440 = 1,163,440 |
| Per agent | 5,760 req/day | 5,760 req/day (unchanged — §2.3 was already right) | 1,440 + 2,880 + 1,440 |
| Agent ceiling | ~10–15 agents | **~10–15 agents (unchanged)** | (100,000 − 11,440) ÷ 5,760 ≈ 15.4; 100,000 ÷ 5,760 ≈ 17.4 before fixed traffic — the conservative ~10–15 end still holds |

Batched alternative, for completeness: if a 15-min result-batching
endpoint existed (it does not — OP-H03-2 is open, no batch endpoint
in API §7), results would be 200 × 96 = 19,200/day and the total
≈ 895,000/day (~8.9×). Batching is not assumed in the corrected
figure, because no batch endpoint is designed.

**Conclusion of the derivation: the 96,000 figure is CORRECTED to
288,000/day under the stated cadences, and the 200-agent total is
CORRECTED to ≈ 1,163,000/day (~11.6× the 100,000 Workers budget).
The conclusion H-03 drew from the carried figure — 200 agents do not
fit; the ceiling is ~10–15 — is unchanged, and strengthened: the
overrun is 11.6×, not 9.7×.**

---

## 7. Cross-check 1 — S-11 D1 ceilings (M-3): the same scenario on writes

S-11 measures a different budget (D1 rows written, not Worker
requests), but the same 200-agent / 1,000-target scenario must fit
both. It fits neither.

Agent per-check cost (measured, file 08 §(h)): 20 rows insertion
(7 result INSERT + 6 job INSERT + 4 claim + 3 complete), 21 steady
(+1 DELETE). At 1,000 targets @ 5-min = 288,000 checks/day:

```
insertion: 288,000 × 20 = 5,760,000 rows/day = 57.6× the 100,000 D1 budget
           (= 64.0× the 90,000 measurement budget)
steady:    288,000 × 21 = 6,048,000 rows/day = 60.5× the budget (67.2× measurement)
```

Measured agent ceiling (file 08): **15 targets @ 5-min (insertion) /
14 (steady)**. The scenario needs 1,000 targets — ~67× the measured
ceiling (1,000 ÷ 15 ≈ 66.7).

Even at the 15-min cadence the carried 96,000 implies (96,000
checks/day):

```
insertion: 96,000 × 20 = 1,920,000 rows/day = 19.2× the budget
ceiling:   90,000 ÷ (96 × 20) = 46.9 → 46 targets (insertion)
           90,000 ÷ (96 × 21) = 44.6 → 44 targets (steady)
```

The 15-min reading does not save the scenario on D1 either: 1,000
targets is ~22× the 46-target ceiling at that cadence.

---

## 8. Cross-check 2 — S-5 batch ceiling (M-4): dispatch throughput

S-5 measures batch CPU per invocation, not the results term directly,
but it bounds whether 1,000 targets could even be dispatched. The
agent-job shape does NOT fit 10 jobs/invocation (L3-N10 FAIL,
L4-N10 FAIL); the largest passing agent batch is L4 N=5 (L3 N=1).
The dispatcher is one Cron invocation per minute (H-03 §2.1):

```
max agent jobs dispatched/day ≈ 1,440 invocations/day × 5 jobs = 7,200
needed @ 5-min:  288,000 jobs/day  → 40× the dispatch capacity
needed @ 15-min:  96,000 jobs/day  → 13.3× the dispatch capacity
```

The 200-agent scenario is infeasible on dispatch throughput alone,
under either cadence. This is a planning derivation from the measured
batch ceiling, labelled as such — S-5 measures batch size only (the
file-07 caveat travels with it), and the dispatcher scan itself is
cheap (S-5.4 PASS, median 1.916 ms at 3,240 rows). The cloud-probe
shape is not the binding constraint: it fits 10 jobs/invocation
(L1-N10, L2-N10 PASS).

---

## 9. Cross-check 3 — C-16 account budget (M-5): headroom

The account is nearly empty (Dec 7: 434 D1 writes, 43 Worker
requests), which is the most headroom the scenario will ever have —
and it is still minutes' worth:

```
Dec 7 remaining D1 budget: 99,566 rows
  ÷ 20 rows/agent check = 4,978 agent checks
  @ 5-min traffic (288,000 checks/day = 200/min): 4,978 ÷ 200 ≈ 25 minutes
  @ 15-min traffic (96,000 checks/day ≈ 66.7/min): 4,978 ÷ 66.7 ≈ 75 minutes
7-day mean 6.57k writes/day vs 5,760,000/day needed @ 5-min: ≈ 877× the mean
```

On the Workers side, the corrected total (≈ 1,163,000/day) is 11.6
days' worth of the 100,000/day budget consumed in a single day.

---

## 10. What this changes and what it does not

**Changed:**
- The H-03 results term: ~~96,000/day~~ → **288,000/day** (stated
  5-min cadences, immediate results).
- The H-03 200-agent total: ~~≈ 971,000/day (~9.7×)~~ →
  **≈ 1,163,000/day (~11.6×)**.
- The per-agent figure (5,760 req/day) and the ~10–15-agent ceiling
  are confirmed unchanged by this derivation.

**Not changed:**
- The conclusion: 200 agents do not fit; the ceiling is ~10–15.
- The 200-agent scenario stays struck as a quotable figure (H-03
  §2.2) — the correction makes the overrun larger, not smaller.
- No cadence is picked here. The cadence-envelope decision is still
  UNPICKED; if it changes the heartbeat, poll, or check cadences,
  this derivation is re-run from the new cadences. OP-H03-1 is
  answered for the stated (specified) cadences and re-opens if the
  cadences change.
- OP-H03-2 (result-batching) is untouched: batching is not assumed
  in the corrected figure, because no batch endpoint is designed.
- S-11, S-5, and C-16 figures are cited, not re-measured; no gate
  is re-graded by this note.

---

## Traceability

| Derived figure | Arithmetic | Sources |
|---|---|---|
| 1,000 targets | 200 × 5 | H-03 §2.3 (M-1) |
| 288 checks/target/day @ 5-min | 24 × 60 ÷ 5 | H-03 §2.3 (M-1) |
| Results 288,000/day (corrected) | 1,000 × 288 | §3 above |
| 96,000 = 15-min figure | 1,000 × 96; 96 = 24 × 60 ÷ 15 | §4; P4-T07 §2.3 (M-2) |
| Total ≈ 1,163,000/day | 288,000 + 576,000 + 288,000 + 11,440 = 1,163,440 | §6; H-03 §2.1–§2.2 (M-1) |
| Ceiling ~10–15 agents | (100,000 − 11,440) ÷ 5,760 ≈ 15.4 | §6; H-03 §2.3–§2.4 (M-1) |
| D1 cost 5,760,000 rows/day | 288,000 × 20 | §7; S-11 file 08 (M-3) |
| Dispatch capacity 7,200 jobs/day | 1,440 × 5 (L4 max passing N) | §8; S-5 file 69 (M-4) |
| Dec 7 headroom ≈ 25 min | 99,566 ÷ 20 ÷ 200/min | §9; C-16 file 87 (M-5) |
