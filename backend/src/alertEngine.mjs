/**
 * FS AI NetMonitor — alert engine (Phase 6 Round 1, deliverable 6.2).
 * Isolated workspace only; local harness only.
 *
 * All 11 canonical alert types, fired from stored results + alert-rule
 * thresholds, with:
 *  - 15-minute default cooldown, per-rule override (D-P6-15 [DELEGATED]);
 *  - dedup by rule+type+check/target/agent identity (one active alert,
 *    including acknowledged — acknowledgement stops repeats, it does not
 *    close the incident or spawn a duplicate);
 *  - flapping handling: 3+ success/failure alternations in an hour opens
 *    one warning flapping alert instead of DOWN/RECOVERY spam;
 *  - recovery after 2 consecutive passing evaluations (symmetric with
 *    the 2-failure rule), recorded once in alert history;
 *  - evidence on every alert (trigger values + threshold + result ids);
 *  - packet loss ONLY from agent ICMP statistics, never from a browser
 *    or cloud failed-probe ratio;
 *  - missed/quota-skipped/NOT_SUPPORTED/BLOCKED runs are not failures;
 *  - alert generation is never throttled to save quota.
 * External delivery is Round 2; this engine creates/updates the in-app
 * alert rows and audit rows only.
 */
import { newId } from './store.mjs';
import { randomToken } from './auth.mjs';
import { ALERT_POLICY } from './constants.mjs';
import { ALERT_TYPES } from './validate.mjs';
import { buildAuditRow } from './audit.mjs';

export { ALERT_TYPES };
export const FAILURE_THRESHOLD = ALERT_POLICY.FAILURE_THRESHOLD;
export const RECOVERY_THRESHOLD = ALERT_POLICY.RECOVERY_THRESHOLD;
export const DEFAULT_COOLDOWN_SECONDS = ALERT_POLICY.DEFAULT_COOLDOWN_SECONDS;

const SEVERITY_RANK = { info: 1, warning: 2, critical: 3 };

function parseJson(text, fallback) {
  if (text && typeof text === 'object') return text;
  try { return JSON.parse(text || ''); } catch { return fallback; }
}

export function resultValue(result) {
  return parseJson(result?.value_json ?? result?.value, {}) || {};
}

function evidenceEntry(result, extra = {}) {
  return {
    result_id: result?.id ?? null,
    measured_at: result?.measured_at ?? null,
    method: result?.method ?? null,
    execution_state: result?.execution_state ?? null,
    error_code: result?.error_code ?? null,
    latency_ms: result?.latency_ms ?? null,
    ...extra,
  };
}

async function audit(store, orgId, action, alert, details) {
  try {
    await store.insertAudit(buildAuditRow({
      organizationId: orgId,
      actorType: 'system',
      action,
      resourceType: 'alert',
      resourceId: alert?.id ?? null,
      details,
    }));
  } catch { /* alert state is already stored; audit failure must not duplicate alerts */ }
}

function thresholdOf(rule) {
  return parseJson(rule?.threshold_json, {}) || {};
}

function firstNumber(obj, keys) {
  for (const key of keys) {
    if (typeof obj?.[key] === 'number' && Number.isFinite(obj[key])) return obj[key];
  }
  return null;
}

function isFailure(result) {
  if (!result) return false;
  if (result.error_code === 'AGENT_OFFLINE') return false; // agent state, not target failure
  return result.execution_state === 'FAILED' || result.execution_state === 'TIMEOUT';
}

function isSuccess(result) {
  return result?.execution_state === 'SUCCESS';
}

