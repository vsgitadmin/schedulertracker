const express = require("express");
const createSafeRouter = require("../utils/safeRouter");
const ExcelJS = require("exceljs");
const { CompletedLog, Record } = require("../models");
const { requireAuth, requireRole, viewerOf } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const { canEditCompletedLog, canEditInvoiceReleased } = require("../services/settingsService");
const { belongsTo } = require("../services/recordVisibility");
const { displayPct, editedPct } = require("../utils/percentage");
const { percentageLockError, isPercentageLocked, isFinanceLocked, LOCK_SELECT } = require("../services/billingLocks");
const { refreshAmounts } = require("../services/billingAmounts");
const { stageCapError, replaceSubmission } = require("../services/stageCap");
const { getAllowedTeamsForUser, getCrossTeamPeers } = require("../services/userHelpers");
const { requiresBfa } = require("../utils/bfa");
const { parseLinkedOfaIds, resolveDirectFab, ofaLinkError } = require("../services/ofaLinks");
const statusEngine = require("../services/statusEngine");

const parseTentative = (v) => ["true", "yes", "1", "on"].includes(String(v ?? "").trim().toLowerCase());

const router = createSafeRouter();

const AUTO_ACTORS = new Set(["auto-delete", "auto-archive"]);

/**
 * Usernames whose entries the caller may see, or null for everything — the
 * same scope as the records dashboard:
 * - management: themselves + their Allowed Teams; no Allowed Teams = all.
 * - team_lead: themselves, plus — for every cross-team ("Allow all team leads
 *   to view each other's records") management user they're linked to — that
 *   management user and the team leads under them.
 */
async function visibleUsers(username, role) {
  if (role === "management") {
    const allowed = await getAllowedTeamsForUser(username);
    return allowed.length ? [username, ...allowed] : null;
  }
  if (role === "team_lead") return [username, ...(await getCrossTeamPeers(username))];
  return null;
}

async function fetchScoped(req) {
  const { username, role } = viewerOf(req);
  let rows = await CompletedLog.find({}).sort({ archivedAt: -1 }).lean();
  const users = await visibleUsers(username, role);
  if (users) {
    const lower = users.map((u) => u.toLowerCase());
    rows = rows.filter((e) => lower.some((u) => belongsTo(e, u)));
  }
  return rows;
}

/** 'YYYY-MM-DDTHH:MM:SS.sssZ' (or already-blank) -> 'YYYY-MM-DD HH:MM'. */
function fmtMinute(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(0, 16).replace("T", " ");
}

function toClient(e) {
  return {
    id: String(e._id),
    archived_at: fmtMinute(e.archivedAt),
    record_id: e.recordId,
    project: e.project,
    submission_name: e.submissionName,
    client: e.client,
    submission_type: e.submissionType,
    steel_type: e.steelType || "",
    team: e.team,
    sub_date: e.subDate,
    due_date: e.dueDate,
    remarks: e.remarks,
    created_at: fmtMinute(e.createdAt),
    completed_at: fmtMinute(e.completedAt),
    created_by: e.createdBy,
    archived_by: e.archivedBy,
    qaqc: e.qaqc,
    percentage: displayPct(e.percentage),
    billing_locked: isPercentageLocked(e),
    finance_locked: isFinanceLocked(e),
    billable: e.billable || "",
    invoice_released: e.invoiceReleased || "",
    tentative_date: !!e.tentativeDate,
    transmittal_number: e.transmittalNumber || "",
    bfa_received_date: e.bfaReceivedDate ? statusEngine.fmtDateOnlyISO(e.bfaReceivedDate) : "",
    linked_ofa_ids: (e.linkedOfaIds || []).map(String),
    direct_fab: !!e.directFab,
  };
}

