const path = require("path");
const createSafeRouter = require("../utils/safeRouter");
const { User, Rfi, Holiday, ChangeOrder } = require("../models");
const { writeLog, pushNotification } = require("../services/logging");
const { notifyClientActivity } = require("../services/clientActivityMail");
const statusEngine = require("../services/statusEngine");
const { loadClientData, findClientRfi } = require("../services/clientScope");
const { membersOnLeaveByHoliday, isTeamOnLeave, ZONAL } = require("../services/holidayImpact");
const { loadTeams, clientTeamNames } = require("../services/holidayTeams");
const { getHolidayMessages, fillHolidayMessage, nextWorkingDay } = require("../services/holidayMessages");
const crypto = require("crypto");
const mongoose = require("mongoose");
const { mountMarkupRoutes, sniffImageExt, imageUpload, parseImages, withAuthorship, parseMarkStyle, parseMarks } = require("../utils/markupRoutes");
const { computeRfiStatus } = require("./rfis");
const { applicationRow, clientResponseRows } = require("./changeOrders");
const { sendWeeklyStatus, loadBillingProgress } = require("./projects");
const env = require("../config/env");
const { rowToRecord } = require("../services/recordVisibility");
const { listRecords } = require("../services/recordListing");
const { buildWeeklyStatusData } = require("../services/weeklyStatusExport");
const { BILLING_STAGES } = require("../utils/billingStages");
const { resolveProjectImagePath, RFI_MARKUPS_DIR, saveUploadedFile, deleteRfiMarkupFile } = require("../utils/fileStorage");

/**
 * The client login's API — the only one (besides /api/auth) a client-role session can
 * reach. Read-only apart from answering RFIs, and scoped to the login's own projects by
 * services/clientScope.js.
 *
 * The client uses the same pages as staff: middleware/clientGate.js sends those pages'
 * reads (GET /records, /projects/:name, /rfis, ...) to the same path here. The rows have
 * the staff routes' shape but are built field by field, so internal details (teams, staff
 * names, remarks, percentages, hours, amounts, billing, QA) can't slip through; the pages
 * leave those columns out for clients. The one billing figure they get is a project's overall
 * IFA/IFC progress percentages (GET /projects/:name), never the amounts.
 */
const router = createSafeRouter();

/** Loads the account fresh on every request, so unlinking, re-linking or deleting a client user takes effect at once. */
async function requireClient(req, res, next) {
  if (!req.session?.userId || req.session.role !== "client") {
    return res.status(req.session?.username ? 403 : 401).json({ ok: false, error: req.session?.username ? "Permission denied" : "Not authenticated" });
  }
  const user = await User.findById(req.session.userId).select("username role clientName email").lean();
  if (!user || user.role !== "client") return res.status(401).json({ ok: false, error: "Not authenticated" });
  if (!user.clientName) {
    return res.status(403).json({ ok: false, error: "Your account isn't linked to a client yet. Please contact Vectorshades." });
  }
  req.clientUser = user;
  next();
}

const iso = (d) => (d ? statusEngine.fmtDateOnlyISO(d) : "");

const isoTime = (d) => (d ? new Date(d).toISOString() : "");

/** A submission as the staff pages read it (recordVisibility's rowToRecord), internal fields blank.
 * A late completion reads plain "COMPLETED" for the client, without the "(OVERDUE nd)". */
function toRecordRow(row, clientName) {
  const r = rowToRecord(row);
  if (r.tag === "completed_overdue") Object.assign(r, { status: "COMPLETED", tag: "completed" });
  return {
    id: String(row.legacyId ?? row._id),
    project: r.project,
    submission_name: r.submission_name,
    client: clientName,
    submission_type: r.submission_type,
    steel_type: r.steel_type,
    sub_date: r.sub_date,
    sub_date_raw: r.sub_date_raw,
    due_date: r.due_date,
    due_date_raw: r.due_date_raw,
    tentative_date: r.tentative_date,
    transmittal_number: r.transmittal_number,
    status: r.status,
    tag: r.tag,
    created_at: r.created_at,
    created_at_raw: r.created_at_raw,
    completed_at: r.completed_at,
    bfa_received_date: r.bfa_received_date,
    linked_ofa_ids: r.linked_ofa_ids,
    archived: r.archived,
    team: "",
    created_by: "",
    remarks: "",
  };
}

/** Can the client (still) write this question's answer: it's open, or it's their own answer. */
const canClientAnswer = (q) => !q.responseReceivedDate || !!q.clientAnsweredAt;

