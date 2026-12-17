# P4-T09 — Persistent monitoring + scheduler: specifications ONLY

**Task:** P4-T09, WS-2 step A2-8. **Status:** SPECIFICATION ONLY — no scheduler code,
no dispatcher, no Cron trigger, no job row created anywhere. **Build:** Phase 5
(P4-T124, DEFERRED). **Date:** 29 November 2026. **$0 absolute.**

**Sources:** Tool Mapping §4.10 (#42–#43); Monitoring Engine §4 (scheduler design),
§5 (job lifecycle), §7 (quota-aware throttling); API §11.3 (job retries),
§7.7–§7.8; Roadmap §5.6 ("No scheduled/cloud monitoring — that is Phase 5; a
'check' in Phase 4 is a configuration, not a running job") and §13 ("#43 exists
only once the scheduler exists, i.e. Phase 5, not Phase 4").

---

## #42 — Live Multi-target Monitoring: two forms, one name, different truth

The UI must **always say which form is running**. The two forms are never merged
into one result.

### Session form — BUILT in this wave (browser only)

- Source = Browser. Re-probes every 30 s **while the page is open**; stops when
  the tab closes. No persistence, no background execution.
- A fetch failure is reported as **"unreachable from this browser"**, never
  "DOWN" — a browser failure can be CORS, not a down target. Only the Cloud
  Probe or agent may report DOWN.
- UP/DOWN transitions in the session form raise a session toast only; no
  persistent alert, no incident row (those need the backend).
- Location in this build: `frontend/assets/tools.js` (`NM.live42*`) and the
  Module 11 tool card `#42`.

### Persistent form — SPECIFICATION ONLY (Phase 5)

- Source = Cloud Probe / Local Agent. Runs on the scheduler, survives the
  browser closing. Targets and checks live in `monitoring_targets` /
  `monitoring_checks`; results in `monitoring_results`; incidents in `incidents`;
  alerts in `alerts`.
- Incident rule: DOWN only after **2 consecutive failures** (Monitoring Engine
  §8.2). UP/DOWN transitions raise alerts + toast + AI handoff.
- Same SSRF regime as #26 for cloud targets; agent targets follow the
  authorised-scope store.
- Quota: every scheduled check draws on the D1 write budget via the quota
  manager; per-user fair use applies; limits are configuration, never hard-coded.

---

## #43 — Monitoring Scheduler: dispatcher design as specified

One global dispatcher. **No per-target Cron Trigger, ever.**

- **Due-job batching:** one tick reads due jobs via an indexed query
  (`monitoring_schedules.next_run_at`), batches them, dispatches.
- **Indexed queries:** the due-job query and the per-user usage query are indexed;
  an unindexed scan at scale is a free-tier failure (D1Cap §6).
- **Retention + aggregation:** raw results age into hourly aggregates (90 days)
  and daily summaries (365 days) per the retention design (raw 7 days initially;
  14-day upgrade needs S-10 + a new owner approval).
- **Duplicate suppression:** idempotency per API §12 (200 same-request / 409
  conflicting-request); agent results idempotent on the job's `idempotency_key`
  (M-02 open: 200 vs 409 for duplicate agent results — recorded, not settled).
- **Per-user fair use:** the quota manager governs per-user and per-org budgets;
  the scheduler is the quota enforcement point.
- **Global usage monitoring:** the dispatcher watches account-wide usage
  (Workers requests, D1 rows written) and throttles before the free tier is hit.
- **Emergency throttling:** the quota ladder (warn 70% → throttle 85% → pause
  100%) applies to scheduled jobs first; non-critical jobs throttle before
  critical ones.
- **Job retries:** fixed schedule 30 s / 2 min / 5 min (API §11.3 as corrected;
  the exponential-backoff wording in API §11.3 / C-DOS-3 is a documentation
  correction, M-04).
- **Missed runs:** a run that never executes is recorded (see open gap L-08).

---

## Open gaps — listed, not resolved

| Gap | What is open | Source |
|---|---|---|
| H-01 | Cloud-probe execution path (dispatcher inline `fetch` vs Queues vs service binding) — no mechanism chosen | Hardening H-01; decision paper WS-4 A4-1 |
| M-06 | Atomic dispatch + idempotency-key derivation — three versions on record | Hardening M-06 |
| M-07 | Quota read path — hourly snapshots cannot drive per-tick throttling; live per-org counter + named global aggregator + staleness window undefined | Hardening M-07; T-HD-05 |
| L-06 | Dispatch ordering — oldest-first vs round-robin | Open-Issues L-06 |
| L-07 | Dispatcher index mismatch | Open-Issues L-07 |
| L-08 | Missed-run record — what is stored when a run never executes | Open-Issues L-08 |
| S-5 | Dispatcher batch size | BLOCKED — MEASUREMENT (P4-T113) |

Additional dependencies: S-11 (final quota numbers), S-1 (cloud feasibility),
the FK deletion matrix (G-3, no migration without it), and the H-01 decision.
No test in this wave claims PASS for these specs. Scheduler behaviour is tested
in Phase 5 acceptance, not here.
