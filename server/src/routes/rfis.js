const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { Rfi, Record } = require("../models");
const { requireAuth, requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const statusEngine = require("../services/statusEngine");
const { canDeleteRfis } = require("../services/settingsService");
const { mountMarkupRoutes, deleteMarkupFiles } = require("../utils/markupRoutes");

// "Connection Design Query" is an internal question to the connection engineer:
// it has no external addressee and is kept off the weekly status report.
const CONNECTION_DESIGN_TYPE = "Connection Design Query";
const RFI_TYPES = ["RFI", "Clarification", "BFA Clarification", "Field Verification", "GC to Verify", "Technical Query", CONNECTION_DESIGN_TYPE, "Other"];
const RFI_ADDRESSEES = ["Fabricator", "EOR / Architect", "GC", "Other Trades (Deck / Joist / Others)"];

// Internal RFIs are questions for the admins: only an admin answers and closes their
// questions, and they're kept off the customer weekly status report.
const INTERNAL_SCOPE = "Internal";
const parseScope = (raw) => (raw === INTERNAL_SCOPE ? INTERNAL_SCOPE : "External");
const isInternalRfi = (rfi) => rfi.scope === INTERNAL_SCOPE;

function parseAddressedTo(raw, type, scope) {
  if (type === CONNECTION_DESIGN_TYPE || scope === INTERNAL_SCOPE) return "";
  return RFI_ADDRESSEES.includes(raw) ? raw : "";
}

/** Answered questions (responseReceivedDate set; on Internal RFIs, "Closed") go to the
 * bottom, unanswered ones first, each group in its existing order. Question numbers
 * everywhere (details modal, markup, PDF export) are the list position, so they renumber
 * with it. Applied when saving, and in toRow so RFIs saved before this show it too. */
function orderAnsweredLast(questions) {
  return [...questions.filter((q) => !q.responseReceivedDate), ...questions.filter((q) => q.responseReceivedDate)];
}

/** A question can only be marked received (Internal: closed) once it has an answer. Questions
 * that were already received before this rule existed (`existing`, matched by id) are left
 * alone, so old data doesn't block editing the RFI. Returns an error or null. */
function receivedWithoutAnswerError(questions, scope, existing = []) {
  const wasReceived = new Set(existing.filter((q) => q.responseReceivedDate).map((q) => String(q._id)));
  const idx = questions.findIndex((q) => q.responseReceivedDate && !q.answer && !(q._id && wasReceived.has(String(q._id))));
  if (idx === -1) return null;
  return scope === INTERNAL_SCOPE
    ? `Enter a response for question ${idx + 1} before marking it closed.`
    : `Enter the answer for question ${idx + 1} before marking its response received.`;
}

// Roles that can create/edit RFIs, toggle responses and edit markups
// (client: SubmissionOverview's canEditRfi). Deleting is separate — see canDeleteRfis.
const RFI_EDIT_ROLES = ["admin", "management", "team_lead", "coordinator"];
// The RFI reminders list (NotificationBell) — coordinators edit RFIs but, like the
// "user" role they're otherwise modelled on, don't get reminders.
const RFI_REMINDER_ROLES = ["admin", "management", "team_lead"];
// Only admins approve RFIs (any type). An admin's own RFIs are approved on creation.
const RFI_APPROVER_ROLES = ["admin"];

const router = createSafeRouter();

/** Approved unless explicitly "Pending" — RFIs created before admin approval existed have no
 * approvalStatus and count as approved. */
function isRfiApproved(rfi) {
  return rfi.approvalStatus !== "Pending";
}

/** Answered = every question has a response (or, for pre-multi-question RFIs with no
 * `questions`, the legacy whole-RFI `actualReturnDate`). Everything else is unanswered. */
function isRfiAnswered(rfi) {
  const questions = rfi.questions || [];
  return questions.length > 0 ? questions.every((q) => q.responseReceivedDate) : !!rfi.actualReturnDate;
}

/** Returned (answered — see isRfiAnswered) / Awaiting Approval (not yet approved by an admin) /
 * Overdue (past expected response, still no response) / Pending (no response yet). */
function computeRfiStatus(rfi) {
  if (isRfiAnswered(rfi)) return "Returned";
  if (!isRfiApproved(rfi)) return "Awaiting Approval";
  if (rfi.expectedResponseDate) {
    const today = statusEngine.todayUTC();
    const expected = statusEngine.parseDate(rfi.expectedResponseDate);
    if (expected && expected.getTime() < today.getTime()) return "Overdue";
  }
  return "Pending";
}

function parseLinkedSubmissionIds(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => Number(v)).filter((n) => Number.isFinite(n)))];
}

