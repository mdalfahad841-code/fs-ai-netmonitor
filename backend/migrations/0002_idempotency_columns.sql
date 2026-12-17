-- ============================================================================
-- FS AI NetMonitor — D1 migration 0002_idempotency_columns.sql
-- Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
-- GENERATED FILE — NEVER EXECUTED. No wrangler command, no D1 database, no
-- D1 write, no deploy. $0 impact: no paid resource, no new account/token.
-- Binding free-tier limits (design constraints, not targets):
--   Workers 100,000 requests/day (account-wide)
--   D1 100,000 rows written/day (account-wide); D1 500 MB per database
--   Workers AI 10,000 Neurons/day
-- Sources: P4-T05 §7.1 (planned 0002), P4-T01 OP-02 / OP-03, P4-T02 (M-15),
-- P4-T04 §3.1 (D1-backed lockout counters).
--
-- Contents (P4-T05 §7.1, as designed):
-- 1. OP-02: idempotency_key on monitoring_targets and alert_rules
--    (DB §6.5 / §6.13 define no such column, although API §12 names both
--    creations as key-accepting). UNIQUE(organization_id, idempotency_key)
--    via partial unique indexes (NULLs distinct). Filed as a separate
--    migration so that if OP-02 is answered differently, 0001 is unaffected.
-- 2. OP-03: original-payload storage for the idempotency same/different
--    comparison. LOCATION FIXED AT BUILD (this migration): the canonical
--    payload hash (payload_hash, SHA-256 of the canonicalised request) and
--    the original response (original_response_json) live ON THE CREATED
--    ROW, on every key-accepting table. No new table (no 19th table).
--    Post-update replay returns the ORIGINAL created row (G2-08) from
--    original_response_json, not a fresh read.
-- 3. M-15: users.session_issued_at — the session's absolute start, needed
--    for the 30-day absolute lifetime (P4-T02 §3). Added here, not in 0001.
-- 4. login_lockouts: the D1-backed lockout counter row (P4-T04 §3.1).
--    FLAGGED: this is a counter row, not a product table. If the gate
--    rules it a 19th table, the counter moves into usage_metrics
--    (metric_name='login_failures') instead; the atomic-increment SQL in
--    src/ratelimit.mjs is unchanged in shape. Recorded, not silently decided.
-- ============================================================================

-- OP-02: idempotency_key on monitoring_targets.
ALTER TABLE monitoring_targets ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_targets_org_idem ON monitoring_targets (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- OP-02: idempotency_key on alert_rules.
ALTER TABLE alert_rules ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_rules_org_idem ON alert_rules (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- OP-03: payload hash + original response on every key-accepting table.
ALTER TABLE monitoring_targets ADD COLUMN payload_hash TEXT;
ALTER TABLE monitoring_targets ADD COLUMN original_response_json TEXT;
ALTER TABLE monitoring_checks ADD COLUMN payload_hash TEXT;
ALTER TABLE monitoring_checks ADD COLUMN original_response_json TEXT;
ALTER TABLE alert_rules ADD COLUMN payload_hash TEXT;
ALTER TABLE alert_rules ADD COLUMN original_response_json TEXT;
ALTER TABLE agent_jobs ADD COLUMN payload_hash TEXT;
ALTER TABLE agent_jobs ADD COLUMN original_response_json TEXT;
ALTER TABLE monitoring_results ADD COLUMN payload_hash TEXT;
ALTER TABLE monitoring_results ADD COLUMN original_response_json TEXT;
ALTER TABLE alerts ADD COLUMN payload_hash TEXT;
ALTER TABLE alerts ADD COLUMN original_response_json TEXT;

-- M-15: absolute session start (30-day absolute lifetime, P4-T02 §3).
ALTER TABLE users ADD COLUMN session_issued_at INTEGER;

-- P4-T04 §3.1: D1-backed lockout counters (enforcement store).
-- One row per account key (email:<email> or ip:<ip>). The increment is a
-- single atomic statement (src/ratelimit.mjs LOCKOUT_UPSERT_SQL).
CREATE TABLE login_lockouts (
  account_key TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  updated_at INTEGER NOT NULL
);
