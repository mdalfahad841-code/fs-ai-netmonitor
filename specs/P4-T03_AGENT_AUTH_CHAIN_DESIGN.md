# P4-T03 — Agent Auth Chain Design Review

**Task:** P4-T03 — Agent auth chain design review
**Date:** 29 November 2026
**Status:** READY — DESIGN REVIEW ONLY. No endpoint built, no token issued, no credential stored, no migration, no production change, no deploy. Build does not start until the design is approved at Phase 4 design review. All tests PLANNED, NOT RUN. No PASS claimed.
**Sources:** Consolidated V2 A-7; API Specification §§3.3, 7.13, 11.1–11.5, 15.2; Database Design §6.10 (`agent_tokens`), §6.11; Local Agent Design §§5.3, 6.1–6.2, 7.2, 8.1–8.4, 11.1; Hardening H-04, H-05, M-02, M-12; Implementation Plan WS-4 steps A4-4, A4-5; Test Plan B.9 (T-HD-03).
**Gate status (NOT re-graded):** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
**Resource/cost impact:** $0 — documentation/design work only; no paid service, no card, no subscription, no production resource consumed. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (design work consumes 0 Neurons — no model call).

---

## 1. The chain as specified in Phase 3 — and where it breaks

The intended chain (API §11; Local Agent §6) is: enrollment token → device-bound credential (`agent_secret`) → short-lived session token → heartbeat rolling refresh → HMAC-signed results. The two credential systems share no table except `audit_logs`, and a user token cannot call an agent endpoint (and vice versa) — the token type is part of the route's auth check (API §3.3).

**The chain is broken at its middle link (Hardening H-04).** The Phase 3 audit's A7 resolution ("device credential recovers after expiry") cannot execute as written:

1. **No storage row for the device credential.** API §11.1 step 3 says enrollment stores "their SHA-256 hashes in `agent_tokens` (`token_type: 'session'`…)" — two hashes (agent_secret + session token) into a table whose rows carry one `token_hash` column and whose `token_type` enum is only `enrollment | session` (DB §6.10). Local Agent §5.3 asserts the credential is "stored in the `agent_tokens` table hashed", but no row type, column, or second row for it is defined.
2. **No endpoints that would use it.** Local Agent §6.1 step 2 says the device credential is used for "`POST /api/v1/agents/session` (exchange only) and credential rotation"; Local Agent §5.3 says rotation uses "`POST /api/v1/agents/rotate`". Neither endpoint exists in API §7.13, which defines exactly 6 agent endpoints (enroll, heartbeat, jobs, jobs/{id}/claim, results, jobs/{id}/fail).
3. **No way back after 1 hour offline.** API §11.2 says "the agent re-authenticates with its device credential to mint a fresh session token" and in the same paragraph "There is no dedicated refresh endpoint for agents; the heartbeat is the rolling-refresh mechanism while the token is alive" — but a heartbeat requires a *valid* session token, so after 1 hour without a heartbeat the agent has no path back: it cannot heartbeat (401), cannot exchange (no endpoint), and re-enrollment is stated to be required "only if the device credential itself is rejected or revoked" (API §11.2) — a condition the agent cannot test without an endpoint to present the credential to.

**Consequence (H-04):** as written, an agent offline >1 h can only return by re-enrollment (a user action), and the server has no stored verifier for the credential at all. This is the highest-severity *functional* gap in the hardening report: it decides whether agents survive a laptop sleeping overnight.

## 2. Design under review — the three links

### 2.1 Link 1: Enrollment (exists — reviewed, not redesigned)