/** Builds the `questions` array for create/update from the client's
 * `[{ id?, text, response_received_date }]`, dropping blank rows. An existing
 * question's `id` is kept as its `_id`, so editing an RFI doesn't orphan the
 * PDF marks (markupDocs[].marks[].questionId) that point at it. */
function parseQuestions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((q) => ({
      ...(q?.id && mongoose.isValidObjectId(q.id) ? { _id: q.id } : {}),
      text: String(q?.text || "").trim(),
      answer: String(q?.answer || "").trim(),
      responseReceivedDate: q?.response_received_date ? statusEngine.parseDate(String(q.response_received_date).trim()) : null,
    }))
    .filter((q) => q.text);
}

/** Whether this user may change a question's answer / answered state: not once an admin
 * answered it (answeredByAdmin), and never on an Internal RFI — unless they're an admin. */
function canChangeAnswer(isAdmin, internal, question) {
  return isAdmin || (!internal && !question?.answeredByAdmin);
}

/** Checks a create/edit form's parsed questions, matched to the stored ones by id:
 * - a user who can't change a question's answer (see canChangeAnswer) keeps the stored
 *   answer, received date and who-answered (a new Internal question starts unanswered);
 * - otherwise answeredBy/answeredByAdmin record who marked it answered (kept when the
 *   answer is unchanged, cleared when it's marked unanswered);
 * - a question marked received needs an answer;
 * - answered questions go to the bottom.
 * Returns { questions, error }. */
function prepareQuestions(parsed, scope, isAdmin, user, existing = []) {
  const internal = scope === INTERNAL_SCOPE;
  const byId = new Map(existing.map((q) => [String(q._id), q]));
  const questions = parsed.map((q) => {
    const old = q._id ? byId.get(String(q._id)) : null;
    if (!canChangeAnswer(isAdmin, internal, old)) {
      return {
        ...q,
        answer: old?.answer || "",
        responseReceivedDate: old?.responseReceivedDate || null,
        answeredBy: old?.answeredBy || "",
        answeredByAdmin: !!old?.answeredByAdmin,
      };
    }
    if (!q.responseReceivedDate) return { ...q, answeredBy: "", answeredByAdmin: false };
    const unchanged = old?.responseReceivedDate && (old.answer || "") === q.answer;
    return unchanged
      ? { ...q, answeredBy: old.answeredBy || "", answeredByAdmin: !!old.answeredByAdmin }
      : { ...q, answeredBy: user, answeredByAdmin: isAdmin };
  });
  const error = receivedWithoutAnswerError(questions, scope, existing);
  return { questions: orderAnsweredLast(questions), error };
}

function toQuestionRow(q) {
  return {
    id: String(q._id),
    text: q.text,
    answer: q.answer || "",
    response_received_date: q.responseReceivedDate ? statusEngine.fmtDateOnlyISO(q.responseReceivedDate) : "",
    answered_by: q.answeredBy || "",
    answered_by_admin: !!q.answeredByAdmin, // locked to admins — see canChangeAnswer
  };
}

