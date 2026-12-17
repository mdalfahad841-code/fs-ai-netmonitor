-- ============================================================================
-- FS AI NetMonitor — rollback for 0002 (COMPENSATING FORWARD MIGRATION).
-- Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
-- GENERATED FILE — NEVER EXECUTED. $0 impact.
-- Per P4-T05 §7.3, D1 has no transactional DDL rollback and no point-in-time
-- restore on the free tier: rollback means a FORWARD FIX, not a rewind.
-- This file is the forward fix for 0002: it drops what 0002 added.
-- Data written to the dropped columns is lost — acceptable only for derived
-- data (payload hashes, stored original responses); if a column held user
-- data, the migration is fixed forward instead, never rolled back this way.
-- SQLite DROP COLUMN requires SQLite 3.35+; D1 supports it. If the D1
-- version in use does not, the fallback is table rebuild (add new table,
-- copy, drop old, rename) — not a silent no-op.
-- ============================================================================

DROP INDEX IF EXISTS idx_targets_org_idem;
DROP INDEX IF EXISTS idx_rules_org_idem;
ALTER TABLE monitoring_targets DROP COLUMN original_response_json;
ALTER TABLE monitoring_targets DROP COLUMN payload_hash;
ALTER TABLE monitoring_targets DROP COLUMN idempotency_key;
ALTER TABLE monitoring_checks DROP COLUMN original_response_json;
ALTER TABLE monitoring_checks DROP COLUMN payload_hash;
ALTER TABLE alert_rules DROP COLUMN original_response_json;
ALTER TABLE alert_rules DROP COLUMN payload_hash;
ALTER TABLE alert_rules DROP COLUMN idempotency_key;
ALTER TABLE agent_jobs DROP COLUMN original_response_json;
ALTER TABLE agent_jobs DROP COLUMN payload_hash;
ALTER TABLE monitoring_results DROP COLUMN original_response_json;
ALTER TABLE monitoring_results DROP COLUMN payload_hash;
ALTER TABLE alerts DROP COLUMN original_response_json;
ALTER TABLE alerts DROP COLUMN payload_hash;
ALTER TABLE users DROP COLUMN session_issued_at;
DROP TABLE IF EXISTS login_lockouts;
