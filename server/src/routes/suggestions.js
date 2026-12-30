const crypto = require("crypto");
const path = require("path");
const mongoose = require("mongoose");
const upload = require("../middleware/upload");
const {
  SUGGESTION_ATTACHMENTS_DIR,
  saveUploadedFile,
  resolveSuggestionAttachmentPath,
  deleteSuggestionAttachmentFile,
} = require("../utils/fileStorage");
const createSafeRouter = require("../utils/safeRouter");
const asyncHandler = require("../middleware/asyncHandler");
const { Suggestion, User, nextSequence } = require("../models");
const { requireRole, viewerOf } = require("../middleware/auth");
const { writeLog, pushNotification } = require("../services/logging");
const { notifyClientActivity } = require("../services/clientActivityMail");
const { loadClientProjects } = require("../services/clientScope");

const router = createSafeRouter();
const { TYPES, PRIORITIES, STATUSES } = Suggestion;
const MAX_TITLE = 200;
const MAX_TEXT = 5000;

// Images only (screenshots, photos). Limits per suggestion and per file.
const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".gif", ".webp"];
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Multipart "images" field → req.files; turns multer's errors (too many / too big) into a 400. */
function acceptImages(req, res, next) {
  upload.array("images", MAX_IMAGES)(req, res, (err) => {
    if (!err) return next();
    const error = err.code === "LIMIT_UNEXPECTED_FILE" ? `Attach at most ${MAX_IMAGES} images.` : err.code === "LIMIT_FILE_SIZE" ? "An image is too large." : err.message;
    res.status(400).json({ ok: false, error });
  });
}

/** Rejects non-images, oversized files, or going over MAX_IMAGES with the `existing` count. */
function checkImages(files, existing = 0) {
  if (existing + files.length > MAX_IMAGES) return `A suggestion can have at most ${MAX_IMAGES} images.`;
  for (const f of files) {
    if (!IMAGE_EXTS.includes(path.extname(f.originalname).toLowerCase()) || !String(f.mimetype).startsWith("image/")) {
      return `"${f.originalname}" isn't an image — attach JPG, PNG, GIF or WebP files.`;
    }
    if (f.size > MAX_IMAGE_BYTES) return `"${f.originalname}" is larger than 10 MB.`;
  }
  return null;
}

/** Writes the files to disk and adds them to the suggestion's attachments (caller saves). */
function storeImages(s, files, username) {
  for (const f of files) {
    const filename = saveUploadedFile(SUGGESTION_ATTACHMENTS_DIR, `${s._id}_${crypto.randomBytes(3).toString("hex")}`, f.originalname, f.buffer);
    s.attachments.push({ filename, originalName: f.originalname, size: f.size, uploadedBy: username });
  }
}

/** Emails the Settings page's Client Activity recipients about a client's new suggestion or note. */
function mailSuggestion(s, { subject, intro, extra }, username) {
  notifyClientActivity(
    {
      subject,
      intro,
      rows: [["Client", s.clientName], ["Project", s.project || "General"], [s.type, `#${s.number} ${s.title}`], ["Priority", s.priority], ...extra, ["By", username]],
    },
    username
  );
}

const attachmentUrl = (s, a) => `/suggestions/${s._id}/attachments/${a._id}/file`;

/**
 * Suggestions / Requirements. Client logins raise them and may edit or withdraw one while
 * it's still "New"; both sides can add notes to its thread. Admins see every client's,
 * set the status and reply. clientGate lets client sessions through to /suggestions —
 * everything here is scoped by req.viewer below.
 */
// router.use isn't wrapped by createSafeRouter, hence asyncHandler here.
router.use(asyncHandler(requireRole("admin", "client")), asyncHandler(async (req, res, next) => {
  if (viewerOf(req).role === "admin") {
    req.viewer = { role: "admin", username: req.session.username };
    return next();
  }
  const u = await User.findById(req.session.userId).select("username role clientName email").lean();
  if (!u || u.role !== "client") return res.status(401).json({ ok: false, error: "Not authenticated" });
  if (!u.clientName) return res.status(403).json({ ok: false, error: "Your account isn't linked to a client yet. Please contact Vectorshades." });
  const projects = (await loadClientProjects(u)).map((p) => p.name);
  req.viewer = { role: "client", username: u.username, clientName: u.clientName, projects };
  next();
}));

const isClient = (req) => req.viewer.role === "client";

