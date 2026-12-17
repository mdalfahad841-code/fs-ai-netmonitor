# P4-T02 — Auth Design Bundle

**Task:** P4-T02 — Auth design bundle
**Date:** 29 November 2026
**Status:** READY — design/spec documentation only. No endpoint built, no token issued, no session created, no migration, no production change, no deploy. All tests PLANNED, NOT RUN. No PASS claimed.
**Sources:** Consolidated V2 A-4, A-5, A-6, A-9, A-11, A-15, A-16; API Specification §§3.1, 7.1, 8, 15.2 (OD-2, OD-3); Security Threat Model §§4.9 (C-AUTH-1/2/4/7), 8.3 (C-SECRET-3); Database Design §6.1; Hardening H-04, H-08, M-15, L-14, L-15; Implementation Plan WS-4 steps A4-4, A4-8; Test Plan B.4 (T-AU-01–T-AU-04).
**Gate status (NOT re-graded):** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
**Resource/cost impact:** $0 — documentation/design work only; no paid service, no card, no subscription, no production resource consumed. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (design work consumes 0 Neurons — no model call).

---

## 1. Scope and what this bundle does NOT do

This bundle designs the Phase 4 user-auth surface exactly as approved in Consolidated V2 Section A (A-4, A-5, A-6, A-9, A-11, A-15, A-16), reconciled against API §3.1 and Security §4.9. It is a design bundle: it specifies behaviour, storage columns, headers, and tests. It builds nothing.

Out of scope here (separate tasks/decisions, not silently settled):
- Agent auth chain — P4-T03 (this bundle carries only the H-04 draft spec, §8, and the H-08 decision paper, §9, as WS-4 riders).
- Rate-limit/lockout store choice — P4-T04 / H-06 decision paper (this bundle states the lockout *behaviour* in §5; the *store* is decided there).
- Any 19th table (`sessions`, reset-token store) — needs owner approval each time (Roadmap §11 A-7; API §15.2 OD-3). See §9.3.
- Password-reset endpoint — no endpoint is built until the H-08 recovery path + sender (OD-2) are decided (§9).
- Session-exchange / rotation endpoints — H-04 draft spec only (§8); adding them needs owner decision O-3.

## 2. Session tokens — opaque, one active session, no `sessions` table

| Rule | Value | Source |
|---|---|---|
| Token format | Opaque, 32-byte cryptographically random token | API §3.1; Consolidated V2 A-4 ("Opaque is decided") |
| Server storage | Only the SHA-256 hash, in `users.session_token_hash`; the token value is returned once, at login, and never stored | API §3.1; DB §6.1; Security C-SECRET-3 (tokens stored only as hash) |
| Transport (client → server) | `Authorization: Bearer <token>` | API §3.1 |
| Active sessions | **One per user.** A new login invalidates the previous session (the hash column holds one value) | API §3.1; Consolidated V2 A-6 |
| `sessions` table | **None.** No `sessions` table is created. Multi-session support is API §15.2 OD-3 — a new owner decision with a new table approval if ever needed | Consolidated V2 A-6; API §15.2 OD-3 |
| Why opaque, not JWT | Revocation is one UPDATE (set the hash to null); a JWT blocklist would be a second credential store; a stolen JWT stays valid until expiry | API §3.2 |

Consequence stated in the UI (per A-6): a user cannot be logged in on two devices at once. This is a deliberate, stated limitation, not a bug to be worked around at implementation.

## 3. Session lifetimes — rolling 24 h inside a 30-day absolute cap

API §3.1 and Hardening M-15 disagree, and the bundle records both sides rather than silently picking one:

- **API §3.1 (as written):** `session_expires_at` = now + 24 h; `POST /api/v1/auth/refresh` rotates the token (new random value, new 24 h expiry, old hash replaced). A token refreshed every 24 h never expires.
- **Security §4.9 C-AUTH-4:** "Absolute session lifetime is bounded (implementation to set and record)."
- **Hardening M-15:** the API's refresh-without-bound contradicts C-AUTH-4; a stolen token plus periodic refresh is indefinite access. Fix recommended: set an absolute lifetime (recommendation: 30 days, then mandatory re-login) in API §3.1 and DB §6.1 (add `session_issued_at` or an absolute-expiry column — the current `session_expires_at` is rolling and cannot express it), recorded against C-AUTH-4.
- **Consolidated V2 A-11:** "Set an absolute maximum lifetime at Phase 4 design start — the register recommends **30 days absolute**, with the 1-hour rolling token inside it" — note: the "1-hour rolling token" wording in A-11 refers to the agent session pattern; for *user* sessions the rolling token is 24 h per API §3.1. The 30-day absolute figure is the recommendation; the owner may pick a different number.

