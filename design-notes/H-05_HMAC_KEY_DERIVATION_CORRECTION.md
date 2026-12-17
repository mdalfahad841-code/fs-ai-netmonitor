# H-05 — HMAC Key Mismatch: DRAFT CORRECTION

**Hardening item:** H-05 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-5 → P4-T03
**Date:** 29 November 2026
**Status:** DRAFT CORRECTION (design-only). Cross-document test T-HD-03 specified for Phase 5 acceptance (PLANNED, NOT RUN). No code changed, no build.
**Sources:** Hardening H-05 (Local Agent §7.2 — HMAC with the device credential; API §11.4 — HMAC from the stored secret hash); Hardening H-05 recommendation; DB §6.10 (no token value ever stored); Consolidated V2 A-7.
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. The disagreement, stated verbatim with sources

| Side | What it specifies | Source |
|---|---|---|
| Agent | "every result submission includes an HMAC-SHA256 signature computed **with the device credential** over the canonical result body" | Local Agent §7.2 |
| Server | "The server recomputes the HMAC **from the stored secret hash** … verification uses the stored hash as the HMAC key derivation input exactly as specified in the agent build document (the agent and server must agree on this derivation; it is recorded as a build-time constant, not negotiated per request)" | API §11.4 |

HMAC with key = secret and HMAC with key = SHA-256(secret) produce different outputs. The two documents specify different keys, and the API document's parenthetical ("must agree … build-time constant") does not resolve which one. As written, every signed result is rejected with 403 — or, if the implementer silently picks one side, the other document is wrong.

**Cryptographic note (Hardening H-05):** using SHA-256(secret) as the HMAC key on *both* sides is sound; the defect is the disagreement, not the construction.

## 2. The ONE derivation (per the recorded recommendation)

**HMAC key = SHA-256(agent_secret)**, computed by the agent from its stored secret and by the server from its stored hash, so the server never needs the raw secret.

### Identical text for both documents (draft correction)

> **HMAC key derivation (binding rule).** Every agent result submission carries an `X-Agent-Signature` header: `HMAC-SHA256(canonical_json, SHA-256(agent_secret))`, where `canonical_json` is the result object with sorted keys, UTF-8, no whitespace (API §11.4; Local Agent §7.2). The agent computes SHA-256 over the `agent_secret` it holds in its OS credential store. The server computes SHA-256 over nothing — it reads the stored hash of `agent_secret` from `agent_tokens` (DB §6.10) and uses that stored hash directly as the HMAC key. The server never holds, requests, or reconstructs the raw secret. A signature computed with any other key derivation is rejected with `403` + audit `agent.result_rejected`.

### Old text → new text

| Document | Old text (defective) | New text (this correction) |
|---|---|---|
| Local Agent §7.2 | "HMAC-SHA256 signature computed with the device credential over the canonical result body" | "HMAC-SHA256 signature computed with **SHA-256(device credential)** over the canonical result body" — plus the binding rule above |
| API §11.4 | "The server recomputes the HMAC from the stored secret hash … verification uses the stored hash as the HMAC key derivation input exactly as specified in the agent build document" | "The server recomputes the HMAC using the **stored SHA-256 hash of the secret as the HMAC key**; the agent derives the same key as SHA-256(agent_secret)" — plus the binding rule above |

Both documents carry the identical binding-rule paragraph. Neither document may carry a different derivation after this correction is adopted.

## 3. Cross-document test T-HD-03 (Phase 5 acceptance, PLANNED, NOT RUN)

From Test Plan B.9:

| ID | What is tested | How | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-HD-03 | HMAC cross-document fixture (H-05) | Agent signs a fixture result with HMAC-SHA256(canonical JSON, SHA-256(agent_secret)); server verifies from its stored hash (Phase 5 acceptance) | PASS iff the server accepts the fixture and rejects a tampered one with `403` + audit `agent.result_rejected` (API §11.4) | Fixture + verification log |

Fixture requirements (specified now, run in Phase 5): a fixed `agent_secret` value (synthetic, never a real credential), a fixed canonical result JSON, the expected signature hex precomputed from SHA-256(secret), and a tampered variant (one field changed, same signature) that must be rejected. The fixture must be runnable against both the agent-side signer and the server-side verifier independently — agreement is demonstrated when both produce/accept the same signature for the same input.

## 4. Dependency — implementable only once H-04's stored hash exists

**This correction is implementable only once H-04's stored hash exists (step A4-4).** The server side of the rule reads "the stored hash of `agent_secret` from `agent_tokens`" — today there is no stored hash, because there is no defined storage row for the device credential (H-04). Until O-3 approves the storage and the schema draft (P4-T05) defines the row/column, the server has nothing to verify against, and T-HD-03 cannot run. The correction is a *design* correction now; its *implementation* waits on H-04.

## 5. Exit criteria (A4-5)

- [x] Correction draft exists with identical text for both documents (§2).
- [x] The Phase 5 test is specified (T-HD-03, §3).
- [x] The H-04 dependency is stated (§4).

— End of H-05 draft correction —
