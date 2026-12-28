const { ChangeOrder, Record } = require("../models");

/**
 * Keeps a Change Order's Invoice Released / Release to Finance in step with
 * its linked submissions when those are released from the Management
 * Dashboard (routes/managementDashboard.js), which only touches the Record.
 * The CO's own Invoice Released route (routes/changeOrders.js) already does
 * the reverse (CO → linked records).
 */

const linkedTo = (id) => ({
  voided: { $ne: true },
  $or: [{ linkedSubmissionIds: id }, { sourceRecordId: id }],
});

/** Submission `legacyId` was invoice released → mark its (non-void) COs released to finance. */
async function releaseCosForSubmission(legacyId, user) {
  if (legacyId == null) return 0;
  const now = new Date();
  const res = await ChangeOrder.updateMany(
    { ...linkedTo(legacyId), releasedToFinance: { $ne: true } },
    {
      $set: {
        invoiceReleased: "Yes",
        invoiceReleasedReason: "",
        invoiceReleasedBy: user,
        invoiceReleasedAt: now,
        releasedToFinance: true,
        releasedToFinanceBy: user,
        releasedToFinanceAt: now,
        updatedBy: user,
        updatedAt: now,
      },
    }
  );
  return res.modifiedCount || 0;
}

/**
 * Submission `legacyId`'s release was reverted → un-release its COs, unless
 * Finance has already acted on the CO (invoice number / Finance Approved) or
 * another linked submission is still released.
 */
async function revertCosForSubmission(legacyId, user) {
  if (legacyId == null) return 0;
  const cos = await ChangeOrder.find({
    ...linkedTo(legacyId),
    releasedToFinance: true,
    financeAcknowledged: { $ne: true },
    invoiceNumber: { $in: [null, ""] },
  });
  let n = 0;
  for (const co of cos) {
    const others = new Set(co.linkedSubmissionIds || []);
    if (co.sourceRecordId != null) others.add(co.sourceRecordId);
    others.delete(legacyId);
    if (others.size && (await Record.exists({ legacyId: { $in: [...others] }, invoiceReleased: "Yes" }))) continue;
    co.set({
      invoiceReleased: "",
      invoiceReleasedReason: "",
      invoiceReleasedBy: user,
      invoiceReleasedAt: new Date(),
      releasedToFinance: false,
      releasedToFinanceBy: user,
      releasedToFinanceAt: new Date(),
      updatedBy: user,
      updatedAt: new Date(),
    });
    await co.save();
    n++;
  }
  return n;
}

/**
 * Finance entered (or cleared) an invoice number on submission `legacyId` →
 * carry it onto its released COs: entering one marks them Finance Approved;
 * clearing it undoes that on COs still holding that same number.
 */
async function setInvoiceNumberOnCos(legacyId, invoiceNumber, previousNumber, user) {
  if (legacyId == null) return 0;
  const now = new Date();
  if (invoiceNumber) {
    const res = await ChangeOrder.updateMany(
      { ...linkedTo(legacyId), releasedToFinance: true },
      {
        $set: {
          invoiceNumber,
          invoiceNumberBy: user,
          invoiceNumberAt: now,
          financeAcknowledged: true,
          financeAcknowledgedBy: user,
          financeAcknowledgedAt: now,
          updatedBy: user,
          updatedAt: now,
        },
      }
    );
    return res.modifiedCount || 0;
  }
  if (!previousNumber) return 0;
  const res = await ChangeOrder.updateMany(
    { ...linkedTo(legacyId), releasedToFinance: true, invoiceNumber: previousNumber },
    {
      $set: {
        invoiceNumber: "",
        invoiceNumberBy: "",
        invoiceNumberAt: null,
        financeAcknowledged: false,
        financeAcknowledgedBy: "",
        financeAcknowledgedAt: null,
        updatedBy: user,
        updatedAt: now,
      },
    }
  );
  return res.modifiedCount || 0;
}

/**
 * One-time repair, safe to repeat: COs whose linked billable submission was
 * invoice released from the Management Dashboard before this sync existed.
 */
async function syncReleasedCos() {
  const cos = await ChangeOrder.find({ voided: { $ne: true }, releasedToFinance: { $ne: true } })
    .select("linkedSubmissionIds sourceRecordId")
    .lean();
  let n = 0;
  for (const co of cos) {
    const ids = new Set(co.linkedSubmissionIds || []);
    if (co.sourceRecordId != null) ids.add(co.sourceRecordId);
    if (!ids.size) continue;
    const released = await Record.findOne({ legacyId: { $in: [...ids] }, billable: "Yes", invoiceReleased: "Yes" })
      .select("legacyId invoiceReleasedBy")
      .lean();
    if (released) n += await releaseCosForSubmission(released.legacyId, released.invoiceReleasedBy || "system");
  }
  return n;
}

/**
 * One-time repair, safe to repeat: released COs not yet Finance Approved whose
 * linked submission already has an invoice number.
 */
async function syncInvoicedCos() {
  const cos = await ChangeOrder.find({ voided: { $ne: true }, releasedToFinance: true, financeAcknowledged: { $ne: true } })
    .select("linkedSubmissionIds sourceRecordId")
    .lean();
  let n = 0;
  for (const co of cos) {
    const ids = new Set(co.linkedSubmissionIds || []);
    if (co.sourceRecordId != null) ids.add(co.sourceRecordId);
    if (!ids.size) continue;
    const invoiced = await Record.findOne({ legacyId: { $in: [...ids] }, invoiceNumber: { $nin: [null, ""] } })
      .select("legacyId invoiceNumber invoiceNumberBy")
      .lean();
    if (invoiced) n += await setInvoiceNumberOnCos(invoiced.legacyId, invoiced.invoiceNumber, "", invoiced.invoiceNumberBy || "system");
  }
  return n;
}

module.exports = { releaseCosForSubmission, revertCosForSubmission, setInvoiceNumberOnCos, syncReleasedCos, syncInvoicedCos };
