const createSafeRouter = require("../utils/safeRouter");
const { Rfi, Record, CompletedLog, ChangeOrder } = require("../models");
const { requireRole } = require("../middleware/auth");
const { loadRecords, belongsTo } = require("../services/recordVisibility");
const { getAccessUsers } = require("../services/userHelpers");
const statusEngine = require("../services/statusEngine");
const { computeRfiStatus, isRfiApproved, isRfiAnswered, REMINDER_AFTER_DAYS } = require("./rfis");

/**
 * The Reminders page (client app/reminders):
 *  - RFI Reminder: submissions due within RFI_DUE_WINDOW_DAYS working days (or
 *    overdue) that still have an RFI awaiting a reply, one row per submission
 *    listing those RFIs.
 *  - Pending Fab Submission: FAB / FIELD USE / REVISION submissions that still
 *    aren't completed (on hold included), whatever their planned submission
 *    date, with the BFA date of the OFA(s) they follow up on.
 *  - RFI Approval (admins only, `approval`): every RFI awaiting admin
 *    approval, one row per RFI.
 *  - CO Client Approval (admins only, `co_approval`): every Change Order not yet
 *    approved by the client (not voided, not auto-created), one row per CO.
 *
 * The page splits both lists by planned date: today or later by default, past
 * dates behind "Show previous".
 *
 * Both lists follow the caller's record visibility (loadRecords), further limited
 * to submissions where one of the caller's getAccessUsers is the Team or Created
 * By — so a management user with Allowed Teams only gets their teams' reminders.
 */

const REMINDER_ROLES = ["admin", "management", "team_lead"];

// Mirrors FAB_TYPES in routes/records.js / client/src/lib/projectLifecycle.js.
const FAB_TYPES = new Set(["FAB", "FIELD USE", "REVISION"]);

// A submission with a pending RFI shows up on the RFI Reminder list this many
// working days (Mon-Fri) before its planned submission date (and stays there
// once it's past) — e.g. due on a Monday → listed from the Tuesday before.
const RFI_DUE_WINDOW_DAYS = 4;

const router = createSafeRouter();

const isWorkingDay = (d) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;

/** `date` moved back by `days` working days, skipping Saturdays and Sundays. */
function subtractWorkingDays(date, days) {
  const d = new Date(date.getTime());
  for (let left = days; left > 0; ) {
    d.setUTCDate(d.getUTCDate() - 1);
    if (isWorkingDay(d)) left--;
  }
  return d;
}

/**
 * Working days (Mon-Fri) from `from` to `to`: positive when `to` is later,
 * negative when earlier, 0 on the same day — e.g. Friday → next Tuesday is 2.
 * A gap made only of a weekend still counts as ±1, so a date that isn't today
 * never reads as "due today".
 */
function workingDaysBetween(from, to) {
  const sign = to > from ? 1 : to < from ? -1 : 0;
  if (!sign) return 0;
  const d = new Date(from.getTime());
  let n = 0;
  while (sign > 0 ? d < to : d > to) {
    d.setUTCDate(d.getUTCDate() + sign);
    if (isWorkingDay(sign > 0 ? d : new Date(d.getTime() + 86400000))) n++;
  }
  return sign * Math.max(1, n);
}

function toRfiChip(rfi, today) {
  const sent = statusEngine.parseDate(rfi.date || rfi.createdAt);
  return {
    id: String(rfi._id),
    rfi_number: rfi.rfiNumber || "",
    title: rfi.title || "",
    type: rfi.type || "RFI",
    status: computeRfiStatus(rfi),
    sent_date: statusEngine.fmtDateOnlyISO(sent),
    expected_response_date: statusEngine.fmtDateOnlyISO(rfi.expectedResponseDate),
    days_pending: sent ? Math.max(0, statusEngine.daysBetween(today, sent)) : 0,
  };
}

const byOldest = (a, b) => b.days_pending - a.days_pending;

