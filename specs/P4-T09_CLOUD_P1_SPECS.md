# P4-T09 — Cloud-backed P1 tools: implementation specifications ONLY

**Task:** P4-T09, WS-2 step A2-7. **Status:** SPECIFICATION ONLY — no execution code.
**Date:** 29 November 2026. **Build:** Phase 5 (P4-T124, DEFERRED). **$0 absolute.**

No Cloud Probe execution path, no dispatcher, no Cron trigger, no agent job is built
here. These five specs are the Phase 5 build input. Each spec states its Phase 5
dependencies and does **not** claim them as settled.

**Sources:** Tool Mapping §4.7 (#26–#30); API §7.5–§7.8 (targets/checks/measurements),
§10 (SSRF protection); Security Threat Model §4.1 (C-SSRF-1–C-SSRF-17) and §9.1
(T-SSRF cases); Monitoring Engine §2.13; Roadmap §5.6, §13. Safe-port list as
corrected by A-21 / H-07: cloud-allowed **80, 443, 53, 110, 143, 993, 995, 8080,
8443**. Removed from the cloud allowlist: **22, 25, 3306, 5432** (agent-only).
**465/587 DISABLED** until a test plan exists (P4-T90).

**Shared rules (all five tools)**
- Truth contract on every result: Source, Execution location, Method, Timestamp,
  Data quality, Execution state, Confidence, Error info (API §6). `probe_source`
  is `cloud-probe` for these rows, never `browser`. Unmeasured fields stay `null`.
- Incident rule (Monitoring Engine §8.2): DOWN only after **2 consecutive failures**.
  A single failed check is never an incident.
- SSRF controls per tool (C-SSRF): blocklist (localhost / private / link-local /
  metadata literals), DNS-resolution validation with per-hop re-validation,
  timeout + response-size caps, safe-port policy per C-SSRF-11 as corrected,
  per-user rate limit. The Cloud Probe is not an arbitrary URL proxy.
  Residual: M-10 DNS-rebinding prevention for HTTPS in Workers is re-graded
  Medium — the acceptance criterion reads as "SSRF *blocklist* checks pass"
  until the rebinding spike reports.
- Automatic `fetch` fallback for Cloudflare-hosted targets is **forbidden**.
- Quota: every check draws on the D1 write budget (100,000 rows/day account-wide)
  and the Workers request budget (100,000/day account-wide) via the quota manager;
  limits are configuration, never hard-coded. Final numbers wait for S-11.

---

## #26 — Website Uptime & HTTP Status

- **Check types:** `http_status` (GET/HEAD, follows redirects per #29 rules),
  `https` reachability. **Probe assignment:** Cloud Probe (flagship Phase 5
  capability). Agent path (optional, P2): intranet targets the cloud cannot reach.
- **API groups:** `monitoring_targets`, `monitoring_checks`, `monitoring_results`,
  `incidents`, `alerts`.
- **SSRF controls:** full C-SSRF set; redirect re-validation per hop; response-size
  cap; timeout (default 10 s, configurable); safe ports only.
- **Truth mapping:** method `https`; execution location `cloud-probe`; data quality
  `measured` on a completed check, `partial` on timeout-after-partial-response.
- **Honesty rules:** a browser check that cannot read a cross-origin site reports
  **BLOCKED (CORS), never DOWN**. Only the Cloud Probe or agent may report DOWN,
  and only after 2 consecutive failures. Status vocabulary: UP / DOWN / DEGRADED /
  UNKNOWN / MAINTENANCE.
- **Phase 5 dependencies:** H-01 execution path (undecided); S-1/S-2 results;
  M-10 rebinding residual. None settled here.

## #27 — SSL / TLS Checker

- **Check types:** live TLS handshake from the Cloud Probe (live certificate,
  chain, expiry); CT-log data from crt.sh (newest publicly logged certificate).
- **Probe assignment:** Cloud Probe for the live handshake; crt.sh for CT-log data.
- **API groups:** `monitoring_checks` (scheduled cert checks), `measurements`.
- **SSRF controls:** same as #26 for the handshake path; crt.sh is a fixed,
  allowlisted external service (no user-controlled URL reaches it as a fetch target).
- **Truth mapping:** method `tls_handshake` (live) / `ct_log` (CT data); execution
  location `cloud-probe`.
- **Honesty rules:** CT-log data **lags the live certificate** and the browser
  padlock is authoritative — the caveat stays in the UI. A full SSL Labs-style
  assessment is not claimed.
- **Phase 5 dependencies:** H-01; S-1 (TLS probe feasibility from the cloud).

## #28 — HTTP Headers

- **Check types:** `http_headers` — full response headers from a server-side probe.
- **Probe assignment:** Cloud Probe. **Browser limitation (stated on the card):**
  the browser cannot read cross-origin headers; the browser row is CORS-limited.
- **API groups:** `monitoring_checks` (scheduled header checks).
- **SSRF controls:** same as #26 (the header probe fetches the target).
- **Truth mapping:** method `https`; execution location `cloud-probe`.
- **Honesty rules:** a browser attempt that hits CORS reports BLOCKED, never a
  partial grade. The 6-header A–F count (#34) is the browser-visible subset; the
  server-side assessment covers the full header set.
- **Phase 5 dependencies:** H-01.

## #29 — Redirect Checker

- **Reclassification (binding):** NEEDS BACKEND. A browser can only observe
  redirects for same-origin or CORS-permitting targets; the full chain is a
  server-side capability.
- **Check types:** `redirect_chain` — full chain, every hop re-validated
  (DNS + port + blocklist) before following.
- **Probe assignment:** Cloud Probe only.
- **API groups:** `monitoring_checks`, `measurements` (full chain).
- **SSRF controls:** the strictest of the five — redirect chains are an SSRF
  vector. Per-hop: re-resolve DNS, re-check blocklist, re-check safe port,
  cap hops (max 10), cap total time, cap response size.
- **Truth mapping:** method `https`; execution location `cloud-probe`; per-hop
  results recorded with hop index; a chain that stops on a blocked hop is
  `blocked` with the hop number, never silently truncated.
- **Phase 5 dependencies:** H-01; S-1; M-10 rebinding residual (highest exposure
  here, because each hop is a new DNS resolution).

## #30 — SSL & Domain Expiry Monitor

- **Check types:** `tls_expiry` (crt.sh + live handshake), `domain_expiry` (RDAP).
- **Probe assignment:** Cloud Probe (scheduled TLS/RDAP checks).
- **API groups:** `monitoring_targets`, `monitoring_checks`, `alert_rules`
  (expiry thresholds), `alerts` (SSL Expiry, Domain Expiry alert types).
- **SSRF controls:** crt.sh and rdap.org are fixed, allowlisted services; the
  domain/IP input is validated (no fetch to a user-controlled URL).
- **Truth mapping:** method `ct_log` / `rdap` / `tls_handshake`; execution location
  `cloud-probe`.
- **Honesty rules:** days-left is computed from the source's own dates; CT/RDAP
  lag is disclosed on the card. Alert thresholds are user-configured; persistent
  monitoring is the scheduler's job, not a browser timer.
- **Phase 5 dependencies:** H-01; S-1.

---

## Dependency table

| Spec | Blocking decision / spike | Status |
|---|---|---|
| #26–#30 (all) | H-01 execution path | OPEN (decision paper, WS-4 A4-1) |
| #26, #27, #29, #30 | S-1 cloud TCP/TLS feasibility | BLOCKED — MEASUREMENT (P4-T113) |
| #26–#30 | S-2 (supporting spike) | BLOCKED — MEASUREMENT |
| #26, #29 | M-10 DNS rebinding residual | OPEN, re-graded Medium |
| #26–#30 | S-11 quota measurement (final numbers) | BLOCKED — MEASUREMENT (P4-T111) |
| #26–#30 | Safe ports 465/587 | DISABLED until test plan (P4-T90) |

No test in this wave claims PASS for these specs (T-P1/T-TH/T-RG are PLANNED, NOT
RUN). Execution tests belong to Phase 5 acceptance (T-HD-01/T-HD-02 SSRF cases).
