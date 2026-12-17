/**
 * FS AI NetMonitor — FK deletion-rule table (single source of truth).
 * Phase 4 Wave 3A backend implementation (29 Nov 2026). Isolated workspace only.
 * $0 impact: no paid resource, no new account/token, no production write,
 * no deploy, no live external call.
 * Binding free-tier limits (design constraints, not targets):
 *   Workers 100,000 requests/day (account-wide)
 *   D1 100,000 rows written/day (account-wide); D1 500 MB per database
 *   Workers AI 10,000 Neurons/day
 *
 * Source: OWNER_RESPONSES_57.md — F-4 OWNER-ANSWERED 29 Nov 2026 17:20
 * (audit scoped policy, option (c)); FK-01..FK-49 DELEGATED DECISIONS under the
 * owner delegation 29 Nov 2026 17:21. FK-50/FK-51 added Phase 6 Round 1
 * (P5-T77, D-P6-14 (ii) [DELEGATED]). Tally: RESTRICT 21 / SET NULL 26 /
 * CASCADE 4 = 51. D-ORG-1 (a) retention wins; D-RULE-1 (a) RESTRICT for
 * FK-34/FK-40; D-PURGE-1 (a) confirmed as design-start deliverable;
 * D-JOB-1 (a) pin jobs backing open incidents.
 *
 * This table is imported by migrations/verify_fk_rules.mjs, which parses
 * migrations/0001_init.sql and asserts every FK's ON DELETE matches it.
 * It is also imported by src/purge.mjs (purge order) and the delete handlers.
 *
 * Notes recorded, not decided here:
 * - FK-24 (audit_logs.user_id) is RESTRICT per DB §6.1, deliberately
 *   asymmetric with FK-14/FK-45 (M-11 SET NULL). agents.revoked_by_user_id
 *   (FK-50) and alerts.acknowledged_by_user_id (FK-51) are SET NULL.
 * - FK-16 SET NULL vs explicit purge-time delete: either is honest; the
 *   decided rule is SET NULL.
 */