// Predicate per alert type: true = breach, false = passing, null = neutral
// (does not count either way). Thresholds come from the rule; types with
// no rule threshold do not fire on invented numbers.
export function alertPredicate(type, rule) {
  const t = thresholdOf(rule);
  switch (type) {
    case 'target_down':
    case 'device_offline':
    case 'dns_failure':
      return (result) => (isFailure(result) ? true : isSuccess(result) ? false : null);
    case 'high_latency': {
      const limit = firstNumber(t, ['threshold_ms', 'latency_ms', 'median_latency_ms', 'value']);
      if (limit === null) return () => null;
      return (result) => {
        const value = resultValue(result);
        const median = firstNumber(value, ['median_latency_ms', 'median_ms']) ?? result.latency_ms;
        if (typeof median !== 'number' || !Number.isFinite(median)) return null;
        if (!isSuccess(result) && result.execution_state !== 'PARTIAL') return null;
        return median > limit;
      };
    }
    case 'packet_loss': {
      let limit = firstNumber(t, ['loss_percent', 'packet_loss_percent', 'threshold_percent', 'value']);
      const ratio = firstNumber(t, ['loss_ratio', 'ratio']);
      if (limit === null && ratio !== null) limit = ratio * 100;
      if (limit === null) return () => null;
      return (result) => {
        // Agent ICMP statistics only — never a failed-probe ratio.
        if (result.method !== 'icmp' || result.probe_source !== 'local_agent') return null;
        const loss = firstNumber(resultValue(result), ['loss_percent', 'packet_loss_percent']);
        if (loss === null) return null;
        return loss > limit;
      };
    }
    case 'high_jitter': {
      const limit = firstNumber(t, ['jitter_ms', 'threshold_ms', 'value']);
      if (limit === null) return () => null;
      return (result) => {
        const jitter = firstNumber(resultValue(result), ['jitter_ms']);
        if (jitter === null) return null;
        return jitter > limit;
      };
    }
    case 'ssl_expiry':
    case 'domain_expiry': {
      const limit = firstNumber(t, ['days', 'threshold_days', 'expiry_days', 'value']) ?? 30;
      return (result) => {
        const value = resultValue(result);
        let days = firstNumber(value, ['days_to_expiry', 'days_until_expiry', 'days_remaining', 'domain_days_to_expiry']);
        if (days === null && typeof value.expires_at === 'number') {
          days = Math.floor((value.expires_at - (result.measured_at || Date.now())) / 86400000);
        }
        if (days === null) return null;
        return days < limit;
      };
    }
    case 'service_degradation': {
      const minDegraded = firstNumber(t, ['degraded_components', 'min_degraded', 'value']) ?? 1;
      return (result) => {
        const value = resultValue(result);
        const status = String(value.status || value.service_status || '').toLowerCase();
        const degraded = firstNumber(value, ['degraded_components', 'degraded_count']);
        if (degraded !== null) return degraded >= minDegraded;
        if (['degraded', 'down', 'outage', 'partial_outage'].includes(status)) return true;
        if (['operational', 'healthy', 'up', 'ok'].includes(status)) return false;
        if (result.check_type === 'service_status') return isFailure(result) ? true : isSuccess(result) ? false : null;
        return null;
      };
    }
    case 'security_finding': {
      const min = SEVERITY_RANK[String(t.min_severity || t.severity || 'warning').toLowerCase()] || 2;
      return (result) => {
        const value = resultValue(result);
        const findings = Array.isArray(value.findings) ? value.findings : [];
        if (findings.length === 0 && value.finding_severity === undefined) return null;
        const worst = Math.max(
          SEVERITY_RANK[String(value.finding_severity || '').toLowerCase()] || 0,
          ...findings.map((f) => SEVERITY_RANK[String(f?.severity || '').toLowerCase()] || 0),
        );
        return worst >= min;
      };
    }
    default:
      return () => null;
  }
}

function requiredBreaches(type) {
  return ['ssl_expiry', 'domain_expiry', 'security_finding'].includes(type) ? 1 : FAILURE_THRESHOLD;
}

function consecutiveCount(results, predicate, want) {
  let n = 0;
  for (const result of results) {
    const verdict = predicate(result);
    if (verdict === null) continue;
    if (verdict === want) n += 1;
    else break;
  }
  return n;
}