/** `submissionNames`: this client's submissions, id → name — linked ones outside it are left out. */
function toRfiRow(rfi, submissionNames) {
  // Pre-multi-question RFIs have only a description — shown as one question, like the staff side does.
  const legacy = !(rfi.questions || []).length && !!rfi.description;
  const questions = legacy
    ? [{ id: "legacy", text: rfi.description, answer: "", response_received_date: iso(rfi.actualReturnDate), can_answer: !rfi.actualReturnDate, answered_by_you: false }]
    : (rfi.questions || []).map((q) => ({
        id: String(q._id),
        text: q.text,
        answer: q.responseReceivedDate ? q.answer || "" : "", // text saved by staff but not yet recorded as a response stays internal
        response_received_date: iso(q.responseReceivedDate),
        can_answer: canClientAnswer(q),
        answered_by_you: !!q.clientAnsweredAt,
        answered_by_you_at: isoTime(q.clientAnsweredAt), // their own answers make up their project Activity
        // Same names as the staff row (routes/rfis.js toQuestionRow), for the "username · date time"
        // line under a client's answer. Only the client's own name — a staff answerer stays internal.
        answered_by_client: !!q.clientAnsweredAt,
        answered_by: q.clientAnsweredAt ? q.answeredBy || "" : "",
        client_answered_at: isoTime(q.clientAnsweredAt),
        draft: canClientAnswer(q) ? q.clientDraft || "" : "", // saved, not sent yet (see POST /rfis/:id/complete)
        draft_by: canClientAnswer(q) && q.clientDraft ? q.clientDraftBy || "" : "",
        draft_at: canClientAnswer(q) && q.clientDraft ? isoTime(q.clientDraftAt) : "",
      }));
  const answered = questions.length > 0 && questions.every((q) => q.response_received_date);
  const linkedIds = (rfi.linkedSubmissionIds || []).filter((id) => submissionNames.has(id));
  const received = questions.map((q) => q.response_received_date);
  return {
    id: String(rfi._id),
    project: rfi.project,
    scope: "External",
    type: rfi.type || "RFI",
    addressed_to: rfi.addressedTo || "",
    rfi_number: rfi.rfiNumber || "",
    title: rfi.title,
    questions,
    date: iso(rfi.date || rfi.createdAt),
    expected_response_date: iso(rfi.expectedResponseDate),
    status: computeRfiStatus(rfi), // Pending | Overdue | Returned
    answered,
    status_note: rfi.statusNote || "",
    submissions: linkedIds.map((id) => submissionNames.get(id)).filter(Boolean),
    linked_submission_ids: linkedIds,
    actual_return_date: answered ? received.sort().slice(-1)[0] : "",
    approval_status: "Approved",
    created_at: isoTime(rfi.createdAt),
    markup_doc_count: (rfi.markupDocs || []).length,
  };
}

/** Whether the client can (still) answer a CO: not yet approved by them, and not waiting on Vectorshades' own approval. */
const canClientRespondCo = (co) => !co.clientApproved && !co.voided && !(co.requiresApproval && (co.approval || "Pending") === "Pending");

/** The same details the customer Weekly Status report gives, plus what the client-facing
 * CO application PDF shows (hours, rate, PE fee, items — the client opens it to approve the
 * CO) and the client's own answers. No internal approval, finance or staff details. */
function toCoRow(co, submissionNames) {
  const application = applicationRow(co.application);
  if (application) Object.assign(application, { saved_by: "", saved_at: "" });
  return {
    hours: co.hours ?? 0,
    amount: co.amount ?? 0,
    currency: co.currency || "USD",
    pe_fee: co.peFee ?? 0,
    total: co.total ?? 0,
    change_items: (co.changeItems || []).map((it) => ({ description: it.description || "", amount: it.amount ?? 0 })),
    application,
    points: (co.markupPoints || []).map((p) => ({ id: String(p._id), text: p.text })),
    client_responses: clientResponseRows(co),
    can_respond: canClientRespondCo(co),
    id: String(co._id),
    project: co.project,
    co_number: co.coNumber,
    date: iso(co.date || co.createdAt),
    description: [co.changeType, co.notes].filter(Boolean).join(" - "),
    change_type: co.changeType || "",
    notes: co.notes || "",
    linked_submission_ids: (co.linkedSubmissionIds || []).filter((id) => submissionNames.has(id)),
    created_at: isoTime(co.createdAt),
    client_approved: !!co.clientApproved,
    client_approved_date: iso(co.clientApprovedDate),
  };
}

function projectStatus(doc) {
  if (doc?.completed) return "Completed";
  return { hold: "On Hold", cancelled: "Cancelled" }[doc?.jobStatus] || "Active";
}

const byDateDesc = (key) => (a, b) => (b[key] || "").localeCompare(a[key] || "");

/** Their submissions, id → name. */
const namesOf = (data) => new Map(data.submissions.map((r) => [r.legacyId, r.submissionName]));

/** "ifa" | "ifc" | "" for a submission type. Unlike billing (billingAmounts.stageOf), a
 * change-order submission ("... - CO" Type of Submission) still counts in its stage here:
 * the cards show progress, not what's billed where — an OFA change order is IFA work. */
const stageOfType = (type) => {
  const t = String(type || "").trim().toUpperCase();
  return Object.keys(BILLING_STAGES).find((s) => BILLING_STAGES[s].includes(t)) || "";
};

const emptyStats = () => ({
  submissions_total: 0,
  submissions_completed: 0,
  submissions_open: 0,
  submissions_overdue: 0,
  // Per stage, by submission type alone (see stageOfType) — every submission is in one.
  ifa_total: 0,
  ifa_completed: 0,
  ifc_total: 0,
  ifc_completed: 0,
  fab_total: 0, // FAB submissions on record — none yet means FAB hasn't started
  next_due: null,
  last_submitted: "",
  rfis_awaiting: 0,
  rfis_overdue: 0,
  change_orders: 0,
});

