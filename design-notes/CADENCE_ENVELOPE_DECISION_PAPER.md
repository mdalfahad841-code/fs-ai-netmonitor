# Cadence-Envelope Decision Paper (UNPICKED)

**Step:** WS-4 / A4-3 (inside H-03) → P4-T07 (also P4-T24)
**Date:** 29 November 2026
**Status:** DECISION PAPER — no pick is made in this document. The decision is recorded in one place, as one decision, and is unpicked.
**Source:** Hardening H-03; Implementation Plan step A4-3; Agent §8.1/§8.3; Engine §7.2/§7.4/OD-1/OD-2/OD-5; D1Cap §6.2, §9.2.
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. The decision, stated as one decision

The following are **one coupled decision, recorded in one place** — they must not be decided separately, because each changes the others' arithmetic:

1. **Heartbeat interval** (agent → cloud liveness signal).
2. **Poll interval** (agent → cloud job poll: active and idle).
3. **Unresponsive / Offline thresholds** (how many missed heartbeats before each status).
4. **Minimum check interval** (the shortest interval a check may run at).

**Recommended owner of the decision:** Engine §7, owned by the quota manager (per Implementation Plan step A4-3). That ownership is itself part of the decision and is recorded here as a recommendation, not as a settled assignment.

**Status: UNPICKED.** No value below is adopted. Every option is stated with its cost so the decision can be made on the arithmetic.

---

## 1. Why the decision is coupled (the defect it resolves)

The Phase 3 documents use different cadences in different places, and each document's arithmetic depends on the cadence it assumed:

| Parameter | Value in one document | Value in another | Consequence |
|---|---|---|---|
| Heartbeat interval | 60 s (Agent §8.3; Engine §7.2/§7.4) | 5-min (Free-Tier §3.4 worked example, silently) | Free-Tier §3.4 counts 57,600 heartbeat requests/day for 200 agents; at 60 s it is 288,000/day — 5× more |
| Poll interval | 10 s active / 30 s idle (Agent §8.1) | Absent from Free-Tier §3.4 entirely | Polling at 30 s is 576,000 requests/day for 200 agents — larger than heartbeats; at 10 s active it is 1,728,000/day |
| Unresponsive / Offline thresholds | Unresponsive 3 min, Offline 10 min (UD-5; DB §6.9) | "the server marks it `offline`" after 3 missed heartbeats (API §11.2 — Hardening M-05) | The thresholds are defined in heartbeat counts in one place and in minutes in another; changing the heartbeat interval silently changes what "3 missed heartbeats" means |
| Minimum check interval | 60 s (Engine §4.3; DB §6.6 allows 60–86400) | 300 s (5 min) as the quota-math baseline (DB §11.3; Free-Tier §8) | A 60 s check costs 1,440 checks/day/target vs 288 at 5-min — 5× the write budget per target |

Deciding any one of these in isolation re-breaks the arithmetic of the others. They are one envelope.

---

## 2. The options on record

### 2.1 Option A — Hold the agent document's cadences (60 s heartbeat / 10 s active poll / 30 s idle poll)

- Heartbeat 60 s, poll 10 s active / 30 s idle, Unresponsive 3 min / Offline 10 min, minimum check interval 60 s.
- Cost at 200 agents (H-03 draft correction): ≈ 971,000 requests/day (~9.7× budget). One agent = 5,760 req/day. Honest ceiling ~10–15 agents.
- This is the cadence set the H-03 draft correction recomputes against. It is the *specified* set, not a recommended set.

### 2.2 Option B — Adaptive heartbeat (60 s active / 5 min idle)

