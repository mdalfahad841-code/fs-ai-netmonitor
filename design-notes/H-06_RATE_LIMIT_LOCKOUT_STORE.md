# H-06 — Rate-Limit / Lockout Store: DECISION PAPER (no pick)

**Hardening item:** H-06 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-6 → P4-T04
**Date:** 29 November 2026
**Status:** DECISION PAPER. **No option is picked in this plan.** The companion design (`../specs/P4-T04_RATE_LIMIT_LOCKOUT_DESIGN.md`) designs the A-10 recommended direction; this paper records the options and does not pick. Durable Objects needs owner decision O-6.
**Sources:** Hardening H-06 (API §3.1 per-isolate memory; API §8 `usage_metrics` + Worker memory; System Architecture §3B.1/§3B.5 KV counters; KV free tier: 1,000 writes/day, 1 write/second per key, 100,000 reads/day); Hardening §8 O-6; Risk Register §5 (design start must name the store); Consolidated V2 A-10.
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. The three stores, stated with their defects

### (i) Per-isolate memory — UNSOUND as enforcement
- **As specified:** API §3.1 — login lockout "counted **in memory per Worker isolate**"; API §8 — limits counted "in Worker memory for sub-minute windows".
- **Defect:** isolates are many and memory is not shared, so a per-isolate counter gives an attacker **5 × N attempts** (N isolates) and a per-isolate lockout locks nothing globally. A lockout that never locks is a failed security control, not a degraded one.

### (ii) KV counters — CANNOT WORK at free-tier scale
- **As specified:** System Architecture §3B.1/§3B.5 — "Rate limiting: per-user + per-endpoint limits, enforced in the Worker (**KV counters**)". This is the only cross-isolate store named in Phase 3.
- **Defect:** KV's free tier — verified against Cloudflare's KV pricing/limits documentation (Hardening H-06) — allows **1,000 writes/day** (different keys; **1 write/second to the same key**) and 100,000 reads/day. A KV write per rate-limited request exhausts the daily KV write budget at ~1,000 requests, and a hot per-user/per-IP counter key is capped at 1 write/second. KV is a cache for infrequently-written data, not a counter store.
- **Note on wording:** the audit's KV wording is weaker than H-06's settled finding — H-06 proves KV *cannot work* for counters at free-tier scale, not merely that it lacks justification (Consolidated V2 A-10 §4). This paper records the stronger finding.

### (iii) D1-backed counting — the remaining candidate, with unpriced costs
- **As specified:** API §8 — limits "counted in `usage_metrics` (`api_requests`)".
- **Defect:** D1-backed counting is the remaining candidate but adds **a write per request (unpriced — feeds H-02's arithmetic)** plus **D1 latency on the auth path**. No Phase 3 document prices the write cost of counting, and no document states the latency budget for a login that must first read-then-write a counter row.

## 2. The options

### (a) D1-backed counters with batched/flushed increments
- **Free-tier cost:** a D1 write per counted event (lockout-relevant counters) — the write cost is added to H-02's arithmetic and budgeted in the quota manager (P4-T07). Batched/flushed increments reduce the write count for high-frequency counters (flush per interval rather than per request) at the cost of a staleness window: the counter lags real time by up to the flush interval, so a burst inside one flush window may be under-counted. The flush interval and its staleness window must be stated if this option is chosen.
- **Consistency window:** D1 is strongly consistent but slower — a locked account is locked on every isolate once the write commits; the window is the flush interval (if batching) or zero (if per-event writes).
- **Race guard:** mandatory — D1-backed lockout counters must be protected against race conditions (atomic increment; the race-condition test in P4-T04 §5 is mandatory, specified now, run against the build).

### (b) Durable Objects
- **Free-tier cost:** **unknown — needs a free-tier verification no Phase 3 document contains.** Durable Objects have their own free tier and per-object state, but no Phase 3 document records the DO free-tier limits, and this paper does not assert them.
- **Consistency window:** per-object state is strongly consistent within the object (single-writer semantics) — the window is effectively zero for counters held in one object — but the claim is unverified against the DO documentation and must be verified before it is relied on.
- **Owner decision:** **O-6** — needs owner decision O-6 if it needs a new Cloudflare product or a budget split (Hardening §8 O-6). This option is not chosen here.

### (c) Accept per-isolate approximation explicitly as a *detection* control (not enforcement)
- **Free-tier cost:** $0 — memory is free; no writes, no new product.
- **Consistency window:** none can be stated — each isolate sees only its own counts; the "window" is undefined across isolates.
- **What "accept" means:** the per-isolate counter is labelled, in every document and in user-facing copy, as a *detection* control (it notices abuse floods and degrades them) and **never** as enforcement. A limit described this way must never be described as globally enforced (A-10 audit-added condition). Lockout — which must actually lock — cannot be satisfied by this option alone; it must be paired with (a) for lockout state (which is the A-10 recommended split: D1 for lockout, per-isolate for rate limiting).

## 3. Cost table per option

| Option | Free-tier cost | Consistency | Write cost | Needs owner decision? |
|---|---|---|---|---|
| (a) D1-backed counters (+ batched/flushed increments) | $0; D1 writes per counted event (budgeted in H-02 arithmetic) | Strongly consistent; staleness = flush interval if batched | 1 write per counted event (less if batched) | No — within existing products |
| (b) Durable Objects | **Unknown** — free-tier verification required, none in Phase 3 docs | Claimed per-object strong consistency — **unverified** | Unknown until verified | **Yes — O-6** (new product / budget split) |
| (c) Per-isolate approximation as detection | $0 | None statable across isolates | 0 | No — but must be labelled detection, never enforcement |
| KV counters (excluded) | 1,000 writes/day cap — exhausted at ~1,000 requests | Eventually consistent reads | 1 write/request; 1 write/s per key | N/A — excluded, cannot work |

## 4. What must not ship

**The API document's per-isolate wording must not ship as the enforcement design** (A4-6 exit criteria). API §3.1's "counted in memory per Worker isolate" and API §8's "in Worker memory for sub-minute windows" describe a mechanism that cannot enforce a lockout. Any build that ships those sentences as the enforcement design ships a lockout that never locks.

## 5. Exit criteria (A4-6)

- [x] Decision paper exists.
- [x] It states that the API document's per-isolate wording must not ship as the enforcement design (§4).
- [x] Cost table per option with free-tier cost, consistency, and write cost (§3).
- [x] No option is picked in this paper.

— End of H-06 decision paper —
