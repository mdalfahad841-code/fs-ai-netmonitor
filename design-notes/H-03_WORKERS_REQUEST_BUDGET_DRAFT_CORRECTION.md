# H-03 — Workers Request Budget: DRAFT CORRECTION (design-only)

**Step:** WS-4 / A4-3 → P4-T07 (also P4-T24)
**Date:** 29 November 2026
**Status:** DRAFT CORRECTION (amendment document). It does **not** edit the Phase 3 files. The cadence-envelope decision is a separate, UNPICKED decision paper (`CADENCE_ENVELOPE_DECISION_PAPER.md`).
**Source:** Hardening H-03 (Free-Tier §3.4 worked example; Agent §8.1 poll 10 s active / 30 s idle; Agent §8.3 heartbeat 60 s); D1Cap §6.1–§6.2; Hardening §8 O-2 (agent ceiling ~10–15 as a product statement).
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. What this document is

An amendment draft: old text → new text per clause, for Free-Tier §3.4 and the fair-use recomputation. It changes text and numbers, not behaviour. No code, no production change.

---

## 1. The defect (H-03, stated)

Free-Tier §3.4's worked example (100 active Free Cloud Account users, 200 agents) omits the polling row entirely and uses the wrong heartbeat cadence:

1. **The polling row is missing.** Agent §8.1 specifies polling at 10 s active / 30 s idle, yet §3.4 counts heartbeats and result ingestion and no polling at all. Polling is larger than heartbeats at the specified cadences.
2. **The heartbeat cadence is inconsistent.** Free-Tier §3.4's worked example silently assumes a 5-minute heartbeat (200 agents × 288 = 57,600 requests/day), contradicting the Agent document's 60 s heartbeat (Agent §8.3) and the Engine's 60 s proposal. One of the two must give: either the worked example uses the 60 s heartbeat the agent doc specifies, or the agent doc is changed — this correction takes the first option (60 s) and recomputes.
3. **Result-batching is assumed but never designed.** §3.4 counts "200 agents × 96 result batches/day (15-min batching)" — 19,200 requests/day — but no batch endpoint exists in the API specification, no agent batching rule is written, and the incident-detection consequence of delayed results is never stated. Batching is arithmetic, not a design.

---

## 2. Clause-by-clause correction (old text → new text)

### 2.1 The missing polling row (added to Free-Tier §3.4 and the fair-use recomputation)

| Incoming request source | Old text (Free-Tier §3.4) | New text (draft) |
|---|---|---|
| Global scheduler dispatcher (one Cron invocation per minute) | 1 × 60 × 24 = 1,440/day | Unchanged: **1,440/day** |
| Agent result ingestion (`POST /api/v1/agents/results`) | 200 agents × 96 result batches/day (15-min batching) = 19,200/day | Recomputed below (§3): at the specified cadences with immediate results, 200 agents × 1,440 = **288,000/day**; with 15-min batching, 200 × 96 = 19,200/day — **but batching is not a designed endpoint** (see §5, open point OP-H03-2) |
| Agent heartbeats (`POST /api/v1/agents/heartbeat`) | 200 agents × 288 (5-min heartbeat) = 57,600/day | **200 agents × 1,440 (60 s heartbeat, Agent §8.3) = 288,000/day** |
| **Agent polling (`GET /api/v1/agents/jobs`) — NEW ROW** | *(absent)* | **200 agents × 2,880 (30 s poll) = 576,000/day** (at the 10 s active poll: 200 × 8,640 = 1,728,000/day) |
| User dashboard/API calls | 100 users × 50 calls/day = 5,000/day | Unchanged: **5,000/day** |
| On-demand cloud checks | Estimated 5,000/day | Unchanged: **5,000/day** |

### 2.2 The recomputed total (200 agents, specified cadences)

| Source | Requests/day |
|---|---|
| Heartbeats (200 agents × 1,440, 60 s) | 288,000 |
| Polling (200 agents × 2,880, 30 s) | 576,000 |
| Results (200 agents × 480, immediate — see §3) | 96,000 |
| Dispatcher / dashboard / on-demand | 11,440 |
| **Total** | **≈ 971,000/day — ~9.7× the 100,000 budget** |

The old total ("≈ 88,240", "fits inside 100,000/day with ~12% headroom") is struck. At 2× the old scale the budget did not fit; at the corrected arithmetic it does not fit at 200 agents at all. The 200-agent scenario is **struck as a quotable figure** — it must not appear in any product, UI, or planning copy as an achievable scale.

### 2.3 One agent, worked exactly

One agent (5 targets @ 5-min) at the specified cadences:

| Source | Requests/day per agent |
|---|---|
| Heartbeat (60 s) | 1,440 |
| Poll (30 s) | 2,880 |
| Results (immediate, 5 targets × 288) | 1,440 |
| **Total per agent** | **5,760 req/day (5.8% of the 100,000 budget)** |

