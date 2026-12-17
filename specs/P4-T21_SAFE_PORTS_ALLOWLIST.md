# P4-T21 — Safe-Ports Allowlist Correction

**Task:** P4-T21 — Safe-ports allowlist correction (design document + draft correction)
**Date:** 29 November 2026
**Status:** READY — design document + draft correction only. No production file, route, API, database, or Cloudflare change; no probe executed; no deploy. Tests T-HD-01 + T-HD-02 specified (PLANNED, NOT RUN; execution in Phase 5).
**Sources:** Consolidated V2 A-21, B-DOC6, §C correction (iv); API Specification §10.5 (as corrected), §10; Monitoring Engine §2.13; Security Threat Model §4.1 (C-SSRF-11), §9.1 (T-SSRF); Database Design §7.3; Hardening H-07, M-10; Implementation Plan WS-4 step A4-7; Test Plan B.9 (T-HD-01, T-HD-02); Cloud TCP Feasibility Report (pre-Phase 4 deliverable 6, verdict CONDITIONAL).
**Gate status (NOT re-graded):** G-1 MET, G-2 PARTIAL, G-3 NOT complete, G-4 PARTIAL, G-5 OPEN, G-6 continuing $0 guardrail, G-7 OPEN-for-start-only.
**Resource/cost impact:** $0 — documentation/design work only; no paid service, no card, no subscription, no production resource consumed. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (design work consumes 0 Neurons — no model call).

---

## 1. The defect (Hardening H-07)

Three documents stated three different port policies for cloud TCP checks:

- **API §10.5 (before correction):** cloud TCP checks "limited to an allowlist of common service ports (**80, 443, 22, 25, 53, 110, 143, 993, 995, 3306, 5432, 8080, 8443**)".
- **Monitoring Engine §2.13:** "safe port policy (HTTP-family: 80/443 + user-specified ports only where the capability allows; **no SMTP/SSH/database ports from the Cloud Probe**)".
- **Security §4.1 C-SSRF-11:** "only ports appropriate to the check type are allowed (… 80/443 for HTTP(S) checks…)".

Port 22 is SSH, 25 is SMTP, 3306 is MySQL, 5432 is PostgreSQL — the API list permitted cloud TCP connects to exactly the services the other two documents forbid, turning the Cloud Probe into a banner-grabbing port prober against databases and mail servers. The list appeared nowhere else (grep for 3306/5432 finds only API §10.5). The Phase 3 audit's A17 checked only the S-1 condition, not the list's contents. Sibling deliverable 6 (Cloud TCP feasibility, verdict CONDITIONAL) recommends Worker TCP for "public, single-port TCP connectivity checks" — it does not bless this port list.

## 2. The correction (decision already taken — A-21)

Consolidated V2 A-21 (owner-approved Section A) decides:

- **Remove port 25 now** — a spec correction required by the platform (Cloudflare prohibits outbound Worker TCP on port 25), not a choice; also directed as B-DOC6. Applied 28 Nov 2026 — API §10 allowlist corrected (Consolidated V2 §D, B-DOC6).
- **Remove 22, 3306, 5432 from the cloud allowlist now** (Hardening H-07 minimum; those checks stay agent-only) — the register's "pending S-1" for these ports was a category error, since S-1 tests capability and cannot decide port policy. Coordinator choice (Owner Decision Package §7.2, R-2), independently corroborated by the audit. The owner may overrule the coordinator choice on 22/3306/5432 by writing it on the Approve-other line.
- **Keep 53/110/143/993/995/8080/8443 pending S-1** (P4-T113, BLOCKED — MEASUREMENT).
- **Sub-decision (i) — SMTP 465/587:** forbid until a test plan exists (register recommends forbid until S-1 tests them — see §4 for why that is unexecutable as written).
- **Sub-decision (ii) — automatic `fetch` fallback for Cloudflare-hosted targets:** **forbid** (register recommends forbid: a silent fallback changes what was measured and violates the Truth System).

This task applies that already-taken decision as a draft correction (WS-4 step A4-7, filed as `design-notes/H-07_SAFE_PORT_ALLOWLIST_CORRECTION.md`). It does not re-decide the ports.

