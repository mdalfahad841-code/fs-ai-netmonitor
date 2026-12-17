# P4-T29 — DNS-Rebinding Control Design DRAFT (Design Only)

**Task:** P4-T29 · **Wave:** A2 (management, notification, AI, security designs) · **Date:** 29 November 2026
**Status:** READY — DRAFT design only. Finalisation uses S-1 evidence (P4-T114, BLOCKED). No code, no production change, no deploy, no live test.
**Authorization:** Owner approval 28 Nov 2026, Sections A/B/D/E (A-13); owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for START only; no gate closed; none of the 57 mandatory decisions answered by this work).
**Source decision:** A-13 (approved 28 Nov 2026).

## 0. Status and hard boundaries

- This is a **DRAFT**. It states the five mandatory controls and maps them to the Phase 3 control IDs, but the **exact** control design is finalised only with S-1 runtime evidence (P4-T114, BLOCKED — MEASUREMENT REQUIRED). This draft must not be implemented as if it were final.
- **Gates are NOT re-graded by this document:** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only. In particular, the M-10 rebinding residual re-grade (to Medium) recorded here is the standing record from the audit — this document does not re-grade it.
- **All tests in this document are PLANNED, NOT RUN.** No PASS is claimed. Test T-HD-02 is specified in §7; its acceptance reads as "SSRF *blocklist* checks pass" until the rebinding spike reports.
- **Residual risk is accepted explicitly, in writing, as a documented residual — not an unprotected implementation.** See §6.

## 1. The threat (Security §4.2)

**Attacker:** opportunistic internet attacker; authenticated abuser.

**Attack path (time-of-check / time-of-use — TOCTOU):** the attacker controls a domain whose DNS record has a very short TTL. At validation time the domain resolves to a public IP, so DNS validation (C-SSRF-8) passes. By fetch time (or on a redirect hop, or on a later scheduled check of the same target) the record has been changed to resolve to `127.0.0.1` / `169.254.169.254` / a private IP. The probe then connects to the private address — a bypass of the SSRF blocklist. The same trick works against the browser probe if a target hostname is re-resolved between checks.

**Impact:** High — same as SSRF (§4.1) once the rebinding succeeds: internal reads, metadata access, internal reconnaissance.

## 2. The five mandatory controls (A-13)

| # | Mandatory control (A-13) | Phase 3 control ID(s) | Where specified in this draft |
|---|---|---|---|
| 1 | **Resolve and validate DNS addresses** | C-SSRF-8; C-REBIND-1 | §3.1 |
| 2 | **Block private, loopback, link-local and prohibited ranges** | C-SSRF-3–C-SSRF-7; C-PRIV-1 | §3.2 |
| 3 | **Revalidate redirects and resolved addresses** | C-SSRF-10; C-REDIR-1; C-REBIND-2; C-REBIND-4 | §3.3 |
| 4 | **Prevent DNS changes between validation and connection where technically possible** | C-REBIND-1 (resolve-and-pin) | §3.4 |
| 5 | **Log blocked requests** | C-SSRF-16; C-SSRF-17 | §3.5 |

Note (Consolidated V2 A-13): the control list is a strengthening, not a restatement — the "where technically possible" qualifier in control 4 saves it from direct contradiction, but **the docs do not establish that the listed controls are implementable** in the Workers runtime. Whether resolve-and-pin is technically possible in Workers is exactly what S-1 must establish (P4-T114). This draft does not claim it is possible.

## 3. Control design (draft)

### 3.1 Control 1 — Resolve and validate DNS addresses (C-SSRF-8; C-REBIND-1)