- Heartbeat 60 s while the agent has active jobs, 5 min when idle (Engine OD-2's fallback; D1Cap §9.2 launch recommendation; Fair-Use §4.3 master table: "60 s (adaptive above 40 platform agents)").
- Idle agents cost 288 heartbeat requests/day instead of 1,440. The ceiling rises in proportion to the idle share — but the idle share is itself unmeasured, so no new ceiling figure is stated here.
- Poll interval still undecided under this option; the poll term dominates the budget at either heartbeat value.

### 2.3 Option C — Long-poll / server-hinted polling (Engine OD-5)

- Replace short polling with long-poll or server-hinted polling, so an agent with no due jobs holds one request open instead of polling every 10/30 s.
- This is the only option that materially reduces the poll term (the largest term: 576,000/day at 200 agents, 30 s). But it changes the agent protocol (API §7.13 `GET /agents/jobs` is specified as poll, "long-poll is not used; the agent polls") — adopting it means correcting API §7.13, not just tuning a number.
- No cost figure is stated for this option: the request count under long-poll depends on the hold timeout and the job arrival rate, neither of which is measured.

### 2.4 Option D — Stretch the minimum check interval (5-min floor for cloud checks)

- Minimum check interval 300 s for cloud-executed checks (the quota-math baseline), with 60 s allowed only for a single target per organization and only while global headroom is ≥ 50% (DB §11.3).
- This option controls the *write* budget (D1), not the *request* budget (Workers). It does not change the heartbeat/poll terms. It is included in the envelope because the minimum check interval interacts with the heartbeat thresholds (an agent whose checks run every 5 min but heartbeats every 60 s is alive far more often than it measures).

**Recommendation on record:** none stated in the Implementation Plan for this paper — the paper records that the choice is a design-start decision. No option above is recommended here. (D1Cap §9.2 recommends Option B's heartbeat split as a launch default, "pending S-11" — that is a recommendation in D1Cap, not a decision in this paper.)

---

## 3. What the decision must settle (checklist for the decider)

- [ ] Heartbeat interval (single value, or active/idle split with the split condition stated).
- [ ] Poll interval (active and idle; or long-poll/server-hinted polling, with the API §7.13 correction that implies).
- [ ] Unresponsive threshold (in minutes AND in missed heartbeats, stated both ways so a cadence change cannot silently redefine it) and Offline threshold (same).
- [ ] Minimum check interval (cloud and agent separately, if they differ).
- [ ] Which document owns the values after the decision (recommendation: Engine §7, owned by the quota manager — to be confirmed by the decision).
- [ ] Recomputation: H-02 and H-03 arithmetic re-run on the picked cadences; the ~10–15-agent ceiling and the ~20-target planning figure updated or confirmed; the 200-agent figure stays struck regardless.
- [ ] The writer of the derived agent status (`unresponsive`/`offline` — Hardening M-05: no writer is currently named) — the cadence decision should name it, or record it as a separate open point.

---

## 4. What happens if the decision is not made

- The H-03 corrected arithmetic stands as the planning basis: ~10–15 agents, one agent = 5,760 req/day, 200 agents ≈ 971,000 req/day.
- No agent-count or target-count figure above ~10–15 agents may be quoted as a product capability.
- The quota manager budgets for the worse model (Model I) and the specified cadences until the decision is picked and S-11 reports.

---

## Traceability

| Paper clause | Source section |
|---|---|
| Coupled decision (4 parameters, one place) | Implementation Plan step A4-3; Hardening §8 O-2 |
| Heartbeat 60 s vs 5-min inconsistency | Agent §8.3; Free-Tier §3.4; D1Cap §6.2 |
| Poll 10 s / 30 s, row missing | Agent §8.1; Free-Tier §3.4; D1Cap §6.2 |
| Unresponsive 3 min / Offline 10 min | DB §6.9; UD-5; API §11.2; Hardening M-05 |
| Minimum check interval 60 s vs 300 s baseline | Engine §4.3; DB §6.6, §11.3; Free-Tier §8 |
| Ownership recommendation (Engine §7, quota manager) | Implementation Plan step A4-3 |
| Long-poll / server-hinted polling | Engine OD-5; API §7.13 ("long-poll is not used") |