/** GET /api/completed-log — admin/management/team_lead. */
router.get("/", requireRole("admin", "management", "team_lead"), async (req, res) => {
  const rows = await fetchScoped(req);
  const teams = [...new Set(rows.map((r) => r.team).filter(Boolean))].sort();
  const archivers = [...new Set(rows.map((r) => r.archivedBy).filter((a) => a && !AUTO_ACTORS.has(a)))].sort();
  const types = [...new Set(rows.map((r) => r.submissionType).filter(Boolean))].sort();
  const autoCount = rows.filter((r) => AUTO_ACTORS.has(r.archivedBy)).length;

  res.json({
    entries: rows.map(toClient),
    filters: { teams, archivers, types },
    total: rows.length,
    auto_count: autoCount,
    marked_by_user_count: rows.length - autoCount,
  });
});

/** GET /api/completed-log/export */
router.get("/export", requireRole("admin", "management", "team_lead"), async (req, res) => {
  const rows = await fetchScoped(req);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Completed Log");
  ws.addRow(["Archived At", "ID", "Project", "Submission", "Client", "Type", "Team", "Sub Date", "Due Date", "Completed At", "QC Done", "Percentage", "Billable", "Invoice Released", "Created By", "Archived By"]);
  for (const r of rows) {
    ws.addRow([
      new Date(r.archivedAt).toISOString().slice(0, 19).replace("T", " "),
      r.recordId,
      r.project,
      r.submissionName,
      r.client,
      r.submissionType,
      r.team,
      r.subDate,
      r.dueDate,
      r.completedAt,
      r.qaqc,
      displayPct(r.percentage),
      r.billable || "",
      r.invoiceReleased || "",
      r.createdBy,
      r.archivedBy,
    ]);
  }

  const ts = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const filename = `completed_log_${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}.xlsx`;

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
});

/**
 * POST /api/completed-log/:id/toggle-field — updates Billable or Invoice
 * Released on the archived log entry itself, and also on the live Record
 * (matched by its `recordId`/legacyId) when that record still exists, so the
 * two never drift apart — this is the one place either field can still be
 * corrected once a submission has aged off the main dashboard. Unlike
 * records.js's identically-named toggle (which gates billable by role),
 * billable here is gated by the Settings page's "who can edit completed log"
 * list (settingsService.canEditCompletedLog) — that list already grants
 * editing rights over every other field on this log, so it's the sole gate
 * here rather than an addition to a role check; admins still always pass,
 * since canEditCompletedLog itself allows role === "admin".
 * invoice_released needs the Settings page's editors list (settingsService.canEditInvoiceReleased).
 */