/** Per-project figures for the project cards (client dashboard): submission progress, what's
 * next due, RFIs waiting on the client and change orders. `submissions` are toRecordRow rows,
 * `rfis` toRfiRow rows — both already narrowed to this client. Map of project name → stats. */
function projectStats(submissions, rfis, changeOrders) {
  const stats = new Map();
  const of = (name) => {
    if (!stats.has(name)) stats.set(name, emptyStats());
    return stats.get(name);
  };
  for (const r of submissions) {
    const s = of(r.project);
    s.submissions_total++;
    if (String(r.submission_type || "").trim().toUpperCase() === "FAB") s.fab_total++;
    const stage = stageOfType(r.submission_type);
    if (stage === "ifa" || stage === "ifc") {
      s[`${stage}_total`]++;
      if (isCompleted(r)) s[`${stage}_completed`]++;
    }
    if (isCompleted(r)) s.submissions_completed++;
    else {
      s.submissions_open++;
      if (r.tag === "overdue") s.submissions_overdue++;
      // Next due: the earliest not-yet-completed submission due today or later.
      if ((r.tag === "duesoon" || r.tag === "ontrack") && r.due_date_raw && (!s.next_due || r.due_date_raw < s.next_due.date_raw)) {
        s.next_due = { name: r.submission_name, date: r.due_date, date_raw: r.due_date_raw, tentative: !!r.tentative_date };
      }
    }
    if (r.sub_date_raw && r.sub_date_raw > s.last_submitted) s.last_submitted = r.sub_date_raw;
  }
  for (const r of rfis) {
    if (r.answered || !r.questions.some((q) => q.can_answer && !q.response_received_date)) continue;
    const s = of(r.project);
    s.rfis_awaiting++;
    if (r.status === "Overdue") s.rfis_overdue++;
  }
  for (const co of changeOrders) of(co.project).change_orders++;
  return stats;
}

/** GET /api/client-portal — every project's RFIs and change orders together, for the RFIs & Projects page. */
router.get("/", requireClient, async (req, res) => {
  const { clientName } = req.clientUser;
  const data = await loadClientData(req.clientUser);
  const names = namesOf(data);
  const rfis = data.rfis.map((r) => toRfiRow(r, names)).sort(byDateDesc("date"));
  const stats = projectStats(data.submissions.map((r) => toRecordRow(r, clientName)), rfis, data.changeOrders);
  res.json({
    client: clientName,
    projects: data.projects.map(({ name, doc }) => ({
      name,
      job_number: doc?.jobNumber || "",
      po_number: doc?.poNumber || "",
      status: projectStatus(doc),
      // The project page's OFA / FAB signoffs (a completed project counts as both done).
      ofa_completed: !!(doc?.ofaCompleted || doc?.completed),
      fab_completed: !!(doc?.fabCompleted || doc?.completed),
      ...(stats.get(name) || emptyStats()),
    })),
    rfis,
    change_orders: data.changeOrders.map((co) => toCoRow(co, names)).sort(byDateDesc("date")),
  });
});

// ── The staff pages' reads (see clientGate's CLIENT_VIEWS) ──────────────

const isCompleted = (r) => r.tag.startsWith("completed");
const notFound = (res, what) => res.status(404).json({ ok: false, error: `${what} not found.` });
/** Loads the client's data for a view, plus its submissions as page rows. */
async function loadView(req) {
  const { clientName } = req.clientUser;
  const data = await loadClientData(req.clientUser);
  return { data, names: namesOf(data), records: data.submissions.map((r) => toRecordRow(r, clientName)) };
}

/** Records page. Like staff, a submission drops off it some days after completion (it stays on
 * its project's page and the Completed Log). Overdue submissions aren't listed for the client. */
router.get("/records", requireClient, async (req, res) => {
  const { records } = await loadView(req);
  const cutoff = new Date();
  cutoff.setUTCHours(0, 0, 0, 0);
  cutoff.setUTCDate(cutoff.getUTCDate() - env.completedDaysGrace);
  const current = records.filter(
    (r) => !r.archived && r.tag !== "overdue" && !(isCompleted(r) && r.completed_at && new Date(r.completed_at) < cutoff)
  );
  res.json(listRecords(current, req.query));
});

/** Holiday notice on the client's Records page: one entry per holiday in the next
 * HOLIDAY_NOTICE_DAYS days, naming the client's jobs whose team is off that day. A job counts
 * when it still has work open on the holiday: a submission not completed and due on or after
 * that date, or with no due date yet (as the weekly status report's upcoming list). A Zonal
 * Holiday that names zonal teams only lists the jobs with such work by a team on leave, and a
 * Flexible Holiday on the same date leaves that work out, so it isn't announced twice; skipped
 * when none of the client's jobs is affected. `message` is the admin's template for the leave
 * type, filled in (services/holidayMessages.js). */