function toRow(rfi) {
  // Older RFIs (created before per-question tracking) have no `questions` —
  // surface their single legacy description/actualReturnDate as one synthetic
  // question so the UI only ever has to deal with the `questions` list.
  const questions =
    rfi.questions && rfi.questions.length
      ? orderAnsweredLast(rfi.questions).map(toQuestionRow)
      : rfi.description
      ? [{ id: "legacy", text: rfi.description, answer: "", response_received_date: rfi.actualReturnDate ? statusEngine.fmtDateOnlyISO(rfi.actualReturnDate) : "" }]
      : [];
  const receivedDates = questions.map((q) => q.response_received_date).filter(Boolean);
  const allReceived = questions.length > 0 && receivedDates.length === questions.length;

  return {
    id: String(rfi._id),
    project: rfi.project,
    scope: rfi.scope || "External",
    type: rfi.type || "RFI",
    addressed_to: rfi.addressedTo || "",
    rfi_number: rfi.rfiNumber || "",
    title: rfi.title,
    questions,
    date: rfi.date ? statusEngine.fmtDateOnlyISO(rfi.date) : "",
    expected_response_date: rfi.expectedResponseDate ? statusEngine.fmtDateOnlyISO(rfi.expectedResponseDate) : "",
    actual_return_date: allReceived ? receivedDates.sort().slice(-1)[0] : "",
    linked_submission_ids: rfi.linkedSubmissionIds || [],
    markup_doc_count: (rfi.markupDocs || []).length,
    status: computeRfiStatus(rfi),
    answered: isRfiAnswered(rfi),
    approval_status: isRfiApproved(rfi) ? "Approved" : "Pending",
    approved_by: rfi.approvedBy || "",
    approved_at: rfi.approvedAt ? new Date(rfi.approvedAt).toISOString() : "",
    status_note: rfi.statusNote || "",
    created_by: rfi.createdBy || "",
    created_at: rfi.createdAt ? new Date(rfi.createdAt).toISOString() : "",
    updated_by: rfi.updatedBy || "",
    updated_at: rfi.updatedAt ? new Date(rfi.updatedAt).toISOString() : "",
  };
}

/** GET /api/rfis?project=X — list a project's RFI/Clarification requests, newest first. */
router.get("/", requireAuth, async (req, res) => {
  const project = String(req.query.project || "").trim();
  if (!project) return res.json({ rfis: [] });
  const rows = await Rfi.find({ project }).sort({ createdAt: -1 }).lean();
  res.json({ rfis: rows.map(toRow) });
});

// An RFI still waiting on a response this many days after it was sent shows
// up in the reminders list (and fires a browser notification — see NotificationBell).
const REMINDER_AFTER_DAYS = 5;

/**
 * A team lead's "own" RFIs: ones linked to a submission that's theirs (team
 * matches them, same rule as recordVisibility.teamMatch, or they created it)
 * — or, for RFIs with no linked submissions, ones on a project where they
 * have any submission. Returns a predicate over Rfi docs.
 */
async function teamLeadRfiFilter(username) {
  const esc = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = await Record.find({
    $or: [{ team: new RegExp(`^${esc}($|[( ])`, "i") }, { createdBy: new RegExp(`^${esc}$`, "i") }],
  })
    .select("legacyId project")
    .lean();
  const ownIds = new Set(own.map((r) => r.legacyId));
  const ownProjects = new Set(own.map((r) => r.project));
  return (rfi) =>
    rfi.linkedSubmissionIds && rfi.linkedSubmissionIds.length
      ? rfi.linkedSubmissionIds.some((id) => ownIds.has(id))
      : ownProjects.has(rfi.project);
}

/**
 * GET /api/rfis/reminders — every RFI that's still not Returned (Pending or
 * Overdue) more than REMINDER_AFTER_DAYS days after its date (falls back to
 * createdAt when no date was entered). Oldest first. Admin/management see
 * all projects; team leads only their own (see teamLeadRfiFilter).
 */
router.get("/reminders", requireRole(...RFI_REMINDER_ROLES), async (req, res) => {
  const today = statusEngine.todayUTC();
  const cutoff = new Date(today.getTime() - REMINDER_AFTER_DAYS * 86400000);
  const candidates = await Rfi.find({
    $or: [{ date: { $lt: cutoff } }, { date: null, createdAt: { $lt: cutoff } }],
  }).lean();
  const isVisible =
    req.session.role === "team_lead" ? await teamLeadRfiFilter(req.session.username || "") : () => true;

  const reminders = candidates
    .filter(isVisible)
    // Not yet approved = not sent yet, so nothing to chase.
    .filter((rfi) => isRfiApproved(rfi) && !isRfiAnswered(rfi))
    .map((rfi) => {
      const row = toRow(rfi);
      const sent = statusEngine.parseDate(rfi.date || rfi.createdAt);
      return {
        ...row,
        sent_date: statusEngine.fmtDateOnlyISO(sent),
        days_pending: statusEngine.daysBetween(today, sent),
        open_questions: row.questions.filter((q) => !q.response_received_date).length,
      };
    })
    .sort((a, b) => b.days_pending - a.days_pending);

  res.json({ threshold_days: REMINDER_AFTER_DAYS, reminders });
});

