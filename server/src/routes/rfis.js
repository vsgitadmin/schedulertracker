const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const createSafeRouter = require("../utils/safeRouter");
const { Rfi, Record } = require("../models");
const { requireAuth, requireRole } = require("../middleware/auth");
const upload = require("../middleware/upload");
const { writeLog, pushNotification } = require("../services/logging");
const statusEngine = require("../services/statusEngine");
const { canDeleteRfis } = require("../services/settingsService");
const { isClientFacingRfi } = require("../services/clientScope");
const { sendRfiEmail } = require("../services/mailer");
const { clientMailUsers } = require("../services/clientActivityMail");
const { buildRfiEmailDraft, parseRfiEmail, toRfiEmailRow, rfiEmailName, rfiEmailPdfName, refreshSavedEmail, linkedSubmissionNames } = require("../services/rfiEmail");
const { mountMarkupRoutes, deleteMarkupFiles } = require("../utils/markupRoutes");
const { RFI_MARKUPS_DIR, saveUploadedFile, resolveRfiMarkupPath, deleteRfiMarkupFile } = require("../utils/fileStorage");

// "Connection Design Query" is an internal question to the connection engineer:
// it has no external addressee and is kept off the weekly status report.
const CONNECTION_DESIGN_TYPE = "Connection Design Query";
const RFI_TYPES = ["RFI", "Clarification", "BFA Clarification", "Technical Query", CONNECTION_DESIGN_TYPE, "Other"];
// No longer offered, but older RFIs may have them: an edit keeps one as-is (never resets it to "RFI").
const RETIRED_RFI_TYPES = ["Field Verification", "GC to Verify"];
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
 * - a question marked received needs an answer.
 * Questions keep the order they were entered in. Returns { questions, error }. */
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
        clientAnsweredAt: old?.clientAnsweredAt || null,
      };
    }
    if (!q.responseReceivedDate) return { ...q, answeredBy: "", answeredByAdmin: false, clientAnsweredAt: null };
    const unchanged = old?.responseReceivedDate && (old.answer || "") === q.answer;
    return unchanged
      ? { ...q, answeredBy: old.answeredBy || "", answeredByAdmin: !!old.answeredByAdmin, clientAnsweredAt: old.clientAnsweredAt || null }
      : { ...q, answeredBy: user, answeredByAdmin: isAdmin, clientAnsweredAt: null };
  });
  // A client's unsent draft answer (clientPortal.js) isn't on the form — keep it.
  for (const q of questions) {
    const old = q._id ? byId.get(String(q._id)) : null;
    if (old?.clientDraft) Object.assign(q, { clientDraft: old.clientDraft, clientDraftAt: old.clientDraftAt, clientDraftBy: old.clientDraftBy });
  }
  const error = receivedWithoutAnswerError(questions, scope, existing);
  return { questions, error };
}

/** `sentOut`: this is an Internal RFI already handed off as an External RFI — its questions closed
 * without a response went to that External RFI (createExternalFromInternal) and are flagged
 * `sent_external`, so the UI shows them as "External", not answered. */
function toQuestionRow(q, sentOut = false) {
  return {
    sent_external: sentOut && !!q.responseReceivedDate && !(q.answer || "").trim(),
    id: String(q._id),
    text: q.text,
    answer: q.answer || "",
    response_received_date: q.responseReceivedDate ? statusEngine.fmtDateOnlyISO(q.responseReceivedDate) : "",
    answered_by: q.answeredBy || "",
    answered_by_admin: !!q.answeredByAdmin, // locked to admins — see canChangeAnswer
    answered_by_client: !!q.clientAnsweredAt, // answered by the client from the client portal
    client_answered_at: q.clientAnsweredAt ? new Date(q.clientAnsweredAt).toISOString() : "", // shown under the answer with answered_by
  };
}

