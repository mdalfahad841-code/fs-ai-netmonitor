# Wave C — Build log (frontend, isolated workspace only)

**Date:** 29 November 2026. **Tasks:** P4-T09, P4-T10, P4-T16.
**Location:** `~/workspace/fs-ai-netmonitor-phase4/frontend/` (static frontend) +
`~/workspace/fs-ai-netmonitor-phase4/specs/` (A2-7 / A2-8 specs).
**No production file, route, API, database, auth, Cloudflare project, deploy, DNS,
account, email, or spike was touched. $0 spent.**

## Files

| File | Lines | What |
|---|---|---|
| `frontend/index.html` | 250 | Shell: pre-paint theme script, 14 views, top strip + search, sidebar, mobile bottom nav, exact footer |
| `frontend/assets/styles.css` | 150 | Deep Navy/Graphite + Marcelo blue #1C5FD6; light/dark via `[data-theme]`; breakpoints ≤1023px (hidden-sidebar band) and ≤680px; `prefers-reduced-motion` |
| `frontend/assets/i18n.js` | 71 | EN/BN dictionary (shell + tool titles/descriptions + buttons + verdicts + settings) |
| `frontend/assets/router-data.js` | 57 | P4-T16: 44-brand router login lookup table (factory defaults only) |
| `frontend/assets/tools.js` | 1,072 | P1 browser tools A2-1..A2-6, A2-9 Engine A, #42 session form, truth contract, session store, Fix Guide data |
| `frontend/assets/app.js` | 729 | Shell: routing, i18n apply, theme, search, tool mounting, Command Center aggregation, AI view, settings |
| `specs/P4-T09_CLOUD_P1_SPECS.md` | 130 | A2-7: #26–#30 specs only |
| `specs/P4-T09_PERSISTENT_MONITORING_SPECS.md` | 90 | A2-8: #42 persistent form + #43 scheduler specs only |

## Verification performed in this wave (29 Nov 2026)

1. **Syntax:** `node --check` on all five JS files — all OK.
2. **Pure-logic harness** (`/tmp/nm-test.js`, Node vm with DOM stubs): **42/42 PASS** —
   subnet /24, /31, /8; IPv6 /32; OUI known/unknown/short/locally-administered;
   bufferbloat grades A/C/F; security-header grades A/F; confidence 10+/5/1/failed;
   truth contract 8 fields + `probe_source: browser` + null error_info; truth HTML
   8 rows; Fix Guide 11 items + matched highlighting; router table 44 brands, all
   with valid gateway IPs; Engine A no-evidence → "Insufficient evidence",
   0 Neurons; with-evidence speed answer cites measured values; root-cause
   auto-trigger (>180 ms and >2.2× baseline) fires.
3. **Footer (T-RG-02, static):** exactly one `©` in `index.html`; text exactly
   `© 2026 FS AI`; only `FS AI` linked to `https://fs-ai-5w5.pages.dev`, new tab;
   no "All rights reserved" anywhere in the frontend.