/** A client login sees its company's suggestions that are general (no project), on its own projects, or its own. */
const clientFilter = ({ clientName, projects, username }) => ({
  clientName,
  $or: [{ project: { $in: ["", null, ...projects] } }, { createdBy: username }],
});
const clientMaySee = (s, { clientName, projects, username }) =>
  s.clientName === clientName && (!s.project || projects.includes(s.project) || s.createdBy === username);

/** "reply" / "status" when an admin has replied or changed the status since this client login
 * last opened the suggestion (the latest of the two), else null. */
const unreadUpdate = (s, username) =>
  s.lastAdminUpdateAt && !(s.clientSeenBy || []).includes(username) ? s.lastAdminUpdateKind || "reply" : null;

/** Marks an admin reply / status change as new for every login of the suggestion's client. */
function flagForClient(s, kind) {
  s.lastAdminUpdateAt = new Date();
  s.lastAdminUpdateKind = kind;
  s.clientSeenBy = [];
}

/** Shape for the page. Clients don't see our staff usernames — admin notes show as the team. */
function toClient(s, req) {
  const staffName = (name) => (isClient(req) ? "Vectorshades" : name);
  return {
    id: String(s._id),
    number: s.number,
    type: s.type,
    title: s.title,
    description: s.description,
    project: s.project,
    priority: s.priority,
    status: s.status,
    client_name: s.clientName,
    created_by: s.createdBy,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
    status_updated_by: s.statusUpdatedBy ? staffName(s.statusUpdatedBy) : "",
    status_updated_at: s.statusUpdatedAt,
    unread_update: isClient(req) ? unreadUpdate(s, req.viewer.username) : null,
    attachments: (s.attachments || []).map((a) => ({
      id: String(a._id),
      name: a.originalName || a.filename,
      size: a.size,
      url: attachmentUrl(s, a), // relative to the API base
      uploaded_at: a.uploadedAt,
    })),
    notes: (s.notes || []).map((n) => ({
      id: String(n._id),
      text: n.text,
      by_user: n.byRole === "admin" ? staffName(n.byUser) : n.byUser,
      by_role: n.byRole,
      at: n.at,
    })),
  };
}

/** The suggestion with this id, if the viewer may see it — else sends 404 and returns null. */
async function loadVisible(req, res) {
  const id = req.params.id;
  const s = mongoose.isValidObjectId(id) ? await Suggestion.findById(id) : null;
  if (!s || (isClient(req) && !clientMaySee(s, req.viewer))) {
    res.status(404).json({ ok: false, error: "Not found." });
    return null;
  }
  return s;
}

/** Validated type/title/description/priority/project from a client's form: { fields } or { error }. */
function parseClientFields(req) {
  const b = req.body;
  const type = String(b.type || "Suggestion");
  const priority = String(b.priority || "Medium");
  const title = String(b.title || "").trim();
  const description = String(b.description || "").trim();
  const project = String(b.project || "").trim();
  if (!TYPES.includes(type)) return { error: "Invalid type." };
  if (!PRIORITIES.includes(priority)) return { error: "Invalid priority." };
  if (!title) return { error: "Title is required." };
  if (title.length > MAX_TITLE) return { error: `Title must be at most ${MAX_TITLE} characters.` };
  if (description.length > MAX_TEXT) return { error: `Description must be at most ${MAX_TEXT} characters.` };
  if (project && !req.viewer.projects.includes(project)) return { error: `Project '${project}' not found.` };
  return { fields: { type, priority, title, description, project } };
}

/** GET /api/suggestions — newest first. Clients get those they may see (clientFilter); admins get all, plus the
 * filter lists. Also returns the allowed values and, for clients, their projects for the form. */
router.get("/", async (req, res) => {
  const filter = isClient(req) ? clientFilter(req.viewer) : {};
  const rows = await Suggestion.find(filter).sort({ createdAt: -1 }).lean();
  const projects = isClient(req) ? req.viewer.projects : [];
  res.json({ suggestions: rows.map((s) => toClient(s, req)), projects, types: TYPES, priorities: PRIORITIES, statuses: STATUSES });
});