// childTable, childColumn, parentTable, nullable, action, taskId (register P4-T33..P4-T81)
export const FK_RULES = Object.freeze([
  { id: 'FK-01', childTable: 'memberships', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T33' },
  { id: 'FK-02', childTable: 'projects', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T34' },
  { id: 'FK-03', childTable: 'monitoring_targets', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T35' },
  { id: 'FK-04', childTable: 'monitoring_checks', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T36' },
  { id: 'FK-05', childTable: 'monitoring_results', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T37' },
  { id: 'FK-06', childTable: 'monitoring_schedules', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T38' },
  { id: 'FK-07', childTable: 'agents', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T39' },
  { id: 'FK-08', childTable: 'agent_tokens', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T40' },
  { id: 'FK-09', childTable: 'agent_jobs', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T41' },
  { id: 'FK-10', childTable: 'alerts', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T42' },
  { id: 'FK-11', childTable: 'alert_rules', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T43' },
  { id: 'FK-12', childTable: 'incidents', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T44' },
  { id: 'FK-13', childTable: 'notification_channels', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T45' },
  { id: 'FK-14', childTable: 'audit_logs', childColumn: 'organization_id', parentTable: 'organizations', nullable: true, action: 'SET NULL', task: 'P4-T46' },
  { id: 'FK-15', childTable: 'usage_metrics', childColumn: 'organization_id', parentTable: 'organizations', nullable: false, action: 'RESTRICT', task: 'P4-T47' },
  { id: 'FK-16', childTable: 'user_preferences', childColumn: 'organization_id', parentTable: 'organizations', nullable: true, action: 'SET NULL', task: 'P4-T48' },
  { id: 'FK-17', childTable: 'organizations', childColumn: 'owner_user_id', parentTable: 'users', nullable: false, action: 'RESTRICT', task: 'P4-T49' },
  { id: 'FK-18', childTable: 'memberships', childColumn: 'user_id', parentTable: 'users', nullable: false, action: 'CASCADE', task: 'P4-T50' },
  { id: 'FK-19', childTable: 'memberships', childColumn: 'invited_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P4-T51' },
  { id: 'FK-20', childTable: 'monitoring_targets', childColumn: 'created_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P4-T52' },
  { id: 'FK-21', childTable: 'alert_rules', childColumn: 'created_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P4-T53' },
  { id: 'FK-22', childTable: 'notification_channels', childColumn: 'created_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P4-T54' },
  { id: 'FK-23', childTable: 'agents', childColumn: 'enrolled_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P4-T55' },
  { id: 'FK-24', childTable: 'audit_logs', childColumn: 'user_id', parentTable: 'users', nullable: true, action: 'RESTRICT', task: 'P4-T56' },
  { id: 'FK-25', childTable: 'user_preferences', childColumn: 'user_id', parentTable: 'users', nullable: false, action: 'CASCADE', task: 'P4-T57' },
  { id: 'FK-26', childTable: 'monitoring_targets', childColumn: 'project_id', parentTable: 'projects', nullable: true, action: 'SET NULL', task: 'P4-T58' },
  { id: 'FK-27', childTable: 'monitoring_checks', childColumn: 'project_id', parentTable: 'projects', nullable: true, action: 'SET NULL', task: 'P4-T59' },
  { id: 'FK-28', childTable: 'monitoring_results', childColumn: 'project_id', parentTable: 'projects', nullable: true, action: 'SET NULL', task: 'P4-T60' },
  { id: 'FK-29', childTable: 'alerts', childColumn: 'project_id', parentTable: 'projects', nullable: true, action: 'SET NULL', task: 'P4-T61' },
  { id: 'FK-30', childTable: 'monitoring_checks', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: false, action: 'RESTRICT', task: 'P4-T62' },
  { id: 'FK-31', childTable: 'monitoring_results', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: false, action: 'RESTRICT', task: 'P4-T63' },
  { id: 'FK-32', childTable: 'agent_jobs', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: true, action: 'SET NULL', task: 'P4-T64' },
  { id: 'FK-33', childTable: 'alerts', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: true, action: 'SET NULL', task: 'P4-T65' },
  { id: 'FK-34', childTable: 'alert_rules', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: true, action: 'RESTRICT', task: 'P4-T66' },
  { id: 'FK-35', childTable: 'incidents', childColumn: 'target_id', parentTable: 'monitoring_targets', nullable: false, action: 'RESTRICT', task: 'P4-T67' },
  { id: 'FK-36', childTable: 'monitoring_results', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: true, action: 'SET NULL', task: 'P4-T68' },
  { id: 'FK-37', childTable: 'monitoring_schedules', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: false, action: 'CASCADE', task: 'P4-T69' },
  { id: 'FK-38', childTable: 'agent_jobs', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: true, action: 'SET NULL', task: 'P4-T70' },
  { id: 'FK-39', childTable: 'alerts', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: true, action: 'SET NULL', task: 'P4-T71' },
  { id: 'FK-40', childTable: 'alert_rules', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: true, action: 'RESTRICT', task: 'P4-T72' },
  { id: 'FK-41', childTable: 'incidents', childColumn: 'check_id', parentTable: 'monitoring_checks', nullable: true, action: 'SET NULL', task: 'P4-T73' },
  { id: 'FK-42', childTable: 'monitoring_results', childColumn: 'agent_id', parentTable: 'agents', nullable: true, action: 'SET NULL', task: 'P4-T74' },
  { id: 'FK-43', childTable: 'agent_tokens', childColumn: 'agent_id', parentTable: 'agents', nullable: true, action: 'CASCADE', task: 'P4-T75' },
  { id: 'FK-44', childTable: 'agent_jobs', childColumn: 'agent_id', parentTable: 'agents', nullable: true, action: 'SET NULL', task: 'P4-T76' },
  { id: 'FK-45', childTable: 'audit_logs', childColumn: 'agent_id', parentTable: 'agents', nullable: true, action: 'SET NULL', task: 'P4-T77' },
  { id: 'FK-46', childTable: 'monitoring_results', childColumn: 'job_id', parentTable: 'agent_jobs', nullable: true, action: 'SET NULL', task: 'P4-T78' },
  { id: 'FK-47', childTable: 'monitoring_schedules', childColumn: 'last_job_id', parentTable: 'agent_jobs', nullable: true, action: 'SET NULL', task: 'P4-T79' },
  { id: 'FK-48', childTable: 'alerts', childColumn: 'alert_rule_id', parentTable: 'alert_rules', nullable: true, action: 'SET NULL', task: 'P4-T80' },
  { id: 'FK-49', childTable: 'alerts', childColumn: 'incident_id', parentTable: 'incidents', nullable: true, action: 'SET NULL', task: 'P4-T81' },
  { id: 'FK-50', childTable: 'agents', childColumn: 'revoked_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P5-T77' },
  { id: 'FK-51', childTable: 'alerts', childColumn: 'acknowledged_by_user_id', parentTable: 'users', nullable: true, action: 'SET NULL', task: 'P5-T77' },
]);

export const FK_TALLY = Object.freeze({
  RESTRICT: FK_RULES.filter((r) => r.action === 'RESTRICT').length, // 21
  'SET NULL': FK_RULES.filter((r) => r.action === 'SET NULL').length, // 26
  CASCADE: FK_RULES.filter((r) => r.action === 'CASCADE').length, // 4
  TOTAL: FK_RULES.length, // 51
});

// Lookup: "childTable.childColumn" -> rule. Used by delete handlers to decide
// whether a parent delete is blocked (RESTRICT), nulls the link (SET NULL),
// or cascades (CASCADE — only FK-18, FK-25, FK-37, FK-43).
export function fkRuleFor(childTable, childColumn) {
  return FK_RULES.find((r) => r.childTable === childTable && r.childColumn === childColumn) || null;
}

// All rules where `parentTable` is the given table: the children a parent
// delete must consider. RESTRICT children block the delete until the purge
// procedure removes them explicitly (D-PURGE-1); CASCADE children are
// deleted by the DB; SET NULL children are nulled by the DB.
export function fkRulesForParent(parentTable) {
  return FK_RULES.filter((r) => r.parentTable === parentTable);
}