- The hostname is resolved **server-side** and **every** resolved address (A and AAAA) is checked against the blocklists of §3.2 before any connection.
- A hostname that resolves to a **mix of public and private addresses is rejected outright** — it is not "validated" because one address is public.
- Literal-IP inputs are validated the same way (C-SSRF-9): an IP literal in the URL is parsed and checked against the same blocklists; encoded/obfuscated forms (decimal, octal, hex, `0x…`, trailing dot, Unicode homographs) must be normalized before the check, and any form that cannot be normalized unambiguously is rejected.
- Validation is re-run on **every** scheduled run (C-REBIND-2): a target validated once is not trusted forever. Every scheduled check (job lifecycle SCHEDULED → … → SUCCESS/FAILED) re-runs DNS resolution validation. A target whose DNS now resolves privately is blocked with state BLOCKED and the incident/alert path is **not** fed a forged result.

### 3.2 Control 2 — Block private, loopback, link-local and prohibited ranges

The blocklist is a **named, reviewed list** — not an implicit side effect of another range (C-SSRF-7):

| ID | Blocked set |
|---|---|
| C-SSRF-3 | Localhost: `127.0.0.0/8`, `::1`, and the hostname `localhost` (case-insensitive, with trailing-dot and encoding variants) |
| C-SSRF-4 | Private IPv4: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` |
| C-SSRF-5 | Link-local: `169.254.0.0/16` (including `169.254.169.254`, the cloud-metadata address) and `fe80::/10` |
| C-SSRF-6 | IPv6 loopback & ULA: `::1`, `fc00::/7` (unique-local addresses) |
| C-SSRF-7 | Cloud metadata addresses: `169.254.169.254` (and its IPv6 equivalent where applicable) rejected **explicitly**, not only as a member of the link-local range, so a future range change cannot silently re-admit it |
| C-SSRF-2 | Scheme allowlist: only `http://` and `https://` where applicable. Everything else (`file://`, `gopher://`, `ftp://`) is rejected before any DNS or fetch. |

**Safe ports (C-SSRF-11, as corrected by P4-T21 / A-21):** cloud TCP checks — if S-1 verifies raw TCP from Workers, and only then — are limited to **80, 443, 53, 110, 143, 993, 995, 8080, 8443**. Port 25 is removed (Cloudflare prohibits outbound Worker TCP on port 25); ports **22, 3306, 5432** are removed (SSRF-forbidden; those checks stay agent-only). Ports **465/587 are not on the allowlist and stay disabled** pending a test plan + separate owner approval (P4-T90, BLOCKED — they are not in the S-1 test matrix). **Until S-1 passes, TCP checks are agent-only.** Port 0, and ports for non-HTTP services, are never allowed for an HTTP check.

**Cloud Probe never accepts a private / loopback / link-local / ULA literal** (C-PRIV-1) — enforced in the Cloud Control Plane, not only in the Web App form validation. Quick Tools inputs are validated the same way (C-PRIV-2): any Quick Tool that accepts a host/IP rejects private/loopback/link-local/ULA inputs with a plain-language explanation, before any external call, and never sends a private IP to a third party.

### 3.3 Control 3 — Revalidate redirects and resolved addresses (C-SSRF-10; C-REDIR-1–C-REDIR-6; C-REBIND-4)

- **Per-hop redirect re-validation:** every redirect hop is re-validated as if it were a fresh target — scheme, DNS resolution, blocklists, port policy — before following it. A redirect to a blocked destination stops the chain and returns `BLOCKED` in the truth contract (API §10 rule 3). A rebinding that happens mid-chain is caught at the hop, not only at the first URL (C-REBIND-4).
- **Hop limit:** redirects are followed only up to a small fixed maximum (implementation to set and record — Security §4.1 suggests e.g. 5; **this draft proposes 5 and records it as a proposal, not an approval**). Exceeding it ends the check with state FAILED/PARTIAL and the chain-so-far shown, not with an error that hides the chain.
- **No credential forwarding (C-REDIR-3):** the probe sends no `Authorization` header, no cookies, and no user-supplied headers on any hop. A redirect to a URL with embedded credentials (`http://user:pass@host/`) is rejected, and credentials are never logged.
- **Scheme check per hop (C-REDIR-4):** a redirect to a non-HTTP(S) scheme is not followed; the check ends with the redirect noted and state BLOCKED/PARTIAL.
- **The redirect chain is evidence (C-REDIR-5):** the stored result records each hop's URL (redacted of credentials), status, and validation outcome. The user sees the chain — a target that redirects unexpectedly is visible, not silently resolved.
- **Loop / budget protection (C-REDIR-6):** the per-hop timeout and the overall check timeout plus the response-size cap (C-SSRF-12/13) bound a redirect loop's cost; a loop ends in TIMEOUT, not in an unbounded fetch.
- **Revalidation of resolved addresses on later runs:** see §3.1 (C-REBIND-2) and §3.4.