/** POST /api/suggestions — client only: raise one. Multipart: the form fields plus optional "images". */
router.post("/", acceptImages, async (req, res) => {
  if (!isClient(req)) return res.status(403).json({ ok: false, error: "Only client users can raise suggestions." });
  const { fields, error } = parseClientFields(req);
  if (error) return res.status(400).json({ ok: false, error });
  const files = req.files || [];
  const fileError = checkImages(files);
  if (fileError) return res.status(400).json({ ok: false, error: fileError });
  const s = new Suggestion({ ...fields, number: await nextSequence("suggestion"), clientName: req.viewer.clientName, createdBy: req.viewer.username });
  storeImages(s, files, req.viewer.username);
  await s.save();
  writeLog("ADD-SUGGESTION", `#${s.number} ${s.type} '${s.title}' client='${s.clientName}'`, req.viewer.username);
  // Admin-only bell notification. The detail is pipe-delimited k=v, so strip pipes/newlines from values.
  const v = (x) => String(x || "").replace(/[|\r\n]+/g, " ").trim();
  pushNotification(
    "NEW SUGGESTION",
    `number=${s.number}|title=${v(s.title)}|client=${v(s.clientName)}|type=${s.type}|priority=${s.priority}|project=${v(s.project) || "General"}`,
    req.viewer.username,
    ["admin"]
  );
  mailSuggestion(
    s,
    { subject: `${s.clientName}: new ${s.type.toLowerCase()} #${s.number} - ${s.title}`, intro: `A client raised a ${s.type.toLowerCase()} on Schedule Tracker.`, extra: [["Description", s.description]] },
    req.viewer.username
  );
  res.json({ ok: true, message: `${s.type} #${s.number} submitted.`, suggestion: toClient(s, req) });
});

/** GET /api/suggestions/unread — client: how many of the suggestions they may see have an admin
 * reply or status change this login hasn't opened yet, plus those (newest first) for the nav
 * badge / pop-up.
 * Admins get 0 — they're notified through the bell instead. */
router.get("/unread", async (req, res) => {
  if (!isClient(req)) return res.json({ count: 0, items: [] });
  const rows = await Suggestion.find({
    ...clientFilter(req.viewer),
    lastAdminUpdateAt: { $ne: null },
    clientSeenBy: { $ne: req.viewer.username },
  })
    .sort({ lastAdminUpdateAt: -1 })
    .select("number type title status lastAdminUpdateAt lastAdminUpdateKind")
    .lean();
  res.json({
    count: rows.length,
    items: rows.map((s) => ({
      id: String(s._id),
      number: s.number,
      type: s.type,
      title: s.title,
      status: s.status,
      kind: s.lastAdminUpdateKind || "reply",
      updated_at: s.lastAdminUpdateAt,
    })),
  });
});

/** POST /api/suggestions/:id/seen — client: they've opened it, so its latest reply is read. */
router.post("/:id/seen", async (req, res) => {
  if (!isClient(req)) return res.json({ ok: true });
  const s = await loadVisible(req, res);
  if (!s) return;
  await Suggestion.updateOne({ _id: s._id }, { $addToSet: { clientSeenBy: req.viewer.username } });
  res.json({ ok: true });
});

/** PUT /api/suggestions/:id — client: edit their own while still "New". Multipart; any "images"
 * are added to the ones already attached (removing one is DELETE …/attachments/:attId). */
router.put("/:id", acceptImages, async (req, res) => {
  if (!isClient(req)) return res.status(403).json({ ok: false, error: "Admins change the status instead." });
  const s = await loadVisible(req, res);
  if (!s) return;
  if (s.status !== "New") return res.status(400).json({ ok: false, error: "This can't be edited once it's being reviewed. Add a note instead." });
  const { fields, error } = parseClientFields(req);
  if (error) return res.status(400).json({ ok: false, error });
  const files = req.files || [];
  const fileError = checkImages(files, s.attachments.length);
  if (fileError) return res.status(400).json({ ok: false, error: fileError });
  Object.assign(s, fields);
  storeImages(s, files, req.viewer.username);
  await s.save();
  writeLog("EDIT-SUGGESTION", `#${s.number} '${s.title}'`, req.viewer.username);
  res.json({ ok: true, message: `${s.type} #${s.number} updated.`, suggestion: toClient(s, req) });
});

/** PATCH /api/suggestions/:id/status — admin only. Body: { status }. */
router.patch("/:id/status", async (req, res) => {
  if (isClient(req)) return res.status(403).json({ ok: false, error: "Permission denied" });
  const s = await loadVisible(req, res);
  if (!s) return;
  const status = String(req.body.status || "");
  if (!STATUSES.includes(status)) return res.status(400).json({ ok: false, error: "Invalid status." });
  if (status !== s.status) {
    const old = s.status;
    s.status = status;
    s.statusUpdatedBy = req.viewer.username;
    s.statusUpdatedAt = new Date();
    flagForClient(s, "status");
    await s.save();
    writeLog("SUGGESTION-STATUS", `#${s.number} '${old}'→'${status}'`, req.viewer.username);
  }
  res.json({ ok: true, message: `Status set to ${status}.`, suggestion: toClient(s, req) });
});