/** POST /api/rfis — create an RFI/Clarification request (admin/management/team lead). */
router.post("/", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const user = req.session.username;
  const b = req.body;
  try {
    const project = String(b.project || "").trim();
    const title = String(b.title || "").trim();
    const dateRaw = String(b.date || "").trim();
    const expectedRaw = String(b.expected_response_date || "").trim();
    const type = RFI_TYPES.includes(b.type) ? b.type : "RFI";
    const scope = parseScope(b.scope);
    // An admin's own RFI needs no further approval; anyone else's waits for an admin.
    const isApprover = RFI_APPROVER_ROLES.includes(req.session.role);
    const { questions, error } = prepareQuestions(parseQuestions(b.questions), scope, isApprover, user);

    if (!project || !title || !dateRaw || !expectedRaw || !questions.length) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields and add at least one question." });
    }
    if (error) return res.status(400).json({ ok: false, error });

    const rfi = await Rfi.create({
      project,
      scope,
      type,
      approvalStatus: isApprover ? "Approved" : "Pending",
      approvedBy: isApprover ? user : "",
      approvedAt: isApprover ? new Date() : null,
      addressedTo: parseAddressedTo(b.addressed_to, type, scope),
      rfiNumber: String(b.rfi_number ?? "").trim(),
      title,
      questions,
      date: statusEngine.parseDate(dateRaw),
      expectedResponseDate: statusEngine.parseDate(expectedRaw),
      statusNote: String(b.status_note ?? "").trim(),
      linkedSubmissionIds: parseLinkedSubmissionIds(b.linked_submission_ids),
      createdBy: user,
      createdAt: new Date(),
    });

    writeLog("ADD-RFI", `project='${project}' title='${title}'${isApprover ? "" : " (awaiting admin approval)"}`, user);
    res.json({
      ok: true,
      message: isApprover ? `${type} "${title}" created.` : `${type} "${title}" created — awaiting admin approval.`,
      rfi: toRow(rfi),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** PUT /api/rfis/:id — edit an existing RFI/Clarification request (admin/management/team lead). */
router.put("/:id", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const user = req.session.username;
  const b = req.body;
  try {
    const project = String(b.project || "").trim();
    const title = String(b.title || "").trim();
    const dateRaw = String(b.date || "").trim();
    const expectedRaw = String(b.expected_response_date || "").trim();
    const type = RFI_TYPES.includes(b.type) ? b.type : "RFI";
    const scope = parseScope(b.scope);
    const existing = await Rfi.findById(req.params.id).select("questions").lean();
    if (!existing) return res.status(404).json({ ok: false, error: "RFI not found." });
    const isAdmin = RFI_APPROVER_ROLES.includes(req.session.role);
    const { questions, error } = prepareQuestions(parseQuestions(b.questions), scope, isAdmin, user, existing.questions || []);

    if (!project || !title || !dateRaw || !expectedRaw || !questions.length) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields and add at least one question." });
    }
    if (error) return res.status(400).json({ ok: false, error });

    const rfi = await Rfi.findByIdAndUpdate(
      req.params.id,
      {
        project,
        scope,
        type,
        addressedTo: parseAddressedTo(b.addressed_to, type, scope),
        rfiNumber: String(b.rfi_number ?? "").trim(),
        title,
        questions,
        date: statusEngine.parseDate(dateRaw),
        expectedResponseDate: statusEngine.parseDate(expectedRaw),
        statusNote: String(b.status_note ?? "").trim(),
        linkedSubmissionIds: parseLinkedSubmissionIds(b.linked_submission_ids),
        updatedBy: user,
        updatedAt: new Date(),
      },
      { new: true }
    );
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });

    writeLog("EDIT-RFI", `project='${project}' title='${title}'`, user);
    res.json({ ok: true, message: `${type} "${title}" updated.`, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** DELETE /api/rfis/:id — gated by the Settings page's "who can delete RFIs" list
 * (settingsService.canDeleteRfis), not a shared password. */
router.delete("/:id", requireAuth, async (req, res) => {
  if (!(await canDeleteRfis(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to delete RFIs." });
  }
  try {
    const rfi = await Rfi.findByIdAndDelete(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    deleteMarkupFiles(rfi.markupDocs);
    // `project` passed through so the submission detail page's Activity
    // panel can recover this after the document itself is gone.
    writeLog("DELETE-RFI", `${rfi.type} "${rfi.title}" deleted`, req.session.username, rfi.project);
    res.json({ ok: true, message: `"${rfi.title}" deleted.` });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/rfis/:id/approve — admin approval; body { approved } (default true).
 * Approving stamps approvedBy/approvedAt; `approved: false` puts the RFI back to
 * awaiting approval (an approval given by mistake can be undone).
 */
router.post("/:id/approve", requireRole(...RFI_APPROVER_ROLES), async (req, res) => {
  const approved = req.body?.approved !== false;
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    rfi.approvalStatus = approved ? "Approved" : "Pending";
    rfi.approvedBy = approved ? req.session.username : "";
    rfi.approvedAt = approved ? new Date() : null;
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog(approved ? "APPROVE-RFI" : "UNAPPROVE-RFI", `${rfi.type} "${rfi.title}"`, req.session.username, rfi.project);
    res.json({ ok: true, message: `${rfi.type} "${rfi.title}" ${approved ? "approved" : "moved back to awaiting approval"}.`, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** Responses can only be recorded on an approved RFI (it hasn't gone out before that) —
 * except by an admin, who can answer an RFI directly while approving it. */
function responseBlocked(req, rfi) {
  return !isRfiApproved(rfi) && !RFI_APPROVER_ROLES.includes(req.session.role);
}
const AWAITING_APPROVAL_ERROR = "This RFI is awaiting admin approval — responses can be recorded once it's approved.";

/**
 * POST /api/rfis/:id/response — legacy whole-RFI "Response Received" toggle
 * (admin/management/team lead), kept only for RFIs created before per-question
 * tracking (no `questions`). Reversible: turning it on sets actualReturnDate
 * (today, unless one's already recorded — toggling off/on again doesn't lose
 * the original date); turning it off clears it, putting the RFI back to
 * Pending/Overdue. RFIs with real `questions` use POST /:id/questions/:qid/response
 * instead.
 */
router.post("/:id/response", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const received = !!req.body.received;
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (responseBlocked(req, rfi)) return res.status(403).json({ ok: false, error: AWAITING_APPROVAL_ERROR });
    rfi.actualReturnDate = received ? rfi.actualReturnDate || new Date() : null;
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("RFI-RESPONSE", `title='${rfi.title}' received='${received}'`, req.session.username);
    res.json({ ok: true, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/rfis/:id/questions — append one question to an RFI (used by the
 * Mark Up workspace, so a question found while reviewing drawings can be added
 * without leaving it). Body: { text, answer? }. A legacy RFI (no `questions`,
 * just a description) has its description promoted to a real first question
 * so it isn't lost.
 */
router.post("/:id/questions", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const text = String(req.body?.text || "").trim();
  const answer = String(req.body?.answer || "").trim();
  if (!text) return res.status(400).json({ ok: false, error: "Question text is required." });
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (!rfi.questions.length && rfi.description) {
      rfi.questions.push({ text: rfi.description, answer: "", responseReceivedDate: rfi.actualReturnDate || null });
    }
    const internal = isInternalRfi(rfi);
    // On an Internal RFI only an admin records responses.
    const canAnswer = !internal || RFI_APPROVER_ROLES.includes(req.session.role);
    rfi.questions.push({ text, answer: canAnswer ? answer : "", responseReceivedDate: null });
    const added = rfi.questions[rfi.questions.length - 1];
    // A new (unanswered) question goes above the answered ones.
    rfi.questions = orderAnsweredLast(rfi.questions).map((q) => q.toObject());
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("EDIT-RFI", `title='${rfi.title}' added question='${text}'`, req.session.username, rfi.project);
    res.json({ ok: true, rfi: toRow(rfi), question_id: String(added._id) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/rfis/:id/questions/:qid/response — per-question "Response
 * Received" toggle (admin/management/team lead); body { received, answer?, date? }. Same reversible behavior as the
 * legacy whole-RFI toggle above, but scoped to one question, so an RFI with
 * several questions can have each answered on its own date.
 */
router.post("/:id/questions/:qid/response", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const received = !!req.body.received;
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (responseBlocked(req, rfi)) return res.status(403).json({ ok: false, error: AWAITING_APPROVAL_ERROR });
    const internal = isInternalRfi(rfi);
    if (internal && !RFI_APPROVER_ROLES.includes(req.session.role)) {
      return res.status(403).json({ ok: false, error: "Only an admin can answer or close the questions on an Internal RFI." });
    }
    const question = rfi.questions.id(req.params.qid);
    if (!question) return res.status(404).json({ ok: false, error: "Question not found." });
    const isAdmin = RFI_APPROVER_ROLES.includes(req.session.role);
    if (!canChangeAnswer(isAdmin, internal, question)) {
      return res.status(403).json({ ok: false, error: "This question was answered by an admin — only an admin can change it." });
    }
    const previousAnswer = question.answer || "";
    // Optional explicit received date (YYYY-MM-DD, from the Mark Up workspace's picker);
    // otherwise keep the existing date, or today.
    const pickedDate = received && req.body.date ? statusEngine.parseDate(String(req.body.date).trim()) : null;
    if (received && req.body.date && !pickedDate) return res.status(400).json({ ok: false, error: "Invalid received date." });
    const wasReceived = !!question.responseReceivedDate;
    question.responseReceivedDate = received ? pickedDate || question.responseReceivedDate || new Date() : null;
    // Optional response text (the Mark Up workspace sends it with "received");
    // omitted by the plain toggle, which leaves any existing answer alone.
    if (typeof req.body.answer === "string") question.answer = req.body.answer.trim();
    // A question can only be marked received (Internal: closed) with its answer. One that was
    // already received without one (from before this rule) isn't blocked from re-saving.
    if (received && !question.answer && !wasReceived) {
      return res.status(400).json({
        ok: false,
        error: internal ? "Enter a response before marking this question closed." : "Enter the answer before marking the response received.",
      });
    }
    // Who answered it: set when it's newly marked answered or its answer changes, cleared when unmarked.
    if (!received) {
      question.answeredBy = "";
      question.answeredByAdmin = false;
    } else if (!wasReceived || question.answer !== previousAnswer) {
      question.answeredBy = req.session.username;
      question.answeredByAdmin = isAdmin;
    }
    // Answered (Internal: closed) questions sit at the bottom, and renumber.
    rfi.questions = orderAnsweredLast(rfi.questions).map((q) => q.toObject());
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("RFI-RESPONSE", `title='${rfi.title}' question='${question.text}' received='${received}'`, req.session.username);
    res.json({ ok: true, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PDF markup — the "Mark Up" workspace's uploaded PDFs, with cloud marks tying
// regions of their pages to the RFI's questions (shared with Change Orders).
mountMarkupRoutes(router, {
  Model: Rfi,
  name: "RFI",
  logPrefix: "RFI",
  logLabel: (rfi) => `title='${rfi.title}'`,
  editRoles: RFI_EDIT_ROLES,
});

module.exports = router;
// Shared with routes/reminders.js (the Reminders page's per-submission RFI list).
module.exports.computeRfiStatus = computeRfiStatus;
module.exports.isRfiApproved = isRfiApproved;
module.exports.isRfiAnswered = isRfiAnswered;
module.exports.REMINDER_AFTER_DAYS = REMINDER_AFTER_DAYS;
module.exports.CONNECTION_DESIGN_TYPE = CONNECTION_DESIGN_TYPE;
module.exports.isInternalRfi = isInternalRfi;