- A user (admin+) calls `POST /api/v1/organizations/{orgId}/agents` (§7.12). The server creates an `agents` row (`status: "pending"`) and an `agent_tokens` row (`token_type: "enrollment"`, `expires_at`: now + 24 h, `agent_id`: null), returning the enrollment token value once (API §11.1).
- The agent calls `POST /api/v1/agents/enroll` with `{ enrollment_token, device_fingerprint, hostname, os, agent_version }`. The server hashes the token, looks it up (one indexed read), rejects it if missing/expired/used/revoked (`401`, audit `agent.enroll_failed`), binds it to the agent row, sets `agents.status = "active"`, stores `device_fingerprint_hash` (SHA-256), and generates the device-bound credential (`agent_secret`, 32 random bytes) and a session token (32 random bytes, 1 h expiry), storing only their SHA-256 hashes (API §11.1).
- Enrollment token: 24 hours from creation, single-use (DB §6.10; Local Agent §5.2). Max 5 pending enrollment tokens per user; max 10 enroll attempts per user per hour (Local Agent §5.2).
- **Review finding:** enrollment is the one link that is fully specified. Its defect is downstream only: the hashes it claims to store have no defined home (see §2.2).

### 2.2 Link 2: Credential storage row (DRAFT SPEC — see design-notes/H-04)

The H-04 draft spec (WS-4 step A4-4, filed as `design-notes/H-04_DEVICE_CREDENTIAL_STORAGE_AND_ENDPOINTS.md`) specifies, as a draft only:

- A `device_credential` token type **or** a dedicated `agent_secret_hash` column in `agent_tokens` — a schema change still inside the 18-table budget (no 19th table).
- The stored verifier is the SHA-256 hash of `agent_secret`; **no token value is ever stored** (DB §6.10: "No token value is ever stored — only its SHA-256 hash. A leaked database dump yields no usable credential").
- On-device storage (Local Agent §5.3): Windows Credential Manager / DPAPI, Linux libsecret/kernel keyring with a 0600 file fallback, macOS Keychain. **Never** in a plaintext config file, never in logs, never in localStorage. The plaintext exists only (a) in transit inside the TLS enrollment response and (b) in the agent's OS credential store.
- Binding: the credential is bound to the device fingerprint (§5.4 — OS + CPU arch, hashed machine ID with per-install salt, agent-chosen install UUID, hostname only with user consent). If presented from a materially different fingerprint, the cloud rejects it and flags the agent for re-enrollment (Local Agent §5.3; exact fingerprint-change tolerance is an open decision, §15 of the agent doc).

**Review position:** the storage design is sound as a draft. It is **not approved for implementation by this review** — adding the storage is owner decision O-3 (Hardening §8), and this task is the design review only.

### 2.3 Link 3: Session exchange + rotation endpoints (DRAFT SPEC — see design-notes/H-04)

Draft only (A4-4), not added to any live or draft API surface by this review:

- `POST /api/v1/agents/session` (credential → session token, fingerprint-checked, rate-limited, audited) — added to API §7.13 and §11.2 in the draft.
- Either add `POST /api/v1/agents/rotate` or delete the rotation references in Local Agent §5.3/§6.1. Rotation as specified in Local Agent §5.3: authenticated with the current credential; the cloud issues a new credential, the agent stores it, the old one remains valid for a 5-minute overlap window, then is revoked; automatic every 90 days (agent-initiated) and on demand from the Web App ("Rotate agent credential").
- Amend UD-3/A7 to name these endpoints as the implementation of "device credential recovers after expiry".
- **Failure order (specified):** expired session → exchange → if exchange fails, re-enroll.

**Session mechanics that already exist and are retained:** session tokens expire after 1 h without a heartbeat; heartbeat (at least every 60 s, at most 1/minute) returns a **new** session token (rolling 1 h), old token revoked on issue; every agent call after enrollment sends `Authorization: Bearer <session_token>` **and** the device fingerprint hash in `X-Agent-Device`; mismatch → `403` (API §11.2). Missed heartbeats: "Unresponsive" after 3 missed (3 min), "Offline" after 10 min (Local Agent §8.3) — note API §11.2 still says the server "marks it `offline`" after 3 missed heartbeats; that is Hardening M-05, a Phase 5 correction, recorded here not resolved.

## 3. One HMAC key-derivation rule (H-05 draft correction — see design-notes/H-05)

The HMAC scheme as written cannot verify (Hardening H-05):