/** GET /api/reminders — the RFI Reminder list (see the header comment). */
router.get("/", requireRole(...REMINDER_ROLES), async (req, res) => {
  const { username, role } = req.session;
  const today = statusEngine.todayUTC();
  const accessUsers = await getAccessUsers(username, role);
  const accessLower = accessUsers && accessUsers.map((u) => u.toLowerCase());
  const records = (await loadRecords(username, role, null, { includeAllCompleted: true })).filter(
    (r) => !accessLower || accessLower.some((u) => belongsTo({ createdBy: r.created_by, team: r.team }, u))
  );

  // ── RFI Reminder — a not-yet-completed submission whose planned date (due
  // date) is RFI_DUE_WINDOW_DAYS working days away or less (or already past)
  // while an RFI linked to it is still awaiting a reply.
  const upcoming = new Map();
  for (const r of records) {
    if (r.archived || r.tag.startsWith("completed")) continue;
    const due = statusEngine.parseDate(r.due_date_raw);
    if (!due) continue;
    if (today < subtractWorkingDays(due, RFI_DUE_WINDOW_DAYS)) continue;
    upcoming.set(Number(r.id), { rec: r, daysUntilDue: workingDaysBetween(today, due) });
  }
  const rows = new Map(); // submission legacyId → row
  const pendingRfis = (await Rfi.find({ linkedSubmissionIds: { $in: [...upcoming.keys()] } }).select("-markupDocs").lean()).filter(
    // Awaiting admin approval = not sent yet, so no reply to wait on.
    (rfi) => isRfiApproved(rfi) && !isRfiAnswered(rfi)
  );
  for (const rfi of pendingRfis) {
    const chip = toRfiChip(rfi, today);
    for (const id of rfi.linkedSubmissionIds || []) {
      if (!upcoming.has(id)) continue;
      const { rec, daysUntilDue } = upcoming.get(id);
      if (!rows.has(id)) {
        rows.set(id, {
          key: String(id),
          record_id: rec.id,
          project: rec.project,
          submission_name: rec.submission_name,
          submission_type: rec.submission_type,
          planned_date: rec.due_date_raw,
          tentative_date: !!rec.tentative_date,
          days_until_due: daysUntilDue,
          rfis: [],
        });
      }
      rows.get(id).rfis.push(chip);
    }
  }
  const rfiRows = [...rows.values()]
    .map((row) => ({ ...row, rfis: row.rfis.sort(byOldest) }))
    .sort((a, b) => a.days_until_due - b.days_until_due);

  // ── Pending Fab Submission — a FAB-group submission that's still not
  // completed (or sitting on hold). daysOverdue is negative when it's upcoming.
  const pendingFab = [];
  for (const r of records) {
    if (r.archived || r.tag.startsWith("completed")) continue;
    if (!FAB_TYPES.has(r.submission_type.toUpperCase())) continue;
    const due = statusEngine.parseDate(r.due_date_raw);
    if (!due) continue;
    pendingFab.push({ rec: r, daysOverdue: workingDaysBetween(due, today) });
  }
  // The BFA date lives on the linked OFA — look those up directly so an OFA
  // outside the caller's visibility (or past the completed grace period)
  // still shows its date.
  const ofaIds = [...new Set(pendingFab.flatMap(({ rec }) => rec.linked_ofa_ids.map(Number)))];
  const ofas = new Map(
    (await Record.find({ legacyId: { $in: ofaIds } }).select("legacyId submissionName bfaReceivedDate").lean()).map((o) => [o.legacyId, o])
  );
  // …or, once its live Record is gone, only in the Completed Log (which keeps its BFA date too).
  const archivedOfaIds = ofaIds.filter((id) => !ofas.has(id));
  if (archivedOfaIds.length) {
    for (const e of await CompletedLog.find({ recordId: { $in: archivedOfaIds } }).select("recordId submissionName bfaReceivedDate").lean()) {
      if (!ofas.has(e.recordId)) ofas.set(e.recordId, { legacyId: e.recordId, submissionName: e.submissionName, bfaReceivedDate: e.bfaReceivedDate });
    }
  }
  const fabRows = pendingFab
    .map(({ rec, daysOverdue }) => ({
      key: rec.id,
      record_id: rec.id,
      project: rec.project,
      submission_name: rec.submission_name,
      submission_type: rec.submission_type,
      planned_date: rec.due_date_raw,
      tentative_date: !!rec.tentative_date,
      days_overdue: daysOverdue,
      on_hold: rec.tag === "hold",
      hold_reason: rec.tag === "hold" ? rec.hold_text : "",
      no_ofa_reason: rec.no_ofa_reason,
      ofas: rec.linked_ofa_ids
        .map((id) => ofas.get(Number(id)))
        .filter(Boolean)
        .map((o) => ({ id: String(o.legacyId), submission_name: o.submissionName || "", bfa_received_date: statusEngine.fmtDateOnlyISO(o.bfaReceivedDate) })),
    }))
    .sort((a, b) => b.days_overdue - a.days_overdue);

  // ── RFI Approval (admins only) — every RFI still waiting on an admin's
  // approval, whatever its submissions' dates. One row per RFI, longest waiting first.
  let approvalRows;
  if (role === "admin") {
    const openRfis = await Rfi.find({ approvalStatus: "Pending" }).select("-markupDocs").lean();
    approvalRows = openRfis
      .map((rfi) => {
        const questions = (rfi.questions || []).filter((q) => (q.text || "").trim());
        return {
          ...toRfiChip(rfi, today),
          key: String(rfi._id),
          project: rfi.project || "",
          scope: rfi.scope || "External",
          answered: isRfiAnswered(rfi),
          created_by: rfi.createdBy || "",
          question_count: questions.length,
          open_question_count: questions.filter((q) => !q.responseReceivedDate).length,
        };
      })
      .sort(byOldest);
  }

  // ── CO Client Approval (admins only) — every Change Order the client hasn't
  // approved yet (clientApproved false — the form's "Approved by Client"). Voided
  // ones are cancelled, so left out, and so are auto-created ones (sourceRecordId
  // set — added when their submission was marked Billable, see ChangeOrder.js).
  // Waiting time counts from the CO date, else from when it was created.
  // One row per CO, longest waiting first.
  let coApprovalRows;
  if (role === "admin") {
    // `sourceRecordId: null` matches both null and a missing field.
    const pendingCos = await ChangeOrder.find({ clientApproved: { $ne: true }, voided: { $ne: true }, sourceRecordId: null })
      .select("project coNumber team date changeType hours currency total linkedSubmissionIds createdBy createdAt")
      .lean();
    coApprovalRows = pendingCos
      .map((co) => {
        const since = statusEngine.parseDate(co.date || co.createdAt);
        return {
          key: String(co._id),
          id: String(co._id),
          project: co.project || "",
          co_number: co.coNumber || "",
          team: co.team || "",
          date: statusEngine.fmtDateOnlyISO(co.date),
          change_type: co.changeType || "",
          hours: co.hours ?? 0,
          currency: co.currency || "USD",
          total: co.total ?? 0,
          linked_count: (co.linkedSubmissionIds || []).length,
          created_by: co.createdBy || "",
          pending_since: statusEngine.fmtDateOnlyISO(since),
          days_pending: since ? Math.max(0, statusEngine.daysBetween(today, since)) : 0,
        };
      })
      .sort(byOldest);
  }

  res.json({
    threshold_days: REMINDER_AFTER_DAYS,
    rfi_window_days: RFI_DUE_WINDOW_DAYS,
    rfi: rfiRows,
    fab: fabRows,
    ...(approvalRows ? { approval: approvalRows } : {}),
    ...(coApprovalRows ? { co_approval: coApprovalRows } : {}),
  });
});

module.exports = router;
