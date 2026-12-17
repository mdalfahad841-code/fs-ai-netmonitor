# P4-T11 — Measurement Truth System (Stored) Spec

**Task:** P4-T11 (READY — verified in `PHASE4_EXECUTION_REGISTER.md` §1)
**Date:** 29 November 2026
**Wave:** A1 (core platform specs), Phase 4 READY-list execution
**Status:** DESIGN SPECIFICATION ONLY. No result stored, no endpoint built, no production change.
**Authorization:** Owner approval 28 Nov 2026 (Sections A/B/D/E) + owner instruction "START PHASE 4", 29 Nov 2026 (G-7 hold superseded for start only; answers none of the 57 mandatory decisions).
**Sources:** Phase 3 Database Design §6.7, §7.2–§7.6, §8; Phase 3 API Specification §6; Phase 3 Monitoring Engine §3; Phase 2.1 verdict O1/O7 (via DB §7.2/§7.5); Phase 4 Test and Acceptance Plan B.2 (T-TH-01–T-TH-06).
**Resource/cost impact:** $0 — documentation/design work only. Binding free-tier limits (design constraints, not targets): Workers 100,000 requests/day (account-wide); D1 100,000 rows written/day (account-wide); D1 500 MB per database; Workers AI 10,000 Neurons/day (this work consumes 0 Neurons — no model call).

---

## 0. The rule in one sentence

Every `monitoring_results` row carries 8 truth fields (Source, Execution location, Method, Timestamp, Data quality, Execution state, Confidence, Error info) with values from the specified vocabularies only — and no measurement is ever stored or displayed under a label it did not earn.

---

## 1. The 8 truth fields on every `monitoring_results` row

The Blueprint §6 four fields (Source, Method, Data quality, Execution state) plus the four the Phase 3 brief adds (Execution location, Timestamp, Confidence, Error info). The demo's truth lines carry 4 fields; **storage carries all 8**. A result without those fields cannot be inserted (DB §8).

| # | Field | Column(s) | Values / format | Rule |
|---|---|---|---|---|
| 1 | **Source** | `probe_source` | `browser` \| `cloud_probe` \| `local_agent` \| `external_probe` \| `local_calculation` | Where the measurement came from. (Blueprint §6 field A.) |
| 2 | **Execution location** | `execution_location` | `browser` \| `cloud_probe` \| `local_agent` \| `external_probe` | Where it actually executed. Differs from `probe_source` when a cloud worker calls an external service (source `external_probe`, location `cloud_probe`). Engine §3 renders it more precisely (`browser` \| `cloud` \| `agent:<agent_id>` \| `external:<provider>` \| `local`) — the stored column uses the DB §6.7 vocabulary; the agent/provider precision is carried in `agent_id` and `value_json`/`details` where present. |
| 3 | **Method** | `method` | `https` \| `http` \| `dns_over_https` \| `icmp` \| `tcp_connect` \| `tls_handshake` \| `snmp` \| `resource_timing` \| `webrtc_ice` \| `local_os_metric` \| `ct_log` \| `rdap` \| `globalping` | The method actually used. **Never `icmp` for an HTTPS timing** (§2). |
| 4 | **Timestamp** | `measured_at` | Integer epoch ms | When measured, not when stored. Distinct from `created_at` (when the row was stored) — agent results arrive after execution. Engine §3 stores both probe-measured time and cloud receipt time; the UI shows the probe time. |
| 5 | **Data quality** | `data_quality` | `MEASURED` \| `ESTIMATED` \| `INFERRED` \| `DEMO` \| `STALE` | `ESTIMATED` only where the method genuinely estimates (e.g. browser `navigator.connection` hints); `INFERRED` only where a value is derived from another measurement and labelled as such; `DEMO` only for sample data (never in production results — §4); `STALE` for results past their freshness window. |
| 6 | **Execution state** | `execution_state` | `SUCCESS` \| `PARTIAL` \| `FAILED` \| `TIMEOUT` \| `BLOCKED` \| `PERMISSION_REQUIRED` \| `AGENT_OFFLINE` \| `RATE_LIMITED` \| `NOT_SUPPORTED` | `PARTIAL` = some sub-measurements succeeded (e.g. 3 of 4 resolvers answered). `BLOCKED` = CORS / policy block (never relabelled as DOWN). |
| 7 | **Confidence** | `confidence` | `high` \| `medium` \| `low` \| `none` | Per-check-type rule (§3): 10+ samples with a defined method → `high`; 2–9 samples → `medium`; 1 sample or an inferred value → `low`; any failed run → `none`. The rule is fixed per `check_type` and is not negotiable per request. Engine §3 adds a one-line reason (e.g. ICMP loss over 4 packets = `low`, "only 4 samples"; HTTPS RTT median of 10 = `high`) — the reason is carried in the row's `value_json`/display context, not as a separate column. |
| 8 | **Error info** | `error_code` + `error_message` | `error_code`: nullable machine code (`FETCH_TIMEOUT`, `DNS_NXDOMAIN`, `CORS_BLOCKED`, `AGENT_OFFLINE`, `RATE_LIMITED`, `UPSTREAM_ERROR`, `DNS_RESOLUTION_FAILED`, `CONNECTION_REFUSED`, `TLS_CERT_EXPIRED`, `JOB_REJECTED_SCOPE`, …). `error_message`: nullable human-readable detail. | Null on success. Never contains secrets, credentials, stack traces, or full response bodies. |