export function countConsecutiveFailures(results) {
  const sorted = [...results].sort((a, b) => (b.measured_at ?? b.created_at ?? 0) - (a.measured_at ?? a.created_at ?? 0));
  return consecutiveCount(sorted, alertPredicate('target_down', null), true);
}

export function shouldOpenIncident(consecutiveFailures, { threshold = FAILURE_THRESHOLD } = {}) {
  return consecutiveFailures >= threshold;
}

export function shouldResolveIncident(result) {
  return isSuccess(result);
}

function flappingTransitions(results, now) {
  const windowStart = now - ALERT_POLICY.FLAPPING_WINDOW_MS;
  const chronological = [...results]
    .filter((r) => (r.measured_at ?? r.created_at ?? 0) >= windowStart && (isFailure(r) || isSuccess(r)))
    .sort((a, b) => (a.measured_at ?? a.created_at ?? 0) - (b.measured_at ?? b.created_at ?? 0));
  let transitions = 0;
  for (let i = 1; i < chronological.length; i++) {
    if (isFailure(chronological[i]) !== isFailure(chronological[i - 1])) transitions += 1;
  }
  return transitions;
}

async function findActiveAlert(store, orgId, dedupKey) {
  const rows = await store.list('alerts', { organization_id: orgId, dedup_key: dedupKey }, { limit: 20 });
  return rows.find((r) => r.status === 'firing' || r.status === 'acknowledged') || null;
}

async function findOpenIncident(store, orgId, checkId, targetId) {
  const filter = { organization_id: orgId, status: 'open' };
  if (checkId) filter.check_id = checkId;
  else if (targetId) filter.target_id = targetId;
  else return null;
  const rows = await store.list('incidents', filter, { limit: 10 });
  return rows[0] || null;
}

const TITLES = {
  target_down: 'Target down',
  device_offline: 'Device offline',
  high_latency: 'High latency',
  packet_loss: 'Packet loss',
  high_jitter: 'High jitter',
  ssl_expiry: 'SSL certificate expiring',
  domain_expiry: 'Domain expiring',
  dns_failure: 'DNS failure',
  service_degradation: 'Service degraded',
  agent_offline: 'Agent offline',
  security_finding: 'Security finding',
};

async function ensureIncident(store, { orgId, targetId, checkId, projectId, type, severity, title, evidence, now, failureCount = 0 }) {
  if (!targetId) return null;
  let incident = await findOpenIncident(store, orgId, checkId, targetId);
  if (incident) {
    const timeline = parseJson(incident.timeline_json, []);
    timeline.push({ state: 'alert', at: now, note: `${type} alert active` });
    const evidenceList = parseJson(incident.evidence_json, []);
    evidenceList.push(evidence[evidence.length - 1]);
    const nextSeverity = (SEVERITY_RANK[severity] || 0) > (SEVERITY_RANK[incident.severity] || 0) ? severity : incident.severity;
    incident = await store.update('incidents', incident.id, {
      severity: nextSeverity,
      failure_count: Math.max(incident.failure_count || 0, failureCount),
      last_transition_at: now,
      evidence_json: JSON.stringify(evidenceList.slice(-50)),
      timeline_json: JSON.stringify(timeline.slice(-100)),
      updated_at: now,
    }, orgId);
    return { incident, created: false };
  }
  incident = await store.insert('incidents', {
    id: newId('inc'),
    organization_id: orgId,
    target_id: targetId,
    check_id: checkId,
    title,
    status: 'open',
    severity,
    started_at: now,
    last_transition_at: now,
    resolved_at: null,
    failure_count: failureCount,
    evidence_json: JSON.stringify(evidence),
    timeline_json: JSON.stringify([{ state: 'opened', at: now, note: `${type} alert opened this incident` }]),
    created_at: now,
    updated_at: now,
  });
  return { incident, created: true };
}