**Design rule (this bundle):** rolling user-session expiry 24 h (API §3.1) **inside** a 30-day absolute lifetime (A-11 recommendation). Refresh rotates the token and its 24 h expiry but **cannot extend past the absolute lifetime**; at the absolute boundary the user re-authenticates (full login). Implementation requires a new column recording the session's absolute start — `session_issued_at` (M-15) — added to the DB §6.1 design draft (P4-T05), **not** executed here; no migration is approved by this bundle.

## 4. No-MFA default — limitation documented, never described as MFA-protected

- **Decision:** No-MFA is the NetMonitor default. Launch with MFA default OFF (Consolidated V2 A-5).
- **Standing basis:** owner decision 2026-11-11 (CRS context): login = email + password only, MFA removed, stored TOTP secret + backup codes stay inert, re-enable path kept (Security §4.9 C-AUTH-7). Owner confirmation for NetMonitor specifically was still outstanding at decision-sheet time; A-5 is the formality confirming the standing decision.
- **Wording rule (binding):** the no-MFA security limitation is **documented**, the **upgrade path is preserved**, and the platform is **never described as MFA-protected** (Consolidated V2 A-5, audit wording rules adopted there; Security C-AUTH-7).
- **Compensating controls (stated, not a substitute):** C-AUTH-1 (rate-limited login + lockout), C-AUTH-4 (short-lived sessions with rotation + absolute bound, §3), C-AUTH-5, C-AUTH-6 (Security §4.9). If the owner later orders MFA for NetMonitor, it is added as a new control, not smuggled in by this document (C-AUTH-7).

## 5. Passwords, lockout, and generic errors

- **Password hashing:** PBKDF2-SHA256, salt 16 bytes, stored format `pbkdf2-sha256$<iterations>$<salt-b64>$<hash-b64>` in `users.password_hash` (API §3.1; DB §6.1). Iteration count is set at implementation after measuring Worker CPU against the 10 ms/invocation limit — starting point 100,000 (API §15.2 OD-1; DB §13.2 OD-1). Argon2 is not available in the Workers runtime. Spike S-4 (P4-T117, BLOCKED — MEASUREMENT) measures the count; it is not part of this bundle. Passwords are never logged, never returned, never emailed. Minimum 10 characters; no maximum complexity rules beyond length (API §3.1).
- **Failed logins / lockout (behaviour):** 5 consecutive failures lock the account's login path for 15 minutes (API §3.1). Login attempts rate-limited per IP (10/minute) and per email (10/hour) (API §3.1; API §8 `strict` class: 10 logins/minute/IP and 10/hour/email; 5 password changes/hour/user). **Store:** the counter's store is the H-06 decision (P4-T04) — API §3.1's "counted in memory per Worker isolate" wording must NOT ship as the enforcement design (Hardening H-06). Audit: every failure is logged as `auth.login_failed` (API §3.1, §13).
- **Generic errors:** wrong credentials return `401` with a generic message that never says whether the email exists (API §7.1 login row; Security C-AUTH-2). Lockout returns `423` after 5 failures (API §7.1). Registration distinguishes only where the UX requires it, and that decision is recorded (C-AUTH-2).
- **Logout / password change revocation:** `POST /api/v1/auth/logout` nulls the hash; a logged-out token is rejected even before its expiry (API §3.1). `POST /api/v1/auth/change-password` (old password required) invalidates all other sessions — the single session is replaced (API §7.1). See test T-AU-04 (§7).

## 6. Client token storage + CSRF (A-15 / L-14)

Consolidated V2 A-15 (register recommendation + audit-added conditions, adopted):

- **Recommended combination:** httpOnly cookie + `SameSite=Lax` + custom-header check. A per-session CSRF token is the fallback if the header check cannot cover a flow.
- **Audit-added conditions (binding):** (i) **Secure cookies in production**; (ii) **origin validation for sensitive operations**; (iii) test **login, logout, session renewal, and state-changing requests** (see §7, T-AU tests + the A-15 test list).
- **Recorded tension (not silently resolved):** API §3.1 specifies the client sending `Authorization: Bearer <token>`, while A-15 recommends httpOnly-cookie transport. The two transports are not the same client storage. The build must pick one transport and amend the other document to match; this bundle adopts the A-15 recommendation (httpOnly cookie) as the design direction and flags the API §3.1 Bearer text for amendment at build. The custom-header CSRF check applies to state-changing requests under either transport; the httpOnly + SameSite=Lax properties apply only to the cookie transport.
- **What CSRF protects here:** every state-changing request (login, logout, refresh/renewal, password change, and all write endpoints). Reads do not require the CSRF check. A missing/invalid custom header on a state-changing request is rejected; the rejection is audited.