function toRow(rfi) {
  // Older RFIs (created before per-question tracking) have no `questions` —
  // surface their single legacy description/actualReturnDate as one synthetic
  // question so the UI only ever has to deal with the `questions` list.
  const questions =
    rfi.questions && rfi.questions.length
      ? rfi.questions.map((q) => toQuestionRow(q, isInternalRfi(rfi) && !!rfi.externalRfiId))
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
    external_rfi_id: rfi.externalRfiId ? String(rfi.externalRfiId) : "",
    source_internal_rfi_id: rfi.sourceInternalRfiId ? String(rfi.sourceInternalRfiId) : "",
    status_note: rfi.statusNote || "",
    client_email: toRfiEmailRow(rfi.clientEmail),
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
    // An admin's own External RFI needs no further approval; anyone else's waits for an admin.
    // Internal RFIs always wait — approving one is what turns it into an External RFI
    // (see POST /:id/approve), so it can't be skipped at creation.
    const isAdmin = RFI_APPROVER_ROLES.includes(req.session.role);
    const isApprover = isAdmin && scope !== INTERNAL_SCOPE;
    const { questions, error } = prepareQuestions(parseQuestions(b.questions), scope, isAdmin, user);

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
    const scope = parseScope(b.scope);
    const existing = await Rfi.findById(req.params.id).select("questions scope externalRfiId type").lean();
    if (!existing) return res.status(404).json({ ok: false, error: "RFI not found." });
    const keepsRetiredType = RETIRED_RFI_TYPES.includes(b.type) && b.type === existing.type;
    const type = RFI_TYPES.includes(b.type) || keepsRetiredType ? b.type : "RFI";
    if (existing.externalRfiId && scope !== INTERNAL_SCOPE) {
      return res.status(400).json({ ok: false, error: "This Internal RFI was already sent as an External RFI — edit that one instead." });
    }
    // The form was opened before the client answered — saving it would wipe or overwrite their response.
    const loadedAt = new Date(b.loaded_updated_at || 0);
    if (b.loaded_updated_at !== undefined && (existing.questions || []).some((q) => q.clientAnsweredAt && q.clientAnsweredAt > loadedAt)) {
      return res.status(409).json({ ok: false, error: "The client responded to this RFI while you were editing. Close this form, refresh and edit it again." });
    }
    // Switching an RFI to Internal sends it back for admin approval (which creates its External RFI).
    const becameInternal = scope === INTERNAL_SCOPE && existing.scope !== INTERNAL_SCOPE;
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
        ...(becameInternal ? { approvalStatus: "Pending", approvedBy: "", approvedAt: null } : {}),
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
/** The next External number for a project and type (RFI, Clarification, … each count separately):
 * the highest existing External number of that type + 1, keeping its zero-padding and any
 * prefix/suffix (001, 002, 005, 006 → 007; "RFI-012" → "RFI-013"). Numbers without digits are
 * ignored; a type with none yet starts at 1 (see below for padding). RFIs saved without a type count as "RFI". */
async function nextExternalRfiNumber(project, type) {
  const typeFilter = type === "RFI" ? { type: { $in: ["RFI", "", null] } } : { type };
  const rows = await Rfi.find({ project, scope: { $ne: INTERNAL_SCOPE }, rfiNumber: { $nin: ["", null] }, ...typeFilter })
    .select("rfiNumber")
    .lean();
  let best = null;
  for (const { rfiNumber } of rows) {
    const m = String(rfiNumber).trim().match(/^(.*?)(\d+)(\D*)$/);
    if (!m) continue;
    const n = parseInt(m[2], 10);
    if (!best || n > best.n) best = { n, prefix: m[1], width: m[2].length, suffix: m[3] };
  }
  if (best) return `${best.prefix}${String(best.n + 1).padStart(best.width, "0")}${best.suffix}`;
  // First of its type: "1", padded like the project's other External numbers ("01" if they're 2-digit), else "001".
  const any = await Rfi.findOne({ project, scope: { $ne: INTERNAL_SCOPE }, rfiNumber: { $regex: /^\d+$/ } })
    .select("rfiNumber")
    .lean();
  return "1".padStart(any ? any.rfiNumber.length : 3, "0");
}

// How close (in page fractions) a leader line's end must be to an answered question's cloud for the
// line's plain box to count as a note on that question. A label's size isn't stored unless it was
// resized, so its area is estimated around label_x/label_y (the label sits beside that point).
const ATTACH_MARGIN = 0.02;
const DEFAULT_LABEL_W = 0.2;
const DEFAULT_LABEL_H = 0.04;

/** True when page point (px, py) lands on mark `m`'s cloud (with a small margin) or on its callout label. */
function pointTouchesMark(px, py, m) {
  if ([px, py, m.x, m.y, m.w, m.h].some((v) => typeof v !== "number")) return false;
  const onBox = px >= m.x - ATTACH_MARGIN && px <= m.x + m.w + ATTACH_MARGIN && py >= m.y - ATTACH_MARGIN && py <= m.y + m.h + ATTACH_MARGIN;
  if (onBox) return true;
  if (typeof m.labelX !== "number" || typeof m.labelY !== "number") return false;
  const lw = (m.labelW || DEFAULT_LABEL_W) + ATTACH_MARGIN;
  const lh = (m.labelH || DEFAULT_LABEL_H) / 2 + ATTACH_MARGIN;
  return px >= m.labelX - lw && px <= m.labelX + lw && py >= m.labelY - lh && py <= m.labelY + lh;
}

/**
 * Copies an Internal RFI's Mark Up PDFs onto its new External RFI. Each PDF and pasted image is
 * copied to a new file owned by the External RFI (deleting either RFI deletes only its own files).
 * Marks and connected images are re-pointed from the Internal question to the External one via
 * `questionIdMap` (old id → new id).
 *
 * Everything attached to a question that doesn't go out (answered internally) stays behind:
 * its clouds (with their labels and leader lines), images and text notes connected to it, and any
 * plain box (no question) whose leader line ends on one of its clouds or labels — a note pointing
 * at that answer. Other plain boxes are kept. A PDF whose file is missing on disk is skipped.
 * Returns { docs, files } — `files` are the new filenames, so the caller can remove them if
 * creating the RFI fails.
 */
function copyMarkupDocsForExternal(markupDocs, externalId, questionIdMap) {
  const docs = [];
  const files = [];
  const copyFile = (filename, prefix, originalName) => {
    const src = resolveRfiMarkupPath(filename);
    if (!src) return null;
    const name = saveUploadedFile(RFI_MARKUPS_DIR, `${externalId}_${prefix}${crypto.randomBytes(3).toString("hex")}`, originalName, fs.readFileSync(src));
    files.push(name);
    return name;
  };
  const goesOut = (qid) => !qid || questionIdMap.has(String(qid));
  const remap = (qid) => (qid ? questionIdMap.get(String(qid)) || "" : "");

  for (const raw of markupDocs || []) {
    const doc = typeof raw.toObject === "function" ? raw.toObject() : raw;
    const filename = copyFile(doc.filename, "", doc.originalName || "markup.pdf");
    if (!filename) continue;

    const allMarks = doc.marks || [];
    const answeredMarks = allMarks.filter((m) => !goesOut(m.questionId));
    // A plain box whose leader line ends on an answered question's cloud/label is a note on that answer.
    const pointsAtAnswered = (m) =>
      (m.lines || []).some((l) => answeredMarks.some((a) => a.page === m.page && pointTouchesMark(l.x, l.y, a)));
    const marks = allMarks
      .filter((m) => (m.questionId ? goesOut(m.questionId) : !pointsAtAnswered(m)))
      .map((m) => ({ ...m, questionId: remap(m.questionId) }));

    const images = [];
    for (const im of doc.images || []) {
      if (!goesOut(im.questionId)) continue; // connected to an answered question — stays with it
      const copy = { ...im, questionId: remap(im.questionId) };
      if (im.kind !== "text" && im.filename) {
        copy.filename = copyFile(im.filename, "img", `image${path.extname(im.filename) || ".png"}`);
        if (!copy.filename) continue; // image file gone — leave it out
      }
      images.push(copy);
    }
    const { _id, ...rest } = doc; // a fresh sub-document id on the External RFI
    docs.push({ ...rest, filename, marks, images, stamps: (doc.stamps || []).map((st) => ({ ...st })) });
  }
  return { docs, files };
}

/** The type of the External RFI made from an Internal one: a Connection Design Query goes out as a plain RFI. */
const externalTypeOf = (rfi) => (rfi.type === CONNECTION_DESIGN_TYPE ? "RFI" : rfi.type || "RFI");

/**
 * Approving an Internal RFI hands it off: a new External RFI is created from its *unanswered*
 * questions — no response text and not closed; the ones the admin answered are settled
 * internally (same type, title, linked submissions and Mark Up PDFs, next External number for that
 * type, dated today, already approved). The Internal RFI is then closed — every still-open question
 * is closed, keeping the admin's response (unanswered ones stay blank). `rfi` is the Internal
 * RFI document (already marked approved by the caller). Returns the new External RFI, or null
 * when the admin answered everything (nothing left to send out).
 */
async function createExternalFromInternal(rfi, user) {
  const now = new Date();
  const unanswered = (rfi.questions || []).filter((q) => !q.responseReceivedDate && !(q.answer || "").trim());
  // A legacy RFI (no questions, just a description) goes out whole unless it was already returned.
  const legacyOpen = !rfi.questions.length && !!rfi.description && !rfi.actualReturnDate;

  for (const q of rfi.questions) {
    if (q.responseReceivedDate) continue;
    q.responseReceivedDate = now;
    q.answeredBy = user;
    q.answeredByAdmin = true;
  }
  if (!rfi.questions.length) rfi.actualReturnDate = rfi.actualReturnDate || now;
  if (!unanswered.length && !legacyOpen) return null;

  const today = statusEngine.todayUTC();
  // Keep the internal RFI's response window (date → expected), counted from today; default a week.
  const from = statusEngine.parseDate(rfi.date);
  const to = statusEngine.parseDate(rfi.expectedResponseDate);
  const windowDays = from && to && to >= from ? statusEngine.daysBetween(to, from) : 7;
  const type = externalTypeOf(rfi);
  const rfiNumber = await nextExternalRfiNumber(rfi.project, type);

  // Fresh ids up front so the copied markups can point at the External RFI and its questions.
  const externalId = new mongoose.Types.ObjectId();
  const questionIdMap = new Map();
  const questions = unanswered.map((q) => {
    const _id = new mongoose.Types.ObjectId();
    questionIdMap.set(String(q._id), String(_id));
    return { _id, text: q.text };
  });
  const markups = copyMarkupDocsForExternal(rfi.markupDocs, externalId, questionIdMap);

  let external;
  try {
    external = await Rfi.create({
      _id: externalId,
      project: rfi.project,
      scope: "External",
      type,
      addressedTo: "",
      rfiNumber,
      title: rfi.title,
      questions,
      description: legacyOpen ? rfi.description : "",
      date: today,
      expectedResponseDate: new Date(today.getTime() + windowDays * 86400000),
      linkedSubmissionIds: rfi.linkedSubmissionIds || [],
      approvalStatus: "Approved",
      approvedBy: user,
      approvedAt: now,
      sourceInternalRfiId: rfi._id,
      markupDocs: markups.docs,
      createdBy: user,
      createdAt: now,
    });
  } catch (err) {
    for (const f of markups.files) deleteRfiMarkupFile(f); // don't leave orphaned copies behind
    throw err;
  }

  rfi.externalRfiId = external._id;
  return external;
}

router.post("/:id/approve", requireRole(...RFI_APPROVER_ROLES), async (req, res) => {
  const approved = req.body?.approved !== false;
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (isInternalRfi(rfi) && rfi.externalRfiId) {
      return res.status(400).json({
        ok: false,
        error: approved
          ? "This Internal RFI has already been approved and sent as an External RFI."
          : "This Internal RFI was already sent as an External RFI — its approval can't be undone.",
      });
    }
    if (approved && isInternalRfi(rfi)) {
      // Claim it atomically so a double click can't create two External RFIs.
      const claimed = await Rfi.findOneAndUpdate(
        { _id: rfi._id, externalRfiId: null },
        { $set: { externalRfiId: new mongoose.Types.ObjectId() } }
      );
      if (!claimed) return res.status(409).json({ ok: false, error: "This Internal RFI is already being approved." });
      const user = req.session.username;
      let external;
      try {
        rfi.approvalStatus = "Approved";
        rfi.approvedBy = user;
        rfi.approvedAt = new Date();
        rfi.updatedBy = user;
        rfi.updatedAt = new Date();
        external = await createExternalFromInternal(rfi, user);
        // Nothing left unanswered → no External RFI; clear the claim placeholder (already null in memory, so mark it).
        if (!external) {
          rfi.externalRfiId = null;
          rfi.markModified("externalRfiId");
        }
        await rfi.save();
      } catch (e) {
        if (external) await Rfi.deleteOne({ _id: external._id }).catch(() => {});
        await Rfi.updateOne({ _id: rfi._id }, { $set: { externalRfiId: null } }).catch(() => {});
        throw e;
      }
      const count = external ? external.questions.length || 1 : 0; // a legacy RFI goes out as one description
      const sent = external ? `sent as External ${external.type} #${external.rfiNumber}` : "every question answered, no External RFI needed";
      writeLog("APPROVE-RFI", `Internal ${rfi.type} "${rfi.title}" approved and closed — ${sent}`, user, rfi.project);
      return res.json({
        ok: true,
        message: external
          ? `"${rfi.title}" approved and closed — External ${external.type} #${external.rfiNumber} created with ${count} unanswered question${count === 1 ? "" : "s"}.`
          : `"${rfi.title}" approved and closed — every question was answered, so no External RFI was created.`,
        rfi: toRow(rfi),
        external_rfi: external ? toRow(external) : null,
      });
    }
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

/** PUT /api/rfis/:id/status-note — set just the free-text Status (shown on the weekly status report),
 * from the Mark Up workspace without re-saving the whole form. Body: { status_note }. */
router.put("/:id/status-note", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "RFI not found." });
  const statusNote = String(req.body?.status_note ?? "").trim();
  if (statusNote.length > 500) return res.status(400).json({ ok: false, error: "Status is too long (500 characters max)." });
  const rfi = await Rfi.findById(req.params.id);
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
  const before = rfi.statusNote || "";
  rfi.statusNote = statusNote;
  rfi.updatedBy = req.session.username;
  rfi.updatedAt = new Date();
  await rfi.save();
  writeLog("RFI-STATUS", `title='${rfi.title}' status '${before}'→'${statusNote}'`, req.session.username, rfi.project);
  res.json({ ok: true, message: "Status updated.", rfi: toRow(rfi) });
});

