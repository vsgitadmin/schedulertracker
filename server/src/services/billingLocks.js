/**
 * Per-submission percentage lock. A submission is locked when either:
 *  - it was locked by hand on the Percentage & Amount page
 *    (Record.billingLocked / CompletedLog.billingLocked), or
 *  - it has been sent to Finance (invoiceReleased === "Yes", set from the
 *    Management Dashboard or any Invoice Released toggle) — until the release is
 *    reverted, or an admin unlocks it there (billingFinanceUnlocked).
 * While locked, its percentage can't change from any route, for any role,
 * admins included, so every percentage write goes through percentageLockError.
 */

const LOCKED_MSG =
  "This submission's percentage is locked on the Percentage & Amount page — unlock it there to change it.";
const FINANCE_LOCKED_MSG =
  "This submission has been sent to Finance — its percentage is locked. An admin can unlock it on the Percentage & Amount page.";

/** Fields a lock check needs — add to `.select()` calls that feed percentageLockError. */
const LOCK_SELECT = "billingLocked invoiceReleased billingFinanceUnlocked";

const isSentToFinance = (doc) => doc?.invoiceReleased === "Yes";
/** Locked because it was sent to Finance (and no admin has unlocked it since). */
const isFinanceLocked = (doc) => isSentToFinance(doc) && !doc?.billingFinanceUnlocked;
const isPercentageLocked = (doc) => !!doc?.billingLocked || isFinanceLocked(doc);

/** Why `doc` is locked (the error message), or null when it isn't. */
function lockMessage(doc) {
  if (isFinanceLocked(doc)) return FINANCE_LOCKED_MSG;
  if (doc?.billingLocked) return LOCKED_MSG;
  return null;
}

/**
 * Why changing `before`'s percentage to `nextPct` isn't allowed, or null when
 * it is. `before` is the stored Record / CompletedLog doc (or null for a new
 * submission, which can't be locked yet).
 */
function percentageLockError(before, nextPct) {
  const msg = lockMessage(before);
  if (!msg) return null;
  return (Number(nextPct) || 0) !== (Number(before.percentage) || 0) ? msg : null;
}

module.exports = {
  percentageLockError,
  isPercentageLocked,
  isSentToFinance,
  isFinanceLocked,
  lockMessage,
  LOCK_SELECT,
  LOCKED_MSG,
  FINANCE_LOCKED_MSG,
};