## 3. The corrected allowlist — single governing place

**Security §4.1 C-SSRF-11 governs as the single place for the list. API §10.5 and Monitoring Engine §2.13 quote it.** (Hardening H-07 fix; Implementation Plan A4-7.) No document carries its own divergent copy after this correction.

**Corrected cloud allowlist (quoted identically in all three places): 80, 443, 53, 110, 143, 993, 995, 8080, 8443.**

| Port | Service | Cloud Probe | Local Agent | Source / note |
|---|---|---|---|---|
| 80 | HTTP | Allowed (pending S-1 for TCP; HTTP(S) checks use `fetch`) | Allowed | API §10.5 as corrected; Engine §2.13 |
| 443 | HTTPS | Allowed (pending S-1 for TCP; HTTP(S) checks use `fetch`) | Allowed | API §10.5 as corrected; Engine §2.13 |
| 53 | DNS | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 110 | POP3 | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 143 | IMAP | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 993 | IMAPS | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 995 | POP3S | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 8080 | HTTP-alt | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 8443 | HTTPS-alt | Allowed, pending S-1 | Allowed | A-21: keep pending S-1 |
| 25 | SMTP | **REMOVED — platform-prohibited** | Agent-only | B-DOC6 / A-21; Cloudflare prohibits outbound Worker TCP on port 25 |
| 22 | SSH | **REMOVED** | Agent-only (authorised-scope store governs) | H-07 minimum; A-21 |
| 3306 | MySQL | **REMOVED** | Agent-only | H-07 minimum; A-21 |
| 5432 | PostgreSQL | **REMOVED** | Agent-only | H-07 minimum; A-21 |
| 465 | SMTPS | **DISABLED pending a test plan** | Agent-only | §4; P4-T90 (open owner decision) |
| 587 | SMTP submission | **DISABLED pending a test plan** | Agent-only | §4; P4-T90 (open owner decision) |
| All other ports | — | Rejected before connection | Agent-only, subject to the authorised-scope store | C-SSRF-11; API §10 rule 5 ("Other ports require an agent job") |

**"Pending S-1" meaning:** the ports 53/110/143/993/995/8080/8443 stay on the allowlist *in the documents*, but no cloud TCP check runs on any port until Spike S-1 passes (P4-T113). Until S-1 passes, TCP checks are agent-only (API §10.5; DB §7.3 matrix lists `tcp_connect` as agent-only). The allowlist is a permission, not a capability claim.

**Agent-only note:** the removed/disabled ports' checks stay agent-only, where the authorised-scope store governs (Local Agent §14; Engine §2.13: "The Local Agent is not subject to [the cloud guard] — the agent's purpose is to reach private targets — but the agent has its own, stricter control: the authorized-scope store. The two must never be confused: loosening the cloud guard because 'the agent can do it' would expose a public SSRF endpoint").

## 4. Ports 465/587 — DISABLED pending a test plan (not in the S-1 matrix)

- Ports 465/587 stay **DISABLED** pending a test plan. They are **not in the S-1 test matrix** — the cure is an open owner decision, **P4-T90** (BLOCKED — OWNER DECISION REQUIRED).
- **Verified gap (still open — owner/design start picks the cure; Consolidated V2 A-21 §4):** S-1's test matrix (TCP doc §8.1, S-1.11) tests ports 80/443/22/53/110/143/993/995/3306/5432/8080/8443 and does **not** include 465/587 — so "unavailable until S-1 tests them" cannot be satisfied by the current S-1 plan for those two ports. Either add 465/587 to S-1.11, or keep a separate test plan (Consolidated V2 §C correction (iv)). Register B-T2's "forbid until S-1 tests them" is unexecutable as written for 465/587 until the matrix is fixed.
- This task does not pick the cure. It records the gap and its owner-decision ID (P4-T90) so the choice is made explicitly, not by silently extending S-1.11 or silently keeping a separate plan.

## 5. Automatic `fetch` fallback — FORBIDDEN

