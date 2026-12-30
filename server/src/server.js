const app = require("./app");
const env = require("./config/env");
const { connectDB } = require("./config/db");
const { startBackupScheduler } = require("./services/backupJob");
const { startFullBackupScheduler } = require("./services/fullBackup");
const { clearBfaOnOtherTypes } = require("./services/bfaCleanup");
const { recomputeAmounts } = require("./services/billingAmounts");
const { recomputeCoTotals } = require("./services/coTotals");
const { syncReleasedCos, syncInvoicedCos } = require("./services/changeOrderRelease");
const { renameRestrictedHolidays } = require("./services/holidayTypeRename");
const { dropUniqueHolidayDateIndex } = require("./services/holidayDateIndex");

// Defense-in-depth: every route is wrapped in asyncHandler (see middleware/asyncHandler.js)
// so request errors are handled per-request via Express's error middleware. These are a
// last-resort net for anything that still slips through (e.g. an error thrown from a
// fire-and-forget background task) — log it, don't take the whole server down.
process.on("unhandledRejection", (reason) => {
  console.error("[UNHANDLED REJECTION]", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[UNCAUGHT EXCEPTION]", err);
});

async function main() {
  await connectDB();
  // One-time data fix that's safe to repeat: old submissions of a type that
  // doesn't get a BFA lose their BFA Received Date. A failure is logged, not fatal.
  await clearBfaOnOtherTypes().catch((e) => console.error("[BFA CLEANUP] Failed:", e.message));
  // More than one holiday can share a date: drop the old one-per-date index.
  await dropUniqueHolidayDateIndex()
    .then((dropped) => dropped && console.log("[HOLIDAY INDEX] Dropped the one-holiday-per-date index."))
    .catch((e) => console.error("[HOLIDAY INDEX] Failed:", e.message));
  // Holidays saved as "Restricted Holiday" → "Flexible Holiday" (the type was renamed).
  await renameRestrictedHolidays()
    .then((n) => n && console.log(`[HOLIDAY TYPE] Renamed ${n} holiday(s) to Flexible Holiday.`))
    .catch((e) => console.error("[HOLIDAY TYPE] Failed:", e.message));
  // CO Total now includes the PE S&S calc fee — repair totals saved before that.
  await recomputeCoTotals()
    .then((n) => n && console.log(`[CO TOTALS] Updated ${n} change order(s).`))
    .catch((e) => console.error("[CO TOTALS] Failed:", e.message));
  // COs whose linked submission was invoice released from the Management
  // Dashboard before that release carried over to the CO.
  await syncReleasedCos()
    .then((n) => n && console.log(`[CO RELEASE SYNC] Released ${n} change order(s) to finance.`))
    .catch((e) => console.error("[CO RELEASE SYNC] Failed:", e.message));
  // ...and those whose linked submission already has an invoice number → Finance Approved.
  await syncInvoicedCos()
    .then((n) => n && console.log(`[CO INVOICE SYNC] Marked ${n} change order(s) Finance Approved.`))
    .catch((e) => console.error("[CO INVOICE SYNC] Failed:", e.message));
  // Backfill / repair every submission's stored billing amount (idempotent —
  // only writes rows whose amount is missing or stale).
  await recomputeAmounts()
    .then((n) => n && console.log(`[BILLING AMOUNTS] Updated ${n} submission(s).`))
    .catch((e) => console.error("[BILLING AMOUNTS] Failed:", e.message));
  startBackupScheduler();
  startFullBackupScheduler();
  const server = app.listen(env.port, () => {
    console.log(`[SERVER] Schedule Tracker API listening on http://localhost:${env.port}`);
  });
  // Node drops any request not fully received within 5 minutes, which cuts off uploading a large
  // backup to restore over a slower connection. Allow an hour (headers keep their own 1-minute limit).
  server.requestTimeout = 60 * 60 * 1000;
}

main().catch((e) => {
  console.error("[FATAL] Failed to start server:", e);
  process.exit(1);
});