const HOLIDAY_NOTICE_DAYS = 5;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
router.get("/holiday-alerts", requireClient, async (req, res) => {
  const now = new Date();
  const until = new Date(now);
  until.setDate(until.getDate() + HOLIDAY_NOTICE_DAYS);
  // Later ones too: {next_day} in a message has to skip them.
  const upcoming = await Holiday.find({ date: { $gte: ymd(now) } }).sort({ date: 1 }).lean();
  const holidays = upcoming.filter((h) => h.date <= ymd(until));
  if (!holidays.length) return res.json({ alerts: [] });
  const { data, records } = await loadView(req);
  const [onLeave, teams, messages] = await Promise.all([membersOnLeaveByHoliday(holidays), loadTeams(), getHolidayMessages()]);
  // Whether a Zonal Holiday takes this submission's team off; one that names no teams takes everyone off.
  const isOff = (h, raw) => !onLeave.has(String(h._id)) || isTeamOnLeave(onLeave.get(String(h._id)), raw.team, raw.createdBy);
  // records[i] is data.submissions[i] as the client sees it; the raw row has the team for the leave check.
  const open = records
    .map((r, i) => ({ r, raw: data.submissions[i] }))
    .filter(({ r }) => !r.archived && !isCompleted(r));
  const byName = (a, b) => a.localeCompare(b);
  const alerts = holidays
    .map((h) => {
      const type = h.type || "General Holiday";
      const zonalSameDay = type === "Flexible Holiday" ? holidays.filter((z) => z.date === h.date && z.type === ZONAL) : [];
      const rows = open.filter(({ r, raw }) =>
        (!r.due_date_raw || r.due_date_raw >= h.date) &&
        (type !== ZONAL || isOff(h, raw)) &&
        !zonalSameDay.some((z) => isOff(z, raw))
      );
      const jobs = [...new Set(rows.map(({ r }) => r.project).filter(Boolean))].sort(byName);
      if (!jobs.length) return null;
      const message = fillHolidayMessage(messages[type], h, { jobs, teams: clientTeamNames(h, teams), nextDay: nextWorkingDay(h, upcoming, teams) });
      return { id: String(h._id), date: h.date, holiday_name: h.name, holiday_type: type, message };
    })
    .filter(Boolean);
  res.json({ alerts });
});

router.get("/records/dashboard-config", requireClient, (req, res) => {
  res.json({ selectableTeams: [], selectedTeams: [], recordTeams: [], hasCrossTeam: false, showTeamSelector: false, defaultTeam: "" });
});

router.get("/records/by-project", requireClient, async (req, res) => {
  const { records } = await loadView(req);
  const bySubDate = (a, b) => a.sub_date_raw.localeCompare(b.sub_date_raw);
  // Overdue submissions aren't shown to the client here either, same as GET /records.
  const project = String(req.query.project || "");
  res.json({ records: records.filter((r) => r.project === project && r.tag !== "overdue").sort(bySubDate), unseen_notif: 0 });
});

router.get("/records/:id", requireClient, async (req, res) => {
  const record = (await loadView(req)).records.find((r) => r.id === req.params.id);
  return record ? res.json({ record }) : notFound(res, "Record");
});

router.get("/records/:id/linked", requireClient, async (req, res) => {
  const { records } = await loadView(req);
  const record = records.find((r) => r.id === req.params.id);
  if (!record) return notFound(res, "Record");
  res.json({
    linked_ofas: records.filter((r) => record.linked_ofa_ids.includes(r.id)),
    follow_ups: records.filter((r) => r.linked_ofa_ids.includes(record.id)),
  });
});

/** The Records page's filter lists. */
router.get("/projects", requireClient, async (req, res) => {
  const { data } = await loadView(req);
  res.json({ projects: data.projects.map((p) => p.name), clients: [req.clientUser.clientName], projectDetails: [] });
});

router.get("/projects/image/:filename", requireClient, async (req, res) => {
  const { data } = await loadView(req);
  const own = data.projects.some((p) => p.doc?.imageFilename && p.doc.imageFilename === req.params.filename);
  const file = own && resolveProjectImagePath(req.params.filename);
  return file ? res.sendFile(path.resolve(file)) : notFound(res, "Image");
});

router.get("/projects/:name", requireClient, async (req, res) => {
  const project = (await loadView(req)).data.projects.find((p) => p.name === req.params.name);
  if (!project) return notFound(res, "Project");
  const doc = project.doc || {};
  res.json({
    name: project.name,
    client: req.clientUser.clientName,
    job_number: doc.jobNumber || "",
    client_project_manager: doc.clientProjectManager || "",
    po_number: doc.poNumber || "",
    completed: !!doc.completed,
    completed_at: isoTime(doc.completedAt),
    ofa_completed: !!doc.ofaCompleted,
    ofa_completed_at: isoTime(doc.ofaCompletedAt),
    fab_completed: !!doc.fabCompleted,
    fab_completed_at: isoTime(doc.fabCompletedAt),
    image_filename: doc.imageFilename || "",
    job_status: doc.jobStatus || "active",
    billing_progress: await loadBillingProgress(project.name, false), // percentages only, no amounts
  });
});

/** The customer Weekly Status report, from this client's rows only. */
router.get("/projects/:name/weekly-status", requireClient, async (req, res) => {
  const { data, names, records } = await loadView(req);
  const { name } = req.params;
  const project = data.projects.find((p) => p.name === name);
  if (!project) return notFound(res, "Project");
  const inProject = (r) => r.project === name;
  await sendWeeklyStatus(req, res, name, buildWeeklyStatusData({
    projectName: name,
    clientName: req.clientUser.clientName,
    jobNumber: project.doc?.jobNumber || "",
    clientProjectManager: project.doc?.clientProjectManager || "",
    createdBy: "Vectorshades",
    records: records.filter(inProject),
    rfis: data.rfis.filter(inProject),
    changeOrders: data.changeOrders.filter(inProject),
    submissionNames: names,
  }));
});