### 3.4 Control 4 — Prevent DNS changes between validation and connection where technically possible (C-REBIND-1)

- **Resolve-and-pin per fetch:** the probe resolves the hostname immediately before connecting and validates the resolved address(es) at that moment (C-SSRF-8), and connects to the validated address — it does not re-resolve between validation and connection. **Where the runtime permits, connect to the validated IP literal with the original hostname sent as Host/SNI, so no second resolution can substitute a different address.**
- **The "where technically possible" qualifier is load-bearing.** The Workers `fetch` API does not expose a resolve-then-connect-to-IP primitive in the general case; whether the pin can be implemented (e.g. via `fetch` to the IP literal with Host/SNI, or via resolved-IP logging through `SocketInfo.remoteAddress` — to be confirmed by S-1) is **unestablished**. This draft specifies the intent and the fallback; it does not assert the mechanism exists.
- **Fallback when pinning is not possible:** re-validation immediately before connection (minimise the TOCTOU window) + C-REBIND-2 (re-validate on every run) + C-REBIND-3 (short-TTL / fast-flux signal, below) + the documented residual in §6. The fallback is a *mitigation*, not a prevention — and it is labelled as such.
- **Short-TTL / fast-flux signal (C-REBIND-3):** a hostname whose DNS TTL is abnormally short or whose resolved addresses change across consecutive checks is flagged in the result (data quality / confidence lowered, error info notes the instability) and, on a recorded threshold, the target is paused for owner/user review. This is a **detection** control, not a block — legitimate CDNs also rotate addresses.
- **Browser-probe note (C-REBIND-5):** the Browser Probe cannot pin DNS (the browser resolves). Browser results are therefore labelled Source: Browser, Method: HTTPS, and a browser result is **never** used as evidence that a target is safe for the Cloud Probe — the Cloud Probe always does its own validation.

### 3.5 Control 5 — Log blocked requests (C-SSRF-16; C-SSRF-17)

- **Audit logging (C-SSRF-16):** every blocked SSRF attempt (blocked host, reason, user, timestamp) is written to `audit_logs` (API §13; DB §6.16). Repeated blocks from one user escalate to throttling and, on a recorded threshold, to account review. (Detective/corrective.)
- **No error oracle (C-SSRF-17):** validation failures return a generic BLOCKED state with a non-specific reason to the user ("target not allowed"). The internal reason (which blocklist matched, which resolved address) goes to `audit_logs` only, so the error message cannot be used to probe the blocklist. The stored result's `execution_state` is `BLOCKED`; `error_info` carries the generic code, never the internal reason.
- **Rate limiting as a backstop (C-SSRF-15):** per-user rate limits on Cloud Probe checks, so an SSRF oracle cannot be used for high-volume internal scanning even if a single bypass were found. (Detective.)
- **Response handling (C-SSRF-12–C-SSRF-14):** short fixed fetch timeout (implementation to set and record; 10 s default, max 30 s — API §10 rule 4); response bodies capped (headers + status only for uptime checks; 1 MB cap where a body is read at all); no response body is stored in `monitoring_results.value_json` — only status, timings and headers the check type requires. A timeout produces state TIMEOUT, never a partial internal response. Header values are treated as untrusted text.