### 2.4 The honest agent ceiling

**~10–15 agents at the specified cadences** (Hardening §8 O-2). Derivation: one agent = 5,760 req/day; 100,000 ÷ 5,760 ≈ 17 agents before any dispatcher, dashboard, or check traffic — and with the dispatcher (1,440/day) plus user traffic, the planning ceiling is ~10–15. The Engine's planning figure of "~10 agents comfortably" (Engine §7.4) is consistent with this math (10 agents = 14.4% of the budget on heartbeats alone at 60 s). The Free-Tier worked example's 200 agents is **not** consistent and is struck (§2.2).

Separately, heartbeats bind **Worker requests**, not D1 writes: 69 agents on 60 s heartbeats alone exhaust the Workers budget with zero checks running (D1Cap §6.2). The two agent ceilings (requests vs writes) are different numbers and must be tracked separately. Heartbeat *writes* are small (2.9% of the D1 write budget at 10 agents).

---

## 3. Why the results row is 96,000, not 19,200 or 288,000

The recomputed total in §2.2 uses 96,000 for results (200 agents × 480). The three candidate figures, stated so the arithmetic can be checked:

- **Immediate results, 5 targets @ 5-min:** 200 × 5 × 288 = 288,000/day. This is the no-batching figure.
- **15-min batching (Free-Tier §3.4's assumption):** 200 × 96 = 19,200/day. This is the figure §3.4 used — but no batch endpoint is designed (§5).
- **96,000 (this correction's recomputed figure):** 200 agents × 480 results/day — i.e. one result submission per agent per 3 minutes on average, the figure carried in the Implementation Plan step A4-3 as the recomputed results term. It sits between the batched and unbatched figures and is the number the step records; it is **not** independently derived here from a stated cadence, and it must be re-derived from the cadence envelope once that decision is picked (see the decision paper). The total ≈ 971,000/day follows from 288,000 + 576,000 + 96,000 + 11,440 = 971,440.

**Honesty note:** the results term is the least certain term in the recomputation. If results are truly immediate (288,000), the total is ≈ 1,163,000/day (~11.6× budget). If 15-min batching is designed and real (19,200), the total is ≈ 894,000/day (~8.9× budget). Either way the conclusion is unchanged: **200 agents do not fit; the ceiling is ~10–15.**

---

## 4. What this correction does not do

- It does not edit Free-Tier §3.4 or any Phase 3 file.
- It does not pick a heartbeat interval, a poll interval, or any cadence value — those are the cadence-envelope decision (`CADENCE_ENVELOPE_DECISION_PAPER.md`, UNPICKED).
- It does not design result-batching — see §5.
- It does not change the agent document's 60 s heartbeat or 10 s/30 s poll. One of the two documents had to give; this correction holds the agent doc's cadences and recomputes the budget. If the cadence-envelope decision changes the cadences, this correction's numbers are recomputed from the new cadences — the correction is arithmetic, not policy.

---

## 5. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| OP-H03-1 | The results term (96,000/day at 200 agents) is carried from the Implementation Plan step A4-3 and is not independently derived from a stated cadence here; it must be re-derived once the cadence envelope is picked | Cadence-envelope decision (UNPICKED) | OPEN |
| OP-H03-2 | **Result-batching: either design it as a real endpoint or remove it from the arithmetic.** The free-tier math assumes 15-min batching (19,200/day at 200 agents), but no batch endpoint exists in API §7, no agent batching rule is written, and the incident-detection consequence of delayed results (a state change reported up to 15 minutes late) is never stated. Until a real batch endpoint + agent batching rules + the incident-detection consequence are designed, batching must not appear in the budget arithmetic as a saving. | Design decision — recorded as an open point | OPEN |
| OP-H03-3 | Polling at 10 s active = 8,640 requests/day/agent — larger than heartbeats. Long-poll or server-hinted polling (Engine OD-5) is undecided and materially changes the ceiling | Engine OD-5; cadence-envelope decision | OPEN |
| O-2 | Adoption of the corrected budget as the planning basis | Cadence-envelope decision (UNPICKED); owner visibility | OPEN |

---

## Traceability

| Draft clause | Source section |
|---|---|
| §2.1 missing polling row | Agent §8.1 (poll 10 s active / 30 s idle); Free-Tier §3.4 (row absent) |
| §2.1 heartbeat 60 s (not 5-min) | Agent §8.3 (heartbeat 60 s); D1Cap §6.2 (inconsistency found) |
| §2.2 recomputed total ≈ 971,000/day | Implementation Plan step A4-3; D1Cap §6.1–§6.2 |
| §2.3 one agent = 5,760 req/day | Implementation Plan step A4-3; Agent §8.1/§8.3 |
| §2.4 ceiling ~10–15 agents | Hardening §8 O-2; Engine §7.4; D1Cap §6.2 |
| §5 batching open point | Free-Tier §3.4 (assumed batching); API §7 (no batch endpoint) |