const newestFirst = (a, b) => b.created_at.localeCompare(a.created_at);

router.get("/change-orders", requireClient, async (req, res) => {
  const { data, names } = await loadView(req);
  const rows = data.changeOrders.filter((co) => co.project === req.query.project);
  res.json({ change_orders: rows.map((co) => toCoRow(co, names)).sort(newestFirst) });
});

const CO_DECISIONS = {
  Approved: { label: "approved", needsComment: false },
  Rejected: { label: "rejected", needsComment: true },
  Revise: { label: "asked to revise and resubmit", needsComment: true },
};

/** POST /api/client-portal/change-orders/:id/respond — { decision: "Approved" | "Rejected" | "Revise", comment }:
 * the client's answer to a CO, recorded with who and when (clientResponses). Approved also marks the CO
 * Approved by Client with today's date; Rejected and Revise need a comment. Once approved, it can't be answered again. */
router.post("/change-orders/:id/respond", requireClient, async (req, res) => {
  const { data, names } = await loadView(req);
  const visible = data.changeOrders.find((co) => String(co._id) === req.params.id);
  if (!visible) return notFound(res, "Change order");
  const decision = String(req.body?.decision || "");
  const rule = CO_DECISIONS[decision];
  if (!rule) return res.status(400).json({ ok: false, error: "Choose Approve, Reject or Revise and resubmit." });
  const comment = String(req.body?.comment || "").trim().slice(0, 4000);
  if (rule.needsComment && !comment) {
    return res.status(400).json({ ok: false, error: decision === "Rejected" ? "Please say why the change order is rejected." : "Please describe what should be revised." });
  }
  if (!canClientRespondCo(visible)) {
    return res.status(409).json({ ok: false, error: "This change order can't be answered any more. Please refresh the page." });
  }

  const { username, clientName } = req.clientUser;
  const now = new Date();
  const set = decision === "Approved" ? { clientApproved: true, clientApprovedDate: statusEngine.parseDate(iso(now)) } : {};
  // Matched on the state it was read in, so two answers at once can't both go through.
  const co = await ChangeOrder.findOneAndUpdate(
    { _id: visible._id, clientApproved: { $ne: true }, voided: { $ne: true } },
    { $set: { ...set, updatedBy: username, updatedAt: now }, $push: { clientResponses: { decision, comment, by: username, at: now } } },
    { new: true }
  ).lean();
  if (!co) return res.status(409).json({ ok: false, error: "This change order has already been approved. Please refresh the page." });

  const label = `CO #${co.coNumber}${co.changeType ? ` (${co.changeType})` : ""}`;
  writeLog("CO-CLIENT-RESPONSE", `${label}: client '${clientName}' ${rule.label}${comment ? ` — ${comment}` : ""}`, username, co.project);
  pushNotification(
    "CO CLIENT RESPONSE",
    `project=${detailValue(co.project)}|change_order=${detailValue(label)}|client=${detailValue(clientName)}|decision=${detailValue(decision === "Revise" ? "Revise and resubmit" : decision)}${comment ? `|comment=${detailValue(comment)}` : ""}`,
    username
  );
  notifyClientActivity(
    {
      subject: `${clientName}: ${label} ${rule.label}`,
      intro: "A client responded to a change order on Schedule Tracker.",
      rows: [
        ["Client", clientName],
        ["Project", co.project],
        ["Change order", label],
        ["Decision", decision === "Revise" ? "Revise and resubmit" : decision],
        ["Comment", comment],
        ["Answered by", username],
      ],
    },
    username
  );
  res.json({ ok: true, message: `Change order #${co.coNumber} ${rule.label}. Thank you.`, change_order: toCoRow(co, names) });
});

router.get("/rfis", requireClient, async (req, res) => {
  const { data, names } = await loadView(req);
  const rows = data.rfis.filter((r) => r.project === req.query.project);
  res.json({ rfis: rows.map((r) => toRfiRow(r, names)).sort(newestFirst) });
});

/** Completed Log page: every completed submission, whether or not it was ever written to the log. */
router.get("/completed-log", requireClient, async (req, res) => {
  const { data, records } = await loadView(req);
  const archivedAt = new Map(data.logged.map((e) => [String(e.recordId ?? e._id), e.archivedAt]));
  const minute = (d) => isoTime(d).slice(0, 16).replace("T", " ");
  const entries = records
    .filter(isCompleted)
    .map((r) => ({
      ...r,
      record_id: r.id,
      sub_date: r.sub_date_raw,
      due_date: r.due_date_raw,
      completed_at: minute(r.completed_at),
      archived_at: minute(archivedAt.get(r.id) || r.completed_at),
    }))
    .sort((a, b) => b.archived_at.localeCompare(a.archived_at));
  const types = [...new Set(entries.map((e) => e.submission_type).filter(Boolean))].sort();
  res.json({ entries, filters: { teams: [], archivers: [], types }, total: entries.length });
});