router.post("/:id/toggle-field", requireAuth, async (req, res) => {
  const field = String(req.body.field || "").trim();
  const value = String(req.body.value || "").trim();
  if (!["billable", "invoice_released"].includes(field)) {
    return res.status(400).json({ ok: false, error: "Invalid field" });
  }
  if (!["Yes", "No", ""].includes(value)) {
    return res.status(400).json({ ok: false, error: "Invalid value" });
  }
  if (field === "billable") {
    if (!(await canEditCompletedLog(req.session.userId, req.session.role))) {
      return res.status(403).json({ ok: false, error: "Not allowed." });
    }
  } else if (!(await canEditInvoiceReleased(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "Not allowed." });
  }
  const dbField = field === "billable" ? "billable" : "invoiceReleased";

  try {
    const entry = await CompletedLog.findByIdAndUpdate(req.params.id, { [dbField]: value }, { new: true });
    if (!entry) return res.status(404).json({ ok: false, error: "Entry not found" });
    if (entry.recordId != null) {
      await Record.updateOne({ legacyId: entry.recordId }, { [dbField]: value });
    }
    writeLog("COMPLETED-LOG-FIELD-UPDATE", `id=${req.params.id} ${field}='${value}'`, req.session.username);
    res.json({ ok: true, value });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * PUT /api/completed-log/:id — edit an archived entry's details. Gated by the
 * Settings page's "who can edit completed log" list (settingsService.canEditCompletedLog),
 * same pattern as records.js's PUT /:id. Also mirrors the edited fields onto the
 * live Record (matched by recordId) when it still exists, so the dashboard and
 * the archive can't drift apart for a submission that hasn't aged off yet.
 */
router.put("/:id", requireAuth, async (req, res) => {
  if (!(await canEditCompletedLog(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to edit the completed log." });
  }
  const b = req.body;
  const project = (b.project || "").trim();
  const submissionName = (b.submission_name || "").trim();
  const client = (b.client || "").trim();
  const submissionType = (b.submission_type || "").trim();
  const team = (b.team || "").trim();

  if (!project || !submissionName || !client || !submissionType || !team) {
    return res.status(400).json({ ok: false, error: "Please fill all required fields." });
  }

  const update = {
    project,
    submissionName,
    client,
    submissionType,
    steelType: (b.steel_type || "").trim(),
    team,
    subDate: (b.sub_date || "").trim(),
    dueDate: (b.due_date || "").trim(),
    remarks: (b.remarks || "").trim(),
  };
  // Edit-form details — each only touched when sent. The BFA date, as on a live
  // Record (records.js PUT /:id), only applies to an OFA / Revision / Reapproval;
  // every entry here is completed, so that's the only condition.
  if (b.tentative_date !== undefined) update.tentativeDate = parseTentative(b.tentative_date);
  if (b.transmittal_number !== undefined) update.transmittalNumber = String(b.transmittal_number || "").trim();
  if (b.linked_ofa_ids !== undefined) update.linkedOfaIds = parseLinkedOfaIds(b.linked_ofa_ids);
  // Also cleared when the type is no longer FAB, whether or not the form sent it.
  if (b.direct_fab !== undefined || !resolveDirectFab(true, submissionType)) {
    update.directFab = resolveDirectFab(b.direct_fab, submissionType);
  }
  if (!requiresBfa(submissionType)) update.bfaReceivedDate = null;
  else if (b.bfa_received_date !== undefined) {
    const bfaRaw = String(b.bfa_received_date || "").trim();
    const bfa = bfaRaw ? statusEngine.parseDate(bfaRaw) : null;
    if (bfaRaw && !bfa) return res.status(400).json({ ok: false, error: "Invalid BFA received date." });
    update.bfaReceivedDate = bfa;
  }
  try {
    const current = await CompletedLog.findById(req.params.id)
      .select(`percentage recordId submissionType tentativeDate linkedOfaIds directFab ${LOCK_SELECT}`)
      .lean();
    // Only a form that sends the links can fix them, so only that one is checked.
    if (current && update.linkedOfaIds !== undefined) {
      const linkError = await ofaLinkError({
        project,
        submissionType,
        tentativeDate: update.tentativeDate ?? !!current.tentativeDate,
        directFab: update.directFab ?? !!current.directFab,
        requestedIds: update.linkedOfaIds,
        linkedOfaIds: update.linkedOfaIds,
        before: current,
      });
      if (linkError) return res.status(400).json({ ok: false, error: linkError });
    }
    const pct = editedPct(b.percentage, current?.percentage);
    if (pct !== undefined) update.percentage = pct;
    // Submission locked on the Percentage & Amount page — for every role.
    // Also check the live Record, in case it was sent to Finance after this snapshot was taken.
    const live = current?.recordId != null
      ? await Record.findOne({ legacyId: current.recordId }).select(`percentage ${LOCK_SELECT}`).lean()
      : null;
    const nextPct = update.percentage ?? current?.percentage;
    const pctLockError =
      percentageLockError(current, nextPct) ||
      (live && isPercentageLocked(live) ? percentageLockError({ ...live, percentage: current?.percentage }, nextPct) : null);
    if (pctLockError) return res.status(403).json({ ok: false, error: pctLockError });
    // The project's IFA / IFC submissions can't add up to more than 100%.
    const ownRow = { submissionType: update.submissionType, steelType: update.steelType, percentage: nextPct || 0 };
    const capError = await stageCapError(update.project, replaceSubmission(current?.recordId ?? null, ownRow, [`log:${req.params.id}`]), ownRow);
    if (capError) return res.status(400).json({ ok: false, error: capError });

    const entry = await CompletedLog.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!entry) return res.status(404).json({ ok: false, error: "Entry not found" });
    if (entry.recordId != null) {
      await Record.updateOne(
        { legacyId: entry.recordId },
        {
          project,
          submissionName,
          client,
          submissionType,
          steelType: update.steelType,
          team,
          remarks: update.remarks,
          // Dates are "YYYY-MM-DD" strings here, Dates on the Record — copy only valid ones.
          ...(statusEngine.parseDate(update.subDate) ? { subDate: statusEngine.parseDate(update.subDate) } : {}),
          ...(statusEngine.parseDate(update.dueDate) ? { dueDate: statusEngine.parseDate(update.dueDate) } : {}),
          ...(update.percentage !== undefined ? { percentage: update.percentage } : {}),
          ...(update.tentativeDate !== undefined ? { tentativeDate: update.tentativeDate } : {}),
          ...(update.transmittalNumber !== undefined ? { transmittalNumber: update.transmittalNumber } : {}),
          ...(update.linkedOfaIds !== undefined ? { linkedOfaIds: update.linkedOfaIds } : {}),
          ...(update.directFab !== undefined ? { directFab: update.directFab } : {}),
          ...(update.bfaReceivedDate !== undefined ? { bfaReceivedDate: update.bfaReceivedDate } : {}),
        }
      );
    }
    await refreshAmounts(project);
    writeLog("COMPLETED-LOG-UPDATE", `id=${req.params.id} '${project}'/'${submissionName}'`, req.session.username);
    res.json({ ok: true, message: "Completed Log entry updated.", entry: toClient(entry.toObject()) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** GET /api/completed-log/backfill-qaqc — admin only, one-off repair: copy qaqc from records where missing. */
router.get("/backfill-qaqc", requireRole("admin"), async (req, res) => {
  try {
    const missing = await CompletedLog.find({ $or: [{ qaqc: null }, { qaqc: "" }] }).lean();
    let updated = 0;
    for (const entry of missing) {
      const record = await Record.findOne({ legacyId: entry.recordId }).select("qaqc").lean();
      if (record && record.qaqc) {
        await CompletedLog.updateOne({ _id: entry._id }, { qaqc: record.qaqc });
        updated++;
      }
    }
    writeLog("BACKFILL-QAQC", `Updated ${updated} completed_log rows`, req.session.username);
    res.type("text").send(`Backfill done. Updated ${updated} rows.`);
  } catch (e) {
    res.type("text").status(500).send(`Error: ${e.message}`);
  }
});

/** GET /api/completed-log/backfill-billing — admin only, one-off repair: copy
 * billable/invoiceReleased from records where missing (added after these rows existed). */
router.get("/backfill-billing", requireRole("admin"), async (req, res) => {
  try {
    const missing = await CompletedLog.find({
      $or: [{ billable: { $in: [null, ""] } }, { invoiceReleased: { $in: [null, ""] } }],
    }).lean();
    let updated = 0;
    for (const entry of missing) {
      const record = await Record.findOne({ legacyId: entry.recordId }).select("billable invoiceReleased").lean();
      if (!record) continue;
      const update = {};
      if (!entry.billable && record.billable) update.billable = record.billable;
      if (!entry.invoiceReleased && record.invoiceReleased) update.invoiceReleased = record.invoiceReleased;
      if (Object.keys(update).length) {
        await CompletedLog.updateOne({ _id: entry._id }, update);
        updated++;
      }
    }
    writeLog("BACKFILL-BILLING", `Updated ${updated} completed_log rows`, req.session.username);
    res.type("text").send(`Backfill done. Updated ${updated} rows.`);
  } catch (e) {
    res.type("text").status(500).send(`Error: ${e.message}`);
  }
});

module.exports = router;
