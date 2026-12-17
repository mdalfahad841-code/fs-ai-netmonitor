/**
 * FS AI NetMonitor — deployment + rollback rehearsal, A-14 design,
 * S-3.3 isolation design, Phase 8 readiness (Phase 7 Round 4,
 * deliverables 7.6/7.7; D-P7-2 (a), D-P7-10 (a), D-P7-12 (a) DELEGATED).
 *
 * This module is a PLAN + a harness dry-run state machine. It deploys
 * nothing, migrates nothing, and authorizes nothing: the live staging
 * rehearsal runs only under the D-P7-14 batch authorization, and
 * production deployment is Phase 8 (Gate 8-A, explicit owner approval;
 * B-G8 shared-vs-separate stays the owner's Phase 8 decision).
 */

// --- Deployment + rollback rehearsal plan (7.6) --------------------------

export const DEPLOYMENT_REHEARSAL_PLAN = Object.freeze({
  environment: 'throwaway Worker + D1 + Pages fixture on the existing account (D-P7-1 (a)); production untouched; fixtures deleted + verified 3 ways after',
  steps: Object.freeze([
    { id: 'preflight', action: 'Verify harness green (npm test), verify-fk 51/51, route count 99, caps ledger open, abort thresholds stated before starting', abort: 'any red suite or missing cap' },
    { id: 'backup', action: 'Export backup of the throwaway D1 (backupRestore.mjs manifest + hashes) before any migration', abort: 'backup verify failure' },
    { id: 'migrate', action: 'Apply migrations 0001 + 0002 to the throwaway D1 (A-14 rehearsal form, D-P7-2 (a)); verify 18 tables + login_lockouts, FK rules, authorized_scopes_json + FK-50/51 present', abort: 'DDL error or FK verification failure -> rollback' },
    { id: 'deploy-worker', action: 'Deploy Worker build to the throwaway script name only; NOTIFICATIONS_LIVE stays off unless the batch authorizes a channel proof', abort: 'deploy error -> rollback' },
    { id: 'deploy-pages', action: 'Deploy frontend to the throwaway Pages fixture; verify CSP header (production header CSP is a deploy-time item from Round 3) + footer rule + BN render', abort: 'missing CSP header or render failure -> rollback' },
    { id: 'smoke', action: 'Smoke: health, register/login (generic error), org/target/check create, agent enroll/claim/submit, usage + quota ladder, audit read, AI quota surface (no live model call unless capped)', abort: 'any smoke failure -> rollback, no promote' },
    { id: 'monitor', action: 'Rollout monitoring rehearsal: watch error rate, D1 rows-written vs cap, Worker invocations vs cap, Neuron ledger if any; abort thresholds below', abort: 'threshold breach -> rollback' },
    { id: 'promote-or-rollback', action: 'Rehearsal ends by deleting fixtures (promote is Phase 8); rollback path exercised by failure injection in the dry run and, live, by deleting + verifying', abort: 'n/a' },
  ]),
  abort_thresholds: Object.freeze({
    smoke_failures_allowed: 0,
    cap_breach: 'stop immediately at any cap; charge failed invocations worst-case (P5-T105)',
    production_writes_allowed: 0,
    error_rate: 'any 5xx in smoke = abort (rehearsal scale; production thresholds are a Phase 8 deployment-plan figure, not invented here)',
  }),
  rollback: Object.freeze([
    'Stop: no further writes to the throwaway.',
    'Worker: delete the throwaway script (or redeploy previous build in production form); verify absent from scripts list.',
    'Pages: delete the throwaway fixture deployment/project; verify absent.',
    'D1: restore from the pre-migration export into a fresh empty throwaway (tombstones applied), or delete the throwaway database; verify 3 ways (DELETE success, GET 404, absent from list).',
    'Record ledgers vs caps and the failure that triggered rollback; a rollback is a rehearsal result, not a defect to hide.',
  ]),
  does_not_prove: 'Harness dry run proves step order, abort logic and rollback compensation only. It does not prove Cloudflare deploy behaviour, D1 DDL cost, cron, or production rollback — those are the D-P7-14 live rehearsal and Phase 8.',
});

/**
 * Dry-run the rehearsal state machine with injected step outcomes.
 * Invariants asserted by tests: backup precedes migrate; a failed step
 * triggers rollback and never promote; smoke failure cannot promote.
 */
