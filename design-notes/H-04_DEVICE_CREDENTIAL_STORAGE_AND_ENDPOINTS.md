# H-04 — Device Credential Storage + Endpoints: DRAFT SPEC

**Hardening item:** H-04 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-4 → P4-T02 (also P4-T03)
**Date:** 29 November 2026
**Status:** DRAFT SPEC. **Implementation needs owner decision O-3. NOT implemented here.** No endpoint is added to any live or draft API surface. No credential stored, no migration.
**Sources:** Hardening H-04 (API §7.13 — exactly 6 agent endpoints; API §11.1–§11.2; DB §6.10 `agent_tokens`; Local Agent §5.3/§6.1–§6.2); Risk Register §5 (R-18/B-G1 gates Phase 4 design review); Hardening §8 O-3; Consolidated V2 A-7.
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. The defect, stated

The Phase 3 audit's A7 resolution ("device credential recovers after expiry") cannot execute (Hardening H-04):

- Local Agent §6.1 step 2 says the device credential is used for "`POST /api/v1/agents/session` (exchange only) and credential rotation". Local Agent §5.3 says rotation uses "`POST /api/v1/agents/rotate`". **Neither endpoint exists** in API §7.13, which defines exactly 6 agent endpoints (enroll, heartbeat, jobs, jobs/{id}/claim, results, jobs/{id}/fail).
- API §11.2 says "the agent re-authenticates with its device credential to mint a fresh session token" and in the same paragraph "There is no dedicated refresh endpoint for agents; the heartbeat is the rolling-refresh mechanism while the token is alive" — but a heartbeat requires a *valid* session token, so after 1 hour without a heartbeat the agent has no path back.
- The credential has nowhere to live server-side: API §11.1 step 3 says enrollment stores "their SHA-256 hashes in `agent_tokens` (`token_type: 'session'`…)" — two hashes into a table whose rows carry one `token_hash` column and whose `token_type` enum is only `enrollment | session` (DB §6.10). Local Agent §5.3 asserts the credential is "stored in the `agent_tokens` table hashed", but no row type, column, or second row for it is defined.

**Consequence:** as written, an agent offline >1 h can only return by re-enrollment (a user action), and the server has no stored verifier for the credential at all.

## 2. Draft specification (no code, no migration)

### (a) Storage — a `device_credential` token type or a dedicated `agent_secret_hash` column

- Add a **`device_credential` token type** (or, alternatively, a dedicated **`agent_secret_hash` column**) to `agent_tokens`. This is a schema change **still inside the 18-table budget** — no 19th table is created.
- The stored verifier is the SHA-256 hash of `agent_secret`. **No token value is ever stored** (DB §6.10).
- The two candidate shapes are alternatives, not both: the P4-T05 schema draft picks one. This draft spec does not pick between them — the choice is a schema-draft matter, and either shape must satisfy: one stored hash per agent for the device credential, distinct from the session-token hash, queryable by agent, revocable independently of the session token.
- On-device storage (Local Agent §5.3, unchanged): Windows Credential Manager / DPAPI, Linux libsecret/kernel keyring with a 0600 file fallback, macOS Keychain. Never in a plaintext config file, never in logs, never in localStorage.

### (b) `POST /api/v1/agents/session` — credential → session token

Draft endpoint, to be added to API §7.13 and §11.2 **if O-3 approves**:

| Aspect | Draft specification |
|---|---|
| Purpose | Exchange the device credential for a fresh short-lived session token (the "exchange only" use in Local Agent §6.1 step 2) |
| Auth | Device credential presented (never as a general API bearer token — Local Agent §6); device fingerprint checked (`X-Agent-Device` vs stored `device_binding_hash`, `403` on mismatch, API §11.2) |
| Rate limit | `strict` class (API §8 pattern for credential-sensitive endpoints); failed exchanges audited |
| Success | `200`/`201` with `{ agent_id, session_token, session_expires_at }` — session token valid 1 h, rolling on heartbeat thereafter (API §11.2) |
| Failure | `401` credential rejected/revoked/unknown; audited (`agent.session_exchange_failed` or equivalent, per API §13 action list at build) |
| Tables | R/W `agent_tokens`, `agents`; W `audit_logs` |

### (c) `POST /api/v1/agents/rotate` — or delete the rotation references

Either add `POST /api/v1/agents/rotate` **or delete the rotation references** in Local Agent §5.3/§6.1. The draft specifies the endpoint as follows, so the choice is between adding it as specified and removing the references — not between two unspecified behaviours:

- Authenticated with the current credential; the cloud issues a new credential, the agent stores it, and the old one remains valid for a **5-minute overlap window**, then is revoked (Local Agent §5.3).
- Rotation is automatic every 90 days (agent-initiated) and on demand from the Web App ("Rotate agent credential").
- The new credential's hash is stored per (a); the old credential's row is marked revoked (`revoked_at`, DB §6.10).

### (d) Amend UD-3/A7

Amend UD-3/A7 to name these endpoints as the implementation of "device credential recovers after expiry". The resolution as recorded in the audit ("heartbeat rolls while alive; device-credential exchange recovers after expiry; re-enrollment only if credential rejected/revoked") has no executable form without them (Hardening §1, A7 re-check: DOES NOT HOLD — corrected by this report).

### (e) Failure order — specified

**Expired session → exchange → if exchange fails, re-enroll.** Precisely:
1. Session token expired (1 h without heartbeat) → agent presents the device credential to `POST /api/v1/agents/session`.
2. Exchange succeeds → new session token; heartbeat rolling resumes.
3. Exchange fails because the credential is rejected or revoked → re-enrollment (a fresh enrollment token from a user, API §11.1). Re-enrollment is required **only** in this case (API §11.2).

## 3. Owner decision O-3 — the gate on this draft

**O-3 (Hardening §8):** Agent recovery path — session-exchange endpoint (+ storage) vs re-enrollment after expiry. Gates Phase 4 (API contract).

This draft spec states that **adding the endpoint and the storage is an owner decision (O-3) and is not implemented here**. If the owner chooses re-enrollment as the only recovery path, then (b) and (c) are deleted from the draft, UD-3/A7 is amended to say so explicitly, and the UX consequence is recorded: every agent offline >1 h requires a user action to return.

## 4. O-3 decision paper (recovery-path options)

| Option | What the owner decides | Consequence if chosen |
|---|---|---|
| **O-3 (i): session-exchange endpoint (+ storage)** | Add the `device_credential` storage (a) and `POST /api/v1/agents/session` (b); decide on `POST /api/v1/agents/rotate` (c) vs deleting rotation references | Agents survive a laptop sleeping overnight without user action; the API surface grows by 1–2 endpoints (endpoint count 84 → 85/86 — the inventory, T-HD-04, must be re-counted); the H-05 HMAC correction becomes implementable (it needs the stored hash) |
| **O-3 (ii): re-enrollment after expiry (no exchange endpoint)** | No new endpoint, no new storage; re-enrollment is the only way back after session expiry | No schema/API change; every agent offline >1 h needs a user-issued enrollment token; the H-05 HMAC correction stays unimplementable (no stored hash exists) and the agent-result signing design must be revisited |

No option is picked by this draft spec. The decision is the owner's (O-3).

## 5. Exit criteria (A4-4)

- [x] Draft spec exists (this file).
- [x] The defect is stated (an agent offline >1 h has no specified way back except re-enrollment, and the server has no stored verifier for the credential).
- [x] No endpoint is added to any live or draft API surface.
- [x] The O-3 decision paper is attached (§4).

— End of H-04 draft spec —
