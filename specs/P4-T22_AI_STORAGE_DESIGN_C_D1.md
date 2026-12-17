# P4-T22 — AI Storage Design, Option C + D1

**Task:** P4-T22 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — design/specification only. No table created, no migration approved, no AI output stored.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E (A-22 content approved; placement open — see §8 OP-1); owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** A-22 (approved 28 Nov 2026).

## 0. Status and hard boundaries

- **Content approved; placement is open** (P4-T87, BLOCKED). This design records the approved content (Option C + D1) and the open placement question; it does not answer the placement question.
- **No table is created and no migration is approved by this design.** There is no `ai_explanations` table, no new column, no DDL of any kind.
- **No AI output is stored in Phase 4.** Engine B does not run in Phase 4 (rollout deferred to Phase 6, P4-T127); this design governs what happens when it does.
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
- **No AI test in Phase 4** (no model call, 0 Neurons). Engine B tests belong to Phase 6, blocked on S-3 (P4-T116).

## 1. The decision (AI Explanation Storage Decision §7)

**Recommended and approved: Option C (transient only, regenerate on request) combined with Option D1 (compact explanation references in `audit_logs`) for the Phase 6 Engine B launch. Option A deferred behind measured triggers. Option B rejected.**

One-line reason (Storage Decision §7.1): **Engine A output is free to regenerate exactly, Engine B wording is the only thing storage preserves, and no measurement yet shows anyone re-reads it — so pay nothing to store it until re-read demand is measured, while keeping full auditability through references that need no schema change.**

### 1.1 Why this combination (§7.2)