- **Local Agent §7.2:** "every result submission includes an HMAC-SHA256 signature computed **with the device credential** over the canonical result body."
- **API §11.4:** "The server recomputes the HMAC **from the stored secret hash** … verification uses the stored hash as the HMAC key derivation input exactly as specified in the agent build document (the agent and server must agree on this derivation; it is recorded as a build-time constant, not negotiated per request)."
- HMAC with key = secret and HMAC with key = SHA-256(secret) produce different outputs. As written, every signed result is rejected with 403 — or, if the implementer silently picks one side, the other document is wrong.

**The ONE rule (per the recorded recommendation, H-05):** HMAC key = **SHA-256(agent_secret)**, computed by the agent from its stored secret and by the server from its stored hash, so the server never needs the raw secret. Using SHA-256(secret) as the HMAC key on both sides is sound; the defect is the disagreement, not the construction.

The full draft correction (identical text for both documents) and the cross-document test are filed as `design-notes/H-05_HMAC_KEY_DERIVATION_CORRECTION.md` (WS-4 step A4-5).

**Dependency (binding):** this correction is implementable only once H-04's stored hash exists (step A4-4). Until the credential storage row exists, there is no stored hash for the server to derive from — the HMAC fix has nothing to attach to.

## 4. Lease — three figures on record, stated verbatim, not silently merged

This review found three different "lease" figures that must not be conflated. They are stated here with their sources; the review does **not** silently pick one as "the lease":

| Figure | Value | Source | What it governs |
|---|---|---|---|
| Agent session token | 1 h, rolling on heartbeat | API §11.2; Local Agent §6 | How long an agent session token lives without a heartbeat |
| Job lease | 60 s, or 2× the job's declared timeout, whichever is larger (Engine §5.2; Local Agent §8.2) — vs API §11.3 flat "`lease_expires_at` = now + 60 s" | Engine §5.2; Local Agent §8.2; API §11.3 (Hardening M-12) | How long a claimed job is held before the stale-lease reaper re-queues it |
| "24-hour lease with renewal" | 24 h, "matching the enrollment-token lifetime" | Consolidated V2 A-7 | **Clarified (P5-T93, 29 Nov 2026):** 24 h is the *enrollment-token* lifetime ONLY (DB §6.10; Local Agent §5.2) — not a session lease (1 h) or a job lease (60 s); there is no 24-hour lease. The A-7 wording as written remains ambiguous; the clarified reading is the enrollment-token lifetime, not a fourth lease value to implement |

**Review position on the job lease:** adopt one rule — the M-12 recommendation, max(60 s, 2× timeout), as in Engine §5.2 / Local Agent §8.2 — in API §11.3, and add `POST /api/v1/agents/jobs/{jobId}/renew-lease` to §7.13 (or state that renewal rides on the heartbeat, with the interaction defined, since heartbeat is per-agent, not per-job). That adoption is a Phase 5 correction (M-12 gates Phase 5), recorded here, not executed here. The A-7 "24-hour lease" wording is clarified (P5-T93, 29 Nov 2026): 24 h is the enrollment-token lifetime only; no build may treat it as a lease duration.

## 5. The four pre-release tests (specified, PLANNED, NOT RUN)

From Consolidated V2 A-7 (audit-added pre-release acceptance criteria, blocker-plan H-04+H-05). Before release, all four must PASS on evidence. They are specified here; none has run; none claims PASS.