export function dryRunRehearsal({ failAt = null } = {}) {
  if (failAt !== null && !DEPLOYMENT_REHEARSAL_PLAN.steps.some((s) => s.id === failAt)) {
    throw new Error(`unknown rehearsal step: ${failAt}`);
  }
  const log = [];
  let backedUp = false;
  for (const step of DEPLOYMENT_REHEARSAL_PLAN.steps) {
    if (step.id === 'migrate' && !backedUp) {
      return { outcome: 'aborted', log, reason: 'migration attempted before backup' };
    }
    if (failAt === step.id) {
      log.push({ step: step.id, result: 'FAIL' });
      log.push({ step: 'rollback', result: 'executed', actions: [...DEPLOYMENT_REHEARSAL_PLAN.rollback] });
      return { outcome: 'rolled-back', log, failedStep: step.id, promoted: false };
    }
    if (step.id === 'backup') backedUp = true;
    log.push({ step: step.id, result: 'PASS' });
  }
  return { outcome: 'rehearsal-complete', log, promoted: false, note: 'promote is Phase 8 (Gate 8-A); rehearsal deletes fixtures' };
}

// --- A-14 migration rehearsal design (D-P7-2 (a)) ------------------------

export const A14_REHEARSAL_DESIGN = Object.freeze({
  scope: 'Rehearse on throwaway D1 only. Production application is a Phase 8 step (D-P7-2 (a)); no production migration is authorized here.',
  what_production_needs: Object.freeze([
    'FK-50 (agents.revoked_by_user_id) + FK-51 (alerts.acknowledged_by_user_id) ON DELETE SET NULL — in creation schema 0001; a database created without them needs a table-rebuild migration (SQLite cannot alter FK actions in place).',
    'agents.authorized_scopes_json (per-agent scopes, D-P6-10) — additive column, in 0001.',
    'users.reset_token_* (D-P6-14 (vii)) — additive columns, in 0001.',
    'Migration 0002 idempotency columns + login_lockouts counter table.',
    'B-G8 shared-vs-separate decides WHICH database production uses; rehearsal must not pre-decide it (throwaway is separate by construction and deleted).',
  ]),
  rehearsal_steps: Object.freeze([
    'Create throwaway D1; apply 0001 then 0002; record DDL rows-written (measured full-schema DDL was 129 rows in the Phase 6 throwaway).',
    'Verify: 18 product tables + login_lockouts; verify-fk 51/51 against the applied schema; authorized_scopes_json default []; FK-50/51 SET NULL behaviour proven by deleting a referenced user in the fixture.',
    'Seed + handler smoke (shared with Proof A where possible to save cap).',
    'Rollback rehearsal: export, delete throwaway, restore into a second empty throwaway, verify counts/hashes; delete both, verify 3 ways.',
    'Table-rebuild variant (only if production DB predates FK-50/51): rehearse rebuild-copy-drop-rename on the throwaway with FK checks on; production form decided at Phase 8 with B-G8.',
  ]),
  rollback: 'Pre-migration export is the rollback point; restore is empty-target only with tombstones (backupRestore.mjs). No in-place downgrade migration is promised.',
});

// --- S-3.3 validator-CPU isolation design (D-P7-10 (a)) ------------------

