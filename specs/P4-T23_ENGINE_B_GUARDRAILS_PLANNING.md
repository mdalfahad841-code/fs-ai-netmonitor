# P4-T23 — Engine B Provisional Guardrails as PLANNING CONTROLS ONLY

**Task:** P4-T23 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — planning controls only. No model call, no prompt, no API key, 0 Neurons consumed in Phase 4.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E (A-23 provisional guardrails approved; rollout deferred to Phase 6); owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** A-23 (approved 28 Nov 2026).

## 0. Status and hard boundaries

- **These guardrails are PLANNING CONTROLS ONLY.** They are numbers and rules written down so the Phase 6 build has a budget to be measured against. Nothing in this document calls a model, sends a prompt, stores an API key, or consumes a Neuron.
- **Rollout is DEFERRED to Phase 6** (P4-T127). The 29 Nov 2026 "START PHASE 4" instruction does not pull Engine B into Phase 4.
- **No final model before S-3** (P4-T116, BLOCKED — MEASUREMENT REQUIRED). The 8B primary and Granite fallback named here "may be tested, but final model selection must depend on S-3".
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
- **No test in Phase 4.** S-3 measures Neurons/answer and re-derives the cap and budget; until then every number in §1–§5 is a planning figure, computed from assumed token counts — **not a publishable limit** (Workers AI Budget Plan §12 UQ-1; Roadmap OD-10).

## 1. The guardrails (A-23 settled position, Consolidated V2)

