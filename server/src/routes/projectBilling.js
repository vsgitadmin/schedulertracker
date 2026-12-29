const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { Project, CompletedLog, Record, ChangeOrder } = require("../models");
const { requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const { rowStatus } = require("../services/statusEngine");
const { isChangeOrderSteelType } = require("../utils/billingStages");
const { lockMessage, isPercentageLocked, isSentToFinance, isFinanceLocked, LOCK_SELECT } = require("../services/billingLocks");
const { normalizePct } = require("../utils/percentage");
const { refreshAmounts } = require("../services/billingAmounts");
const { stageCapError } = require("../services/stageCap");

// Live records not yet marked completed — completed ones are already in CompletedLog.
const NOT_COMPLETED = { status: { $not: /^COMPLETED/i } };

const router = createSafeRouter();

/**
 * POST /api/project-billing/:name/lock — admin only. Body `{ kind: "c" | "u",
 * id, locked: bool }` — `kind` "c" is a completed submission (CompletedLog
 * _id), "u" an upcoming one (Record legacyId), as the page keys its rows.
 * Locks (or unlocks) that one submission's percentage everywhere, admins
 * included (services/billingLocks.js). Set on both the Record and its
 * CompletedLog entry so the lock holds whichever one a page edits.
 */
router.post("/:name/lock", requireRole("admin"), async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const { kind, id } = req.body;
  const locked = !!req.body.locked;
  const user = req.session.username;
  let recordId;
  let entryFilter;
  let sentToFinance = false;
  if (kind === "c" && mongoose.isValidObjectId(id)) {
    const entry = await CompletedLog.findOne({ _id: id, project: name }).select("recordId submissionName invoiceReleased").lean();
    if (!entry) return res.status(404).json({ ok: false, error: "Submission not found." });
    sentToFinance = isSentToFinance(entry);
    recordId = entry.recordId;
    entryFilter = { _id: entry._id };
  } else if (kind === "u" && Number.isFinite(Number(id))) {
    const record = await Record.findOne({ legacyId: Number(id), project: name }).select("legacyId invoiceReleased").lean();
    if (!record) return res.status(404).json({ ok: false, error: "Submission not found." });
    sentToFinance = isSentToFinance(record);
    recordId = record.legacyId;
    entryFilter = { recordId };
  } else {
    return res.status(400).json({ ok: false, error: "Unknown submission." });
  }
  if (recordId != null && !sentToFinance) {
    sentToFinance = isSentToFinance(await Record.findOne({ legacyId: recordId }).select("invoiceReleased").lean());
  }
  // Unlocking a submission sent to Finance records an admin override of that
  // lock; locking again clears it so the Finance lock applies once more.
  const set = {
    billingLocked: locked,
    billingLockedBy: locked ? user : "",
    billingLockedAt: locked ? new Date() : null,
    billingFinanceUnlocked: !locked && sentToFinance,
  };
  await CompletedLog.updateMany(entryFilter, { $set: set });
  if (recordId != null) await Record.updateOne({ legacyId: recordId }, { $set: set });
  writeLog("PROJECT-BILLING-LOCK", `'${name}' ${kind}:${id} ${locked ? "locked" : "unlocked"}${!locked && sentToFinance ? " (sent to Finance — admin override)" : ""}`, user);
  res.json({ ok: true, message: locked ? "Submission locked." : "Submission unlocked.", locked_by: set.billingLockedBy, locked_at: set.billingLockedAt });
});

/**
 * GET /api/project-billing/:name — admin only. The project's IFA and IFC
 * amounts (plus their total), every completed (archived) submission under it
 * oldest first, and every upcoming (live, not yet completed) submission by
 * due date — each with its percentage. Per-submission amounts are computed
 * client-side from these so the page can preview edits before saving. Also
 * lists the project's Change Orders (read-only here — billed on their own
 * hours × rate, outside the IFA/IFC split), and the submissions whose Type of
 * Submission is a CO one (isChangeOrderSteelType) as `co_submissions` instead
 * of in entries/upcoming — they're billed as Change Orders too.
 */
/** A row's per-submission lock (see POST /:name/lock). */
const lockFields = (d) => ({
  billing_locked: isPercentageLocked(d),
  sent_to_finance: isSentToFinance(d),
  // Locked because it was sent to Finance (an admin can still unlock it here).
  finance_locked: isFinanceLocked(d),
  billing_locked_by: d.billingLockedBy || "",
  billing_locked_at: d.billingLockedAt ? new Date(d.billingLockedAt).toISOString() : "",
});