async function upsertAlert(store, {
  orgId, projectId = null, targetId = null, checkId = null, agentId = null,
  rule = null, type, severity, title, message, evidence, now, dedupKey, failureCount = 0, notify = null,
}) {
  const cooldownSeconds = rule?.cooldown_seconds ?? DEFAULT_COOLDOWN_SECONDS;
  const incidentResult = await ensureIncident(store, {
    orgId, targetId, checkId, projectId, type, severity, title, evidence, now, failureCount,
  });
  const incident = incidentResult?.incident || null;
  let alert = await findActiveAlert(store, orgId, dedupKey);
  let cooldownElapsed = true;
  let suppressedReason = null;
  if (alert) {
    const acknowledged = alert.status === 'acknowledged';
    cooldownElapsed = !acknowledged && (now - (alert.last_fired_at ?? 0)) >= cooldownSeconds * 1000;
    suppressedReason = acknowledged ? 'acknowledged' : cooldownElapsed ? null : 'cooldown';
    const evidenceList = parseJson(alert.evidence_json, []);
    evidenceList.push(evidence[evidence.length - 1]);
    const patch = {
      dedup_count: (alert.dedup_count || 1) + 1,
      evidence_json: JSON.stringify(evidenceList.slice(-50)),
      severity: (SEVERITY_RANK[severity] || 0) > (SEVERITY_RANK[alert.severity] || 0) ? severity : alert.severity,
      incident_id: alert.incident_id || incident?.id || null,
      updated_at: now,
    };
    if (cooldownElapsed) patch.last_fired_at = now;
    const firstRepeat = (alert.dedup_count || 1) === 1;
    alert = await store.update('alerts', alert.id, patch, orgId);
    if (cooldownElapsed) {
      await audit(store, orgId, 'alert.fired', alert, { alert_type: type, dedup_key: dedupKey, refire: true });
      if (notify) await notify(alert); // Round 2 delivery on cooldown refire
    } else if (firstRepeat) {
      await audit(store, orgId, 'alert.suppressed', alert, { alert_type: type, dedup_key: dedupKey, reason: suppressedReason });
    }
    return { alert, incident, incidentCreated: !!incidentResult?.created, cooldownSeconds, cooldownElapsed, suppressedReason, created: false };
  }
  alert = await store.insert('alerts', {
    id: newId('alert'),
    organization_id: orgId,
    project_id: projectId,
    target_id: targetId,
    check_id: checkId,
    incident_id: incident?.id || null,
    alert_rule_id: rule?.id ?? null,
    alert_type: type,
    severity,
    status: 'firing',
    title,
    message,
    evidence_json: JSON.stringify(evidence),
    dedup_key: dedupKey,
    dedup_count: 1,
    first_fired_at: now,
    last_fired_at: now,
    acknowledged_at: null,
    acknowledged_by_user_id: null,
    resolved_at: null,
    idempotency_key: `alert_${randomToken(12)}`,
    created_at: now,
    updated_at: now,
  });
  await audit(store, orgId, type === 'target_down' && dedupKey.startsWith('flapping:') ? 'alert.flapping' : 'alert.fired', alert, { alert_type: type, dedup_key: dedupKey });
  if (notify) await notify(alert); // Round 2 delivery on new alert
  return { alert, incident, incidentCreated: !!incidentResult?.created, cooldownSeconds, cooldownElapsed: true, suppressedReason: null, created: true };
}

async function resolveAlert(store, { orgId, dedupKey, now, reason }) {
  const alert = await findActiveAlert(store, orgId, dedupKey);
  if (!alert) return null;
  const updated = await store.update('alerts', alert.id, { status: 'resolved', resolved_at: now, updated_at: now }, orgId);
  await audit(store, orgId, 'alert.recovered', updated, { alert_type: alert.alert_type, dedup_key: dedupKey, reason });
  // Resolve the incident only when no other active alert remains on it.
  let incidentResolved = false;
  if (alert.incident_id) {
    const siblings = await store.list('alerts', { organization_id: orgId, incident_id: alert.incident_id }, { limit: 50 });
    const stillActive = siblings.some((r) => r.id !== alert.id && (r.status === 'firing' || r.status === 'acknowledged'));
    if (!stillActive) {
      const incident = await store.get('incidents', alert.incident_id, orgId);
      if (incident && incident.status === 'open') {
        const timeline = parseJson(incident.timeline_json, []);
        timeline.push({ state: 'resolved', at: now, note: reason });
        await store.update('incidents', incident.id, {
          status: 'resolved', resolved_at: now, last_transition_at: now,
          timeline_json: JSON.stringify(timeline.slice(-100)), updated_at: now,
        }, orgId);
        incidentResolved = true;
      }
    }
  }
  return { alert: updated, incidentId: alert.incident_id, incidentResolved };
}

