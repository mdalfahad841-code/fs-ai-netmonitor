# P5-T76 — Router Brand-Table Reconciliation (P4-T16 / conflict C-10)

**Task:** P5-T76 (carry-over C-076) · **Phase 5 step:** 7 · **Date:** 29 November 2026
**Authority:** Owner "Start phase 5", 29 Nov 2026 20:23 Dhaka — READY design/preparation work only.
**Status:** DONE — reconciliation note only. No data invented, no file edited, no deploy, $0.
**Scope of this step:** reconcile the wording disagreement only. The Fix Guide lookup
decision itself stays in Phase 6 (Roadmap §7.1 deliverable 6.9 / OD-22); nothing here
changes lookup scope, and nothing here authorises any Phase 6 work.

## 1. The disagreement

| Side | Wording | Location |
|---|---|---|
| Backend README | "**P4-T16** (44-brand router login lookup) — needs the brand data table; no source data exists in the specs. Not invented." | `backend/README.md`, lines 62–63 (Phase 5 workspace copy) |
| Frontend data table | 44-brand router login lookup table, recorded DONE | `frontend/assets/router-data.js` (57 lines) + `frontend/BUILD_LOG.md` (Wave C, line 16; Wave 3B mount fix) |

Conflict C-10 was recorded unreconciled in all of them.

## 2. Verdict — the frontend side is correct: the table exists

The backend README wording is **stale / wrong in the present tense**. The brand data
table exists, is wired into the app, and was independently re-verified for this note
(see §3). The backend README's "NOT attempted" entry for P4-T16 must be read as a
Wave 3A (backend-wave) status at the time it was written — "the backend wave did not
build it" — not as a statement about the state of the project. The frontend wave
(Wave C) built it, and Wave 3B fixed its mount bug and live-verified it.

One narrower backend claim stays literally true and is preserved, not erased: **"no
source data exists in the specs"** — no Phase 3/Phase 4 spec contains the 44 rows.
The table's values were authored in the frontend file itself as factory-default data
under the A-24 approval cited in the file header (see §5 for the A-24 provenance gap).
That is a statement about where the data came from, not about whether it exists.

## 3. Evidence — independent re-verification of `frontend/assets/router-data.js` (this step)

Run by this worker on the Phase 5 workspace copy, 29 Nov 2026 (Node script parsing
the file; no trust placed in the BUILD_LOG claim):

| Check | Result |
|---|---|
| File length | **57 lines** (`wc -l`) — matches the brief |
| Brand rows (full shape `{brand, gateway, user, pass, note}`) | **44 / 44** — every row has all five fields, none missing |
| Unique brands | **44** — no duplicate brand |
| Gateway IPs valid IPv4 (four octets, 0–255) | **44 / 44 valid, 0 invalid** |
| Gateways in private ranges | **44 / 44** — all `192.168.x.1`; 11 distinct gateway values |
| Rows with empty gateway | 0 |
| `window.NM_ROUTERS` assignment present | Yes |
| `node --check` syntax | OK |
| C-10 comment in file header | Present (lines 9–11) |

Corroborating wiring (read, not assumed):

- `frontend/index.html:247` loads `<script src="assets/router-data.js"></script>`.
- `frontend/assets/app.js:468–483` mounts the router-lookup card: search input
  `#routerSearch`, filters `window.NM_ROUTERS` by brand, renders the match list.
- `frontend/BUILD_LOG.md` Wave C verification item 2: "router table 44 brands, all
  with valid gateway IPs" (harness 42/42 PASS); Wave 3B: boot-crash mount bug
  (`NM.$("routerSearch")` on a detached card) found and fixed, after which the
  live run mounted **44/44 tools, 0 exceptions** — the router lookup is tool
  number 0 of the 44.

## 4. What was NOT verified (stated plainly)