router.get("/:name", requireRole("admin"), async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const [project, allEntries, allUpcoming, changeOrders] = await Promise.all([
    Project.findOne({ name }).select("amount ifaAmount ifcAmount").lean(),
    CompletedLog.find({ project: name }).sort({ completedAt: 1, archivedAt: 1 }).lean(),
    Record.find({ project: name, ...NOT_COMPLETED }).sort({ dueDate: 1, legacyId: 1 }).lean(),
    ChangeOrder.find({ project: name }).sort({ date: 1, createdAt: 1 }).lean(),
  ]);
  // A completed entry's live Record may have been sent to Finance after the snapshot was taken.
  const liveSent = new Set(
    await Record.distinct("legacyId", {
      legacyId: { $in: allEntries.map((e) => e.recordId).filter((id) => id != null) },
      invoiceReleased: "Yes",
    })
  );
  const entryRow = (e) => ({
    id: String(e._id),
    record_id: e.recordId,
    submission_name: e.submissionName,
    submission_type: e.submissionType,
    steel_type: e.steelType || "",
    team: e.team,
    completed_at: e.completedAt ? String(e.completedAt).slice(0, 10) : "",
    percentage: e.percentage ?? 0,
    ...lockFields(liveSent.has(e.recordId) ? { ...e, invoiceReleased: "Yes" } : e),
  });
  const upcomingRow = (r) => {
    const { status, tag } = rowStatus(r);
    return {
      id: r.legacyId,
      submission_name: r.submissionName,
      submission_type: r.submissionType,
      steel_type: r.steelType || "",
      team: r.team,
      due_date: r.dueDate ? new Date(r.dueDate).toISOString().slice(0, 10) : "",
      status,
      status_tag: tag,
      percentage: r.percentage ?? 0,
      ...lockFields(r),
    };
  };
  const isCo = (s) => isChangeOrderSteelType(s.steelType);
  res.json({
    project: name,
    amount: project?.amount || 0,
    ifa_amount: project?.ifaAmount || 0,
    ifc_amount: project?.ifcAmount || 0,
    entries: allEntries.filter((e) => !isCo(e)).map(entryRow),
    upcoming: allUpcoming.filter((r) => !isCo(r)).map(upcomingRow),
    // Completed first (oldest first), then upcoming by due date.
    co_submissions: [
      ...allEntries.filter(isCo).map((e) => ({ ...entryRow(e), key: `c:${e._id}`, completed: true })),
      ...allUpcoming.filter(isCo).map((r) => ({ ...upcomingRow(r), key: `u:${r.legacyId}`, completed: false })),
    ],
    change_orders: changeOrders.map((co) => ({
      id: String(co._id),
      co_number: co.coNumber,
      change_type: co.changeType || "",
      notes: co.notes || "",
      team: co.team || "",
      date: co.date ? new Date(co.date).toISOString().slice(0, 10) : "",
      hours: co.hours ?? 0,
      currency: co.currency || "USD",
      amount: co.amount ?? 0,
      total: co.total ?? 0,
      approval: co.approval || "Pending",
      requires_approval: !!co.requiresApproval,
      client_approved: !!co.clientApproved,
      voided: !!co.voided,
      client_approved_date: co.clientApprovedDate ? new Date(co.clientApprovedDate).toISOString().slice(0, 10) : "",
      released_to_finance: !!co.releasedToFinance,
      finance_acknowledged: !!co.financeAcknowledged,
    })),
  });
});

/**
 * PUT /api/project-billing/:name — admin only. Body: `{ ifa_amount,
 * ifc_amount, percentages: { <completedLogId>: <pct> }, upcoming_percentages:
 * { <legacyId>: <pct> } }`. Saves the project's IFA/IFC amounts (and their
 * total as `amount`) and each listed entry's percentage, mirroring a
 * completed entry's percentage onto the live Record (matched by recordId) the
 * same way completedLog.js's PUT /:id does, so the dashboard and the archive
 * can't drift apart. Upcoming percentages go straight onto the Record and get
 * carried into CompletedLog by archiveRecord when it's completed. The amounts
 * are optional — the page's per-row Update button sends just one percentage.
 */
