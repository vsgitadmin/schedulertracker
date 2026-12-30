const { Record, CompletedLog } = require("../models");

const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");

/**
 * Every field a CompletedLog entry shares with its live Record (see the
 * model). The live Record is what the dashboards read and the CompletedLog
 * entry is what the Completed Log / Percentage & Amount pages read, so any
 * change to one of these on the Record must be copied here — otherwise the
 * pages disagree (e.g. a percentage edited after completion showing 10% on
 * the Management Dashboard but 0% on Percentage & Amount).
 *
 * Not included: the snapshot's own archive metadata (archivedAt, archivedBy)
 * and the creation/completion stamps, which archiveRecord sets.
 */
function sharedFields(record) {
  return {
    project: record.project || "",
    submissionName: record.submissionName || "",
    client: record.client || "",
    submissionType: record.submissionType || "",
    steelType: record.steelType || "",
    team: record.team || "",
    subDate: dateOnly(record.subDate),
    dueDate: dateOnly(record.dueDate),
    remarks: record.remarks || "",
    qaqc: record.qaqc || "",
    percentage: record.percentage ?? 0,
    billingStage: record.billingStage || "",
    billingAmount: record.billingAmount ?? null,
    billingLocked: !!record.billingLocked,
    billingLockedBy: record.billingLockedBy || "",
    billingLockedAt: record.billingLockedAt || null,
    billingFinanceUnlocked: !!record.billingFinanceUnlocked,
    billable: record.billable || "",
    invoiceReleased: record.invoiceReleased || "",
    invoiceReleasedBy: record.invoiceReleasedBy || "",
    invoiceReleasedAt: record.invoiceReleasedAt || null,
    invoiceNumber: record.invoiceNumber || "",
    invoiceNumberBy: record.invoiceNumberBy || "",
    invoiceNumberAt: record.invoiceNumberAt || null,
    tentativeDate: !!record.tentativeDate,
    transmittalNumber: record.transmittalNumber || "",
    bfaReceivedDate: record.bfaReceivedDate || null,
    linkedOfaIds: record.linkedOfaIds || [],
    directFab: !!record.directFab,
  };
}

/**
 * Archives a completed record snapshot into CompletedLog. Ported from
 * app.py's `_archive_record_db()`. Note: the original also defines
 * `_run_grace_period_cleanup()` / `_archive_and_delete_record()` for an
 * "auto-archive" path, but grep confirms that function is never actually
 * invoked anywhere in app.py (dead code) — only the manual COMPLETE-via-
 * update path calls this, so that's the only path ported here.
 *
 * A record completed again (reopened, then completed) already has an entry:
 * that entry is brought fully up to date instead of a second one created.
 */
async function archiveRecord(record, archivedBy = "system") {
  try {
    const existing = await CompletedLog.findOne({ recordId: record.legacyId }).select("_id").lean();
    if (existing) {
      await CompletedLog.updateOne(
        { _id: existing._id },
        {
          ...sharedFields(record),
          ...(record.completedAt ? { completedAt: new Date(record.completedAt).toISOString() } : {}),
        }
      );
      return;
    }
    await CompletedLog.create({
      archivedAt: new Date(),
      recordId: record.legacyId,
      createdAt: record.createdAt ? new Date(record.createdAt).toISOString() : "",
      completedAt: record.completedAt ? new Date(record.completedAt).toISOString() : "",
      createdBy: record.createdBy || "",
      archivedBy,
      ...sharedFields(record),
    });
  } catch (e) {
    console.error("[ARCHIVE ERROR]", e.message);
  }
}

/**
 * Mirrors a live Record onto its CompletedLog snapshot, if it has one — the
 * reverse of completedLog.js's PUT /:id. Call after every change to a Record
 * so the archive (and the Completed Log / Percentage & Amount pages reading
 * it) never goes stale.
 */
async function syncCompletedLog(record) {
  try {
    await CompletedLog.updateMany({ recordId: record.legacyId }, { $set: sharedFields(record) });
  } catch (e) {
    console.error("[ARCHIVE SYNC ERROR]", e.message);
  }
}

/**
 * syncCompletedLog for Records by legacyId — for routes that update a Record
 * with a query (updateOne/findOneAndUpdate) rather than a loaded document.
 * Only Records that have a CompletedLog entry are loaded.
 */
async function syncCompletedLogByIds(legacyIds) {
  try {
    const ids = [...new Set((legacyIds || []).map(Number).filter(Number.isFinite))];
    if (!ids.length) return;
    const archived = await CompletedLog.distinct("recordId", { recordId: { $in: ids } });
    if (!archived.length) return;
    const records = await Record.find({ legacyId: { $in: archived } }).lean();
    for (const r of records) await syncCompletedLog(r);
  } catch (e) {
    console.error("[ARCHIVE SYNC ERROR]", e.message);
  }
}

module.exports = { archiveRecord, syncCompletedLog, syncCompletedLogByIds };