4. **Regression grep (T-RG-01, static + code-path):** `healthScore` 0 matches;
   `packet_loss` 0 matches (the field is named `failed_probes` everywhere);
   "packet loss" appears only in explanatory "is not IP packet loss" sentences
   and one binding-constraint comment — no label, no alert, no field. No fetch
   on page load; `setInterval` only inside user-started Stability (#10) and
   Live Monitoring session form (#42); no auto-probe, no online/offline
   connection-drop logic. Pre-paint theme script present in `<head>`.
5. **Tool inventory:** all 30 P1 numbers present in `app.js` TOOL_DEFS
   (1,2,3,7,8,9,10,11,12,13,14,15,16,17,20,26,27,28,29,30,31,32,33,34,35,39,
   40,41,42,43); all 13 non-P1 tools present as honest cards
   (4,5,6,18,19,21,22,23,24,25,36,37,38); router lookup is an extra card
   (num 0, P4-T16). No duplicate tool element IDs. All 14 view sections present.
6. **Local serve:** `python3 -m http.server` — index.html, styles.css, tools.js,
   app.js, i18n.js, router-data.js all HTTP 200.
7. **Endpoint reachability from this sandbox (curl, 29 Nov 2026)** — evidence for
   the per-tool run/failure records, NOT tool PASS claims:
   speed.cloudflare.com/__down 200 · cdn-cgi/trace 200 · dns.google 200 ·
   cloudflare-dns.com 200 · dns.quad9.net **505** (both attempts; sandbox curl —
   tool records PARTIAL on failure) · dns.adguard.com **400** (both attempts;
   same note) · ipwho.is 200 · rdap.org 302 → 200 after follow-redirects ·
   crt.sh 000 then **200** on retry (slow first attempt) · ipv6.google.com 204 ·
   GitHub/Cloudflare/OpenAI/Discord status feeds all 200 · api.globalping.io
   POST 000 (timeout) but GET 405 (host reachable — POST 000 was a timeout, not
   a block). The tools handle every one of these states honestly (PARTIAL /
   FAILED / BLOCKED / RATE LIMITED); nothing is fabricated when an endpoint
   does not answer.

## NOT verified in this wave (stated plainly, not claimed)

- **Live browser render at 360/768/1024/1440px (T-RG-03):** no browser tool is
  available to this subagent. Responsive rules were verified statically only
  (media queries at 1023px/680px/1440px, sidebar hidden ≤1023px, bottom nav
  shown ≤1023px, grids collapse to 1 column ≤680px). T-RG-03 stays PLANNED,
  NOT RUN — needs a live-browser check by the parent.
- **Live in-browser tool runs (T-P1-01..T-P1-10, T-TH-01..T-TH-06):** PLANNED,
  NOT RUN. The endpoint table above is sandbox curl reachability, not browser
  tool runs. The owner's live-network phone check (M-16) is still outstanding.
- **EN/BN gap G-1:** shell strings, tool titles/descriptions, buttons, verdicts
  and Fix Guide titles/"when" lines ship in EN+BN. Fix Guide step bodies are
  English with a Bangla title/summary per item; full Bangla step bodies are a
  follow-up, not claimed as done.

## Design decisions recorded

- **All Tools view is a directory, not duplicate live cards:** duplicating tool
  cards would duplicate element IDs (`tool-*`, `pingHost`, …) and break
  `getElementById` wiring. Each directory entry jumps to the tool in its module view.
- **#26–#30 are spec-only cards** per A2-7 (no execution code), even though the
  demo had browser one-offs for #27/#30 — the task instruction governs.
- **#42 session form is built; persistent form is spec-only** per A2-8.
- **Per-user Globalping cap 50/day/user is recorded as PROPOSED** in Settings
  and in the #39/#40 card copy — never hard-coded (quota-manager config design).
- **Router lookup opens the router's own IP only** (`http://<gateway>` in a new
  tab); the app has no password field and sends nothing.

---

# Wave 3B — Frontend completion (29 Nov 2026, this wave)

**Tasks attempted:** P4-T09, P4-T10 (completion + live-browser verification),
P4-T16 (router-lookup mount — bug found and fixed in its mount code only),
plus the documented READY-audit §7.5 follow-up (Fix Guide Bangla step bodies —
not a numbered register task, labelled as such). P4-T11 (truth contract) is
already implemented in the frontend code and was exercised live (truth block
present on every run result, including failures). No backend, register, source
doc, production file, deploy, spike, account, or token was touched. $0 spent.

## Files changed (all under `frontend/`)

| File | Lines before → after | What changed |
|---|---|---|
| `assets/tools.js` | 1072 → 1120 | `bnSteps` (Bangla step bodies, 11/11 entries, same step count, same meaning, simple Bangla) + `fixGuideHTML` renders `bnSteps` + Bangla authbox when lang is bn; `runDiagnostics` no longer pushes a duplicate `noConn` matched fix (speed branch now guards like the jitter branch) |
| `assets/app.js` | 729 → 732 | Router-lookup mount fix (see below); speed-plan input captured from its own row (same detached-mount cause); #30 card gains the decided D-RULE-1 / FK-34 / FK-40 RESTRICT note; session report gains the decided A-16 narrow wording (both branches) |
| `assets/i18n.js` | 71 → 72 | Header comment: gap G-1 closed (was the only change) |
| `index.html` | 250 → 251 | Inline SVG data-URI favicon (blue square, white N) — silences the only console error (favicon.ico 404) with no network request |
| `BUILD_LOG.md` | 89 → (this section) | This Wave 3B record |

## Bug found by the live-browser run — boot crash (pre-existing, Wave C code)

- **Symptom:** `App.boot` threw `TypeError: Cannot read properties of null
  (reading 'addEventListener')` at the router-lookup mount
  (`NM.$("routerSearch")`), aborting `renderAllTools` mid-way. Only 18 of 44
  tool cards mounted (diagnostics 6, performance 4, ipdns 7, discovery 1);
  device, packet, webmon, security, global and analytics mounted 0. Boot never
  finished: no search init, no AI init, no settings init, no routing. The page
  *looked* fine because the dashboard view is `on` in the static HTML — the
  failure was invisible to every static check Wave C ran.
- **Root cause:** `App.toolCard` calls `def.mount(body)` while the card is
  still detached from the document, so `document.getElementById` returns null
  for any input created inside the card. Only the router-lookup mount used an
  unguarded `NM.$(...)` at mount time.
- **Fix:** `row.querySelector("#routerSearch")` in the router-lookup mount;
  same pattern applied to the speed-plan input (`planRow.querySelector`), whose
  `syncPlan()` call at mount time silently skipped prefilling a saved plan.
  All other mount-time `NM.$(...)` uses were audited: every remaining one is
  inside a click/run handler (post-attach) or guarded — no further instance.
- **Proof:** clean-load re-run after the fix mounts 44/44 tools, 0 exceptions,
  0 console errors (see verification below).

## Gap G-1 closed — Fix Guide step bodies in Bangla

- All 11 `FIX_GUIDE` entries now carry `bnSteps`: same number of steps as the
  English `steps`, same meaning, simple Bangla; technical terms, numbers, IPs
  and menu paths kept as-is. The trailing authbox ("What no web page can do
  for you") also ships in Bangla. Verified by harness (`/tmp/nm-bn-check.js`,
  Node vm with DOM stubs): 11/11 parity, every Bangla step contains Bengali
  script, EN render contains the English bodies, BN render contains no English
  step body, 11 fixitems in both languages. Verified live in the browser too
  (lang toggle → Fix Guide shows Bangla steps/titles, no English step body).

## Decided rules reflected where they surface (OWNER_RESPONSES_57.md)

- **D-RULE-1 (a) + FK-34 + FK-40 = RESTRICT** — added to the #30 (SSL & Domain
  Expiry Monitor) card, the one frontend surface that mentions alert
  thresholds: deleting a target/check a rule is scoped to is blocked; the rule
  must be retargeted or deleted first; a null scope is the widest scope (all
  targets / all checks of a type), never "no scope".
