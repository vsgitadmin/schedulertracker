const createSafeRouter = require("../utils/safeRouter");
const { Rfi, Record, CompletedLog, ChangeOrder } = require("../models");
const { requireRole, viewerOf } = require("../middleware/auth");
const { loadRecords, belongsTo } = require("../services/recordVisibility");
const { getAccessUsers } = require("../services/userHelpers");
const statusEngine = require("../services/statusEngine");
const { computeRfiStatus, isRfiApproved, isRfiAnswered, REMINDER_AFTER_DAYS } = require("./rfis");
const { filterChangeOrdersForViewer } = require("./changeOrders");

/**
 * The Reminders page (client app/reminders):
 *  - RFI Reminder: submissions due within RFI_DUE_WINDOW_DAYS working days (or
 *    overdue) that still have an RFI awaiting a reply, one row per submission
 *    listing those RFIs.
 *  - Pending Fab Submission: OFA / Reapproval submissions with a BFA received date that no
 *    FAB / FIELD USE / REVISION submission is linked to yet, longest waiting first.
 *  - RFI Approval (admins only, `approval`): every RFI awaiting admin
 *    approval, one row per RFI.
 *  - Email Approval (admins only, `email_approval`): every RFI email to a client waiting for an
 *    admin to approve it (rfis.js "Email to client"), one row per RFI.
 *  - CO Client Approval (admins only, `co_approval`): every Change Order not yet
 *    approved by the client (not voided, not auto-created), one row per CO.
 *  - CO Client Response (`co_response`): every Change Order the client rejected or asked
 *    to revise and resubmit (their latest answer), one row per CO, team-scoped.
 *
 * The page splits the RFI Reminder list by planned date: today or later by default, past
 * dates behind "Show previous".
 *
 * Both lists follow the caller's record visibility (loadRecords), further limited
 * to submissions where one of the caller's getAccessUsers is the Team or Created
 * By — so a management user with Allowed Teams only gets their teams' reminders.
 */

const REMINDER_ROLES = ["admin", "management", "team_lead"];

// Mirrors FAB_TYPES in routes/records.js / client/src/lib/projectLifecycle.js.
const FAB_TYPES = new Set(["FAB", "FIELD USE", "REVISION"]);
// Approval submissions a FAB can be linked to (mirrors LINKABLE_TYPE_RE in routes/records.js).
const APPROVAL_TYPE_RE = /^\s*(OFA|REAPPROVAL)\s*$/i;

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
  const { username, role } = viewerOf(req);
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

  // ── Pending Fab Submission — an OFA / Reapproval whose BFA has been received
  // but that no FAB-group submission is linked to yet (scheduled or completed
  // alike). Only these types can be linked from a follow-up submission
  // (records.js resolveLinkedOfaIds). The reminder goes away as soon as any
  // FAB / FIELD USE / REVISION submission links it.
  const bfaOfas = records.filter((r) => !r.archived && r.bfa_received_date && APPROVAL_TYPE_RE.test(r.submission_type));
  const bfaOfaIds = bfaOfas.map((r) => Number(r.id));
  // Look the links up directly (not through the caller's visibility) so a FAB
  // raised by another team, or one only left in the Completed Log, still counts.
  const fabTypeFilter = { $in: [...FAB_TYPES].map((t) => new RegExp(`^\\s*${t}\\s*$`, "i")) };
  const linkedIds = new Set();
  for (const model of [Record, CompletedLog]) {
    const linked = await model.find({ linkedOfaIds: { $in: bfaOfaIds }, submissionType: fabTypeFilter }).select("linkedOfaIds").lean();
    for (const l of linked) for (const id of l.linkedOfaIds || []) linkedIds.add(Number(id));
  }
  const fabRows = bfaOfas
    .filter((r) => !linkedIds.has(Number(r.id)))
    .map((rec) => {
      const bfa = statusEngine.parseDate(rec.bfa_received_date);
      return {
        key: rec.id,
        record_id: rec.id,
        project: rec.project,
        submission_name: rec.submission_name,
        submission_type: rec.submission_type,
        bfa_received_date: rec.bfa_received_date,
        days_since_bfa: bfa ? Math.max(0, workingDaysBetween(bfa, today)) : 0,
      };
    })
    .sort((a, b) => b.days_since_bfa - a.days_since_bfa);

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

  // ── Email Approval (admins only) — RFI emails staff asked to send to the client.
  let emailApprovalRows;
  if (role === "admin") {
    const waiting = await Rfi.find({ "clientEmail.status": "Pending" }).select("-markupDocs").lean();
    emailApprovalRows = waiting
      .map((rfi) => {
        const { to, requestedBy, requestedAt } = rfi.clientEmail;
        const since = statusEngine.parseDate(requestedAt);
        return {
          ...toRfiChip(rfi, today),
          key: String(rfi._id),
          project: rfi.project || "",
          to: (to || []).join(", "),
          requested_by: requestedBy || "",
          requested_at: requestedAt ? new Date(requestedAt).toISOString() : "",
          days_pending: since ? Math.max(0, statusEngine.daysBetween(today, since)) : 0,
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

  // ── CO Client Response — Change Orders whose client's latest answer (client portal,
  // clientPortal.js POST /change-orders/:id/respond) is Rejected or Revise & Resubmit:
  // waiting on us. Same team scoping as the project page's CO list. A row clears once the
  // client answers again (an approval, or another answer). `revised_*` says whether the CO
  // has been edited since — a client's own answer also bumps updatedAt, but never after itself.
  // One row per CO, longest waiting since the answer first.
  const answeredCos = await ChangeOrder.find({
    voided: { $ne: true },
    clientApproved: { $ne: true },
    "clientResponses.decision": { $in: ["Rejected", "Revise"] },
  })
    .select("project coNumber team date changeType currency total createdBy clientResponses updatedBy updatedAt")
    .lean();
  const coResponseRows = (await filterChangeOrdersForViewer(answeredCos, username, role))
    .map((co) => {
      const latest = (co.clientResponses || [])[co.clientResponses.length - 1];
      if (!latest || !["Rejected", "Revise"].includes(latest.decision)) return null;
      const at = latest.at ? new Date(latest.at) : null;
      const revised = !!(at && co.updatedAt && new Date(co.updatedAt) > at);
      return {
        key: String(co._id),
        id: String(co._id),
        project: co.project || "",
        co_number: co.coNumber || "",
        team: co.team || "",
        change_type: co.changeType || "",
        currency: co.currency || "USD",
        total: co.total ?? 0,
        created_by: co.createdBy || "",
        decision: latest.decision,
        comment: latest.comment || "",
        responded_by: latest.by || "",
        responded_at: at ? at.toISOString() : "",
        days_pending: at ? Math.max(0, statusEngine.daysBetween(today, statusEngine.parseDate(statusEngine.fmtDateOnlyISO(at)))) : 0,
        revised_by: revised ? co.updatedBy || "" : "",
        revised_at: revised ? new Date(co.updatedAt).toISOString() : "",
      };
    })
    .filter(Boolean)
    .sort(byOldest);

  res.json({
    co_response: coResponseRows,
    threshold_days: REMINDER_AFTER_DAYS,
    rfi_window_days: RFI_DUE_WINDOW_DAYS,
    rfi: rfiRows,
    fab: fabRows,
    ...(approvalRows ? { approval: approvalRows } : {}),
    ...(emailApprovalRows ? { email_approval: emailApprovalRows } : {}),
    ...(coApprovalRows ? { co_approval: coApprovalRows } : {}),
  });
});

module.exports = router;