/** PUT /api/rfis/:id/details — just the header fields (Internal/External, Type, Addressed To, RFI
 * Number, Title, Date, Expected Response Date) and linked submissions, from the Mark Up workspace without re-saving the
 * whole form. Same rules as PUT /:id. Body: { scope, type, addressed_to, rfi_number, title, date,
 * expected_response_date, linked_submission_ids? } — links are left alone when not sent. */
router.put("/:id/details", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "RFI not found." });
  const b = req.body || {};
  const rfi = await Rfi.findById(req.params.id);
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });

  const title = String(b.title || "").trim();
  if (!title) return res.status(400).json({ ok: false, error: "Title is required." });
  const date = statusEngine.parseDate(String(b.date || "").trim());
  const expectedResponseDate = statusEngine.parseDate(String(b.expected_response_date || "").trim());
  if (!date || !expectedResponseDate) return res.status(400).json({ ok: false, error: "Date and Expected Response Date are required." });
  const scope = parseScope(b.scope);
  const keepsRetiredType = RETIRED_RFI_TYPES.includes(b.type) && b.type === rfi.type;
  const type = RFI_TYPES.includes(b.type) || keepsRetiredType ? b.type : "RFI";
  if (rfi.externalRfiId && scope !== INTERNAL_SCOPE) {
    return res.status(400).json({ ok: false, error: "This Internal RFI was already sent as an External RFI — edit that one instead." });
  }
  // Switching an RFI to Internal sends it back for admin approval (which creates its External RFI).
  const becameInternal = scope === INTERNAL_SCOPE && rfi.scope !== INTERNAL_SCOPE;

  rfi.scope = scope;
  rfi.type = type;
  rfi.addressedTo = parseAddressedTo(b.addressed_to, type, scope);
  rfi.rfiNumber = String(b.rfi_number ?? "").trim();
  rfi.title = title;
  rfi.date = date;
  rfi.expectedResponseDate = expectedResponseDate;
  if (Array.isArray(b.linked_submission_ids)) rfi.linkedSubmissionIds = parseLinkedSubmissionIds(b.linked_submission_ids);
  if (becameInternal) {
    rfi.approvalStatus = "Pending";
    rfi.approvedBy = "";
    rfi.approvedAt = null;
  }
  rfi.updatedBy = req.session.username;
  rfi.updatedAt = new Date();
  await rfi.save();
  writeLog("EDIT-RFI", `project='${rfi.project}' title='${title}' (details from Mark Up)`, req.session.username, rfi.project);
  res.json({ ok: true, message: `${type} "${title}" updated.`, rfi: toRow(rfi) });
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
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("EDIT-RFI", `title='${rfi.title}' added question='${text}'`, req.session.username, rfi.project);
    res.json({ ok: true, rfi: toRow(rfi), question_id: String(added._id) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

const SENT_EXTERNAL_ERROR = "This Internal RFI was already sent as an External RFI — edit that one instead.";

/** PUT /api/rfis/:id/questions/:qid — edit a question's text from the Mark Up workspace. Body: { text }.
 * Its answer, received date and marks are kept. */
router.put("/:id/questions/:qid", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ ok: false, error: "Question text is required." });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "RFI not found." });
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (rfi.externalRfiId) return res.status(400).json({ ok: false, error: SENT_EXTERNAL_ERROR });
    const question = rfi.questions.id(req.params.qid);
    if (!question) return res.status(404).json({ ok: false, error: "Question not found." });
    const previous = question.text;
    question.text = text;
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("EDIT-RFI", `title='${rfi.title}' edited question='${previous}' → '${text}'`, req.session.username, rfi.project);
    res.json({ ok: true, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** DELETE /api/rfis/:id/questions/:qid — remove a question (from the Mark Up workspace) and every
 * mark tied to it. An RFI keeps at least one question. */
router.delete("/:id/questions/:qid", requireRole(...RFI_EDIT_ROLES), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "RFI not found." });
  try {
    const rfi = await Rfi.findById(req.params.id);
    if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
    if (rfi.externalRfiId) return res.status(400).json({ ok: false, error: SENT_EXTERNAL_ERROR });
    const question = rfi.questions.id(req.params.qid);
    if (!question) return res.status(404).json({ ok: false, error: "Question not found." });
    if (rfi.questions.length <= 1) return res.status(400).json({ ok: false, error: "An RFI needs at least one question." });
    const { text } = question;
    question.deleteOne();
    for (const doc of rfi.markupDocs) doc.marks = doc.marks.filter((m) => m.questionId !== req.params.qid);
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("EDIT-RFI", `title='${rfi.title}' removed question='${text}'`, req.session.username, rfi.project);
    res.json({ ok: true, rfi: toRow(rfi) });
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
      question.clientAnsweredAt = null;
    } else if (!wasReceived || question.answer !== previousAnswer) {
      question.answeredBy = req.session.username;
      question.answeredByAdmin = isAdmin;
      question.clientAnsweredAt = null;
    }
    rfi.updatedBy = req.session.username;
    rfi.updatedAt = new Date();
    await rfi.save();
    writeLog("RFI-RESPONSE", `title='${rfi.title}' question='${question.text}' received='${received}'`, req.session.username);
    res.json({ ok: true, rfi: toRow(rfi) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Email to client ─────────────────────────────────────────────────────────
// Staff preview the email and send it for approval: the users picked in Settings ("Client Activity
// Emails") are emailed, not the client. An admin edits it if needed and approves it, which sends it to the client. An admin's own email needs no second approval.

/** Why this RFI can't be emailed to the client, or null when it can. */
function clientEmailError(rfi) {
  if (!isRfiApproved(rfi)) return "This RFI is awaiting admin approval — it can be emailed once it's approved.";
  if (!isClientFacingRfi(rfi)) return "Internal RFIs and Connection Design Queries are not sent to the client.";
  if (isRfiAnswered(rfi)) return "Every question on this RFI is already answered.";
  return null;
}

const EMAIL_CHANGED_ERROR = "This email was changed or handled by someone else. Close it and open it again.";
// A send that never finished (the server stopped midway) can be retried after this long.
const STALE_SENDING_MS = 5 * 60 * 1000;
const emailRev = (rfi) => rfi.clientEmail?.rev || 0;
/** Matches the RFI only while its email is still at `rev` (none requested yet = 0). */
const atEmailRev = (id, rev) => ({ _id: id, "clientEmail.rev": rev ? rev : { $in: [null, 0] } });
const isSending = (rfi) =>
  rfi.clientEmail?.status === "Sending" && Date.now() - new Date(rfi.clientEmail.reviewedAt).getTime() < STALE_SENDING_MS;

/** Loads the RFI for an email action, or answers the request with the reason it can't go ahead (→ null). */
async function loadForEmail(req, res) {
  const rfi = mongoose.isValidObjectId(req.params.id) ? await Rfi.findById(req.params.id).lean() : null;
  if (!rfi) {
    res.status(404).json({ ok: false, error: "RFI not found." });
    return null;
  }
  if (Number(req.body.rev) !== emailRev(rfi) || isSending(rfi)) {
    res.status(409).json({ ok: false, error: EMAIL_CHANGED_ERROR });
    return null;
  }
  return rfi;
}

/** GET /api/rfis/:id/email — the email to preview: the requested one while it waits for (or was refused by) an
 * admin, else a new one. `rev` goes back with the action taken on it. */
router.get("/:id/email", requireAuth, async (req, res) => {
  const rfi = mongoose.isValidObjectId(req.params.id) ? await Rfi.findById(req.params.id).lean() : null;
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
  const name = await rfiEmailName(rfi);
  const draft = await buildRfiEmailDraft(rfi, name);
  const current = toRfiEmailRow(rfi.clientEmail);
  const saved = current && current.status !== "Sent" ? { to: current.to || draft.to, ...refreshSavedEmail(rfi, name) } : {};
  res.json({
    ok: true,
    rfi: toRow(rfi),
    rev: emailRev(rfi),
    email: { ...draft, ...saved },
    name, // what subject / body call the RFI
    pdf_name: rfiEmailPdfName(name),
    has_submission: (await linkedSubmissionNames(rfi)).length > 0, // else the email uses the RFI's title
    blocked: clientEmailError(rfi) || "",
    approval_emails_to: (await clientMailUsers()).map((u) => u.username), // who a request for approval is emailed to
  });
});

const isPdf = (buffer) => buffer?.subarray(0, 5).toString() === "%PDF-";

/** GET /api/rfis/:id/approval-email — admin: the email that would go to the client if this RFI were approved now.
 * An Internal RFI goes out as a new External one, so it's shown with the number that one would get. */
router.get("/:id/approval-email", requireRole(...RFI_APPROVER_ROLES), async (req, res) => {
  let rfi = mongoose.isValidObjectId(req.params.id) ? await Rfi.findById(req.params.id).select("-markupDocs").lean() : null;
  if (!rfi) return res.status(404).json({ ok: false, error: "RFI not found." });
  if (isInternalRfi(rfi)) {
    const type = externalTypeOf(rfi);
    rfi = { ...rfi, type, rfiNumber: await nextExternalRfiNumber(rfi.project, type) };
  }
  const name = await rfiEmailName(rfi);
  res.json({
    ok: true,
    name,
    email: await buildRfiEmailDraft(rfi, name),
    pdf_name: rfiEmailPdfName(name),
    has_submission: (await linkedSubmissionNames(rfi)).length > 0,
  });
});

/** POST /api/rfis/:id/email/request — send the previewed email for approval: emails the users picked in
 * Settings, and puts it on the admins' bell and Reminders page. Multipart: { rev, to, subject, body } and,
 * when it could be built, the `pdf`. */
router.post("/:id/email/request", requireAuth, upload.single("pdf"), async (req, res) => {
  const user = req.session.username;
  const mail = parseRfiEmail(req.body, { needRecipient: false });
  if (mail.error) return res.status(400).json({ ok: false, error: mail.error });
  const rfi = await loadForEmail(req, res);
  if (!rfi) return;
  const blocked = clientEmailError(rfi);
  if (blocked) return res.status(400).json({ ok: false, error: blocked });
  if (rfi.clientEmail?.status === "Pending") {
    return res.status(409).json({ ok: false, error: "This email is already waiting for admin approval." });
  }
  const rev = emailRev(rfi);
  const name = await rfiEmailName(rfi);
  const saved = await Rfi.findOneAndUpdate(
    atEmailRev(rfi._id, rev),
    { $set: { clientEmail: { ...mail, name, status: "Pending", rev: rev + 1, requestedBy: user, requestedAt: new Date() } } },
    { new: true }
  );
  if (!saved) return res.status(409).json({ ok: false, error: EMAIL_CHANGED_ERROR });
  writeLog("RFI-EMAIL-REQUEST", `Email for "${name}" sent for admin approval`, user, rfi.project);
  const plain = (s) => String(s || "").replace(/[|=]/g, " "); // the detail string's own separators
  pushNotification("RFI EMAIL APPROVAL", `project=${plain(rfi.project)}|rfi=${plain(name)}|requested_by=${plain(user)}`, user, RFI_APPROVER_ROLES);

  // The request is saved and on the admins' list by now, so a mail problem is only reported.
  const users = await clientMailUsers();
  const pdf = req.file?.buffer;
  let emailed = false;
  if (users.length) {
    const names = users.map((u) => u.username).join(", ");
    try {
      // Exactly the email the client will get, so the approvers see it as the client would.
      const refused = await sendRfiEmail({ ...mail, to: users.map((u) => u.email), pdf: isPdf(pdf) ? pdf : null, filename: rfiEmailPdfName(name) });
      emailed = true;
      writeLog("EMAIL-SENT", `RFI email "${name}" sent for approval to ${names}`, user, rfi.project);
      if (refused.length) writeLog("EMAIL-FAILED", `RFI email "${name}" for approval refused for ${refused.join(", ")}`, user, rfi.project);
    } catch (e) {
      console.error("[EMAIL ERROR]", e.message);
      writeLog("EMAIL-FAILED", `RFI email "${name}" for approval to ${names}: ${e.message}`, user, rfi.project);
    }
  }
  const result = emailed
    ? `emailed to ${users.map((u) => u.username).join(", ")}.`
    : users.length
      ? "but the approval email could not be sent. Admins can still see it in Reminders."
      : "but nobody was emailed: no user picked in Settings (Client Activity Emails) has an email address. Admins can still see it in Reminders.";
  res.json({ ok: true, emailed, message: `Sent for approval, ${result}`, rfi: toRow(saved) });
});

/** POST /api/rfis/:id/email/send — admin: approve and send to the client. Multipart: { rev, to, subject,
 * body } as edited, plus `pdf`, the markup PDF the admin's browser built and showed them. */
router.post("/:id/email/send", requireRole(...RFI_APPROVER_ROLES), upload.single("pdf"), async (req, res) => {
  const user = req.session.username;
  const mail = parseRfiEmail(req.body, { needRecipient: true });
  if (mail.error) return res.status(400).json({ ok: false, error: mail.error });
  const pdf = req.file?.buffer;
  if (!isPdf(pdf)) return res.status(400).json({ ok: false, error: "The PDF attachment is missing." });
  const rfi = await loadForEmail(req, res);
  if (!rfi) return;
  const blocked = clientEmailError(rfi);
  if (blocked) return res.status(400).json({ ok: false, error: blocked });

  // Claim it first, so two admins (or a double click) can't email the client twice.
  const rev = emailRev(rfi);
  const now = new Date();
  const waiting = ["Pending", "Sending"].includes(rfi.clientEmail?.status);
  const name = await rfiEmailName(rfi);
  const sending = {
    ...mail,
    name,
    status: "Sending",
    rev: rev + 1,
    requestedBy: waiting ? rfi.clientEmail.requestedBy : user,
    requestedAt: waiting ? rfi.clientEmail.requestedAt : now,
    reviewedBy: user,
    reviewedAt: now,
  };
  const claimed = await Rfi.findOneAndUpdate(atEmailRev(rfi._id, rev), { $set: { clientEmail: sending } });
  if (!claimed) return res.status(409).json({ ok: false, error: EMAIL_CHANGED_ERROR });

  let refused;
  try {
    refused = await sendRfiEmail({ ...mail, pdf, filename: rfiEmailPdfName(name) });
  } catch (e) {
    // Not sent: put it back as it was, so it can be tried again.
    await Rfi.updateOne(atEmailRev(rfi._id, rev + 1), rfi.clientEmail ? { $set: { clientEmail: rfi.clientEmail } } : { $unset: { clientEmail: 1 } });
    console.error("[EMAIL ERROR]", e.message);
    writeLog("EMAIL-FAILED", `RFI email "${name}" to ${mail.to.join(", ")}: ${e.message}`, user, rfi.project);
    return res.status(502).json({ ok: false, error: `The email could not be sent: ${e.message}` });
  }
  const saved = await Rfi.findOneAndUpdate(atEmailRev(rfi._id, rev + 1), { $set: { "clientEmail.status": "Sent" } }, { new: true });
  const delivered = mail.to.filter((a) => !refused.includes(a));
  writeLog("EMAIL-SENT", `RFI email "${name}" (requested by ${sending.requestedBy}) sent to ${delivered.join(", ")}`, user, rfi.project);
  if (refused.length) writeLog("EMAIL-FAILED", `RFI email "${name}" refused for ${refused.join(", ")}`, user, rfi.project);
  res.json({
    ok: true,
    message: `Email sent to ${delivered.join(", ")}.${refused.length ? ` The mail server refused ${refused.join(", ")}.` : ""}`,
    rfi: saved ? toRow(saved) : null,
  });
});

/** POST /api/rfis/:id/email/reject — admin: don't send it. Body: { rev, reason? }. */
router.post("/:id/email/reject", requireRole(...RFI_APPROVER_ROLES), async (req, res) => {
  const user = req.session.username;
  const rfi = await loadForEmail(req, res);
  if (!rfi) return;
  if (rfi.clientEmail?.status !== "Pending") return res.status(400).json({ ok: false, error: "This email isn't waiting for approval." });
  const rev = emailRev(rfi);
  const reason = String(req.body.reason || "").trim().slice(0, 500);
  const saved = await Rfi.findOneAndUpdate(
    atEmailRev(rfi._id, rev),
    { $set: { "clientEmail.status": "Rejected", "clientEmail.rev": rev + 1, "clientEmail.reviewedBy": user, "clientEmail.reviewedAt": new Date(), "clientEmail.rejectReason": reason } },
    { new: true }
  );
  if (!saved) return res.status(409).json({ ok: false, error: EMAIL_CHANGED_ERROR });
  writeLog("RFI-EMAIL-REJECT", `Email for "${await rfiEmailName(rfi)}" rejected${reason ? `: ${reason}` : ""}`, user, rfi.project);
  res.json({ ok: true, message: "Email rejected — it was not sent.", rfi: toRow(saved) });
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