/** POST /api/suggestions/:id/notes — admin or the owning client. Body: { text }. */
router.post("/:id/notes", async (req, res) => {
  const s = await loadVisible(req, res);
  if (!s) return;
  const text = String(req.body.text || "").trim();
  if (!text) return res.status(400).json({ ok: false, error: "Note can't be empty." });
  if (text.length > MAX_TEXT) return res.status(400).json({ ok: false, error: `Note must be at most ${MAX_TEXT} characters.` });
  s.notes.push({ text, byUser: req.viewer.username, byRole: req.viewer.role });
  if (isClient(req)) {
    // Writing a note means they've read the thread.
    if (!s.clientSeenBy.includes(req.viewer.username)) s.clientSeenBy.push(req.viewer.username);
  } else {
    flagForClient(s, "reply");
  }
  await s.save();
  writeLog("SUGGESTION-NOTE", `#${s.number} by ${req.viewer.role}`, req.viewer.username);
  if (isClient(req)) {
    mailSuggestion(
      s,
      { subject: `${s.clientName}: new note on #${s.number} - ${s.title}`, intro: "A client added a note on Schedule Tracker.", extra: [["Note", text]] },
      req.viewer.username
    );
  }
  res.json({ ok: true, message: "Note added.", suggestion: toClient(s, req) });
});

/** DELETE /api/suggestions/:id/notes/:noteId — admin only (e.g. a reply sent by mistake). */
router.delete("/:id/notes/:noteId", async (req, res) => {
  if (isClient(req)) return res.status(403).json({ ok: false, error: "Permission denied" });
  const s = await loadVisible(req, res);
  if (!s) return;
  const note = s.notes.id(req.params.noteId);
  if (!note) return res.status(404).json({ ok: false, error: "Note not found." });
  note.deleteOne();
  // The client's pending update was a reply and no admin reply is left → nothing to read any more.
  if (s.lastAdminUpdateKind === "reply" && !s.notes.some((n) => n.byRole === "admin")) {
    s.lastAdminUpdateAt = null;
    s.lastAdminUpdateKind = "";
  }
  await s.save();
  writeLog("SUGGESTION-NOTE-DEL", `#${s.number}`, req.viewer.username);
  res.json({ ok: true, message: "Note deleted.", suggestion: toClient(s, req) });
});

/** GET /api/suggestions/:id/attachments/:attId/file — the image, for whoever may see the suggestion. */
router.get("/:id/attachments/:attId/file", async (req, res) => {
  const s = await loadVisible(req, res);
  if (!s) return;
  const att = s.attachments.id(req.params.attId);
  const resolved = att && resolveSuggestionAttachmentPath(att.filename);
  if (!resolved) return res.status(404).json({ ok: false, error: "Not found." });
  const name = att.originalName || att.filename;
  if (req.query.download === "1") return res.download(path.resolve(resolved), name);
  res.type(path.extname(name)).sendFile(path.resolve(resolved));
});

/** DELETE /api/suggestions/:id/attachments/:attId — the client while it's still "New", or an admin. */
router.delete("/:id/attachments/:attId", async (req, res) => {
  const s = await loadVisible(req, res);
  if (!s) return;
  if (isClient(req) && s.status !== "New") return res.status(400).json({ ok: false, error: "Images can't be removed once it's being reviewed." });
  const att = s.attachments.id(req.params.attId);
  if (!att) return res.status(404).json({ ok: false, error: "Image not found." });
  const { filename, originalName } = att;
  att.deleteOne();
  await s.save();
  deleteSuggestionAttachmentFile(filename);
  writeLog("SUGGESTION-IMAGE-DEL", `#${s.number} '${originalName}'`, req.viewer.username);
  res.json({ ok: true, message: "Image removed.", suggestion: toClient(s, req) });
});

/** DELETE /api/suggestions/:id — admin any time; a client only while it's still "New" (withdraw). */
router.delete("/:id", async (req, res) => {
  const s = await loadVisible(req, res);
  if (!s) return;
  if (isClient(req) && s.status !== "New") {
    return res.status(400).json({ ok: false, error: "This can't be withdrawn once it's being reviewed." });
  }
  await s.deleteOne();
  for (const a of s.attachments || []) deleteSuggestionAttachmentFile(a.filename);
  writeLog("DEL-SUGGESTION", `#${s.number} '${s.title}' client='${s.clientName}'`, req.viewer.username);
  res.json({ ok: true, message: `${s.type} #${s.number} deleted.` });
});

module.exports = router;