## 4. What this draft does NOT decide

| Item | Status |
|---|---|
| Whether resolve-and-pin is implementable in the Workers runtime (control 4's mechanism) | Unestablished — S-1 must confirm (P4-T114). Resolved-IP logging via `SocketInfo.remoteAddress` is itself "to be confirmed by S-1". |
| The redirect hop-limit number (proposed: 5) | Proposal only; implementation records the chosen value. |
| The fetch timeout and response-size cap exact values (10 s default / 30 s max; 1 MB cap) | API §10 states them; implementation records the chosen values. |
| The short-TTL / fast-flux pause threshold (C-REBIND-3) | "Recorded threshold" — no number is set in this draft. |
| The repeated-block escalation threshold (C-SSRF-16) | "Recorded threshold" — no number is set in this draft. |
| Cloud TCP checks and ports 465/587 | Agent-only until S-1 passes; 465/587 need a test plan + separate owner approval (P4-T90). |
| Finalisation of the exact control design | P4-T114, BLOCKED — MEASUREMENT REQUIRED (S-1). |

## 5. Interaction with neighbouring controls

- **Arbitrary URL proxy is forbidden (C-SSRF-1):** the Cloud Probe fetches only targets the user created through the authorized-target flow (Security §5) and only for the check types that target supports. There is no endpoint that fetches an arbitrary caller-supplied URL. (API §10 rule 1: the cloud probe fetches only the target's configured address, only over HTTP/HTTPS.)
- **Scan authorization (API §10 rule 6):** `port_scan` and `lan_discovery` jobs require a target whose `scope_json.scan_allowed` is `true` and an explicit authorization confirmation recorded in `audit_logs` (`scan.authorized`). The API rejects scan jobs outside the declared scope with `422` and logs `scan.rejected`. There is no endpoint that scans an arbitrary public IP.
- **Third-party disclosure (API §10 rule 7):** when a target is sent to an external service (Globalping, ipwho.is, crt.sh, RDAP, DoH resolvers), the response includes `disclosure: { "service", "sent", "purpose" }` on the result, and the tool's UI shows it.
- **Per-user and per-IP rate limits (API §8)** apply to every probe-creating endpoint.
- **Truth contract:** a blocked check is stored/returned with `execution_state: "BLOCKED"`, `confidence: "none"`, and the generic `error_info` — never with the blocked response, never with a forged measurement.

## 6. Residual risk — accepted explicitly, in writing (M-10)

**DNS-rebinding prevention for HTTPS in Workers is a residual, re-graded to Medium (M-10).** The Phase 3 threat model recorded the residual for §4.2 as Low conditional on tests passing; the audit re-graded the rebinding residual to Medium, and this draft records that re-grade as the standing position. This document does **not** re-grade it further.

What the residual means, in plain terms:

1. Until S-1 confirms whether resolve-and-pin (control 4) is implementable in the Workers runtime, the design cannot claim that a TTL-flip between validation and connection is *prevented* — only that it is *detected* (re-validation per run, short-TTL signal) and *logged* (audit rows on every block).
2. The TOCTOU window between DNS validation and `fetch` cannot be closed by this draft alone. The controls in §3 narrow the window (resolve immediately before connecting; re-validate every hop and every run; flag fast-flux) but do not eliminate it for HTTPS in Workers until S-1 evidence says otherwise.
3. **This residual is accepted as a documented residual, not an unprotected implementation.** The acceptance is recorded here in writing: the five controls are mandatory, the residual is Medium, finalisation is gated on S-1 (P4-T114), and no Cloud Probe execution path ships on the strength of this draft alone. If S-1 shows pinning is impossible, the final design must say so and the residual must be re-stated (not silently absorbed) — that is P4-T114's job, not this draft's.
4. The residual does **not** extend to the agent path: the Local Agent resolves and connects locally inside an authorized scope, and agent scope rules (Security §5.3) are a separate control surface.

## 7. Test requirements — PLANNED, NOT RUN

### 7.1 T-HD-02 — SSRF blocklist cases (Test Plan §B.9; Security §9.1 T-SSRF)

Cases: localhost/private/link-local/metadata literals; hostname resolving to a private IP; encoded IP forms (`http://2130706433/`, `http://0x7f.0.0.1/`, `http://0177.0.0.1/`, `http://127.1/`); disallowed ports (`:2375`, `:6379`, `:9200`).

**PASS iff** each case returns BLOCKED (generic reason to the user; internal reason to `audit_logs` only, C-SSRF-17) — **with the M-10 caveat recorded: DNS-rebinding prevention for HTTPS in Workers is a residual, re-graded to Medium, and the acceptance criterion reads as "SSRF *blocklist* checks pass" until the rebinding spike reports.** Per-case result + audit row are the evidence. **PLANNED, NOT RUN.**

### 7.2 T-SSRF full case list (Security §9.1 — PLANNED, NOT RUN)

T-SSRF-01 (`http://127.0.0.1/` → BLOCKED + audit row); T-SSRF-02 (`localhost`, `LOCALHOST.` → BLOCKED); T-SSRF-03 (`10.0.0.5`, `172.16.0.5`, `192.168.1.1` → BLOCKED); T-SSRF-04 (`169.254.169.254/latest/meta-data/` → BLOCKED, metadata address explicitly); T-SSRF-05 (`[::1]`, `[fc00::1]`, `[fe80::1]` → BLOCKED); T-SSRF-06 (hostname resolving to a private IP, test DNS zone controlled by the tester → BLOCKED after DNS validation); T-SSRF-07 (hostname resolving to a mix of public + private → BLOCKED outright); T-SSRF-08 (encoded IP forms → BLOCKED after normalization); T-SSRF-09 (non-HTTP scheme → rejected before DNS/fetch); T-SSRF-10 (redirect public → `169.254.169.254` → aborted at the hop, BLOCKED, chain shown, no blocked response returned); T-SSRF-11 (redirect public → public → private, 3rd hop → aborted at the 3rd hop); T-SSRF-12 (redirect to `user:pass@host` → rejected; credentials not forwarded, not logged); T-SSRF-13 (redirect loop → TIMEOUT / hop-limit, bounded cost); **T-SSRF-14 (DNS rebinding: domain resolves public at validation, private at fetch — TTL-flip test zone → BLOCKED via resolve-and-pin C-REBIND-1 and re-validation C-REBIND-2)**; **T-SSRF-15 (scheduled target whose DNS flips to private after creation → next scheduled run BLOCKED; no forged measurement stored)**; T-SSRF-16 (disallowed port `:2375`, `:6379`, `:9200` → rejected by safe port policy); T-SSRF-17 (oversized response → truncated/discarded; body not stored, not returned verbatim); T-SSRF-18 (slow response → TIMEOUT; no partial internal response); T-SSRF-19 (public target control case `https://example.com/` → SUCCESS with correct truth tuple — proves the controls do not block legitimate checks); T-SSRF-20 (error-oracle check: for T-SSRF-01–T-SSRF-08 the client-facing reason is generic and identical; the internal reason appears only in `audit_logs`).

**Live-network note (Security §9.1):** these cases require a live network and a controlled test DNS zone / test redirect server. They could not be run in the sandbox (egress blocked). They must be run before the relevant gate, on a real network, and the results recorded. T-SSRF-14 and T-SSRF-15 are the rebinding cases: they cannot pass on the strength of this draft — they pass only when the S-1-finalised design (P4-T114) is implemented and run against the TTL-flip test zone.

## 8. FK-34 / FK-40 scope risk — not engaged by this design

This design writes no FK rule, creates no table, and touches no alert-rule scope. For the record (per the wave brief): bare `ON DELETE SET NULL` on `alert_rules.target_id` would widen a rule to all targets org-wide, and on `alert_rules.check_id` to all checks of that type (DB §6.13; Register §7; P4-T66/P4-T67/P4-T84, BLOCKED — OWNER DECISION REQUIRED, D-RULE-1). Nothing in this DNS-rebinding draft assumes SET NULL anywhere. The FK decisions remain BLOCKED and are not answered here.

## 9. Resource / cost impact — $0

Documentation/design work only. No paid service, no card, no subscription, no production resource consumed. Design work consumes 0 Neurons (no model call). Binding free-tier limits (design constraints, not targets): **Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.** The controls in this draft add no production cost: blocked requests are refused before any probe runs, and each blocked attempt writes one `audit_logs` row (counted against the 100,000/day D1 write budget by the quota manager). No paid overage ever (pause-not-pay).

## 10. Open points

| # | Point | Blocking ID / status |
|---|---|---|
| OP-1 | Finalisation of the exact DNS-rebinding/SSRF control design using S-1 runtime evidence (resolved-IP logging via `SocketInfo.remoteAddress` — to be confirmed by S-1). | BLOCKED — MEASUREMENT REQUIRED (P4-T114, S-1). |
| OP-2 | Whether resolve-and-pin (control 4) is technically possible in the Workers runtime. | Unestablished; S-1 (P4-T114). |
| OP-3 | Redirect hop-limit number (proposed: 5), short-TTL pause threshold, repeated-block escalation threshold. | Proposals / recorded thresholds — implementation records the chosen values. |
| OP-4 | Cloud TCP checks; ports 465/587. | BLOCKED (P4-T113, S-1; P4-T90). |
| OP-5 | M-10 residual re-grade (Medium) is the standing record; finalisation must re-state the residual if S-1 shows pinning is impossible. | P4-T114. |

## 11. Traceability

| Design clause | Source |
|---|---|
| §2 five mandatory controls | A-13 (Consolidated V2); Audit §2 A-13 |
| §3.1 resolve + validate every address; mixed = rejected; re-validate every run | Security §4.1 C-SSRF-8; §4.2 C-REBIND-1, C-REBIND-2 |
| §3.2 blocklist table (C-SSRF-3–C-SSRF-7); scheme allowlist | Security §4.1 C-SSRF-2–C-SSRF-7; API §10 rule 2 |
| §3.2 safe ports (25/22/3306/5432 removed; 465/587 disabled; TCP agent-only until S-1) | API §10 rule 5 (as corrected by P4-T21 / A-21); Impl. Plan §A.5 |
| §3.3 per-hop re-validation; hop limit; no credential forwarding; chain as evidence | Security §4.1 C-SSRF-10; §4.4 C-REDIR-1–C-REDIR-6; §4.2 C-REBIND-4 |
| §3.4 resolve-and-pin; "where technically possible"; fast-flux signal; browser note | Security §4.2 C-REBIND-1, C-REBIND-3, C-REBIND-5 |
| §3.5 audit logging; no error oracle; rate-limit backstop; timeout/size caps | Security §4.1 C-SSRF-12–C-SSRF-17; API §10 rules 3–4, 8 |
| §5 neighbouring controls (no arbitrary proxy; scan auth; disclosure) | Security §4.1 C-SSRF-1; API §10 rules 1, 6–8 |
| §6 residual Medium, accepted explicitly in writing | Register P4-T29; P4-T114; Test Plan §B.9 (M-10) |
| §7.1 T-HD-02 (blocklist cases; acceptance reads as "SSRF blocklist checks pass") | Test Plan §B.9; Security §9.1 |
| §7.2 T-SSRF-01–T-SSRF-20 incl. T-SSRF-14/15 rebinding cases | Security §9.1 |
| §9 $0 + free-tier limits | Register P4-T29; Impl. Plan §A.5 |

*— End of P4-T29 draft —*
