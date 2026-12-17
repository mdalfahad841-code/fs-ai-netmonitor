# H-08 — Password Reset / Account Recovery: DECISION PAPER (no pick)

**Hardening item:** H-08 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-8 → P4-T02
**Date:** 29 November 2026
**Status:** DECISION PAPER. **No option is picked in this paper** beyond what Consolidated V2 Section A already approved (see §4 for the reconciliation — the paper records the full option set; the bundle follows the already-approved direction). No reset endpoint is built until the recovery path + sender are decided. No live email, no test send.
**Sources:** Hardening H-08 (API §7.1 — 6 auth endpoints, no reset endpoint; Security §4.9 C-AUTH-2 and §8.3 C-SECRET-3 assume reset behaviour; DB §6.1 has no reset-token column); Hardening §8 O-5; API §15.2 OD-2 (no free verified sender selected); Consolidated V2 A-9; Roadmap §11 A-7 (19th table).
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. The defect, stated

A user who forgets their password has **no recovery path at all**:

- There is no forgot-password, reset-request, or reset-confirm endpoint in the API — API §7.1 defines 6 auth endpoints (register, login, logout, refresh, me, change-password) and none is a reset endpoint.
- There is no reset-token storage in the schema — DB §6.1 has no reset-token column; `agent_tokens` is agent-only.
- `change-password` requires the old password, so a user who forgets their password cannot use it.
- **Consequence:** the account (and its organisations, where they are sole owner) is **permanently inaccessible**.
- The security controls that reference reset behaviour are vacuous: Security §4.9 C-AUTH-2 ("password-reset responses do not reveal whether an account exists") and §8.3 C-SECRET-3 ("password-reset tokens … stored only as a hash") describe behaviour for an endpoint and a token store that do not exist. They must be deleted or implemented accordingly — they cannot stand as written.
- Recovery also depends on the undecided email sender (API §15.2 OD-2 / DB OD-2: "no free verified sender exists yet"), so the gap cannot be closed by adding an endpoint alone.

## 2. The options

### (a) Email-based reset
- **What it is:** forgot-password → emailed reset link/token → reset-confirm with a new password. Responses do not reveal whether an account exists (C-AUTH-2: "If an account exists with that email, …"). Tokens stored only as hashes (C-SECRET-3), single-use, short expiry, audited.
- **Dependency — needs the OD-2 sender decision first. Do not promise it.** No free verified sender is selected (API §15.2 OD-2). Until a sender is verified (and live test sends are approved — A-18 line (ii), P4-T92, BLOCKED), email reset cannot be offered. Promising it now would promise delivery the platform cannot perform.
- **Endpoint/storage sketch (if adopted):** `POST /api/v1/auth/forgot-password` (accepts an email, always returns the same generic response), `POST /api/v1/auth/reset-password` (token + new password); a reset-token store holding hashed, single-use, expiring tokens. **That store may need the 19th-table owner decision per Roadmap A-7** — see §3.

### (b) Explicit owner-mediated recovery with audit log — the Phase 4 answer
- **What it is:** the owner resets a user's password from the dashboard via a controlled procedure, recorded in the audit log. This is the "admin reset" of Consolidated V2 A-9 and the H-08 option (b): "an explicit owner-mediated recovery (owner resets via a controlled procedure, recorded in the audit log) as the Phase 4 answer, with email reset deferred".
- **Why it works as the Phase 4 answer:** it needs no email infrastructure at all, so a locked-out user always has a recovery path. It is a controlled procedure (named actor, named target account, audit row per reset, notification to the affected user where a channel exists), not an informal favour.
- **Endpoint/storage sketch (if adopted):** an admin-only dashboard action (owner role) invoking a password-reset operation on a user row; no reset-token store is needed (the owner acts directly, no emailed token exists); audit action `auth.admin_password_reset` (per API §13 action list at build). The exact endpoint shape is a P4-T06 API-design matter once the option is confirmed.
- **Limitation (stated):** recovery depends on the owner being reachable. For a sole-owner organisation, the owner *is* the locked-out user — owner-mediated recovery cannot recover the owner's own account if the owner is the one locked out. That case is covered only by option (c) recovery codes (see §4) or by email reset (option (a)) once a sender exists. This limitation is not hidden: it is why A-9 recommends (c)+(b) together, not (b) alone.

### (c) Recovery codes issued at registration (works without email)
- **What it is:** single-use recovery codes issued at registration (Consolidated V2 A-9 option (c)); the user stores them; presenting a code recovers the account without email. Codes are stored server-side only as hashes (C-SECRET-3 pattern). Consumption is audited and the used code is invalidated.
- **Why it matters:** it covers the case option (b) cannot — the sole owner locked out of their own account — with no email infrastructure. It is the reason A-9 recommends (c)+(b) as the combination.
- **Storage note:** recovery-code hashes are designed to live within the existing 18-table budget (hash storage on the user row or an existing token row — the exact column is a P4-T05 schema-draft matter, not decided here). No 19th table is assumed for codes.

## 3. The 19th-table question — ask it together with the reset decision

**A reset-token store may need the 19th-table owner decision per Roadmap A-7.** Neither the audit nor the register carried H-08's note into B-G3 (Consolidated V2 A-9 §4: "Unchanged gap (both documents; flagged here)"). This paper records it here, as flagged for Phase 4 design start:

- If option (a) email-based reset is adopted, its token store may need a 19th-table owner decision (Roadmap §11 A-7: "No 19th table without owner approval" — the same rule that governs `sessions` and `report_definitions`).
- **Ask it together with the reset decision, not separately.** The owner is not asked to approve a table in the abstract; the table question rides with the recovery-path decision, so one confirmation settles both.
- No reset-token table is designed, created, or assumed by this paper. If the owner confirms a recovery path that needs no token store (options (b) and/or (c)), the question does not arise.

## 4. Reconciliation with what Section A already approved — no new pick

To avoid misreading this paper as contradicting the auth bundle (P4-T02 §9.3):

- Consolidated V2 A-9 recommends **(c) recovery codes at registration + (b) admin reset as backup**, with (a) added when a sender is verified — because (a) alone blocks recovery on B-N1 (no verified sender). The audit recommends the same combination. Section A was owner-approved 28 Nov 2026, so **(c)+(b) is the approved Phase 4 recovery direction**, and the P4-T02 bundle designs it.
- **This paper itself picks nothing new.** It records the full option set ((a), (b), (c)), the OD-2 sender dependency, and the 19th-table question, for the owner to confirm together with the reset decision. If the owner confirms a different combination, the bundle is amended — the bundle does not pre-empt that confirmation.
- Whichever combination is confirmed, the security doc's reset references (C-AUTH-2, C-SECRET-3) are **deleted or implemented accordingly** — they cannot remain describing behaviour that does not exist.

## 5. Owner decisions required (O-5 + OD-2)

| ID | Decision | Gates |
|---|---|---|
| **O-5** (Hardening §8) | Password-recovery path (H-08) + email sender (OD-2) | Phase 4 (auth) |
| **OD-2** (API §15.2) | Email verification and invite delivery — no free verified sender selected | Phase 4 (auth; blocks option (a)) |
| **Roadmap A-7** | 19th table, if a reset-token store is needed | Asked together with the reset decision (§3) |

## 6. Exit criteria (A4-8)

- [x] Decision paper exists.
- [x] It picks nothing (beyond recording the already-approved Section A direction in §4).
- [x] It states that no reset endpoint is built until the recovery path + sender are decided (§5).
- [x] Endpoint/storage sketch for each option (§2).
- [x] The 19th-table question is recorded and tied to the reset decision (§3).

— End of H-08 decision paper —
