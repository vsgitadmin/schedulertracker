const { CompletedLog } = require("../models");

/** The Edit-form details a CompletedLog entry keeps alongside its snapshot (see the model). */
function detailFields(record) {
  return {
    tentativeDate: !!record.tentativeDate,
    transmittalNumber: record.transmittalNumber || "",
    bfaReceivedDate: record.bfaReceivedDate || null,
    linkedOfaIds: record.linkedOfaIds || [],
    noOfaReason: record.noOfaReason || "",
  };
}

/**
 * Archives a completed record snapshot into CompletedLog. Ported from
 * app.py's `_archive_record_db()`. Note: the original also defines
 * `_run_grace_period_cleanup()` / `_archive_and_delete_record()` for an
 * "auto-archive" path, but grep confirms that function is never actually
 * invoked anywhere in app.py (dead code) — only the manual COMPLETE-via-
 * update path calls this, so that's the only path ported here.
 */
async function archiveRecord(record, archivedBy = "system") {
  try {
    const existing = await CompletedLog.findOne({ recordId: record.legacyId });
    if (existing) {
      if (record.qaqc && !existing.qaqc) {
        await CompletedLog.updateOne({ _id: existing._id }, { qaqc: record.qaqc });
      }
      return;
    }
    await CompletedLog.create({
      archivedAt: new Date(),
      recordId: record.legacyId,
      project: record.project || "",
      submissionName: record.submissionName || "",
      client: record.client || "",
      submissionType: record.submissionType || "",
      steelType: record.steelType || "",
      team: record.team || "",
      subDate: record.subDate ? new Date(record.subDate).toISOString().slice(0, 10) : "",
      dueDate: record.dueDate ? new Date(record.dueDate).toISOString().slice(0, 10) : "",
      remarks: record.remarks || "",
      createdAt: record.createdAt ? new Date(record.createdAt).toISOString() : "",
      completedAt: record.completedAt ? new Date(record.completedAt).toISOString() : "",
      createdBy: record.createdBy || "",
      archivedBy,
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
      ...detailFields(record),
    });
  } catch (e) {
    console.error("[ARCHIVE ERROR]", e.message);
  }
}

/**
 * Mirrors a live Record's edited details onto its CompletedLog snapshot, if it
 * has one — the reverse of completedLog.js's PUT /:id (same fields), so an
 * edit made from the records list after completion doesn't leave the archive
 * (and the Completed Log / Percentage & Amount pages reading it) stale.
 */
async function syncCompletedLog(record) {
  try {
    await CompletedLog.updateOne(
      { recordId: record.legacyId },
      {
        project: record.project || "",
        submissionName: record.submissionName || "",
        client: record.client || "",
        submissionType: record.submissionType || "",
        steelType: record.steelType || "",
        team: record.team || "",
        subDate: record.subDate ? new Date(record.subDate).toISOString().slice(0, 10) : "",
        dueDate: record.dueDate ? new Date(record.dueDate).toISOString().slice(0, 10) : "",
        remarks: record.remarks || "",
        percentage: record.percentage ?? 0,
        billingLocked: !!record.billingLocked,
        billingLockedBy: record.billingLockedBy || "",
        billingLockedAt: record.billingLockedAt || null,
      billingFinanceUnlocked: !!record.billingFinanceUnlocked,
        ...detailFields(record),
      }
    );
  } catch (e) {
    console.error("[ARCHIVE SYNC ERROR]", e.message);
  }
}

module.exports = { archiveRecord, syncCompletedLog };