function candidateTypes({ check, target, result, rules }) {
  const types = new Set();
  const checkType = check?.check_type || result?.check_type || '';
  const value = resultValue(result);
  if (checkType.startsWith('dns_') || checkType === 'reverse_dns') types.add('dns_failure');
  else if (target?.target_kind === 'device' || ['device_metrics', 'snmp_poll', 'interface_metrics'].includes(checkType)) types.add('device_offline');
  else if (checkType === 'service_status') types.add('service_degradation');
  else types.add('target_down');
  if (checkType === 'ssl_expiry' || checkType === 'ssl_tls' || value.days_to_expiry !== undefined) types.add('ssl_expiry');
  if (checkType === 'domain_expiry' || value.domain_days_to_expiry !== undefined) types.add('domain_expiry');
  if (checkType === 'service_status' || value.service_status !== undefined || value.degraded_components !== undefined) types.add('service_degradation');
  if (Array.isArray(value.findings) || value.finding_severity !== undefined || checkType === 'security_headers') types.add('security_finding');
  for (const rule of rules) {
    if (['high_latency', 'packet_loss', 'high_jitter'].includes(rule.alert_type)) types.add(rule.alert_type);
  }
  return [...types];
}

function severityFor(type, rule, result) {
  if (rule?.severity && SEVERITY_RANK[rule.severity]) {
    if (type === 'ssl_expiry' || type === 'domain_expiry') {
      const days = firstNumber(resultValue(result), ['days_to_expiry', 'days_until_expiry', 'days_remaining', 'domain_days_to_expiry']);
      if (days !== null && days <= 7) return 'critical';
    }
    return rule.severity;
  }
  if (['target_down', 'device_offline', 'agent_offline'].includes(type)) return 'critical';
  if (type === 'ssl_expiry' || type === 'domain_expiry') {
    const days = firstNumber(resultValue(result), ['days_to_expiry', 'days_until_expiry', 'days_remaining', 'domain_days_to_expiry']);
    return days !== null && days <= 7 ? 'critical' : 'warning';
  }
  return 'warning';
}

/**
 * Evaluate one stored result. Caller stores the result first.
 * Returns the legacy incident shape plus per-alert detail.
 */