- **A-16 (a) narrow wording** — added to the Analytics session report (both
  the empty and the filled branch): the browser keeps nothing past the tab, so
  no eviction rule applies here; the agent's local-store rule protects only
  diagnostic evidence of an unresolved incident. A-16 has no other frontend
  surface (agent local stores are Phase 5 agent scope) — no UI was invented
  for it.

## Live-browser verification (T-RG-03 + T-P1/T-TH) — RUN, not assumed

Tooling found already on this machine (nothing installed, nothing downloaded):
cached Playwright Chromium 159.0.8154.6
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) + Node v24
(global WebSocket). Driven over CDP with a pure-Node script (no npm package):
frontend served on `http://127.0.0.1:8123`, headless Chrome
`--remote-debugging-port=9222`. Screenshots in `/tmp/nm-shots/`
(`w360/w768/w1024/w1440-dashboard.png`, `w360-bn-fixguide-diagnostics.png`,
`w1440-after-diag.png`); driver `/tmp/nm-cdp.cjs`, full JSON output
`/tmp/nm-cdp-out2.json`. Results:

1. **Clean load:** 0 console errors, 0 exceptions (after the boot fix; the
   first driver run still showed the pre-fix exception because the reused
   browser profile served the cached pre-fix `app.js` — re-run with a fresh
   profile + cache-buster `?v=3b` proves the exception is gone). 44/44 tools
   mounted, 14/14 views, tool numbers 0–43 complete, 0 duplicate element IDs
   in the live DOM. Footer exactly `© 2026 FS AI`, one ©, only `FS AI` linked
   to `https://fs-ai-5w5.pages.dev`.
