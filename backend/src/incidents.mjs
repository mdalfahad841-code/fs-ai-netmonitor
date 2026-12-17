/**
 * Incident/alert evaluation — implementation lives in alertEngine.mjs
 * (Phase 6 Round 1). This module keeps the Phase 5 import surface.
 */
export {
  evaluateResult,
  evaluateAgentLiveness,
  evaluateSecurityFinding,
  countConsecutiveFailures,
  shouldOpenIncident,
  shouldResolveIncident,
  FAILURE_THRESHOLD,
  RECOVERY_THRESHOLD,
  DEFAULT_COOLDOWN_SECONDS,
} from './alertEngine.mjs';
