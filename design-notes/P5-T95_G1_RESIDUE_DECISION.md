# P5-T95 — G-1 Residue Decision: Frozen-File Follow-Up Sweep Lines

**Task:** P5-T95 (carry-over C-095)
**Date:** 29 November 2026 (Phase 5 READY-list execution, Steps 17–20, Worker W6)
**Status:** DECISION RECORDED. Documentation only. No file edited, no gate re-graded, no sweep run.
**Authorization:** Owner "Start phase 5", 29 Nov 2026 20:23 Dhaka — READY design/preparation work only.
**Authority for this record:** Phase 5 implementation plan Step 20 (P5-T95).

## The question (as posed)

Whether the 29 now-false "still prints 46/105" lines in frozen verification/audit/sheet
files (now erratum-annotated, 0 unclassified) should ever be further corrected or left as
dated snapshots.

**Source of the question:** Phase 4 Dependency and Blocker Matrix §6.7
(`~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/working/02-dependency-analysis.md`,
line 274; same row at `PHASE4_DEPENDENCY_AND_BLOCKER_MATRIX.md` line 264).

**Citation correction recorded here:** the Completion Report §7 G-1 row
(`PHASE4_COMPLETION_REPORT.md` line 132) cites this residue as "(matrix §6.7)". That
§6.7 is in the Phase 4 **Dependency and Blocker Matrix**, not in the FK Deletion Matrix:
`docs/APPROVED_FK_DELETION_MATRIX.md` has §§1–7 only and no §6.7. The question itself
is unchanged by this citation correction.

## Decision recorded

**The 29 now-false "still prints 46/105" lines in frozen files are LEFT as dated
snapshots. No follow-up in-place correction sweep is run on frozen files.**

- The erratum annotation already applied to those lines (0 unclassified) is the mechanism
  by which the corrected figures (45/104) are recorded against the frozen text. The frozen
  originals are not edited.
- If a frozen file is ever unfrozen or re-issued, the correction applies at that point
  (by re-issue, or by an appended erratum note if the file stays frozen). No standing
  sweep is scheduled and no sweep is authorised by this record.
- This follows the established Wave E frozen-file precedent: frozen files are append-only
  (erratum notes appended, originals untouched — e.g. Pre-Phase 4 Completion Report
  erratum supplement E-28; Tool Catalog erratum note X-7).

## Scope

- **Applies to:** the 29 now-false "still prints 46/105" lines in frozen
  verification/audit/sheet files only.
- **Does NOT apply to:** live/working files. The Decision Register itself already reads
  45/104 with the six-line counting policy adopted, and the T27 label sweep is DONE
  (47 labels, annotated copy 48 markers, original untouched). Nothing in this decision
  changes, re-opens, or re-checks those.
- **No sweep is run by this record.** No file was edited to produce it.

## Gate status — stated explicitly

**G-1 stays MET (inherited, closed in Phase 4). This record does NOT re-open G-1 and
does NOT re-grade any gate.** The residue was, per the §6.7 bound column, "a coordinator
documentation decision, not a gate failure and not an owner ask" — recording it changes
no gate status, no count, and no decision.

## Provenance note

No separate coordinator directive naming this outcome was found in the sources read
(register, brief, plan, Completion Report §7, dependency matrix §6.7); the outcome
recorded here is the Phase 5 execution decision on the §6.7 question, grounded in the
Wave E frozen-file handling precedent cited above. The coordinator or owner may overrule
it at any time; an overruling would direct a sweep as a new instruction, not as a gate
event, and G-1 would still stand MET unless separately re-graded.

— End of P5-T95 G-1 residue decision record —