| # | Test | Setup (isolated workspace, synthetic agent) | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| 1 | **Token replay** | Capture a valid agent session token (or a signed result submission) and replay it — after rotation, after logout/revocation, and as a duplicate result submission | PASS iff the replayed token is rejected (`401`) once rotated/revoked, and a duplicate result submission returns the existing row with `200` and creates no duplicate measurement/alert (API §12; note M-02: the 409 variant is an open branch, recorded as BLOCKED-ON-M-02 if returned, not as FAIL and not as PASS — Test Plan T-G2-03) | Both responses verbatim; row counts; rotation/revocation state before/after |
| 2 | **Expired credentials** | Present an expired session token (past 1 h, no heartbeat); present an expired enrollment token (past 24 h); submit a result with an expired job lease | PASS iff each is rejected with the specified code (`401` expired token; `401` expired/used enrollment token; `409` result after lease expiry, API §11.3) and the agent's recovery path is the specified failure order (expired session → exchange → re-enroll, §2.3) | Token/lease timestamps; responses verbatim; recovery-path trace |
| 3 | **Stolen credentials** | Present a valid session token from a different device fingerprint; present the device credential from a materially different fingerprint; submit a result signed with a wrong/stolen secret | PASS iff fingerprint mismatch → `403` (API §11.2), wrong-signature result → `403` + audit `agent.result_rejected` (API §11.4), and the agent is flagged for re-enrollment on credential mismatch (Local Agent §5.3); a stolen *session* token alone cannot mint a new session or submit an unsigned/ill-signed result | Responses verbatim; audit rows (`agent.heartbeat_rejected`, `agent.result_rejected`); fingerprint hashes used |
| 4 | **Unauthorised renewal** | Attempt session exchange with a revoked credential; attempt rotation with an expired session token only (no credential); attempt lease renewal for a job claimed by another agent | PASS iff each is rejected (`401` revoked credential; exchange requires the credential, not merely a session token; `409` lease held by another agent, API §7.13 claim row) and no new token/lease is issued | Responses verbatim; token/lease state before/after (no new token issued) |

Plus **T-HD-03 — HMAC cross-document fixture** (Test Plan B.9; Phase 5 acceptance, PLANNED, NOT RUN): agent signs a fixture result with HMAC-SHA256(canonical JSON, SHA-256(agent_secret)); server verifies from its stored hash. PASS iff the server accepts the fixture and rejects a tampered one with `403` + audit `agent.result_rejected` (API §11.4). **Depends on H-04 storage existing** — it cannot run before the credential storage row exists.

## 6. Design-review verdict

| Item | Verdict |
|---|---|
| Enrollment link | Specified; no redesign needed. Defect is downstream (storage). |
| Credential storage row | Draft spec exists (H-04 file). **Not approved for implementation** — O-3 owner decision outstanding. |
| Session-exchange + rotation endpoints | Draft spec exists (H-04 file). **Not added** to any API surface. O-3 outstanding. |
| HMAC key derivation | **ONE rule settled in the draft correction** (SHA-256(agent_secret), both sides) per the recorded H-05 recommendation. Implementable only once H-04 storage exists. |
| Job lease | M-12 recommendation recorded (max(60 s, 2× timeout) + renew endpoint); Phase 5 correction, not executed here. |
| A-7 "24-hour lease" wording | **Clarified (P5-T93, 29 Nov 2026)** — 24 h is the enrollment-token lifetime only, not any lease on record; no 24-hour session or job lease exists. |
| Four pre-release tests + T-HD-03 | Specified (§5). PLANNED, NOT RUN. Build does not start until the design is approved at Phase 4 design review **and** these tests are defined against the approved design. |

**What would change this verdict:** owner decision O-3 (session-exchange endpoint + storage vs re-enrollment after expiry); design-review clarification of the A-7 "24-hour lease" wording (done P5-T93, 29 Nov 2026: 24 h = enrollment-token lifetime only); H-04 storage existing (unblocks the HMAC correction's implementation).

## 7. Open points carried out of this review

1. **O-3** (owner decision, Hardening §8): agent recovery path — session-exchange endpoint (+ storage) vs re-enrollment after expiry.
2. **A-7 wording:** "24-hour lease with renewal" — clarified (P5-T93, 29 Nov 2026): it names the enrollment-token lifetime (24 h), not a lease; session 1 h, job lease 60 s.
3. **M-12** (Phase 5): job-lease rule + renew endpoint adoption.
4. **M-05** (Phase 5): API §11.2 offline-threshold wording + naming the writer of the derived agent status.
5. **M-02** (Phase 5): duplicate agent-result 200 vs 409 — test 1 records a 409 outcome as BLOCKED-ON-M-02, not PASS/FAIL.
6. **Local Agent §15 open decision:** exact fingerprint-change tolerance.

— End of P4-T03 —