export const S33_ISOLATION_DESIGN = Object.freeze({
  question: 'Does validateEngineBOutput alone fit the nominal 10 ms Workers CPU budget?',
  evidence_so_far: Object.freeze([
    'Live upper bound 1: mean 25.41 ms CPU (n=8) incl. packet rebuild + JSON parse/serialize + isolate load (D-P6-17).',
    'Live upper bound 2: mean 16.45 ms/request, contaminated window (17 requests, 8 probes), prebuilt packet (re-smoke).',
    'Harness isolation (local Node, re-run Round 4): good EN median 0.0661 ms/run, metadata dump 0.2500, good BN 0.0879 — NOT Workers figures.',
  ]),
  attribution_method: Object.freeze([
    'Dedicated throwaway Worker whose ONLY job is the validator: packet + answer texts prebuilt at module load (no rebuild, no JSON parse of packet, no D1, no AI call).',
    'Unique script name; CPU read from Workers logs/GraphQL filtered by that scriptName only — the re-smoke failure was unfiltered __unknown__ rows; if script-filtered attribution returns 0 rows again, the attempt records NOT ISOLATED and stops (no unfiltered substitute).',
    'Warm-up invocations discarded by timestamp window; then a fixed count of probe invocations (EN good, BN good, metadata dump shapes), each charged worst-case (P5-T105).',
    'Threshold set before the run: validator-only mean AND max CPU per invocation reported against the 10 ms nominal budget; fit claimed only if script-filtered attribution succeeds.',
    '0 Neurons: no model call in the probe Worker.',
  ]),
  caps_proposal: Object.freeze({
    worker_invocations: 50,
    arithmetic: 'warm-up 10 + probes 24 (3 shapes x 8) + setup/teardown/retries charged worst-case <= 16 = 50 (the established invocation-cap-50 pattern: 31/50, 39/50, 48/50 prior)',
    neurons: 0,
    d1_rows_written: 0,
  }),
  fallback: 'If attribution is not achievable, S-3.3 stays UNCHECKED and S-3 stays CONDITIONAL PASS ceiling (D-P7-10 (a) else (c)); the upper bounds + harness figure are recorded, never upgraded to a validator-only claim.',
});

// --- Signing custody completion (D-P7-12 (a), documentation only) --------

export const SIGNING_CUSTODY_RECORD = Object.freeze({
  status: 'DESIGN_ONLY — no key generated, no distribution built (D-P7-12 (a))',
  algorithm: 'Ed25519 detached signatures over the release artifact + SHA-256 checksum file (design pick recorded to complete the custody record; generation is Phase 8, owner hardware)',
  custody: 'Private key owner-held, generated and stored only on owner-controlled hardware, never in this workspace, never uploaded, never generated by an agent. Public key published on the download page + in release notes.',
  rollover: Object.freeze([
    'New keypair generated on owner hardware; new public key published signed by the old key (transition statement) before first use.',
    'Overlap window: releases signed with new key, old public key kept published for verification of older releases.',
    'Compromise: owner publishes revocation notice on the download page + release notes; affected versions listed; re-sign or withdraw.',
  ]),
  no_unsigned_rule: 'No release is published unsigned once signing exists; until then every download carries the honest unsigned-build warning + SHA-256 checksum (current state). An unsigned artifact must never be presented as signed.',
  paid_code_signing: 'STOPPED under $0 (P5-T40–T47); Ed25519 self-signing is the $0 design, Windows SmartScreen reputation is not claimed.',
});

// --- Phase 8 readiness checklist (7.7, without authorizing deploy) -------

export const PHASE8_READINESS_CHECKLIST = Object.freeze([
  { item: 'Gate 8-A owner approval naming the release', state: 'OWNER DECISION — not given, not asked here' },
  { item: 'B-G8 shared-vs-separate database decision', state: 'OWNER DECISION at Phase 8 (routing "shared" stands; not decided)' },
  { item: 'D-P7-14 live QA batch run + graded (security §9.8, Proofs A/B, backup/restore + deployment rehearsal, S-3.3 attempt)', state: 'NOT RUN — batch authorization not yet presented' },
  { item: 'Push live proof (owner phone step) / Telegram live-send (owner bot)', state: 'NOT RUN — owner steps pending; caps carried authorized' },
  { item: 'Privacy ruling P-2/P-3/P-4 (lawful basis, controller, retention figures)', state: 'DRAFTS READY (Round 4 package); ruling is the owner\'s; no figure adopted' },
  { item: 'A-14 production migration', state: 'Rehearsal designed (throwaway); production application is Phase 8' },
  { item: 'Defect list: no unresolved critical/high (Gate 7-A)', state: 'See Round 4 defect list; mediums carried with owners, none silently accepted' },
  { item: 'Deployment plan + rollback plan + rollout monitoring/abort thresholds', state: 'Rehearsal plan written (this module); production figures set in the Phase 8 plan, not invented here' },
  { item: 'Release notes honesty (#37 Malware DISABLED, #6 auto-fix explainer-only, Android-only push, Granite-only BN Engine B, Gate 6-B UNMEASURED)', state: 'Required content listed; notes written at Phase 8' },
  { item: 'Post-deployment verification + handover', state: 'Phase 8 steps; M-16 remains owner-only, never re-asked' },
  { item: 'Signing custody', state: 'Record completed as documentation (Ed25519/rollover/no-unsigned); no key exists' },
]);
