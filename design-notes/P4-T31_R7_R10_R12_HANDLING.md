# P4-T31 — Handling note for audit-silent package findings R-7, R-10, R-12

**Wave E, 29 Nov 2026 — handling note (NEW file; no Register, Hardening-doc, or D1-doc line was changed by P4-T31).**

This note records, at Phase 4 design start, how the three audit-silent package findings are already reflected in the design docs — so Phase 4 does not rediscover them as conflicts. All three were verified by direct read-back on 29 Nov 2026 (locations below).

## R-7 — Hardening A22 row cites L-13, should be L-12

**Status: already reflected (28 Nov 2026, C-21). No action taken here.**

- Hardening doc (`NETMONITOR_ARCHITECTURE_HARDENING_REPORT.md`) §1 A22 row, line 40, now reads: "Residual tension with the owner's standing CRS rule (hash rounds never reduced for speed) is **L-12**, not a contradiction in the number."
- The distinction is real and is preserved in the same doc: L-12 (line 260) is "PBKDF2 fallback vs the owner's standing rule"; L-13 (line 266) is "Email verification is unenforced at login; decide explicitly." The A22 row concerns the PBKDF2/hash-rounds tension, so L-12 is the correct citation.
- **Handling at design start:** cite L-12 (not L-13) whenever the A22 residual tension is referenced; L-13 stays reserved for the email-verification question.

## R-10 — Single primary classes: OD-4 → B, OD-11 → B, OD-19 → E

**Status: already reflected (28 Nov 2026, C-22). No action taken here.**

Register §6 (OD classification table), verified 29 Nov 2026:

| OD | Primary class | Register line | Secondary aspect noted |
|---|---|---|---|
| OD-4 — Email/SMS notifications, which provider | **B** | 258 | (Secondary aspect D noted: blocked by external provider verification until C-12 passes.) |
| OD-11 — PBKDF2 iteration count vs 10 ms CPU | **B** | 265 | (Secondary aspect C noted: S-4/C-5 spike informs the owner ask.) |
| OD-19 — PDF export renderer | **E** | 273 | (Secondary aspect C noted: verification is a Phase 6 task.) |

- Each OD now carries exactly one primary class (B/B/E) with its secondary aspect recorded alongside, not as a second class.
- **Handling at design start:** use the primary class for gating (OD-4 and OD-11 gate Phase 4/6 work as B; OD-19 is a Phase 6 E item); the secondary-aspect notes are context, not competing classifications.

## R-12 — D1 doc's activity-based adaptive-heartbeat rule recorded as a considered variant in B-Q2/B-Q1

**Status: already reflected (28 Nov 2026, C-24). No action taken here.**

- Register B-Q2, line 105, records: "Considered variant (D1 Capacity doc §7.2, recorded, not adopted): adaptive heartbeat by activity — 60 s while the agent has active jobs, 5 min when idle. Recorded here so Phase 5 does not rediscover it as a conflict; the fair-use rule above governs unless a later owner decision adopts the variant."
- Source confirmed: D1 Capacity doc (`NETMONITOR_D1_CAPACITY_AND_QUOTA_ANALYSIS.md`) §7.2, line 316: "60 s while the agent has active jobs, 5 min when idle".
- **Handling at design start:** the fair-use rule (60 s default heartbeat, adaptive above 40 platform agents) governs; the activity-based variant is a recorded, not-adopted alternative. Do not re-litigate it as a conflict; adopting it needs a later owner decision.

## Already reflected — recorded, not redone (R-6, R-11)

- **R-6 (metering relabel):** Hardening metering references were relabelled S-11 (C-20). Verified 29 Nov 2026: the only remaining "S-5" in the Hardening doc is line 162, "S-5-adjacent spike" — a spike reference, not a metering label. Nothing to redo.
- **R-11 (service binding):** Register B-G2, line 149, lists option (e) "service binding to a dedicated probe Worker" (C-23). Nothing to redo.
  - **Observed follow-up (NOT edited — outside the assigned tasks):** Register §9.1 item 15, line 353, still lists only options (a)–(d) for B-G2 and omits (e). Flagged for the coordinator; the condensed §9.1 text should be aligned to the full B-G2 row at a later pass.

## Scope

- P4-T31 is a recording task only. No doc line was edited, no finding was re-applied, and no gate was re-graded.
- Sources: Hardening doc lines 40, 162, 260, 266; Register §6 lines 258/265/273, B-Q2 line 105, B-G2 line 149, §9.1 item 15 line 353; D1 Capacity doc line 316.