export async function evaluateResult({ store, orgId, checkId, targetId, result, now = Date.now(), notify = null } = {}) {
  if (!store || !orgId || !result) return { action: 'none', consecutiveFailures: 0, incidentId: null, alertId: null, alerts: [] };
  const check = checkId ? await store.get('monitoring_checks', checkId, orgId) : null;
  const target = targetId ? await store.get('monitoring_targets', targetId, orgId) : null;
  const allRules = await store.list('alert_rules', { organization_id: orgId }, { limit: 500 });
  const rules = allRules.filter((r) => (r.enabled === 1 || r.enabled === true)
    && (!r.target_id || r.target_id === targetId)
    && (!r.check_id || r.check_id === checkId)
    && !r.deleted_at);

  let recent = checkId
    ? await store.list('monitoring_results', { organization_id: orgId, check_id: checkId }, { limit: 100 })
    : await store.list('monitoring_results', { organization_id: orgId, target_id: targetId }, { limit: 100 });
  if (!recent.some((r) => r.id && r.id === result.id)) recent = [result, ...recent];
  recent = [...recent].sort((a, b) => (b.measured_at ?? b.created_at ?? 0) - (a.measured_at ?? a.created_at ?? 0));

  const downPredicate = alertPredicate('target_down', null);
  const consecutiveFailures = consecutiveCount(recent, downPredicate, true);
  const consecutiveSuccesses = consecutiveCount(recent, downPredicate, false);
  const transitions = flappingTransitions(recent, now);
  const flapping = transitions >= ALERT_POLICY.FLAPPING_TRANSITIONS
    && consecutiveFailures < 3
    && consecutiveSuccesses < RECOVERY_THRESHOLD;

  const outcomes = [];
  const name = target?.name || check?.name || checkId || targetId || 'target';

  if (flapping) {
    const dedupKey = `flapping:${checkId || targetId}`;
    const outcome = await upsertAlert(store, {
      orgId, projectId: check?.project_id ?? null, targetId, checkId,
      type: 'target_down', severity: 'warning',
      title: `Flapping: ${name}`,
      message: `${name} alternated between success and failure ${transitions} times in the last hour; down/recovery alerts are suppressed into this warning.`,
      evidence: [evidenceEntry(result, { flapping_transitions: transitions, window_ms: ALERT_POLICY.FLAPPING_WINDOW_MS })],
      now, dedupKey, notify,
    });
    outcomes.push({ type: 'target_down', flapping: true, ...outcome });
    return {
      action: 'flapping',
      consecutiveFailures,
      incidentId: outcome.incident?.id ?? outcome.alert.incident_id ?? null,
      alertId: outcome.alert.id,
      dedupKey,
      cooldownSeconds: outcome.cooldownSeconds,
      cooldownElapsed: outcome.cooldownElapsed,
      alerts: outcomes,
    };
  }

  // Stable again: a flapping alert recovers on 2 successes or escalates
  // into the ordinary down path on 3 consecutive failures.
  if (consecutiveSuccesses >= RECOVERY_THRESHOLD || consecutiveFailures >= 3) {
    const recovered = await resolveAlert(store, {
      orgId, dedupKey: `flapping:${checkId || targetId}`, now,
      reason: consecutiveSuccesses >= RECOVERY_THRESHOLD ? 'stable: 2 consecutive successes after flapping' : 'escalated: 3 consecutive failures after flapping',
    });
    if (recovered) outcomes.push({ type: 'target_down', flapping: true, recovered: true, ...recovered });
  }

  for (const type of candidateTypes({ check, target, result, rules })) {
    const typeRules = rules.filter((r) => r.alert_type === type);
    const ruleSet = typeRules.length ? typeRules : [null];
    for (const rule of ruleSet) {
      const predicate = alertPredicate(type, rule);
      const breaches = consecutiveCount(recent, predicate, true);
      const passes = consecutiveCount(recent, predicate, false);
      const dedupKey = `${type}:${rule?.id || 'default'}:${checkId || targetId || 'org'}`;
      if (breaches >= requiredBreaches(type)) {
        const evidence = recent
          .filter((r) => predicate(r) === true)
          .slice(0, Math.max(requiredBreaches(type), 2))
          .reverse()
          .map((r) => evidenceEntry(r, { alert_type: type, threshold: thresholdOf(rule) }));
        const outcome = await upsertAlert(store, {
          orgId, projectId: check?.project_id ?? null, targetId, checkId, rule, type,
          severity: severityFor(type, rule, result),
          title: `${TITLES[type]}: ${name}`,
          message: `${name}: ${TITLES[type].toLowerCase()} confirmed by ${breaches} consecutive evaluation(s).`,
          evidence: evidence.length ? evidence : [evidenceEntry(result, { alert_type: type })],
          now, dedupKey, failureCount: breaches, notify,
        });
        outcomes.push({ type, breaches, ...outcome });
      } else if (passes >= RECOVERY_THRESHOLD || (requiredBreaches(type) === 1 && passes >= 1 && predicate(result) === false)) {
        const recovered = await resolveAlert(store, {
          orgId, dedupKey, now,
          reason: `${type} recovered: ${passes} consecutive passing evaluation(s)`,
        });
        if (recovered) outcomes.push({ type, recovered: true, ...recovered });
      }
    }
  }

  const fired = outcomes.find((o) => o.alert && !o.recovered);
  const recovered = outcomes.find((o) => o.recovered);
  const incidentId = fired?.incident?.id ?? fired?.alert?.incident_id ?? recovered?.incidentId ?? null;
  return {
    action: fired ? (fired.incidentCreated ? 'incident-opened' : 'incident-updated') : recovered ? 'resolved' : 'none',
    consecutiveFailures,
    incidentId,
    alertId: fired?.alert?.id ?? recovered?.alert?.id ?? null,
    dedupKey: fired?.alert?.dedup_key ?? recovered?.alert?.dedup_key ?? null,
    cooldownSeconds: fired?.cooldownSeconds ?? null,
    cooldownElapsed: fired?.cooldownElapsed ?? null,
    resolvedAlerts: outcomes.filter((o) => o.recovered).length,
    alerts: outcomes,
  };
}