**Validation rule:** rows that fail validation of any of these fields are rejected at insert (DB §8). There is no code path that inserts a measurement without them. The API returns them with exactly these names (API §6).

**Rendering rule (Engine §3, kept):** every result shown in the UI carries its truth fields (the demo's `truthHTML(source, method, quality, state)` extended to the 8-field form). A result without its truth fields is a UI bug.

**Health-score rule (unchanged, Engine §3):** no arbitrary universal health score is computed from these fields. Component labels (Excellent/Good/Fair/Poor/Offline/Unknown) with disclosed thresholds and listed reasons are the only roll-up, per the consolidation architecture §4.

---

## 2. Honesty rules (hard rules — a violation is a standing-rule violation)

### 2.1 No browser HTTPS RTT stored or displayed as ICMP

- An HTTPS timing is **never** returned or stored with `method: "icmp"` (API §6; DB §6.7; Engine §3). A browser resource-timing result is never returned as packet capture.
- The Ping Test tool (#3) is labelled "(HTTPS RTT)" in the UI; its result is never labelled ICMP (T-TH-02).

### 2.2 No failed-probe share stored or displayed as packet loss

- HTTPS probe-failure ratio is stored and returned under the field name `failed_probes`, **never** `packet_loss`, unless `method = 'icmp'` (API §6; DB §7.2 tool #9; Phase 2.1 verdict O1/O7).
- A `packet_loss` alert fires **only** from ICMP agent measurements (DB §7.5). An HTTPS probe-failure ratio never fires a `packet_loss` alert; it fires `service_degradation`.
- Tool #9 is named 'Jitter & Failed Probes' (B-DOC2); its stored value is the HTTPS probe-failure ratio; the column/field name is `failed_probes` unless `method = 'icmp'`.

### 2.3 No simulated / sample value stored as real

- `data_quality: "DEMO"` is **never** returned by a production endpoint (API §6) and **never** inserted by production code paths (DB §6.7). The column exists so that any seeded/demo dataset is unmistakable.
- No simulated, sampled, or placeholder value is stored with `data_quality: "MEASURED"`. A value that was estimated or inferred carries `ESTIMATED` / `INFERRED` and the confidence that follows (§3).
- Wi-Fi survey browser hints are `ESTIMATED`, never stored as a survey (DB §7.2 tool #25).

### 2.4 Unknown values stay unknown

- A field that was not measured is `null`, **never `0`** and never an invented value (API §6; T-TH-05). Examples: a blocked check's `latency_ms` is `null`; a failed run's value fields are `null`.
- `success_count < sample_count` is a partial result, never silently a success (DB §6.7).
- A failed probe still returns `200 OK` at the HTTP layer with the truth contract in the body — the HTTP status describes the API call, the truth contract describes the measurement. Only API-level failures (auth, validation, rate limit) use 4xx/5xx (API §6).

### 2.5 Method compatibility

- A check whose `probe_source` is not in the compatibility matrix (DB §7.3) is rejected at creation with `422 VALIDATION_ERROR`. ICMP, traceroute, SNMP and PCAP can only ever be agent rows.
- A valid signature with a truth-contract violation (e.g. `method: "icmp"` on a check whose type is `https_rtt`) returns `422` and the result is **not stored** (API §11.4).

---

## 3. Confidence rules (per check type — API §6)

Fixed per `check_type`, not negotiable per request:

| Samples / condition | Confidence |
|---|---|
| 10+ samples with a defined method | `high` |
| 2–9 samples | `medium` |
| 1 sample, or an inferred value | `low` |
| Any failed run | `none` |

Derived from sample count, method, and freshness (Engine §3): e.g. ICMP loss over 4 packets = `low`, "only 4 samples"; HTTPS RTT median of 10 = `high`. The AI rule engine consumes this field (Blueprint §15 evidence model); the UI shows it where a number could mislead.

---

## 4. Capability labels (per tool / execution path)

Every tool and every execution path carries exactly one capability label (DB §7.2; Tool Mapping §6). The label is shown in the directory from Phase 4 onward, per execution path (Roadmap §13), and is never upgraded by assumption.

| Label | Meaning | Examples (DB §7.2) |
|---|---|---|
| **REAL** | Browser- or cloud-executable now, honest measurement | #1 Diagnostics suite (composite), #3 Ping (HTTPS RTT), #7 Speed Test, #8 Bufferbloat, #9 Jitter & Failed Probes, #10 Connection Stability, #11–#14 DNS/IP, #17 WHOIS/RDAP, #26 Website Uptime, #27 SSL/TLS, #28 HTTP Headers, #30 SSL & Domain Expiry, #31–#35 security browser rows, #39–#41 global (external probe), #42 Live Multi-target |
| **LOCAL** | Pure local computation / knowledge, no measurement, no backend | #2 Fix Guide (knowledge base), #15 Subnet Calculator, #16 IPv6 Calculator, #20 MAC Vendor Lookup (local OUI table; an unknown OUI is reported as "not in table", never invented) |
| **NEEDS AGENT** | Only an enrolled Local Agent can run it | #4 Traceroute/MTR, #5 MTU, #18 Port Scanner (scope-gated), #19 Device Monitoring & Network Discovery, #21 SNMP, #22 Sensor-based Monitoring, #23 Packet Analysis (metadata only), #24 Bandwidth Monitor, #25 Wi-Fi Analyzer, #36 DNS Leak Test, #38 Network Exposure Check |
| **NEEDS BACKEND** | Needs the cloud probe / backend; not browser-executable | #29 Redirect Checker (cloud probe only), #43 Monitoring Scheduler (the scheduler is `monitoring_schedules` + the dispatcher, not a check) |
| **UNSUPPORTED** | Cannot run from any web page; no verdict ever stored | #6 Auto-fix (Windows app pointer only — **the 43rd tool; never dropped**); #37 Malware URL Check (**DISABLED** until a trustworthy threat-intelligence source exists — no check row, no result row, no verdict is ever stored) |

**Count check (DB §7.2):** 43 tools mapped; 2 with no check row by design (Fix Guide, Auto-fix — guidance/explainer), 2 local calculators with no row, 1 disabled (Malware URL Check), 1 on-demand-only (WebRTC Leak Test), 1 on-demand-only (IP Lookup). Nothing is missing and nothing is silently dropped.

**Label rules:**
- A tool's label is per execution path, not per tool name: the same tool can be REAL from the browser and NEEDS AGENT for its ICMP half. The directory shows the honest label per path.
- A NEEDS AGENT tool with no agent online is labelled with its honest failure state (`AGENT_OFFLINE`), never as a measured result.
- An UNSUPPORTED tool is never presented as runnable, and never produces a stored row.

---

## 5. Storage mapping (which tools write rows)

From DB §7.2 (summary; the table is authoritative):

- **Result row written:** every REAL tool with a `check_type` (recurring or on-demand-stored), every NEEDS AGENT tool (agent rows), NEEDS BACKEND #29, and the Diagnostics suite (#1: one row per sub-probe, sharing one `run_id`).
- **No result row:** LOCAL tools (#2, #15, #16, #20); Auto-fix (#6); Malware URL Check (#37, disabled); WebRTC Leak Test (#31, on-demand only); IP Lookup (#14, on-demand only — a recurring variant uses `http_status` against the IP-intelligence endpoint); Monitoring Scheduler (#43 — the scheduler is not a check).
- **Composite runs:** the Diagnostics suite writes one row per sub-probe sharing one `run_id` (DB §6.7). Agent sub-probes attach as separate agent jobs under the same `run_id`.
- **Quick Tools (no account):** results are returned to the caller and **never inserted into any table** (DB §4.6; API §7.8).

---

## 6. Test specifications: T-TH-01–T-TH-06 (Test Plan B.2)

**Status: PLANNED, NOT RUN. 0 PASS claims.**

| ID | What is tested | How | Pass / fail rule | Evidence recorded |
|---|---|---|---|---|
| T-TH-01 | All 8 truth fields present on every stored result | Inspect a stored `monitoring_results` row from each P1 browser tool | PASS iff Source, Execution location, Method, Timestamp, Data quality, Execution state, Confidence, Error info are all present with values from the specified vocabularies only | Row JSON per tool |
| T-TH-02 | HTTPS timing is never `method: "icmp"` | Submit/inspect an HTTPS RTT result; grep the stored row and the API response | PASS iff `method` is `https` (or the method actually used) in every case; any `icmp` label on an HTTPS measurement is a FAIL | Row + response JSON |
| T-TH-03 | Failed-probe share is never `packet_loss` | Inspect #9 browser results and any alert derived from them | PASS iff the field is `failed_probes`; a `packet_loss` alert fires only from ICMP agent measurements | Field names in row, response, and alert |
| T-TH-04 | `DEMO` never returned by a production endpoint | Call every production endpoint in the isolated workspace with demo data present in fixtures | PASS iff no response carries `data_quality: "DEMO"` | Response bodies |
| T-TH-05 | Unknown values stay unknown | Inspect results for unmeasured fields (e.g. a blocked check's latency) | PASS iff unmeasured fields are `null`, never `0` or an invented value | Row JSON |
| T-TH-06 | Confidence rules applied per check type | Results with 10+ samples, 2–9 samples, 1 sample, and failed runs | PASS iff confidence is `high` / `medium` / `low` / `none` respectively, per the fixed per-`check_type` rule (API §6) | Sample counts + confidence per row |

---

## 7. Open points

| ID | Point | Blocking decision / spike | Status |
|---|---|---|---|
| — | None outstanding in this spec. The truth vocabularies, honesty rules, and capability labels are all fixed by the cited Phase 3 sources. | — | — |
| M-02 (cross-ref) | The agent-result duplicate code (200 vs 409) affects whether a duplicate submission stores a second row; the truth contract itself is unaffected — a duplicate stores nothing either way | M-02 (P4-T01 §7) | OPEN — recorded in P4-T01, not settled here |

---

## Traceability table

| Spec clause | Source section | Test ID |
|---|---|---|
| §1 field 1 (Source) | DB §8; API §6; Engine §3 | T-TH-01 |
| §1 field 2 (Execution location) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01 |
| §1 field 3 (Method) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01, T-TH-02 |
| §1 field 4 (Timestamp) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01 |
| §1 field 5 (Data quality) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01, T-TH-04 |
| §1 field 6 (Execution state) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01 |
| §1 field 7 (Confidence) | DB §8; API §6; Engine §3 | T-TH-01, T-TH-06 |
| §1 field 8 (Error info) | DB §8; DB §6.7; API §6; Engine §3 | T-TH-01 |
| §2.1 HTTPS RTT never ICMP | API §6; DB §6.7; Engine §3 | T-TH-02 |
| §2.2 failed-probe share never packet loss | API §6; DB §7.2 (#9), §7.5 | T-TH-03 |
| §2.3 no simulated value stored as real | API §6; DB §6.7 | T-TH-04 |
| §2.4 unknown stays unknown | API §6; DB §6.7 | T-TH-05 |
| §2.5 method compatibility | DB §7.3; API §11.4 | T-TH-02 |
| §3 confidence rules | API §6; Engine §3 | T-TH-06 |
| §4 capability labels | DB §7.2; Tool Mapping §6 | T-TH-01 (per tool) |
| §5 storage mapping | DB §7.2; DB §4.6 | T-TH-01 |

---

## Sources read (29 Nov 2026)

- Phase 3 Database Design §6.7, §7.2–§7.6, §8.
- Phase 3 API Specification §6, §7.8, §7.10, §11.4.
- Phase 3 Monitoring Engine §3, §4.5.
- Phase 4 Test and Acceptance Plan B.2 (T-TH-01–T-TH-06); Phase 4 Execution Register P4-T11.
