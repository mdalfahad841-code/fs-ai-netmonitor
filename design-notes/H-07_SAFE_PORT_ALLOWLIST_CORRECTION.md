# H-07 — Safe-Port Allowlist: DRAFT CORRECTION

**Hardening item:** H-07 (Architecture Hardening Report §2.1)
**Step:** WS-4 / A4-7 → P4-T21
**Date:** 29 November 2026
**Status:** DRAFT CORRECTION (design-only). **The decision is already taken (A-21, owner-approved 28 Nov 2026)** — this file drafts the correction; it does not re-decide the ports. No production change.
**Sources:** Hardening H-07 (API §10.5 vs Monitoring Engine §2.13 vs Security §4.1 C-SSRF-11); Consolidated V2 A-21, B-DOC6, §C correction (iv); Email §4.1 (owner approval A-21, 28 Nov 2026: "Cloud allowlist থেকে 25, 22, 3306, 5432 বাদ। 465/587 test plan না হওয়া পর্যন্ত disabled। Silent fetch fallback নিষিদ্ধ।"); API §10 as corrected; Test Plan B.9 (T-HD-01, T-HD-02).
**Resource/cost impact:** $0 — documentation only. Binding free-tier limits: Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day.

---

## 1. Old text → new text

### Governing place
| | Old | New (this correction) |
|---|---|---|
| Security §4.1 C-SSRF-11 | "only ports appropriate to the check type are allowed (implementation to define the allowlist, e.g. 80/443 for HTTP(S) checks; non-standard ports require an explicit, recorded justification). All other ports are rejected before connection. Port 0, and ports for non-HTTP services, are never allowed for an HTTP check." | **C-SSRF-11 governs as the single place for the list.** The allowlist below is the complete cloud allowlist; API §10.5 and Monitoring Engine §2.13 quote it and carry no divergent copy. |
| API §10.5 | Cloud TCP allowlist "(80, 443, 22, 25, 53, 110, 143, 993, 995, 3306, 5432, 8080, 8443)" (before the 28 Nov 2026 correction; the live API text already carries the corrected list — see note below) | Quotes C-SSRF-11: "limited to the allowlist in Security §4.1 C-SSRF-11 (80, 443, 53, 110, 143, 993, 995, 8080, 8443)". Port 25 removed (platform-prohibited); ports 22, 3306, 5432 removed (SSRF-forbidden; those checks stay agent-only). Ports 465/587 are not on the allowlist and stay disabled pending a test plan. Until S-1 passes, TCP checks are agent-only. |
| Monitoring Engine §2.13 | "safe port policy (HTTP-family: 80/443 + user-specified ports only where the capability allows; no SMTP/SSH/database ports from the Cloud Probe)" | Quotes C-SSRF-11: "safe port policy per Security §4.1 C-SSRF-11 (80, 443, 53, 110, 143, 993, 995, 8080, 8443); no SMTP/SSH/database ports from the Cloud Probe". |

**Note on the live API text:** the API Specification file as read for this task already carries the corrected §10.5 (port 25 removed with the reason stated; 22/3306/5432 removed; 465/587 disabled pending a test plan). This correction therefore governs the *other two* documents (Security C-SSRF-11 and Engine §2.13) to quote the single list, and records the correction — it does not re-apply an edit to API §10.5 that is already in place. If the live API text is re-read and differs, the C-SSRF-11 list in §2 governs and API §10.5 is corrected to match it.

## 2. The corrected allowlist (quoted identically in all three places)

**80, 443, 53, 110, 143, 993, 995, 8080, 8443.**

| Port | Disposition | Reason |
|---|---|---|
| 80, 443 | Allowed (pending S-1 for TCP) | HTTP(S) |
| 53, 110, 143, 993, 995, 8080, 8443 | Allowed, pending S-1 | A-21: keep pending S-1 (P4-T113, BLOCKED — MEASUREMENT) |
| 22 (SSH), 25 (SMTP), 3306 (MySQL), 5432 (PostgreSQL) | **Removed from the cloud allowlist** | H-07 minimum; A-21. Those checks stay agent-only, where the authorised-scope store governs |
| 465, 587 | **DISABLED pending a test plan** | Not in the S-1 test matrix (see §3); cure is an open owner decision, P4-T90 |

## 3. Ports 465/587 — DISABLED, and why "until S-1 tests them" is unexecutable as written

Ports 465/587 stay DISABLED pending a test plan. They are **not in the S-1 test matrix** — S-1.11 (TCP doc §8.1) tests ports 80/443/22/53/110/143/993/995/3306/5432/8080/8443 and does not include 465/587. The cure — add to S-1.11 or a separate plan — is an open owner decision, **P4-T90** (BLOCKED — OWNER DECISION REQUIRED). This correction does not pick the cure.

## 4. Automatic `fetch` fallback — FORBIDDEN

Automatic `fetch` fallback for Cloudflare-hosted targets is forbidden (A-21 sub-decision (ii)). A silent fallback changes what was measured and violates the Truth System. A blocked check is recorded with its truth contract (`execution_state: BLOCKED`, `error_info` stating the reason) — never with a substituted measurement.

## 5. S-1 consequence in DB §7.3 — recorded

Database Design §7.3 lists `tcp_connect` as agent-only. The rule for updating it if S-1 passes: the matrix row for `tcp_connect` is updated to admit `cloud_probe` **only for the ports on the corrected allowlist in §2** (and only for the check types the S-1 verdict covers — the TCP feasibility verdict is CONDITIONAL, "suitable for public single-port checks"; the Cloud Probe never performs a multi-port scan). If S-1 fails or is not run, the matrix stays agent-only. The matrix update is a Phase 5 action (after S-1 reports, P4-T113), not part of this correction.

## 6. Port table (port → allowed from cloud? → allowed from agent? → source)

| Port | Cloud? | Agent? | Source |
|---|---|---|---|
| 80 | Yes (pending S-1 for TCP) | Yes | API §10.5 as corrected; C-SSRF-11 |
| 443 | Yes (pending S-1 for TCP) | Yes | API §10.5 as corrected; C-SSRF-11 |
| 53 | Yes, pending S-1 | Yes | A-21 |
| 110 | Yes, pending S-1 | Yes | A-21 |
| 143 | Yes, pending S-1 | Yes | A-21 |
| 993 | Yes, pending S-1 | Yes | A-21 |
| 995 | Yes, pending S-1 | Yes | A-21 |
| 8080 | Yes, pending S-1 | Yes | A-21 |
| 8443 | Yes, pending S-1 | Yes | A-21 |
| 25 | **No — platform-prohibited** | Agent-only | B-DOC6 / A-21 |
| 22 | **No — removed** | Agent-only | H-07 minimum; A-21 |
| 3306 | **No — removed** | Agent-only | H-07 minimum; A-21 |
| 5432 | **No — removed** | Agent-only | H-07 minimum; A-21 |
| 465 | **No — DISABLED pending a test plan** | Agent-only | A-21; P4-T90 |
| 587 | **No — DISABLED pending a test plan** | Agent-only | A-21; P4-T90 |

## 7. Exit criteria (A4-7)

- [x] Correction draft exists.
- [x] The corrected allowlist (80, 443, 53, 110, 143, 993, 995, 8080, 8443) is quoted identically in all three places (§§1–2).
- [x] 465/587 remain disabled with the reason stated (§3).
- [x] Tests T-HD-01 + T-HD-02 specified in the companion spec (`../specs/P4-T21_SAFE_PORTS_ALLOWLIST.md` §7) — PLANNED, NOT RUN; execution in Phase 5.

— End of H-07 draft correction —
