# FS AI NetMonitor

**One Platform. Complete Network Intelligence.**

Free network monitoring and diagnostics platform by FS AI — always free, no Pro tier, no paywall.

- **Live:** https://fs-ai-netmonitor.pages.dev
- **Version:** v1.0.0 (first production release, 2026-12-17)
- **Languages:** English + বাংলা (full parity)
- **Hosting:** Cloudflare free tier (Pages + Workers + D1), $0

## Measurement truth

Every result carries its source, method, quality, and state. HTTPS round-trip time is never labelled ICMP, there is no invented health score, and unmeasured values show as "Not measured" — never guessed. Tools that need the local agent or a backend say so honestly.

## Structure

- `frontend/` — web app (EN/BN, responsive, dark navy design)
- `backend/` — Worker API, monitoring engine, migrations, tests
  - `backend/src/` — API handlers, Engine A/B, alerts, reports, privacy
  - `backend/migrations/` — D1 schema
  - `backend/tests/` — test suites (`npm test` from `backend/`)
- `tests/` — additional integration tests
- `specs/`, `design-notes/`, `docs/` — design and specification documents

## Privacy

Data controller: FS AI (Bangladesh). Audit logs retained 180 days; IP addresses are nulled at collection except auth/security events, which are nulled after 30 days.

© 2026 FS AI