router.put("/:name", requireRole("admin"), async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const hasAmount = req.body.ifa_amount !== undefined || req.body.ifc_amount !== undefined;
  let ifaAmount;
  let ifcAmount;
  if (hasAmount) {
    const current = await Project.findOne({ name }).select("ifaAmount ifcAmount").lean();
    ifaAmount = req.body.ifa_amount !== undefined ? Number(req.body.ifa_amount) : current?.ifaAmount || 0;
    ifcAmount = req.body.ifc_amount !== undefined ? Number(req.body.ifc_amount) : current?.ifcAmount || 0;
    if (![ifaAmount, ifcAmount].every((v) => Number.isFinite(v) && v >= 0)) {
      return res.status(400).json({ ok: false, error: "IFA and IFC amounts must be non-negative numbers." });
    }
    // The page sends the total it showed; refuse a save where the split doesn't add up to it.
    if (req.body.amount !== undefined && Math.abs(Number(req.body.amount) - ifaAmount - ifcAmount) >= 0.005) {
      return res.status(400).json({ ok: false, error: "IFA + IFC must equal the total amount." });
    }
  }
  const amount = hasAmount ? ifaAmount + ifcAmount : 0;
  const percentages = req.body.percentages || {};
  const upcomingPercentages = req.body.upcoming_percentages || {};
  for (const v of [...Object.values(percentages), ...Object.values(upcomingPercentages)]) {
    if (!Number.isFinite(Number(v))) {
      return res.status(400).json({ ok: false, error: "Percentages must be numbers." });
    }
  }

  // Only entries that really belong to this project — ignore stray ids.
  const ids = Object.keys(percentages).filter((id) => mongoose.isValidObjectId(id));
  const entries = await CompletedLog.find({ _id: { $in: ids }, project: name })
    .select(`recordId percentage ${LOCK_SELECT}`)
    .lean();
  const legacyIds = Object.keys(upcomingPercentages).map(Number).filter(Number.isFinite);
  const records = await Record.find({ legacyId: { $in: legacyIds }, project: name, ...NOT_COMPLETED })
    .select(`legacyId percentage ${LOCK_SELECT}`)
    .lean();
  // Refuse the whole save (before writing anything) if it'd change a locked submission's percentage.
  const sentIds = new Set(
    await Record.distinct("legacyId", {
      legacyId: { $in: entries.map((e) => e.recordId).filter((id) => id != null) },
      invoiceReleased: "Yes",
    })
  );
  const changes = [
    ...entries.map((e) => [sentIds.has(e.recordId) ? { ...e, invoiceReleased: "Yes" } : e, percentages[String(e._id)]]),
    ...records.map((r) => [r, upcomingPercentages[String(r.legacyId)]]),
  ];
  for (const [row, v] of changes) {
    const msg = lockMessage(row);
    if (msg && normalizePct(Number(v)) !== (row.percentage ?? 0)) {
      return res.status(403).json({ ok: false, error: msg });
    }
  }

  // The project's IFA / IFC submissions can't add up to more than 100%.
  const newPct = new Map([
    ...entries.map((e) => [`log:${e._id}`, normalizePct(Number(percentages[String(e._id)]))]),
    ...records.map((r) => [`rec:${r.legacyId}`, normalizePct(Number(upcomingPercentages[String(r.legacyId)]))]),
  ]);
  const capError = await stageCapError(name, (rows) => rows.map((row) => (newPct.has(row.key) ? { ...row, percentage: newPct.get(row.key) } : row)));
  if (capError) return res.status(400).json({ ok: false, error: capError });

  if (hasAmount) await Project.updateOne({ name }, { $set: { ifaAmount, ifcAmount, amount } }, { upsert: true });

  // The live Records' percentages — the Management & Finance Dashboards read
  // these, not the CompletedLog snapshot, so a Record that drifted from its
  // snapshot (e.g. edited after completion, before syncCompletedLog existed)
  // is brought back in line even when the entry's own value is unchanged.
  const livePct = new Map(
    (
      await Record.find({ legacyId: { $in: entries.map((e) => e.recordId).filter((id) => id != null) } })
        .select("legacyId percentage")
        .lean()
    ).map((r) => [r.legacyId, r.percentage ?? 0])
  );
  let changed = 0;
  for (const e of entries) {
    const pct = normalizePct(Number(percentages[String(e._id)]));
    const entryChanged = pct !== (e.percentage ?? 0);
    const recordDrifted = livePct.has(e.recordId) && livePct.get(e.recordId) !== pct;
    if (!entryChanged && !recordDrifted) continue;
    if (entryChanged) await CompletedLog.updateOne({ _id: e._id }, { percentage: pct });
    if (e.recordId != null) await Record.updateOne({ legacyId: e.recordId }, { percentage: pct });
    changed++;
  }

  for (const r of records) {
    const pct = normalizePct(Number(upcomingPercentages[String(r.legacyId)]));
    if (pct === (r.percentage ?? 0)) continue;
    await Record.updateOne({ _id: r._id }, { percentage: pct });
    // A reopened submission can still have a Completed Log entry — keep it in step.
    await CompletedLog.updateMany({ recordId: r.legacyId }, { $set: { percentage: pct } });
    changed++;
  }
  // Store each submission's dollar amount for the new percentages / IFA-IFC amounts.
  await refreshAmounts(name);

  const amountNote = hasAmount ? `ifa=$${ifaAmount}, ifc=$${ifcAmount}, ` : "";
  writeLog("PROJECT-BILLING-UPDATE", `'${name}' ${amountNote}${changed} percentage(s) changed`, req.session.username);
  res.json({
    ok: true,
    message: hasAmount
      ? `Saved. IFA $${ifaAmount.toLocaleString()} + IFC $${ifcAmount.toLocaleString()} = $${amount.toLocaleString()}, ${changed} percentage(s) updated.`
      : `${changed} percentage(s) updated.`,
  });
});

module.exports = router;
