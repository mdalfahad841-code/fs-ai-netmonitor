/**
 * FS AI NetMonitor — privacy disclosure (Phase 8 Round 1, 2026-12-16).
 *
 * Owner rulings implemented (2026-12-16 Dhaka):
 * - D-P8-1 (08:37): data controller name is "FS AI" (typed by the owner;
 *   NOT a personal name). Jurisdiction as presented: Bangladesh.
 * - D-P8-2 (08:38): per-purpose lawful-basis table + processor list adopted.
 * - D-P8-3 (08:36): audit-log retention 180 days.
 * - D-P8-4 (08:37): IP null at collection except auth/security actions;
 *   those IPs nulled at 30 days.
 *
 * Figures are read from RETENTION so the disclosure can never drift from
 * the code that enforces them. Wired into the Settings surface
 * (handlers.mjs getMyPreferences returns it as `privacy_disclosure`;
 * audit 51 M-1 fix, 2026-12-16) so the release-notes promise "Full
 * disclosure in Settings" is backed by code. Publication itself stays
 * Gate 8-A gated; nothing here deploys or publishes anything live.
 *
 * Backup-encryption sentence: deliberately ABSENT. Encrypted backup
 * storage is not built or rehearsed live — backupRestore.mjs only carries
 * the handling instruction "encrypt at rest with an owner-held key before
 * storage or transfer". The sentence publishes only once that is true
 * (privacy package, P-12 condition). What IS true and stated: a restore
 * applies the deletion journal so deleted data does not come back
 * (harness-proven; live re-proof is Round 2, P-7 box UNCHECKED).
 */
import { RETENTION } from './constants.mjs';

export const PRIVACY_CONTROLLER = Object.freeze({
  name: 'FS AI', // D-P8-1: owner-typed, not a personal name
  jurisdiction: 'Bangladesh', // D-P8-1: as presented to the owner
});

export const LAWFUL_BASIS = Object.freeze([
  Object.freeze({ purpose: 'Account and monitoring data', basis: 'Contract — providing the service you signed up for' }),
  // Figures read from RETENTION (audit 51 L-2): a re-ruled figure must
  // move the basis table with the disclosure text, never drift from it.
  Object.freeze({ purpose: 'Security audit logs', basis: `Legitimate interests — accountability and abuse prevention, balanced against minimisation (IP kept only for auth/security actions, nulled at ${RETENTION.AUDIT_IP_DAYS} days; logs deleted at ${RETENTION.AUDIT_LOGS_DAYS} days)` }),
  Object.freeze({ purpose: 'AI explanations', basis: 'Contract, user-triggered — your question text is never stored' }),
  Object.freeze({ purpose: 'Notifications', basis: 'Consent — push permission / Telegram opt-in, only if you turn them on' }),
]);

export const PROCESSORS = Object.freeze([
  Object.freeze({ name: 'Cloudflare (Workers, D1, Workers AI)', receives: 'Account, monitoring configuration and results, audit logs; AI explanation evidence packets (never your question text)' }),
  Object.freeze({ name: 'Telegram', receives: 'Alert messages only, and only if you connect a bot' }),
  Object.freeze({ name: 'Push services (browser push endpoints)', receives: 'Push notification payloads only, and only if you allow notifications' }),
]);

export const PRIVACY_DISCLOSURE = Object.freeze({
  controller: PRIVACY_CONTROLLER.name,
  jurisdiction: PRIVACY_CONTROLLER.jurisdiction,
  audit_logs_days: RETENTION.AUDIT_LOGS_DAYS, // 180 (D-P8-3)
  ip_days: RETENTION.AUDIT_IP_DAYS, // 30 (D-P8-4)
  results_raw_days: RETENTION.RESULTS_RAW_DAYS, // 7
  results_hourly_days: RETENTION.RESULTS_HOURLY_DAYS, // 90
  results_daily_days: RETENTION.RESULTS_DAILY_DAYS, // 365
  lawful_basis: LAWFUL_BASIS,
  processors: PROCESSORS,
  // No backup-encryption claim: not built/rehearsed (see header).
  backup_encryption_claimed: false,
  en:
    `FS AI NetMonitor is operated by ${PRIVACY_CONTROLLER.name} (${PRIVACY_CONTROLLER.jurisdiction}). ` +
    'It stores your account, your monitoring configuration and results, and security audit logs. ' +
    'AI explanations are stored in your account and can be deleted at any time; your question text is ' +
    'never stored, and a hash-only audit reference (no question text, no answer text) is kept for accountability. ' +
    'Your IP address is stored only on authentication and security audit events, and is removed after ' +
    `${RETENTION.AUDIT_IP_DAYS} days; other audit events store no IP address. ` +
    `Retention periods: audit logs ${RETENTION.AUDIT_LOGS_DAYS} days; raw results ${RETENTION.RESULTS_RAW_DAYS} days, ` +
    `hourly ${RETENTION.RESULTS_HOURLY_DAYS} days, daily ${RETENTION.RESULTS_DAILY_DAYS} days. ` +
    'A restore applies the deletion journal so deleted data does not come back. ' +
    'You can export your data and delete your account (anonymised after a 30-day grace period).',
  bn:
    `FS AI NetMonitor পরিচালনা করে ${PRIVACY_CONTROLLER.name} (বাংলাদেশ)। ` +
    'এটি আপনার অ্যাকাউন্ট, আপনার মনিটরিং সেটিংস ও ফলাফল, এবং নিরাপত্তা অডিট লগ সংরক্ষণ করে। ' +
    'AI ব্যাখ্যা আপনার অ্যাকাউন্টে থাকে এবং যেকোনো সময় মুছে ফেলা যায়; আপনার প্রশ্নের লেখা কখনোই ' +
    'সংরক্ষণ করা হয় না, আর জবাবদিহির জন্য শুধু হ্যাশ-ভিত্তিক একটি অডিট রেফারেন্স রাখা হয় ' +
    '(প্রশ্নের লেখা নয়, উত্তরের লেখাও নয়)। ' +
    'আপনার IP ঠিকানা শুধু লগইন ও নিরাপত্তা-সংক্রান্ত অডিট ঘটনায় রাখা হয়, এবং ' +
    `${RETENTION.AUDIT_IP_DAYS} দিন পর তা মুছে ফেলা হয়; অন্য অডিট ঘটনায় কোনো IP ঠিকানা রাখা হয় না। ` +
    `সংরক্ষণের মেয়াদ: অডিট লগ ${RETENTION.AUDIT_LOGS_DAYS} দিন; কাঁচা ফলাফল ${RETENTION.RESULTS_RAW_DAYS} দিন, ` +
    `ঘণ্টাভিত্তিক ${RETENTION.RESULTS_HOURLY_DAYS} দিন, দিনভিত্তিক ${RETENTION.RESULTS_DAILY_DAYS} দিন। ` +
    'রিস্টোরের সময় মুছে ফেলার জার্নাল প্রয়োগ করা হয়, যাতে মুছে ফেলা তথ্য ফিরে না আসে। ' +
    'আপনি আপনার তথ্য রপ্তানি করতে এবং অ্যাকাউন্ট মুছে ফেলতে পারবেন (৩০ দিনের অপেক্ষার পর নাম-পরিচয় মুছে ফেলা হয়)।',
});