2. **T-RG-03 responsive (RUN, PASS):** 360px — no overflow, sidebar `none`,
   bottom nav `flex`, single-column KPIs (screenshot viewed, clean);
   768px — no overflow, sidebar `none`, bottom nav `flex`; 1024px — no
   overflow, sidebar `block`, bottom nav `none` (1024 is above the ≤1023px
   hidden-sidebar band — the boundary behaves as specified); 1440px — no
   overflow, sidebar `block`. `scrollWidth ≤ innerWidth` at all four widths.
3. **T-P1 local tools (RUN, PASS):** Subnet 192.168.1.0/24 → network
   192.168.1.0, broadcast 192.168.1.255, 254 usable hosts + truth block;
   MAC 3C:7A:9F:12:34:56 → TP-Link + truth block; IPv6 2001:db8::/32 →
   ≈2^96 addresses, 4,294,967,296 /64 subnets + truth block.
4. **T-P1 network tools (RUN, honest FAILED — sandbox limit, not app
   failure):** Ping (HTTPS RTT ×10 to cloudflare.com) and DNS lookup
   (example.com via DoH) both failed in headless Chrome with
   `net::ERR_TUNNEL_CONNECTION_FAILED` — this sandbox's proxy blocks the
   browser's external fetches (shell curl reaches the same endpoints fine).
   The app behaved exactly as designed: "every probe timed out or was
   rejected. Nothing was guessed instead." + truth block with `error_info`.
   The full diagnostics run returned verdict "bad" (no replies), matched fix
   `noConn` (deduped), truth block present, in 3.4 s. **The live-network
   SUCCESS path for ping / DNS / speed / Globalping / DoH / status feeds was
   NOT observed from this sandbox and is not claimed.** That is precisely what
   M-16 (owner's phone check on his own network) closes.
5. **T-TH truth / Engine A (RUN, PASS):** Engine A with no evidence returns
   "Insufficient evidence" + 0 Neurons, as specified. Every run result
   (including failures) carries the truth details block.
6. **#35 authorisation checkbox (RUN, PASS):** Subdomain Discovery without
   the tick refuses with "Tick the authorization box first…" — enforced in
   code and live.
7. **EN/BN toggle (RUN, PASS):** Bangla Fix Guide renders Bangla steps and
   titles with no English step body; D-RULE-1 note present on #30; A-16 note
   present in the session report.

## Static verification (re-run after all edits)

- `node --check` on all four JS files — all OK.
- `healthScore` 0 matches; `packet_loss` 0 matches; `©` count in
  `index.html` = 1; "All rights reserved" 0 matches; duplicate HTML ids 0;
  duplicate tool ids 0; `bnSteps` entries 11; D-RULE-1 mention 1; A-16
  mentions 2 (both session-report branches).
- Final smoke load after the favicon change: 44 tools, 14 views, 1 ©,
  0 exceptions, 0 console errors.

## Status (stated plainly)

- **P4-T09 / P4-T10: code COMPLETE, but still PARTIAL as a verified whole —
  narrowed to exactly one item.** Everything the tasks require is built and
  live-verified in a real browser (render at 4 widths incl. the ≤1023px band,
  all 44 tools mounted, local tools returning correct measured values, truth
  contract on every result, honesty/failure paths, EN/BN incl. full Bangla Fix
  Guide, #35 enforcement, footer, no healthScore/packet_loss). The single
  remaining unverified item is the **live-network SUCCESS path** of the
  network tools (ping, DNS, speed, Globalping, status feeds) — this sandbox's
  proxy blocks headless Chrome's external fetches, so no success result could
  be observed here. **M-16 (owner's live-network phone check) is the remaining
  live closer.** No other live check is outstanding for the frontend.
- **Not done / not attempted:** anything backend (Wave 3A), register edits,
  source-doc edits, deploys, spikes, accounts, tokens — all out of scope and
  untouched. No task was stopped for an undecided input; no decision was made
  beyond the already-decided FK/D-RULE-1/A-16 wordings recorded above.
