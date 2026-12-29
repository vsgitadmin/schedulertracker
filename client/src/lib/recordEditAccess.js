import { isReviewer } from "./roles";

// Mirrors OWN_EDIT_WINDOW_MS in server/src/routes/records.js — the server is
// the authority; this only decides whether to show the Edit button.
const OWN_EDIT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Why `record`'s percentage can't be edited, or null when it can (enforced on
 * the server too). Locked when sent to Finance (`finance_locked`: Invoice
 * Released = Yes and no admin has unlocked it on the Percentage & Amount page) or
 * locked on the Percentage & Amount page (`billing_locked`) — either blocks
 * everyone, admins included.
 * `user` is unused but kept so callers don't change if a role rule returns.
 */
// eslint-disable-next-line no-unused-vars
export function percentageLockReason(user, record) {
  if (record?.finance_locked) return "Sent to Finance — the percentage is locked (an admin can unlock it on the Percentage & Amount page)";
  return record?.billing_locked ? "Locked on the Percentage & Amount page — unlock it there to change it" : null;
}

export function isPercentageLockedFor(user, record) {
  return !!percentageLockReason(user, record);
}

/** Global "update records" permission, or within one hour of the record's creation time. */
export function canEditRecord(user, record) {
  if (user?.role === "client" || isReviewer(user)) return false; // view only logins
  if (user?.can_update_records) return true;
  if (!user || !record?.created_at_raw) return false;
  const age = Date.now() - new Date(record.created_at_raw).getTime();
  return age >= 0 && age < OWN_EDIT_WINDOW_MS;
}