This verification covers **existence, count, shape, uniqueness, and gateway-IP
validity**. It does **not** verify the truth of each row's factory-default
username/password against vendor documentation — no spec source exists to check
them against (that is exactly the backend README's true narrow claim), and no
vendor check was run. The file itself carries the correct caveat, which must stay
with the data: "Defaults vary by model, hardware version and ISP firmware: the
sticker on YOUR router wins over this table." The defaults must never be presented
as verified vendor facts, and no password is asked for, stored, or sent by the app
(login happens on the router's own page, at the router's own IP, by the router
owner only).

## 5. Gaps and follow-ups (not resolved by this note)

1. **Backend README lines 62–63 are stale and need a correction pass** (a
   documentation edit, not done here): P4-T16 is DONE in the frontend, not
   "NOT attempted". The correction must keep the true narrow clause — the data
   did not come from the specs — while removing the false implication that the
   table still needs creating.
2. **CORRECTED (29 Nov 2026, after the note was first written): the WAVE-C record
   DOES exist — this note's original gap #2 was wrong.** A late background grep
   (whole-workspace search) located it at
   `~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/working/WAVE-C-COMPLETION.md`
   (155 lines). Its §P4-T16 (lines 78–87) records the table DONE ("44 rows, all with
   valid gateway IPs; search filter; 'Open router page' link to the router's own IP
   only") and records C-10 unresolved, citing Roadmap §7.1 deliverable 6.9 / OD-22
   and "the Phase 4 data-table/lookup scope as approved in A-24". The earlier
   search had covered only the two workspaces, where the file genuinely does not
   exist. Two observations on the record itself: (a) the Phase 4 manifest
   (`PHASE4_READY_WORK_MANIFEST.md:74`) lists this file with hash
   `1e30ab02…`, which IS the file's SHA-256 (the manifest is a SHA-256
   manifest) — no mismatch; `ff944c2e…` is the file's SHA-1, a different
   algorithm, and comparing the two is meaningless. [Corrected 29 Nov 2026
   (coordinator, final-audit F-R1): the first version of this note had the
   algorithms backwards, claiming the manifest hash was the SHA-1.] (b) the
   Phase 4 quality audit (07, F-1) said the *harness* evidence file
   (`/tmp/nm-test.js`) was gone, not this file — the audit itself cites this
   file at lines 18 and 107. [Corrected 29 Nov 2026 (coordinator, F-R1):
   the first version claimed the audit said this file was "gone".] Neither
   observation changes the verdict in §2; both are recorded so the C-10
   evidence chain is not overstated.
   The C-10 record therefore rests on WAVE-C-COMPLETION.md + BUILD_LOG.md + this note.
3. **A-24 provenance — partly corroborated, text still not located.** The WAVE-C
   record (above) cites A-24 as the approval for the Phase 4 data-table/lookup
   scope, corroborating the `router-data.js` header citation. The A-24 decision
   text itself was not located in this step (the only other A-24 hits are the
   P4-T28 count rederivation, which treats A-24 as a decision-sheet entry holding
   B decisions). If the coordinator needs A-24's wording, it must be located in
   the Decision Round records.
4. **Phase 6 unchanged.** The Fix Guide lookup decision (Roadmap §7.1
   deliverable 6.9 / OD-22) is still a Phase 6 item. This reconciliation does
   not move it, expand it, or pre-decide it.

## 6. Sources read for this note

- `~/workspace/fs-ai-netmonitor-phase5/backend/README.md` (lines 62–63)
- `~/workspace/fs-ai-netmonitor-phase5/frontend/assets/router-data.js` (57 lines, read in full + script-verified)
- `~/workspace/fs-ai-netmonitor-phase5/frontend/BUILD_LOG.md` (Wave C + Wave 3B)
- `~/workspace/fs-ai-netmonitor-phase5/frontend/index.html:247`, `frontend/assets/app.js:468–483`
- `~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/working/WAVE-C-COMPLETION.md` (155 lines; §P4-T16 lines 78–87 — C-10 record; added by correction after first write)
- `~/workspace/research_notes/fs-ai-netmonitor-phase4-20261129/PHASE4_READY_WORK_MANIFEST.md:74` (WAVE-C manifest SHA-1, does not match the file's current hash — see §5 item 2)
- `~/workspace/research_notes/fs-ai-netmonitor-phase5-20261129/working/01-phase4-carryover-inventory.md` (C-076, line 187)
- `~/workspace/research_notes/fs-ai-netmonitor-phase5-20261129/PHASE5_IMPLEMENTATION_PLAN.md` (Step 7)
- `~/workspace/research_notes/fs-ai-netmonitor-phase5-20261129/working/06-READY-TASKS-BRIEF.md` (P5-T76)

*— End of P5-T76 reconciliation note (Worker W3, Phase 5, 29 Nov 2026). No data
invented; no file edited; M-16 NOT ACCEPTED and untouched by this step. —*
