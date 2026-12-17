# FS AI NetMonitor — P5-T103 Email Staging Notes

**Task:** P5-T103 (D-1-05 / D-2-05 / D-4-05 — email staging asks)
**File created:** 29 November 2026, Wave 3 (Phase 5 completion)
**Authority:** Delegated decisions D-1-05 + D-2-05 (Wave 1, `PHASE5_RESPONSES.md` P5-T103, owner order 21:41 Dhaka, 29 Nov 2026). D-4-05 stays OPEN. The owner may overrule the delegated decisions at any time.
**Status: PLAN + WORDING APPROVED — NO EXECUTION APPROVED. No account, no DNS change, no email.**

## 1. What is decided (delegated)

### D-1-05 — APPROVED: the re-scoped C-12 Stage 2 test plan

The Stage 2 test plan for email verification is approved **as a plan only**:

- **Stage 1** checklist C-12′ as documented preparation under approved A-18 line (i).
- **Stage 2** checklist C-12 steps 1–5 executed in order under line (ii).

Source: open-issues file 02 §C.1, D-1-05 ("Recommended: (a) Approve the re-scoped C-12 plan"); same recommendation in decision-round file 01 line 884. Full plan text: open-issues file 05 §3.3 (re-scoped C-12 checklists) and §7.2 D-1 answer line.

### D-2-05 — CONFIRMED: the Worker/quota wording split

Line (i) "testing Worker compatibility" and "checking free-tier limits" mean **documentary review only**. The live Worker spike and the live quota confirmation belong in **Stage 2 / line (ii)**.

Source: open-issues file 02 §C.1, D-2-05 ("Recommended: (a) Confirm the split"); same recommendation in decision-round file 01 line 885. Full wording: open-issues file 05 §2.4 and §7.2 D-2 answer line.

Why the split matters: the phrase "Worker compatibility" appears in BOTH lines; without the split, line (i) could be read as authorising live work it does not authorise.

## 2. What is NOT decided — Stage 2 execution still gated

**Stage 2 execution still needs D-3-05 / A-18 line (ii) (OPEN).** D-3-05 is P5-T06, not this task: approve A-18 line (ii) — Resend account creation + DNS changes (SPF/DKIM/DMARC on the sending subdomain) + live test sends to Gmail/Yahoo with header checks + live Worker spike + live quota confirmation. File 02 §C.1 D-3-05: "no recommendation on timing — the owner decides when (if ever) to seek line (ii)". No account, no DNS change, no email is authorised by this file. If line (ii) is rejected, email verification never runs — B-N6 option (a) (launch without email verification, with safe recovery + anti-abuse controls) is already approved.

**D-4-05 — provider selection (OA-2) — OPEN.** No recommendation until the C-12 record is reported (file 02 §C.1). Selection names the provider, the sending subdomain, and the daily budget (incl. the 10% safety margin and 10/user/day cap proposals). **Resend is the leading candidate, NOT selected** (file 05 lines 42, 50, 58); Brevo, then Mailgun, are the fallbacks in that order. Live provider facts after 27 Nov 2026 are NOT VERIFIED (file 05 NV-3) and must be re-checked at decision time. Line (ii) does NOT select a provider.

## 3. Pointers (exact)

- Open-issues file 05 (`~/workspace/research_notes/fs-ai-netmonitor-open-issues-resolution-20261128/05_EMAIL_SMTP_AND_NETWORK_TEST_PLANS.md`):
  - §1.1–§1.2 — A-18 split: line (i) investigation-only APPROVED; line (ii) NOT approved, separate explicit approval required.
  - §2.2 — test-send placement settled as Stage 2 / line (ii).
  - §2.4 — Worker/quota wording overlap and the documentary/live split.
  - §3.3 — re-scoped C-12 checklists (Stage 1 C-12′, Stage 2 C-12 steps 1–5).
  - §7.2 — owner decision lines D-1, D-2, D-3, D-4 (answer lines, V2 style).
- Open-issues file 02 (`.../02_*.md` §C.1) — D-1-05 / D-2-05 / D-3-05 / D-4-05 questions + recommendations.
- Decision-round file 01 §C lines 884–887 — same recommendations.
- Phase 5 register P5-T103 row + P5-T06 row (D-3-05 / line (ii)).
- Phase 4 spec `specs/P4-T18_RESEND_INVESTIGATION_LINE_I.md` — line (i) investigation (DONE, P4-T18); documentary review only, no live work.

## 4. What this file does NOT do

- It does not authorise any Stage 2 execution, account creation, DNS change, or live send.
- It does not select Resend or any provider.
- It does not change the A-18 line (i) scope: line (i) stays documentary review only (D-2-05).

— End of P5-T103 email staging notes (Wave 3, 29 Nov 2026). —