## 7. Auth tests — T-AU-01–T-AU-04 (PLANNED, NOT RUN)

From Test Plan B.4. Written now; they execute against the auth build in Phase 4. They do not depend on S-4 having run. **No test claims PASS.**

| ID | What is tested | How | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-AU-01 | Every protected route rejects unauthenticated requests | Call each protected route with no token | PASS iff every call returns `401` with code `UNAUTHENTICATED` (API §9) | Status per route |
| T-AU-02 | Login rate-limiting and lockout behave as designed | Wrong-password attempts per API §8 `strict` class (10 logins/minute/IP; 10/hour/email; 5-failure lockout) | PASS iff the lockout triggers at the designed count and further attempts are rejected with `429`/`401` per the spec; generic error messages (no account-existence leak) | Attempt log with counts and responses |
| T-AU-03 | One active session per user | Log in twice as the same user | PASS iff the new login invalidates the previous session (API §15.3 risk table; Roadmap §5.3) | Both session tokens' validity before/after |
| T-AU-04 | Session revocation on logout / password change | Log out, then present the old token; change password, then present the old token | PASS iff the old token is rejected (`401`) in both cases | Token validity before/after each action |

Additional A-15 test list (from Consolidated V2 A-15): login, logout, session renewal, and state-changing requests are each tested for the CSRF controls in §6 (custom header present/absent, cross-origin request rejected, Secure flag present in production). These are specified here; they are PLANNED, NOT RUN.

## 8. Agent local stores — 10 MB per store, oldest-completed-first eviction, carve-out (A-16)

Consolidated V2 A-16 (register recommendation + audit-added carve-out, adopted). This is the *agent-side* local-store rule; it is part of this bundle because P4-T02 carries A-16.

