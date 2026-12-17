# P4-T28 — Independent re-derivation of the A-23-only move count

**Wave E, 29 Nov 2026 — verification note (NEW file; the Register was NOT edited; the move itself is NOT applied here).**

## Question

If decision-sheet entry **A-23 alone** is moved out of mandatory Section A (to Section B), what does the Section A count become — "27 B in 23 entries" or "27 B in 22 entries"?

## Answer

**27 B in 23 entries.** The "22 entries" figure is wrong for the A-23-only move.

## Method (independent recount)

Counted from the **V2 §A entry headers** (`NETMONITOR_FINAL_DECISION_SHEET_CONSOLIDATED_V2.md`, §A lines 51–363), read directly 29 Nov 2026, and cross-checked against the Register §9.1 heading ("29 B decisions in 24 entries + OD-32", line 338).

| §A entry | B decisions held | Entries |
|---|---|---|
| A-1 (line 55) | B-Q1 + B-Q2 + B-Q3 | 3 B in 1 entry |
| A-7 (line 122) | GROUPED B-G1 + B-G10 | 2 B in 1 entry |
| A-18 (line 260) | GROUPED B-N1 + B-N6 | 2 B in 1 entry |
| A-23 (line 326) | B-AI2 + B-AI3 | 2 B in 1 entry |
| A-25 (line 351) | OD-32 only | 0 B in 1 entry |
| All other §A entries (A-2–A-6, A-8–A-17, A-19–A-22, A-24) | 1 B each | 20 B in 20 entries |
| **Total** | **29 B** | **24 entries holding B's (+ A-25 holding OD-32 only)** |

Check: 3 + 2 + 2 + 2 + 20 = **29 B**; 1 + 1 + 1 + 1 + 20 = **24 entries**. This matches the Register §9.1 heading exactly.

## The A-23-only move

- Remove A-23: 29 − 2 = **27 B**; 24 − 1 = **23 entries** (+ OD-32, which stays in A-25).
- **Result: "27 B in 23 entries (+ OD-32)".**

## Why "22 entries" is wrong for this move

The competing figure — "27 B in 22 entries" — appears in the Reconciliation §E item 1, the correction plan C-05 flag, the corrections-applied log §4, and `FS_AI_NETMONITOR_PRE_PHASE4_APPROVAL_RECONCILIATION_REPORT.md` line 158. It would require removing **2 entries**, but B-AI2 and B-AI3 share the **single grouped A-23 entry** (V2 line 326: "### A-23 — B-AI2 + B-AI3"). Moving A-23 removes one entry, not two. **Do not use "22 entries" for the A-23-only move.**

## Corroboration (not the source of this count)

File 06 (`fs-ai-netmonitor-open-issues-resolution-20261128/06_AI_AND_PHASE_SCOPE_RECONCILIATION.md` §3.4 T-2, line 247; NV-1, line 393) independently reached the same 23-entries result. This note's count was derived separately from the V2 headers above; file 06 is cited as corroboration only.

## Consistency check

After the A-23-only move, Register §9.2 (the remaining mandatory items) would hold 11 B + 4 ODs = 15 entries — consistent with 27 B in 23 entries in §9.1.

## Terminology note (avoid the common confusion)

- "24 entries" counts **decision-sheet entries A-1..A-24 that hold B decisions** (A-25 holds OD-32 only).
- Register §9.1 has **30 numbered items** (29 B + OD-32). Item numbers ≠ entry counts.
- A-25 is not a B-holding entry; it is the OD-32 carrier.

## Scope

- This note verifies the count only. **The move itself is NOT applied here** — no Register line, V2 line, or §9.2 line was changed by P4-T28.
- Sources: V2 §A headers (lines 55, 122, 260, 326, 351); Register §9.1 heading (line 338); Reconciliation §E item 1 (for the competing figure); file 06 §3.4 T-2 / NV-1 (corroboration).