const MAX_ANSWER = 5000;
/** Keeps a value from breaking the notification's `k=v|k=v` detail format. */
const detailValue = (v) => String(v || "").replace(/[|\r\n]+/g, " ").trim();

/** Emails the Settings page's Client Activity recipients that this client answered an RFI. */
function mailRfiResponse({ rfi, label, count, username, clientName }) {
  notifyClientActivity(
    {
      subject: `${clientName} responded to ${label}`,
      intro: "A client responded to an RFI on Schedule Tracker.",
      rows: [["Client", clientName], ["Project", rfi.project], ["RFI", label], ["Questions answered", String(count)], ["Answered by", username]],
    },
    username
  );
}

/**
 * POST /api/client-portal/rfis/:id/responses — { responses: [{ question_id, answer }] }.
 * Saves each answer and marks its question received today. A client can answer an open
 * question or revise their own earlier answer, but never one Vectorshades recorded —
 * checked inside each update's filter, so it also holds if staff answer it meanwhile.
 */
router.post("/rfis/:id/responses", requireClient, async (req, res) => {
  const { username, clientName } = req.clientUser;
  const { rfi } = (await findClientRfi(req.clientUser, req.params.id)) || {};
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });

  const responses = (Array.isArray(req.body?.responses) ? req.body.responses : [])
    .map((r) => ({ id: String(r?.question_id || ""), answer: String(r?.answer || "").trim() }))
    .filter((r) => r.answer);
  if (!responses.length) return res.status(400).json({ ok: false, error: "Please enter a response." });
  if (responses.some((r) => r.answer.length > MAX_ANSWER)) {
    return res.status(400).json({ ok: false, error: `A response can't be longer than ${MAX_ANSWER} characters.` });
  }

  const saved = [];
  let refused = 0;
  for (const { id, answer } of responses) {
    const now = new Date();
    const answerFields = { answer, responseReceivedDate: now, answeredBy: username, answeredByAdmin: false, clientAnsweredAt: now };
    const stillSent = { _id: rfi._id, project: rfi.project, scope: { $ne: "Internal" }, approvalStatus: { $ne: "Pending" } };
    let updated;
    if (id === "legacy") {
      // The description becomes a real question, so the answer has somewhere to live.
      updated = await Rfi.findOneAndUpdate(
        { ...stillSent, questions: { $size: 0 }, actualReturnDate: null, description: { $nin: ["", null] } },
        { $set: { questions: [{ text: rfi.description, ...answerFields }], updatedBy: username, updatedAt: now } },
        { new: true }
      );
    } else if ((rfi.questions || []).some((q) => String(q._id) === id)) {
      const set = Object.fromEntries(Object.entries(answerFields).map(([k, v]) => [`questions.$.${k}`, v]));
      updated = await Rfi.findOneAndUpdate(
        { ...stillSent, questions: { $elemMatch: { _id: id, $or: [{ responseReceivedDate: null }, { clientAnsweredAt: { $ne: null } }] } } },
        { $set: { ...set, updatedBy: username, updatedAt: now } },
        { new: true }
      );
    }
    if (updated) saved.push(updated);
    else refused++;
  }
  if (!saved.length) {
    return res.status(409).json({ ok: false, error: "This question has already been answered or changed. Please refresh the page." });
  }

  const count = saved.length;
  const label = `${rfi.type || "RFI"}${rfi.rfiNumber ? ` #${rfi.rfiNumber}` : ""} - ${rfi.title}`;
  writeLog("RFI-CLIENT-RESPONSE", `${label}: client '${clientName}' answered ${count} question(s) on '${rfi.project}'`, username);
  pushNotification("RFI RESPONSE", `project=${detailValue(rfi.project)}|rfi=${detailValue(label)}|client=${detailValue(clientName)}|questions_answered=${count}`, username);
  mailRfiResponse({ rfi, label, count, username, clientName });
  res.json({
    ok: true,
    saved: count,
    refused,
    message: refused
      ? `${count} response${count === 1 ? "" : "s"} submitted; ${refused} couldn't be saved because the question was already answered.`
      : `${count} response${count === 1 ? "" : "s"} submitted. Thank you.`,
  });
});

/**
 * PUT /api/client-portal/rfis/:id/drafts — { responses: [{ question_id, answer }] }.
 * Saves the client's answers as drafts: nobody else sees them, and the question's answer
 * and status don't change until POST /rfis/:id/complete. An empty answer clears the draft.
 */