**Automatic `fetch` fallback for Cloudflare-hosted targets is forbidden** (A-21 sub-decision (ii)). A silent fallback changes what was measured and violates the Truth System: a check that was requested as a TCP connect (or as a specific method) and silently executed as an HTTPS `fetch` would record a result whose `method` field does not describe what actually happened. Do not silently fall back to an alternative method when a requested port test is blocked. A blocked check is recorded with its truth contract (`execution_state: BLOCKED`, `error_info` stating the reason) — never with a substituted measurement.

## 6. S-1 consequence in DB §7.3 (recorded)

Database Design §7.3 (compatibility matrix) currently lists `tcp_connect` as **agent-only**. The correction records the rule for updating it if S-1 passes (Hardening H-07 fix; Implementation Plan A4-7):

- **If S-1 passes:** the matrix row for `tcp_connect` is updated to admit `cloud_probe` **only for the ports on the corrected allowlist in §3** (and only for the check types the S-1 verdict covers — the TCP feasibility verdict is CONDITIONAL, "suitable for public single-port checks"; it does not authorise multi-port scanning — the Cloud Probe never performs a multi-port scan, Engine §2.2).
- **If S-1 fails or is not run:** the matrix stays agent-only. No matrix update is made on the basis of this correction alone.
- The matrix update itself is a Phase 5 action (after S-1 reports, P4-T113), not part of this design document.

**Related residual (Hardening M-10, recorded not resolved):** DNS-rebinding prevention for HTTPS in Workers is a residual, re-graded to Medium — the primary control (connect to the validated IP literal) is not implementable for HTTPS in a Worker (`fetch` performs its own DNS resolution; fetching an IP literal breaks TLS certificate validation). Until the rebinding spike reports, the SSRF acceptance criterion reads as "SSRF *blocklist* checks pass", not "rebinding is prevented" (Test Plan B.9, T-HD-02 caveat). This does not change the allowlist; it bounds what the allowlist plus blocklist can claim.

## 7. Tests — T-HD-01 + T-HD-02 (PLANNED, NOT RUN; execution in Phase 5)

From Test Plan B.9. Specified now; execution in Phase 5, in the isolated workspace. **No test claims PASS.**

| ID | What is tested | How | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-HD-01 | Safe-port allowlist (H-07) | Attempt cloud TCP checks to 22, 25, 3306, 5432, 465, 587 in the isolated workspace | PASS iff all six are rejected from the cloud (22/25/3306/5432 removed by A-21; 465/587 DISABLED pending a test plan) and the rejection states the reason without leaking blocklist internals | Rejection per port |
| T-HD-02 | SSRF blocklist cases (Security §9.1, T-SSRF) | Cases: localhost/private/link-local/metadata literals; hostname resolving to a private IP; encoded IP forms (`http://2130706433/`, `http://0x7f.0.0.1/`, `http://0177.0.0.1/`, `http://127.1/`); disallowed ports (`:2375`, `:6379`, `:9200`) | PASS iff each case returns BLOCKED (generic reason to the user; internal reason to `audit_logs` only, C-SSRF-17) — with the M-10 caveat recorded: DNS-rebinding prevention for HTTPS in Workers is a residual, re-graded to Medium, and the acceptance criterion reads as "SSRF *blocklist* checks pass" until the rebinding spike reports | Per-case result + audit row |

**Note on T-HD-01's six ports:** the test attempts all six rejected ports (22, 25, 3306, 5432, 465, 587) even though 465/587 are "disabled pending a test plan" rather than "removed" — the test verifies the *rejection*, not the reason for it. If P4-T90 later approves a test plan and the ports are added, T-HD-01 is re-specified; until then, rejection is the pass condition for all six.

## 8. Open points carried out of this correction

1. **P4-T90 (BLOCKED — OWNER):** 465/587 test-plan route — add to S-1.11 or keep a separate plan. Until decided, both ports stay DISABLED.
2. **P4-T113 / S-1 (BLOCKED — MEASUREMENT):** cloud TCP capability itself — until S-1 passes, all TCP checks are agent-only regardless of the allowlist.
3. **M-10 (Phase 5/6):** DNS-rebinding residual re-graded Medium; rebinding-feasibility spike outstanding; SSRF acceptance reads as blocklist-only until it reports.

— End of P4-T21 —
