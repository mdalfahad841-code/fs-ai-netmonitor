-- ============================================================================
-- FS AI NetMonitor — rollback for 0001 (COMPENSATING FORWARD MIGRATION).
-- Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
-- GENERATED FILE — NEVER EXECUTED. $0 impact.
-- Per P4-T05 §7.3, D1 has no transactional DDL rollback and no point-in-time
-- restore on the free tier: rollback means a FORWARD FIX, not a rewind.
-- Dropping these tables DESTROYS ALL DATA. This file exists only as the
-- documented compensating migration for a database that was created in
-- error and holds no user data. For a database WITH user data, the rollback
-- path is: restore from the pre-migration export into a NEW database,
-- verify, then switch the Worker binding. The damaged database is kept,
-- not overwritten, until the restore is verified.
-- Order: children before parents (reverse dependency order).
-- ============================================================================

DROP TABLE IF EXISTS user_preferences;
DROP TABLE IF EXISTS usage_metrics;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS notification_channels;
DROP TABLE IF EXISTS alerts;
DROP TABLE IF EXISTS incidents;
DROP TABLE IF EXISTS alert_rules;
DROP TABLE IF EXISTS monitoring_results;
DROP TABLE IF EXISTS monitoring_schedules;
DROP TABLE IF EXISTS agent_jobs;
DROP TABLE IF EXISTS agent_tokens;
DROP TABLE IF EXISTS agents;
DROP TABLE IF EXISTS monitoring_checks;
DROP TABLE IF EXISTS monitoring_targets;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS memberships;
DROP TABLE IF EXISTS organizations;
DROP TABLE IF EXISTS users;