router.put("/rfis/:id/drafts", requireClient, async (req, res) => {
  const { username, clientName } = req.clientUser;
  const { rfi } = (await findClientRfi(req.clientUser, req.params.id)) || {};
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });

  const drafts = (Array.isArray(req.body?.responses) ? req.body.responses : []).map((r) => ({
    id: String(r?.question_id || ""),
    answer: String(r?.answer || "").trim(),
  }));
  if (!drafts.length) return res.status(400).json({ ok: false, error: "Nothing to save." });
  if (drafts.some((r) => r.answer.length > MAX_ANSWER)) {
    return res.status(400).json({ ok: false, error: `A response can't be longer than ${MAX_ANSWER} characters.` });
  }

  let saved = 0;
  for (const { id, answer } of drafts) {
    const now = new Date();
    const draftFields = { clientDraft: answer, clientDraftAt: answer ? now : null, clientDraftBy: answer ? username : "" };
    const stillSent = { _id: rfi._id, project: rfi.project, scope: { $ne: "Internal" }, approvalStatus: { $ne: "Pending" } };
    let updated;
    if (id === "legacy") {
      if (!answer) continue;
      // The description becomes a real question, so the draft has somewhere to live.
      updated = await Rfi.findOneAndUpdate(
        { ...stillSent, questions: { $size: 0 }, actualReturnDate: null, description: { $nin: ["", null] } },
        { $set: { questions: [{ text: rfi.description, answer: "", responseReceivedDate: null, ...draftFields }] } },
        { new: true }
      );
    } else if ((rfi.questions || []).some((q) => String(q._id) === id)) {
      const set = Object.fromEntries(Object.entries(draftFields).map(([k, v]) => [`questions.$.${k}`, v]));
      updated = await Rfi.findOneAndUpdate(
        { ...stillSent, questions: { $elemMatch: { _id: id, $or: [{ responseReceivedDate: null }, { clientAnsweredAt: { $ne: null } }] } } },
        { $set: set },
        { new: true }
      );
    }
    if (updated) saved++;
  }
  if (!saved) {
    return res.status(409).json({ ok: false, error: "This question has already been answered or changed. Please refresh the page." });
  }
  res.json({ ok: true, saved, message: "Draft saved." });
});

/**
 * POST /api/client-portal/rfis/:id/complete — "Mark complete & proceed": every draft answer
 * the client saved on this RFI becomes its question's answer, marked received today, and
 * Vectorshades is notified. Drafts on questions Vectorshades answered meanwhile are dropped.
 * Body (optional): { question_ids: [...] } — "Mark complete" on single questions: only those
 * questions' drafts are sent; the RFI's other drafts stay drafts.
 */
router.post("/rfis/:id/complete", requireClient, async (req, res) => {
  const { username, clientName } = req.clientUser;
  const { rfi } = (await findClientRfi(req.clientUser, req.params.id)) || {};
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });

  const only = Array.isArray(req.body?.question_ids) ? new Set(req.body.question_ids.map(String)) : null;
  const withDrafts = (rfi.questions || []).filter((q) => (q.clientDraft || "").trim() && (!only || only.has(String(q._id))));
  if (!withDrafts.length) {
    return res.status(400).json({ ok: false, error: only ? "Save your answer as a draft first." : "There are no draft answers to send." });
  }

  let count = 0;
  for (const q of withDrafts) {
    const now = new Date();
    const answer = q.clientDraft.trim();
    const fields = {
      answer,
      responseReceivedDate: now,
      answeredBy: username,
      answeredByAdmin: false,
      clientAnsweredAt: now,
      clientDraft: "",
      clientDraftAt: null,
      clientDraftBy: "",
    };
    const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`questions.$.${k}`, v]));
    const updated = await Rfi.findOneAndUpdate(
      {
        _id: rfi._id,
        project: rfi.project,
        scope: { $ne: "Internal" },
        approvalStatus: { $ne: "Pending" },
        questions: {
          $elemMatch: { _id: q._id, clientDraft: q.clientDraft, $or: [{ responseReceivedDate: null }, { clientAnsweredAt: { $ne: null } }] },
        },
      },
      { $set: { ...set, updatedBy: username, updatedAt: now } },
      { new: true }
    );
    if (updated) count++;
  }
  if (!count) {
    return res.status(409).json({ ok: false, error: "These questions have already been answered or changed. Please refresh the page." });
  }

  const label = `${rfi.type || "RFI"}${rfi.rfiNumber ? ` #${rfi.rfiNumber}` : ""} - ${rfi.title}`;
  writeLog("RFI-CLIENT-RESPONSE", `${label}: client '${clientName}' answered ${count} question(s) on '${rfi.project}'`, username);
  pushNotification("RFI RESPONSE", `project=${detailValue(rfi.project)}|rfi=${detailValue(label)}|client=${detailValue(clientName)}|questions_answered=${count}`, username);
  mailRfiResponse({ rfi, label, count, username, clientName });
  const skipped = withDrafts.length - count;
  res.json({
    ok: true,
    saved: count,
    message: skipped
      ? `${count} answer${count === 1 ? "" : "s"} sent; ${skipped} couldn't be sent because the question was already answered.`
      : `${count} answer${count === 1 ? "" : "s"} sent. Thank you.`,
  });
});

// The RFI's marked-up drawings, read-only: the shared markup routes behind a check that
// the RFI is this client's. No edit roles, so every upload/edit/delete route answers 403.
router.use("/rfis/:id/markups", (req, res, next) => {
  requireClient(req, res, async () => {
    const found = await findClientRfi(req.clientUser, req.params.id);
    if (!found) return res.status(404).json({ ok: false, error: "RFI not found." });
    // The shared route's listing also names the uploader, whoever placed each image, and every
    // linked submission — staff names stay internal; the client's own names are kept.
    const send = res.json.bind(res);
    res.json = (body) =>
      send(
        body?.docs
          ? {
              ...body,
              docs: body.docs.map((d) => ({
                ...d,
                uploaded_by: "",
                images: (d.images || []).map((im) => (im.by_client ? im : { ...im, added_by: "", added_at: "" })),
              })),
              linked_submissions: body.linked_submissions.filter((s) => !found.hiddenIds.has(s.id)),
            }
          : body
      );
    next();
  }).catch(next);
});