export async function evaluateAgentLiveness({ store, orgId, agent, targetId = null, now = Date.now(), notify = null } = {}) {
  if (!agent || agent.status === 'revoked' || agent.status === 'pending') return { action: 'none', alertId: null };
  const dedupKey = `agent_offline:default:${agent.id}`;
  const silentMs = agent.last_heartbeat_at ? now - agent.last_heartbeat_at : 0;
  if (silentMs >= 10 * 60 * 1000 || silentMs >= 3 * 60 * 1000) {
    const offline = silentMs >= 10 * 60 * 1000;
    const outcome = await upsertAlert(store, {
      orgId, targetId, agentId: agent.id, type: 'agent_offline',
      severity: offline ? 'critical' : 'warning',
      title: `Agent ${offline ? 'offline' : 'unresponsive'}: ${agent.name || agent.id}`,
      message: `No heartbeat for ${Math.floor(silentMs / 60000)} minute(s).`,
      evidence: [{ agent_id: agent.id, last_heartbeat_at: agent.last_heartbeat_at, silent_ms: silentMs }],
      now, dedupKey, notify,
    });
    return { action: offline ? 'agent-offline' : 'agent-unresponsive', alertId: outcome.alert.id, incidentId: outcome.incident?.id ?? null };
  }
  const recovered = await resolveAlert(store, { orgId, dedupKey, now, reason: 'agent heartbeat received' });
  return { action: recovered ? 'resolved' : 'none', alertId: recovered?.alert?.id ?? null };
}

export async function evaluateSecurityFinding({ store, orgId, targetId = null, checkId = null, finding, rule = null, now = Date.now(), notify = null } = {}) {
  const dedupKey = `security_finding:${rule?.id || 'default'}:${checkId || targetId || 'org'}`;
  if (!finding || finding.status === 'resolved') {
    const recovered = await resolveAlert(store, { orgId, dedupKey, now, reason: 'security finding resolved' });
    return { action: recovered ? 'resolved' : 'none', alertId: recovered?.alert?.id ?? null };
  }
  const min = SEVERITY_RANK[String(thresholdOf(rule).min_severity || 'warning').toLowerCase()] || 2;
  if ((SEVERITY_RANK[String(finding.severity || '').toLowerCase()] || 0) < min) {
    return { action: 'none', alertId: null, reason: 'finding below rule severity' };
  }
  const outcome = await upsertAlert(store, {
    orgId, targetId, checkId, rule, type: 'security_finding',
    severity: finding.severity,
    title: `Security finding: ${finding.title || 'finding'}`,
    message: String(finding.message || finding.title || 'A security finding needs attention.').slice(0, 500),
    evidence: [{ finding_id: finding.id ?? null, severity: finding.severity, source: finding.source ?? null }],
    now, dedupKey, notify,
  });
  return { action: 'incident-opened', alertId: outcome.alert.id, incidentId: outcome.incident?.id ?? null };
}