| Control | Value (planning) | Source |
|---|---|---|
| Launch cap (per user, Engine B answers/day) | **5/day** at launch (conservative) | A-23; Budget Plan §6.2 |
| Daily platform operating budget | **8,000 Neurons/day** | A-23; Budget Plan §6.1 |
| Headroom reserve | **2,000 Neurons/day** (held, not a budget to spend) | Budget Plan §6.1 |
| Cloudflare free allocation (hard stop) | **10,000 Neurons/day** (account-wide, shared by every user and every Engine B task) | Budget Plan §1.1, verified F-1 |
| Guard thresholds (on the 8,000 operating budget) | **70% / 85% / 100%** | Budget Plan §6.1 |
| Primary model (candidate — NOT final) | `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (~16.64 Neurons per typical 1,500-in/300-out answer, ~601 answers/day) | Budget Plan §5.1, §4.2 |
| Fallback model (candidate — NOT final) | `@cf/ibm-granite/granite-4.0-h-micro` (~5.36 Neurons per typical answer, ~1,865 answers/day) | Budget Plan §5.2, §4.2 |
| Rejected model class | 70B (~101 Neurons/answer, ~99/day) — rejected | Budget Plan §7.1 |
| Per-task input/output limits | Packet ≤ 3,000 tokens; system prompt ≤ 500; user question ≤ 500; total input ≤ 4,096; output 400 (P1/P2) / 600 (P3/P4), hard cap 800 | Budget Plan §6.5 |
| Rate limiting | 1 Engine B call/min/user; 5 concurrent | Budget Plan §8.2; A-23 |
| Fallback ladder | 10 steps (0–9), always landing on Engine A | Budget Plan §10 |
| Throttle order | Engine B throttled **before** any monitoring job | Budget Plan §6.4 |

### 1.1 Why 5/day, not 10/day

The 10/day figure assumes ≤ 10 Neurons/answer, which is **unverified**. 5/day is the largest cap that cannot exceed the shared budget even at a pessimistic per-answer cost. **The cap may rise to 10/day only if S-3 measures ≤ 10 Neurons/answer** (A-23). The 10/day placeholder must never ship as a published limit on the strength of this plan alone (Roadmap OD-10; Budget Plan §13 OA-7).

### 1.2 Per-user caps by scale (Budget Plan §6.2 — planning, re-derived after S-3)

| Platform scale (registered users) | Per-user cap (Engine B answers/day) | Basis |
|---|---|---|
| ≤ 100 | **10/day** | Phase 3 placeholder, now arithmetically grounded: realistic demand ~10% of the daily budget |
| 500 | **10/day** | Same ceiling; the global guard binds first in practice |
| 1,000 | **5/day** | Realistic demand ~99.8% of the budget on the 8B; the cap must come down before the guard becomes the everyday experience |
| 5,000 | **1/day** (usable form: **5/week**) | The free tier cannot serve daily AI to every active user at 5,000 users on any model |

**Why the cap alone never protects the platform.** If every user maxed a 10/day cap on the 8B, demand would be 100 users → 16,640 Neurons/day; 500 → 83,200; 1,000 → 166,400. All exceed the 10,000 allocation. The cap limits *one* user; only the global guard (§2) and the per-minute rate limit protect the *platform*. Any proposal to raise a cap must show the worst-case-maxed arithmetic, not just the realistic-use arithmetic.

**Who gets Engine B at all.** Free Cloud Account users only (AI Architecture §6.4). **Quick Tools users (no account) get Engine A only** — no account means no quota identity, and their questions are never sent to a model provider.

## 2. Guard thresholds and actions (Budget Plan §6.1)

| Threshold | Action |
|---|---|
| 70% of operating budget (5,600 Neurons) | Owner alert (via `usage_metrics` → owner-visible alert); quota status in Settings turns amber. No behaviour change. |
| 85% (6,800 Neurons) | Throttle: new Engine B calls for low-value tasks (auto-triggered explanations, report summaries) are paused; user-asked questions continue. Banner: "AI explanations are limited for the rest of today." |
| 100% of operating budget (8,000 Neurons) | Engine B stops for all users until reset. Engine A continues. Banner + per-answer label. The remaining 2,000 Neurons are held for metering error only — they are **not** released to users. |
| 100% of allocation (10,000 Neurons) | Cloudflare returns error 3036. Must never be reached by design; if it is, it is a metering incident to investigate, not normal operation. |

**Reset:** 00:00 UTC = **06:00 Dhaka**. All counters, caps, and banners reset then. User-facing copy states both times (Budget Plan §6.1, R-7).

## 3. Model selection — candidates, not final (Budget Plan §5)

- **Primary (candidate):** `@cf/meta/llama-3.1-8b-instruct-fp8-fast`. **Fallback / low-cost primary (candidate):** `@cf/ibm-granite/granite-4.0-h-micro`. A multilingual candidate, `@cf/zai-org/glm-4.7-flash` (~19.17 Neurons/typical answer), is recorded but is not the primary or fallback.
- **Do NOT use:** any retired model (24 models retired 2026-11-20; the pricing page still lists dead models — re-verify the catalog at implementation) or any paid-only model (error 5035). Enforce by a config allowlist containing exactly the primary + fallback, re-checked against the live catalog before launch and monthly (Budget Plan R-4).
- **If Granite's quality passes S-3, prefer Granite as primary at 1,000+ users** for its 3.1× capacity (Budget Plan R-3).
- **Final model selection depends on S-3** (P4-T116): measured Neurons/answer for 8B + Granite with the real prompt + evidence packet; EN/BN quality; validator CPU vs 10 ms. No final model before S-3 — this is a hard rule in A-23, not a preference.

## 4. Per-task limits (Budget Plan §6.5 — enforced in the Worker before any model call)

| Limit | Value | Enforcement |
|---|---|---|
| Evidence packet, serialised | ≤ **3,000 tokens** | Packet schema bound (aggregates only). Over the cap → the packet builder drops the lowest-priority evidence section and records the drop in the packet; if it still exceeds, no Engine B call. |
| System prompt | ≤ **500 tokens** | Fixed prompt text; measured at build time, not per call. |
| User question | ≤ **500 tokens** | Over the cap → ask the user to shorten it (UI), or truncate with an explicit "[question shortened]" marker. Never silently truncate. |
| Total input per Engine B call | ≤ **4,096 tokens** | Hard cap: packet + system prompt + question. Over the cap → no Engine B call; Engine A answers. |
| Output (`max_tokens`) | **400 tokens** for P1/P2; **600 tokens** for P3/P4; hard cap **800 tokens** per call | Set per profile in the call. A model that would ramble is cut off by the parameter, not by the budget. |
| Context window headroom | Total input + max output must be < the model's context window | With a 4,096-token input cap and an 800-token output cap, any model with a ≥ 8,192-token window fits. Both verified candidates have ~131K windows — headroom is not a constraint; it is checked anyway, because a future model change could break it. |

A request that exceeds a limit is refused with an Engine A answer (or a plain-language "too long" message for a user question) — never silently truncated in a way that changes the evidence.

## 5. The 10-step fallback ladder (Budget Plan §10 — always landing on Engine A)

| Step | Condition (error / state) | User sees | Neuron cost |
|---|---|---|---|
| 0 — Normal | Engine B enabled, quota available, question needs explanation | Engine B text **with** the Engine A facts + evidence citations attached (never the text alone) + engine label | Per §4.2 of the Budget Plan |
| 1 — Validator rejects | Output validation fails (number/cause/confidence/forbidden pattern) | Engine A answer + "plain explanation unavailable" note. The rejected text is discarded, never shown, never stored as an answer. | The call's Neurons are spent (wasted) — counted in the ledger; repeated rejections are visible in audit so a bad prompt/model is caught |
| 2 — Quota exhausted | Error `3036` (429), or the 8,000-Neuron operating guard reached | Engine A answer + "AI explanation unavailable — daily free allowance used up, resets 06:00 Dhaka (00:00 UTC)" | 0 further. **No retry.** |
| 3 — Capacity | Error `3040` (429) | One retry after a short delay; on second failure, Engine A answer + "AI is busy right now — showing rule-based analysis" | 1 retry only |
| 4 — Model retired | Error `5028` (410) | Automatic switch to the configured fallback model for subsequent calls; this call gets the Engine A answer. Owner alerted the same day. | 0 for the failed call (it returns before inference); fallback calls are metered normally |
| 5 — Paid-only model | Error `5035` (403) | Engine A answer. Owner alerted — this is a configuration error, not a user-facing condition. | 0 |
| 6 — Timeout / aborted | Errors `3007` / `3008` (408) | Engine A answer. No retry in the same session unless the user explicitly re-asks. | The timed-out call may still have consumed Neurons; the ledger records what the dashboard reports, and reconciliation catches drift |
| 7 — Request too large | Error `3006` (413) | Engine A answer. Logged as a bug — the §4 input cap should have prevented it. | 0 (rejected before inference) |
| 8 — No account | Quick Tools user | Engine A answer only; Module 12 copy states Engine B needs a free account. The question is never sent to a model provider. | 0 |
| 9 — Engine B disabled | Model unavailable / not configured / owner decision | Engine A answer + the specific reason | 0 |

**What never happens at any step:** no paid usage is created; no fake answer is substituted; no silent downgrade to a different model without recording it; no retry loop; no error screen where an Engine A answer exists.

**Engine B is never on the critical path** (AI Architecture §2.3): Engine A answers first in the data model; Engine B is an optional elaboration layer. A timeout or failure in Engine B degrades to the Engine A answer, never to an error screen and never to a retry loop that burns quota.

## 6. Metering, caching, and the Engine A/B boundary (planning)

- **Metering before launch, not after** (Budget Plan R-6): per-call Neuron ledger (in `usage_metrics`, metric `workers_ai_neurons`), daily dashboard reconciliation, 70%/85% owner alerts, user-visible quota status. The first month of metering replaces assumptions A-U1–A-U3 with facts, and the caps are re-derived from them. **How per-call Neuron consumption is reported to code** (does `env.AI.run()` return usable usage metadata, or must metering estimate from token counts × published rates?) is **unmeasured — S-3** (Budget Plan §12 UQ-2).
- **Caching / duplicate prevention:** identical (question-hash, packet-id) re-asks are the dedup case — under Option C+D1 (P4-T22) dedup is **recorded as unimplemented**, a known accepted gap; the Neuron waste on repeats is bounded by the per-user cap and the global guard, and is the subject of triggers T1/T2/T5 (P4-T22 §6.2).
- **The boundary (AI Architecture §2.2):** Engine B may only rephrase and explain. It may NEVER add a measurement, a cause, a number, a confidence upgrade, a next step, a health score, or trigger an action. Enforcement: input shaping (packet + question only) → output validation (deterministic, Engine A code) → audit (packet ID + model identity + validator verdict in `audit_logs`). A prompt-only boundary is not accepted. If validation cannot fit the 10 ms CPU budget, Engine B ships **disabled** until it can.
- **Interaction with the other quotas (Budget Plan §6.4):** Workers requests — one Engine B call = one invocation; at 600 answers/day that is 0.6% of the 100,000/day budget (negligible unless a retry loop or polling client multiplies it — retry policy forbids loops). Workers CPU — inference wait is not CPU; the validator's CPU cost is unmeasured (S-3). D1 writes — one stored Engine B answer would cost ~4 rows (answer + audit + ledger + indexes); under C+D1 there is no stored answer, so 1 audit write per invocation. **Emergency throttling order: Engine B is throttled before any monitoring job. Monitoring is never degraded to save AI quota; AI is always degraded first.** This is a fixed rule, not a tuning choice.
- **Monthly lens (Budget Plan §6.3):** free allocation 300,000 Neurons/month (10,000 × 30, no rollover); operating budget 240,000/month; typical-answer capacity ~18,030/month on the 8B, ~44,776/month on Granite. The monthly budget is a reporting lens, not a second enforcement layer: enforcement is daily.

## 7. Cost and usage model — why the guardrails are shaped this way (Budget Plan §7.1)

Demand model (assumptions A-U1–A-U3, all labelled — replace with measurement): daily-active Engine B users = 20% of registered users; each asks 3 answers/day; blended answer = P2 (1,500 in / 300 out) on the primary model.

| Registered users | Engine B answers/day | Daily Neurons — Granite (5.36/ans) | Daily Neurons — 8B (16.64/ans) | Daily Neurons — 70B (101.44/ans) |
|---|---|---|---|---|
| 100 | 60 | 322 (3.2%) | **998 (10.0%)** | 6,087 (60.9%) |
| 500 | 300 | 1,608 (16.1%) | **4,992 (49.9%)** | 30,433 (304% ✗) |
| 1,000 | 600 | 3,216 (32.2%) | **9,983 (99.8%)** | 60,866 (609% ✗) |
| 5,000 | 3,000 | 16,081 (161% ✗) | **49,917 (499% ✗)** | 304,331 (3,043% ✗) |

Percentages are of the 10,000-Neuron daily allocation. ✗ = exceeds the free allocation at realistic (not worst-case) use. **At 5,000 users the free tier cannot serve daily AI to every active user on any model** — the 5,000-user answer (rationed AI vs narrower Engine B vs a future paid decision) is an owner decision (Budget Plan §12 UQ-9), deferrable until the platform approaches 1,000 users and mandatory before it approaches 5,000. It is **not** decided here.

## 8. FK-34 / FK-40 scope risk — not engaged by this design

This design writes no FK rule, creates no table, and touches no alert-rule scope. For the record (per the wave brief): bare `ON DELETE SET NULL` on `alert_rules.target_id` would widen a rule to all targets org-wide, and on `alert_rules.check_id` to all checks of that type (DB §6.13; Register §7; P4-T66/P4-T67/P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1). Nothing in this guardrail design assumes SET NULL anywhere. The FK decisions remain BLOCKED and are not answered here.

## 9. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. **Design work consumes 0 Neurons — no model call, no prompt, no API key.** Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** The 8,000-Neuron operating budget and the 5/day launch cap are planning controls *inside* the 10,000-Neuron/day free allocation; they create no spend. Workers Paid ($5/month minimum + $0.011/1,000 Neurons) is **not** approved by this plan and no figure in it constitutes approval (Budget Plan §12 OA-5). No paid overage ever (pause-not-pay).

## 10. Test requirements — PLANNED, NOT RUN

**No test in Phase 4.** The following are specified for S-3 and Phase 6 and are PLANNED, NOT RUN; no PASS claimed:

- **S-3 (P4-T116, BLOCKED — MEASUREMENT REQUIRED):** measured Neurons/answer for 8B + Granite with the real prompt + evidence packet; EN/BN quality; validator CPU vs 10 ms; how per-call Neuron usage is reported; chosen models' catalog status, paid-only status, and context windows. S-3's numbers authorise no cap, model, or rollout by themselves — they re-derive the cap and budget in this document.
- **Guard tests (Phase 6):** 70% alert fires with no behaviour change; 85% pauses low-value tasks only, user questions continue, banner shown; 100% stops Engine B for all users, Engine A continues, banner + per-answer label; 2,000-Neuron headroom never released to users (default: held); reset at 00:00 UTC / 06:00 Dhaka.
- **Ladder tests (Phase 6):** each of steps 1–9 produces the specified user-visible outcome and Neuron cost; step 2 (quota exhausted) performs **no retry**; step 3 performs exactly 1 retry; no step creates paid usage, substitutes a fake answer, silently downgrades the model, or loops.
- **Cap tests (Phase 6):** per-user cap enforced in the Worker **before** the model is called, never after; the global guard binds before any single user's cap can exhaust the platform.
- **Boundary tests (Phase 6):** validator rejects numbers/causes/confidence not in the packet; rejected text discarded, never shown, never stored; Engine B never on the critical path.

## 11. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | No final model before S-3 — 8B primary + Granite fallback are candidates that may be tested, not selections. | BLOCKED — MEASUREMENT REQUIRED (P4-T116, S-3). |
| OP-2 | Engine B rollout. | DEFERRED to Phase 6 (P4-T127). |
| OP-3 | Cap re-derivation: 5/day may rise to 10/day only if S-3 measures ≤ 10 Neurons/answer. | BLOCKED on S-3 (P4-T116). |
| OP-4 | Per-user cap step-downs (10 → 5 → 1/day) as scale triggers; 5,000-user answer (UQ-9). | Owner approval before Phase 6; step-downs re-confirmed at each scale trigger; UQ-9 deferrable until ~1,000 users. |
| OP-5 | Whether the 2,000-Neuron headroom is ever released late in the day (UQ-10). Default: held. | Owner / quota-manager decision at implementation. |
| OP-6 | Whether a per-model daily call cap exists on Free beyond the Neuron budget (UQ-8, third-party claim only, not used in this plan). | S-3 to check. |
| OP-7 | AI API routes (5) are PROPOSED, not in the 84-endpoint inventory. | PROPOSED (P4-T128, Phase 6). |

## 12. Traceability

| Design clause | Source |
|---|---|
| §1 guardrails table (5/day, 8,000, 2,000, 70/85/100, 8B/Granite) | A-23 (Consolidated V2); Budget Plan §6.1–§6.2 |
| §1.1 5/day rationale; rise to 10/day only if ≤ 10 Neurons/answer | A-23; Budget Plan §13 OA-7; Roadmap OD-10 |
| §1.2 per-user caps by scale; cap never protects the platform alone | Budget Plan §6.2 |
| §2 guard actions; reset 06:00 Dhaka | Budget Plan §6.1 |
| §3 model candidates; retired/paid-only exclusion; allowlist | Budget Plan §5, R-3, R-4 |
| §4 per-task limits | Budget Plan §6.5 |
| §5 10-step fallback ladder (steps 0–9) | Budget Plan §10 |
| §6 metering before launch; validator CPU unmeasured; throttle order | Budget Plan §8, R-6; §6.4; AI Architecture §2.3 |
| §7 demand model 100/500/1,000/5,000 users | Budget Plan §7.1 |
| §9 $0; 0 Neurons in Phase 4; Workers Paid not approved | Register P4-T23; Budget Plan §12 OA-5; Impl. Plan §A.5 |
| §10 S-3 + Phase 6 tests | Register P4-T23; P4-T116 |

*— End of P4-T23 planning controls —*