// Images the client pastes (Ctrl+V) or drops onto a markup page. The client can't change the
// drawings otherwise: these routes only ever touch images flagged byClient, never marks or the
// images Vectorshades placed. Same storage as staff-placed images (markupRoutes.js). The
// router.use gate above has already checked the RFI is this client's.

/** POST /api/client-portal/rfis/:id/markups/:docId/client-images — multipart `image`: stores an
 * image to place on the page. Returns its filename; the placement is saved with PUT below. */
router.post("/rfis/:id/markups/:docId/client-images", imageUpload.single("image"), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ ok: false, error: "No image uploaded." });
  const ext = sniffImageExt(file.buffer);
  if (!ext) return res.status(400).json({ ok: false, error: "Only PNG, JPEG, GIF or WebP images can be placed." });
  if (!mongoose.isValidObjectId(req.params.docId)) return res.status(404).json({ ok: false, error: "Markup not found." });
  const parent = await Rfi.findOne({ _id: req.params.id, "markupDocs._id": req.params.docId }).select("_id").lean();
  if (!parent) return res.status(404).json({ ok: false, error: "Markup not found." });
  const prefix = `${parent._id}_img${crypto.randomBytes(3).toString("hex")}`;
  const filename = saveUploadedFile(RFI_MARKUPS_DIR, prefix, `image${ext}`, file.buffer);
  res.json({ ok: true, filename });
});

/** PUT /api/client-portal/rfis/:id/markups/:docId/client-images — { images }: all of the client's
 * own placed images on this PDF. Images Vectorshades placed are kept as they are; files of
 * client images no longer listed are deleted. */
router.put("/rfis/:id/markups/:docId/client-images", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.docId)) return res.status(404).json({ ok: false, error: "Markup not found." });
  const parent = await Rfi.findOne({ _id: req.params.id, "markupDocs._id": req.params.docId }).select("markupDocs").lean();
  const doc = (parent?.markupDocs || []).find((d) => String(d._id) === req.params.docId);
  if (!doc) return res.status(404).json({ ok: false, error: "Markup not found." });
  const current = doc.images || [];
  const staff = current.filter((im) => !im.byClient);
  const taken = new Set(staff.flatMap((im) => [im.id, im.filename]).filter(Boolean));
  const parsed = parseImages(Array.isArray(req.body?.images) ? req.body.images : [], req.params.id)
    .filter((im) => !taken.has(im.id) && !(im.filename && taken.has(im.filename)))
    .slice(0, 100)
    .map((im) => ({ ...im, byClient: true }));
  // Only the client's own items carry over who added them; anything else is new, so it's theirs.
  const mine = withAuthorship(parsed, current.filter((im) => im.byClient), req.clientUser.username);
  await Rfi.updateOne({ _id: req.params.id, "markupDocs._id": req.params.docId }, { $set: { "markupDocs.$.images": [...staff, ...mine] } });
  const kept = new Set(mine.map((im) => im.filename).filter(Boolean));
  for (const im of current) if (im.byClient && im.filename && !kept.has(im.filename)) deleteRfiMarkupFile(im.filename);
  res.json({ ok: true });
});

/** PUT /api/client-portal/rfis/:id/markups/:docId/client-marks — { marks }: every mark as the
 * client sees it. Marks Vectorshades drew keep their place, size, lines and question — only
 * their `style` (the Style panel) is taken, and they can't be removed here. The boxes the client
 * drew itself (Draw box / Select text) are replaced with the ones sent, flagged byClient. */
router.put("/rfis/:id/markups/:docId/client-marks", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.docId)) return res.status(404).json({ ok: false, error: "Markup not found." });
  const parent = await Rfi.findOne({ _id: req.params.id, "markupDocs._id": req.params.docId }).select("markupDocs").lean();
  const doc = (parent?.markupDocs || []).find((d) => String(d._id) === req.params.docId);
  if (!doc) return res.status(404).json({ ok: false, error: "Markup not found." });
  const sent = Array.isArray(req.body?.marks) ? req.body.marks : [];
  const sentById = new Map(sent.filter((m) => m && typeof m.id === "string").map((m) => [m.id, m]));
  const staff = (doc.marks || [])
    .filter((m) => !m.byClient)
    .map((m) => (sentById.has(m.id) ? { ...m, style: parseMarkStyle(sentById.get(m.id).style) } : m));
  const staffIds = new Set(staff.map((m) => m.id));
  const mine = parseMarks(sent)
    .filter((m) => !staffIds.has(m.id))
    .slice(0, 500)
    .map((m) => ({ ...m, byClient: true }));
  await Rfi.updateOne({ _id: req.params.id, "markupDocs._id": req.params.docId }, { $set: { "markupDocs.$.marks": [...staff, ...mine] } });
  res.json({ ok: true });
});

const markupRouter = createSafeRouter();
mountMarkupRoutes(markupRouter, { Model: Rfi, name: "RFI", logPrefix: "RFI", logLabel: (rfi) => `title='${rfi.title}'`, editRoles: [] });
router.use("/rfis", markupRouter);

module.exports = router;