- **Cap:** both agent local stores (job queue + local history) bounded at **10 MB per store**.
- **Eviction order:** **oldest-completed-first** — the oldest completed records are evicted first (recommendation §A A-16, refining v1's oldest-first).
- **Log line:** a log line is written when eviction happens — the agent must never fill the user's disk silently.
- **Carve-out (audit-added, adopted):** **active jobs and diagnostic evidence of an unresolved incident must NEVER be deleted.** Oldest-first eviction is acceptable for noncritical local history only, never for active jobs or necessary diagnostic evidence.
- **Reconciliation with Local Agent §11.1:** the agent doc bounds the local queue at "max 1,000 pending results or 10 MB, whichever is hit first" with oldest results dropped first and the drop count reported in the next heartbeat. The A-16 10 MB-per-store cap is consistent with §11.1's 10 MB figure; the 1,000-result count bound in §11.1 is retained alongside the byte cap (whichever is hit first), and the §11.1 "oldest dropped first" is refined by A-16 to oldest-*completed*-first under the carve-out above. Results older than 24 hours are discarded on flush rather than submitted as stale history (Local Agent §11.1); a gap is a gap and the UI shows it as missing data — no result is ever fabricated.
- **OPEN — carve-out wording itself is unsettled:** the A-16 carve-out wording is an open owner decision (P4-T89, BLOCKED — OWNER DECISION REQUIRED). **This bundle does not write the eviction design as if the scope were settled:** where the carve-out's boundary ("diagnostic evidence of an unresolved incident") is ambiguous — e.g. which records count as evidence, and for how long after resolution they stay pinned — the design marks the point OPEN and refers it to P4-T89. The cap, the oldest-completed-first order, and the never-delete-active-jobs rule are as approved in A-16; the *scope* of the evidence carve-out awaits P4-T89.

## 9. Riders inside this task (WS-4)

### 9.1 H-04 draft spec — see design-notes/H-04_DEVICE_CREDENTIAL_STORAGE_AND_ENDPOINTS.md

Step A4-4. Draft specification only: a `device_credential` token type (or a dedicated `agent_secret_hash` column) in `agent_tokens` within the 18-table budget; `POST /api/v1/agents/session` + `POST /api/v1/agents/rotate` (or delete the rotation references); failure order expired session → exchange → re-enroll. Adding the endpoint/storage is owner decision O-3 and is **NOT implemented here**. No endpoint is added to any live or draft API surface by this bundle.

### 9.2 H-08 decision paper — see design-notes/H-08_PASSWORD_RESET_ACCOUNT_RECOVERY.md

Step A4-8. Decision paper, no pick beyond what Section A already approved (see §9.3 below for the reconciliation): defect stated, options (a) email-based reset (needs OD-2 sender decision first — do not promise it), (b) explicit owner-mediated recovery with audit log as the Phase 4 answer, email reset deferred. A reset-token store may need the 19th-table owner decision per Roadmap A-7 — asked together with the reset decision, not separately.

### 9.3 Recovery path — what Section A already approved vs what the paper leaves open

To avoid misreading the paper as contradicting the bundle: Consolidated V2 A-9 recommends **(c) recovery codes issued at registration + (b) admin reset as backup**, with (a) email-based reset added when a sender is verified — because (a) alone blocks recovery on B-N1 (no verified sender). The audit recommends the same combination (recovery codes + controlled administrator reset initially, email-based recovery after the email infrastructure is verified). Section A was owner-approved 28 Nov 2026, so (c)+(b) is the approved Phase 4 recovery direction and this bundle designs it:

- **(c) Recovery codes at registration:** codes issued at registration; the user stores them; a code recovers the account without email. Codes are stored server-side only as hashes (Security C-SECRET-3 pattern: any token the server must verify later is stored only as a hash). Single-use; consumption is audited (`auth.recovery_code_used` or equivalent, per API §13 action list at build).
- **(b) Admin reset as backup:** the owner resets a user's password from the dashboard via a controlled procedure, recorded in the audit log. This is the owner-mediated recovery of H-08 option (b).
- **(a) Email-based reset:** deferred until a sender is verified (API §15.2 OD-2: "No free verified sender selected"). Not promised, not built.

The H-08 decision paper (§9.2) records the full option set and the open 19th-table question for the owner to confirm together with the reset decision; the paper itself picks nothing *new*. If the owner confirms a different combination, this bundle's §9.3 is amended — the bundle does not pre-empt that confirmation.

### 9.4 A-9 flagged gap — recorded, not assumed

Neither the audit nor the register carried H-08's note that a reset-token store "may need the 19th-table owner decision per Roadmap A-7" into B-G3 (Consolidated V2 A-9, §4). This bundle records it here: **if email-based reset (option (a)) is ever adopted, its token store may need a 19th-table owner decision; that question is asked together with the reset decision, not separately.** No reset-token table is designed, created, or assumed in this bundle. Recovery codes under option (c) are designed to live within the existing 18-table budget (hash storage on the user row or an existing token row — the exact column is a P4-T05 schema-draft matter, not decided here).

## 10. Traceability

| Bundle clause | Source section | Test / rider |
|---|---|---|
| Opaque tokens, hash-only storage | API §3.1; DB §6.1; V2 A-4 | T-AU-01 |
| One active session, no `sessions` table | API §3.1; V2 A-6; API §15.2 OD-3 | T-AU-03 |
| 24 h rolling + 30-day absolute | API §3.1; Security C-AUTH-4; Hardening M-15; V2 A-11 | T-AU-04 (revocation); absolute-boundary test to be added at build |
| No-MFA default, wording rule | Security C-AUTH-7; V2 A-5 | — (wording check in review) |
| PBKDF2, lockout behaviour, generic errors | API §§3.1, 7.1, 8; Security C-AUTH-1/2 | T-AU-02 (S-4 excluded) |
| httpOnly + SameSite=Lax + custom header; Secure in prod; origin validation | V2 A-15; Hardening L-14 | A-15 test list (§7) |
| 10 MB/store, oldest-completed-first, carve-out | V2 A-16; Local Agent §11.1; P4-T89 (open scope) | — (agent-side; Phase 5) |
| Recovery codes + admin reset; email deferred | V2 A-9; API §15.2 OD-2 | H-08 paper (§9.2) |
| Device-credential storage + session/rotate endpoints (DRAFT ONLY) | Hardening H-04; V2 A-7 | H-04 draft spec (§9.1); O-3 open |

## 11. Open points carried out of this bundle

1. **O-3** (owner decision): session-exchange endpoint + device-credential storage vs re-enrollment after expiry — H-04 draft spec only; not implemented here.
2. **19th-table question (Roadmap A-7):** reset-token store (if email reset is adopted) + `sessions` table (if multi-session is ever needed) — each needs separate owner approval; asked together with the reset decision where applicable.
3. **OD-2:** no free verified email sender selected — email-based reset cannot be promised until it is.
4. **P4-T89 (BLOCKED — OWNER):** A-16 carve-out wording — the eviction scope is not settled; §8 marks its boundary OPEN.
5. **A-15 transport tension:** API §3.1 Bearer vs A-15 httpOnly cookie — one transport to be picked at build; API §3.1 amended to match.
6. **S-4 (P4-T117, BLOCKED — MEASUREMENT):** PBKDF2 iteration count vs 10 ms CPU — not part of this bundle's tests.

— End of P4-T02 —