1. **It costs nothing in schema.** No 19th table, no migration, no export/rehearsal, no DDL rollback exposure. Phase 6 Engine B is not gated on a schema decision — the gate is discharged by *deciding*, not by *building a table*.
2. **It preserves everything provably needed.** Auditability is satisfied by D1 references: packet ID, evidence hash, text hash, question hash, model identity, validator verdict, for every explanation, pass and fail. If a hallucination is reported, the packet can be rebuilt from stored rows (while they exist) and the hash proves what text was shown. That is the accountability property; the prose itself adds nothing to it.
3. **It does not pay for unmeasured value.** Full-text storage (Option A) costs 2 writes and ~4–8 KB per explanation and breaks the storage ceiling at ~1,000 users / 90-day retention. The benefit — re-reading Engine B wording without a fresh model call — is assumed, not measured. Paying a certain, scaling cost for an assumed benefit violates the $0-first, quota-aware discipline.
4. **It is honest about what regeneration can and cannot do.** Engine A answers are byte-identical on regeneration; users re-asking a question get a *better* answer (fresher evidence) than a stored one. The only loss is exact Engine B wording on re-read — and for ad-hoc Q&A (the bulk of questions) re-reading old wording is the *wrong* behaviour anyway, because the evidence has moved on.
5. **It keeps the incident-explanation door open without pre-committing.** Under C+D1 an incident's explanations are still *referenced* (packet IDs + hashes in `audit_logs`, linkable to the incident), so a future Option A migration — if triggered — has a complete inventory of what was explained, when, and on what evidence. Nothing is lost by waiting except the prose, which can be regenerated in Engine A form at any time.
6. **It respects the separation rule structurally.** Nothing is stored in or next to evidence except hashes in the audit trail. There is no column sitting one field away from `evidence_json` inviting a future merge (Option B's foot-gun), and no new table whose retention must be defended against the raw-evidence window.

## 2. Option C — transient only, regenerate on request (Storage Decision §6.3)

- **Schema proposal: none.** No new table, no new column, no migration. Explanations live in the response and in session state only.
- **What *is* stored** (already required by the existing design): `audit_logs` rows for Engine B invocation, validator rejection (text hash only), and AI-output deletion — i.e. the fact that an explanation happened, not its content.
- **Re-display of a past explanation: not possible from storage.** The user re-asks; Engine A rebuilds the packet from current evidence and answers again. For an incident explanation this means the re-displayed explanation may differ from the original (new evidence, new baseline).
- **"Show evidence":** works on the *fresh* packet — the evidence links resolve to live rows (or "source rows aggregated/expired" after retention).
- **Serve stored answer / dedup: not implementable.** Every identical re-ask costs a fresh Engine B call. Until S-3 measures Neurons per answer, the size of this cost is unknown — but it is bounded by the per-user daily allowance and the global Neuron guard, and capped in the worst case by the 5/day launch allowance (P4-T23).
- **Incident history / user's history list:** no list exists. Module 12 has no "past explanations" view under C.
- **Delete my AI history:** vacuous — there is nothing to delete.
- **Write cost: 0 writes** for the explanation itself. The only writes are the audit events the design already requires (1 per Engine B invocation).
- **Storage cost: 0 bytes.** No D1 storage is consumed by explanation content at any user scale.
- **Privacy:** lowest of the four options — no Engine B prose retained; no question text retained (only the invocation audit row). The one privacy cost is the *absence* of a record: if a hallucination reached a user and the user reports it later, only the text hash in `audit_logs` survives to prove what was shown; the sentence itself is gone, which limits post-mortem review. Mitigation: the validator-rejection audit path already covers the worst case (rejected text is hashed, not stored); the residual gap is *passed* text that later turns out to be wrong.
- **API behaviour under C:** `POST /api/v1/ai/explain` and `POST /api/v1/ai/ask` return the answer without persisting it, and `GET /api/v1/ai/explanations/{id}` is **not offered** (there is nothing to GET). These 5 AI routes are PROPOSED for Phase 6, not Phase 4 (API §14: 84 endpoints, 89 if the AI routes are adopted; P4-T128).

## 3. Option D1 — compact explanation references in `audit_logs` (Storage Decision §6.4)

D1 extends the already-required AI audit events to record, for **every** explanation (pass as well as rejection):

```
action = ai.explanation_generated
details_json = {
  packet_id,            // evidence packet ID
  finding_id,           // where applicable
  incident_id,          // where applicable
  engine_a_version,     // rule-set version that produced the packet
  model_identity,       // provider + model name + snapshot date (null if Engine A only)
  validator_verdict,    // pass or fail — BOTH are logged
  evidence_hash,        // SHA-256 of canonical packet JSON
  text_hash,            // SHA-256 of the Engine B text as shown; null if Engine A only
  question_hash,        // SHA-256 of the question; question TEXT is never stored
  language,             // 'en' | 'bn'
  data_quality,         // from the packet
  created_at
}
```

- **This is a change to audit *content*, not to schema:** `details_json` is already a free-form JSON column in `audit_logs` (DB §6.16). **No DDL.**
- **Write cost: 0 additional writes.** The reference rides on the 1 audit write per explanation that is already required — D1 adds fields to that row, not a row.
- **Storage cost:** folded into the existing `audit_logs` budget (365-day retention); the incremental cost is the extra `details_json` fields, i.e. tens of bytes per invocation row.
- **Query patterns under D1:** prove what was shown (post-mortem) — yes, text hash + packet ID + verdict, by `(action, created_at)` scan within an org/time window; find all explanations for a packet — scan (no `packet_id` index); incident explanation history — references only, no text, by scan; serve stored answer / dedup — **not implementable** (no indexed `(question_hash, packet_id)` lookup; a scan per question is read-prohibitive); re-display past Engine B wording — **no** (text not stored, by design).
- **Privacy:** no prose retained, so no retained hallucination and no retained free-form user text — only hashes. A hash does not reveal the question or the answer (SHA-256 cannot be reversed), but it does prove, given the text, that *that* text was shown — precisely the accountability property wanted. Tenant isolation applies as usual.
- **Known D1 defect (Q-5, deferred — P4-T133):** audit rows cannot be deleted on user request (DB §6.16: audit rows "are never editable through the API"), so a user's explanation *references* (but not their content) survive a "delete my AI history" request for up to 365 days. Whether that is acceptable is unresolved — Q-5 is **deferred**, not answered here. The reference outliving the raw evidence is *not* a problem here (unlike Option A): a hash plus a packet ID is an audit artefact, not a claim about the network.

## 4. The separation rule — binding (AI Architecture §2.2, §6.3; Storage Decision §7.5)

**AI output is NEVER written into `monitoring_results`, `incidents.evidence_json`, or `alerts.evidence_json`.** This is the structural control that keeps AI text from becoming measurement evidence:

- Engine B may only rephrase and explain. It may NEVER add a measurement, a cause, a number, a confidence upgrade, a next step, a health score, or trigger an action (AI Architecture §2.2 — the boundary, enforced, not aspirational).
- Enforcement is threefold: (1) **input shaping** — Engine B receives only the evidence packet (§5.2) plus the user's question, never raw rows, raw PCAP, device inventory, or free-form system context; (2) **output validation** (§9.2) — a deterministic validator (Engine A code, not the model) checks every number in the text against the packet, every cause against the candidate-cause list, the confidence label against the packet's, and forbids health-score phrasing, "packet loss" for HTTPS probe failures, "fixed", "certain", "definitely the cause". A failed check means the Engine B text is **discarded** and Engine A output is shown instead, with a "plain explanation unavailable" note — never a silent repair; (3) **audit** — packet ID, Engine B output reference, and validator verdict are stored together (linked to `audit_logs`).
- A prompt-only boundary ("don't hallucinate") is **not** accepted as enforcement. If output validation cannot be built within the Workers free-tier CPU budget, Engine B ships **disabled** until it can — Engine A alone is the fallback, not an unvalidated model.
- **Labelling (AI Architecture §2.5):** Engine A only — "Rule-based analysis — no AI model used"; Engine A + Engine B — "Rule-based findings, explained by AI" + model identity in a disclosure line; Engine B unavailable — "AI explanation unavailable (quota / offline) — …". The label is shown in the same view as the answer, and applies identically to regenerated answers.
- **No training use.** Stored outputs, packets and references are never used to train or fine-tune any model. There is no pipeline from the store to any training process. If that ever changes, it needs a new owner decision and a new architecture revision (AI Architecture §6.5).
- **No question text is stored.** Only `question_hash`. If a future feature wants past questions listed, that is a new privacy decision with its own owner approval — it is not smuggled in through this decision.
- **No cross-tenant access, no raw PCAP or unconsented inventory in any stored reference.**

## 5. Binding rules that accompany the recommendation (Storage Decision §7.5)

1. **Store only on explicit user request.** Auto-triggered explanations are shown in-session and discarded. No background job, digest, or auto-trigger may write an explanation store.
2. **One stored-reference row per explanation served, in `audit_logs`.** Every Engine B invocation and every validator verdict (**pass *and* fail**) is audit-logged with `packet_id`, `evidence_hash`, `text_hash`, `question_hash`, model identity, and verdict. Validator *passes* must be logged, not only rejections.
3. **Engine A answers are always regenerable and always labelled.** The §2.5 engine labels apply identically to regenerated answers.
4. **No question text is stored.** Only `question_hash` (see §4).
5. **No training use, no cross-tenant access, no raw PCAP or unconsented inventory in any stored reference.**
6. **The dedup rule is recorded as unimplemented under C** — a known, accepted gap, not an oversight. The implementation spec must state it, and the Module 12 copy must not promise "we remember your last answer" while C is in force.

## 6. What was rejected, and what is deferred

### 6.1 Option B — rejected outright (Storage Decision §7.4)

Option B (extend an existing incident or alert table with AI text) is **rejected outright, not deferred**. It fails the separation test structurally (AI text on the evidence row), cannot hold more than one explanation per incident, cannot hold ad-hoc Q&A at all, cannot implement the dedup, and still needs a schema change — so it pays the approval cost of a migration for a worse outcome than either A or C. If a future implementer proposes storing AI text "in the incident row for convenience", this section is the record of why that was considered and refused.

### 6.2 Option A — deferred behind five measured triggers (§7.3)

Option A (dedicated `ai_explanations` table, the 19th table) is **deferred, not rejected**. It must be re-decided — with data, not opinion — when any of the following is measured (measurements collected from `audit_logs` + `usage_metrics` during Phase 6 operation, before any table is proposed):

| # | Trigger (measured) | Threshold | Action if met |
|---|---|---|---|
| T1 | Exact re-ask rate: identical (question-hash, packet-id) pairs within the packet freshness window | > 20% of Engine B questions | Propose Option A (or D2 + text cache) — the Neuron waste now exceeds the storage cost |
| T2 | Neuron waste on repeats: share of daily Neuron budget spent answering an already-answered (question-hash, packet-id) | > 15% of daily Neuron budget | Same as T1 |
| T3 | Incident re-open rate: incidents re-opened > 24 h after first view | > 30% of incidents | Propose Option A scoped to K1 only (incident-linked rows), not general Q&A |
| T4 | "Show evidence" use: packet inspections per explanation shown | > 10% | Strengthens the case for storing packets (not necessarily Engine B text) — consider D2 first |
| T5 | Spike S-3 result: Neurons per Engine B answer measured | If per-answer cost is high enough that 10/day/user cannot be sustained inside 10,000 Neurons/day at launch scale | Re-open the storage decision immediately — dedup becomes a cost control, not a convenience |

Until at least one trigger is met, the decision is "C+D1 now; A deferred behind triggers", not "A never".

### 6.3 Option D2 — rejected as unnecessary (now)

D2's only advantage over D1 is indexed lookup by `packet_id` — and under C there is no stored text for that lookup to return. D2 becomes worth proposing only together with Option A (as its dedup index) or if T4 shows packet-lookup demand independent of text storage. D2 would be a 19th table and needs owner approval like Option A.

## 7. Regeneration — inputs, cost, limits (Storage Decision §5)

- **What regeneration needs:** the evidence packet rebuilt from current stored rows (Engine A rebuilds it deterministically from `monitoring_results` / `incidents` / `alerts` while they exist) + the user's question. Engine A answers are byte-identical on regeneration (§5.2); Engine B wording is regenerated fresh and may differ.
- **Regeneration cost:** one fresh Engine B call per re-ask (Neurons per answer unmeasured until S-3). Bounded by the per-user daily allowance (5/day at launch, P4-T23) and the global Neuron guard.
- **Limits of regeneration:** after the cited evidence rows expire under retention, regeneration is lossy — the packet is rebuilt from aggregates or marked "source rows aggregated/expired". Stored AI outputs under a future Option A would keep their packet figures as the audit record and mark `evidence_ids` as expired rather than silently keeping live links to deleted rows (AI Architecture §6.5). Under C+D1 there is no stored output to mark; the D1 reference (hash + packet ID) remains valid as an audit artefact even after the source rows expire.

## 8. FK-34 / FK-40 scope risk — not engaged by this design

This design writes no FK rule, creates no table, and touches no alert-rule scope. For the record (per the wave brief): bare `ON DELETE SET NULL` on `alert_rules.target_id` would widen a rule to all targets org-wide, and on `alert_rules.check_id` to all checks of that type (DB §6.13; Register §7; P4-T66/P4-T67/P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1). Nothing in this AI storage design assumes SET NULL anywhere. The FK decisions remain BLOCKED and are not answered here.

## 9. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. Design work consumes 0 Neurons (no model call). Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** Under C+D1 the storage cost of AI is 0 bytes of explanation content and 0 additional D1 writes per explanation (the 1 audit write per invocation is already required). By contrast, Option A would cost 2 writes and ~4–8 KB per explanation — the cost this design avoids paying before demand is measured. No paid overage ever (pause-not-pay).

## 10. Test requirements — PLANNED, NOT RUN

**No AI test in Phase 4** (no model call, 0 Neurons). The following are specified for Phase 6 and are PLANNED, NOT RUN; no PASS claimed:

- Separation: no AI text appears in `monitoring_results`, `incidents.evidence_json`, or `alerts.evidence_json` under any code path (including error paths and validator-failure paths).
- D1 reference completeness: every Engine B invocation writes exactly one `audit_logs` row with action `ai.explanation_generated` and all ten `details_json` fields of §3, for validator pass **and** fail.
- Validator: numbers/causes/confidence checked against the packet; forbidden patterns rejected; rejected text discarded, never shown, never stored as an answer; rejected text hashed, not stored.
- Regeneration: Engine A answer byte-identical on re-ask from the same packet; Engine B re-ask produces a fresh call (no stored answer served); Module 12 copy promises no "we remember your last answer" while C is in force.
- Privacy: no question text in any stored row (hash only); no training pipeline exists from the store.
- Engine B tests belong to Phase 6, blocked on S-3 (P4-T116) — final model, cap and budget are re-derived from measured Neurons/answer.

## 11. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | Placement: A-22 content approved; whether A-22 stays mandatory or moves to Section B (Optional/Phase 6) is an owner decision. | BLOCKED — OWNER DECISION (P4-T87; Consolidated V2 §6.7 / E-5). |
| OP-2 | Q-5: D1 references survive a "delete my AI history" request for up to 365 days because audit rows are never editable through the API. Acceptable or not — unresolved. | DEFERRED (P4-T133). |
| OP-3 | Option A triggers T1–T5 are unmeasured; no trigger has fired (no Engine B operation exists yet to measure). | Measurement during Phase 6 operation; S-3 for T5 (P4-T116). |
| OP-4 | AI API routes (5) are PROPOSED, not in the 84-endpoint inventory (89 if adopted). `GET /ai/explanations/{id}` is not offered under C. | PROPOSED (P4-T128, Phase 6). |
| OP-5 | `audit_logs` retention figure itself (OD-29) is reopened — no audit-log retention figure is approved, so the D1 reference lifetime inherits an unapproved number. | REOPENED (P4-T134). |

## 12. Traceability

| Design clause | Source |
|---|---|
| §1 decision C+D1; A deferred; B rejected | Storage Decision §7.1–§7.4; A-22 |
| §2 Option C transient; 0 writes; 0 bytes; no GET endpoint | Storage Decision §6.3 |
| §3 D1 reference fields; audit content not schema; 0 extra writes | Storage Decision §6.4 (D1) |
| §3 Q-5 defect (references survive deletion request) | Storage Decision §6.4, §9 Q-5; DB §6.16 |
| §4 separation rule; NEVER in monitoring_results / evidence_json | AI Architecture §2.2, §6.3; Storage Decision §7.5 |
| §4 validator; prompt-only boundary rejected; labelling | AI Architecture §2.2, §9.2, §2.5 |
| §4 no training use | AI Architecture §6.5 |
| §5 binding rules 1–6 | Storage Decision §7.5 |
| §6.1 Option B rejected outright | Storage Decision §7.4 |
| §6.2 Option A triggers T1–T5 | Storage Decision §7.3 |
| §6.3 D2 rejected as unnecessary now | Storage Decision §7.4 |
| §7 regeneration inputs/cost/limits | Storage Decision §5 |
| §9 $0 + free-tier limits | Register P4-T22; Impl. Plan §A.5 |
| §10 test families | Register P4-T22; AI Architecture §9 |

*— End of P4-T22 design —*
