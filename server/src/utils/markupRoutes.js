const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const mongoose = require("mongoose");
const { PDFDocument, degrees } = require("pdf-lib");
const { Record, Project } = require("../models");
const { requireAuth, requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const statusEngine = require("../services/statusEngine");
const { RFI_MARKUPS_DIR, saveUploadedFile, resolveRfiMarkupPath, deleteRfiMarkupFile, sanitizeFilename } = require("./fileStorage");

// ---------------------------------------------------------------------------
// PDF markup — PDFs uploaded in the "Mark Up" workspace, each with cloud marks
// tying regions of its pages to the parent's items (an RFI's questions, a
// Change Order's points). Shared by routes/rfis.js and routes/changeOrders.js
// via mountMarkupRoutes; the parent model needs `project`,
// `linkedSubmissionIds` and `markupDocs` (models/markupSchemas.js).
// Files for both live in uploads/rfi_markups, named `${parentId}_…` — parent
// ids are ObjectIds, so they can't collide across collections.
// ---------------------------------------------------------------------------

// Its own multer instance rather than middleware/upload's 25MB one — drawing
// sets uploaded for markup routinely run larger than that.
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });
// Images pasted/dropped onto a markup page (screenshots, photos).
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

/** The image's extension, sniffed from its magic bytes (PNG/JPEG/GIF/WebP), or null. */
function sniffImageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString("latin1") === "PNG") return ".png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.subarray(0, 4).toString("latin1") === "GIF8") return ".gif";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return ".webp";
  return null;
}

function toMarkupDocRow(doc) {
  return {
    id: String(doc._id),
    original_name: doc.originalName || doc.filename,
    uploaded_by: doc.uploadedBy || "",
    uploaded_at: doc.uploadedAt ? new Date(doc.uploadedAt).toISOString() : "",
    marks: (doc.marks || []).map((m) => ({
      id: m.id,
      question_id: m.questionId || "",
      page: m.page,
      x: m.x,
      y: m.y,
      w: m.w,
      h: m.h,
      label_x: m.labelX,
      label_y: m.labelY,
      line_end_x: m.lineEndX ?? null,
      line_end_y: m.lineEndY ?? null,
      line_bend_x: m.lineBendX ?? null,
      line_bend_y: m.lineBendY ?? null,
      lines: (m.lines || []).map((l) => ({ x: l.x, y: l.y, bend_x: l.bendX ?? null, bend_y: l.bendY ?? null })),
      label_w: m.labelW ?? null,
      label_h: m.labelH ?? null,
      style: m.style || null,
      by_client: !!m.byClient,
    })),
    images: (doc.images || []).map((im) => ({
      id: im.id,
      kind: im.kind === "text" ? "text" : "image",
      filename: im.filename || "",
      text: im.text || "",
      font_size: im.fontSize ?? null,
      added_by: im.addedBy || "",
      added_at: im.addedAt ? new Date(im.addedAt).toISOString() : "",
      page: im.page,
      x: im.x,
      y: im.y,
      w: im.w,
      h: im.h,
      locked: !!im.locked,
      by_client: !!im.byClient,
      question_id: im.questionId || "",
      link_start_x: im.linkStartX ?? null,
      link_start_y: im.linkStartY ?? null,
      link_end_x: im.linkEndX ?? null,
      link_end_y: im.linkEndY ?? null,
      link_bend_x: im.linkBendX ?? null,
      link_bend_y: im.linkBendY ?? null,
    })),
    stamps: (doc.stamps || []).map((s) => ({ page: s.page, x: s.x, y: s.y })),
    stamp_settings: {
      project: doc.stampSettings?.project || "",
      label: doc.stampSettings?.label || "",
      date: doc.stampSettings?.date || "",
      page_start: doc.stampSettings?.pageStart ?? null,
      page_total: doc.stampSettings?.pageTotal ?? null,
    },
  };
}

/** Validates the page stamp's text settings ({ project, label, date, page_start, page_total }). Returns { settings } or { error }. */
function parseStampSettings(raw) {
  const text = (v) => String(v ?? "").trim().slice(0, 120);
  const pageNum = (v) => {
    if (v === null || v === undefined || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : NaN;
  };
  const pageStart = pageNum(raw?.page_start);
  const pageTotal = pageNum(raw?.page_total);
  if (Number.isNaN(pageStart) || Number.isNaN(pageTotal)) return { error: "Page numbers must be whole numbers from 1 to 9999." };
  if (pageStart && pageTotal && pageTotal < pageStart) return { error: "The total can't be less than the starting page number." };
  return { settings: { project: text(raw?.project), label: text(raw?.label), date: text(raw?.date), pageStart, pageTotal } };
}

const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

// Whitelist for a mark's style (client: RfiMarkStylePanel's DEFAULT_MARK_STYLE).
const MARK_STYLE_COLORS = ["borderColor", "fillColor", "textColor", "labelBg", "labelBorder", "lineColor"];
const MARK_STYLE_NUMBERS = {
  borderWidth: [0.5, 10],
  cloudSize: [3, 25],
  fillOpacity: [0, 1],
  fontSize: [6, 40],
  lineWidth: [0.5, 8],
  labelWidth: [8, 60],
};
const MARK_STYLE_ENUMS = {
  borderStyle: [
    "cloud", "cloud-ellipse", "rect", "dashed", "ellipse", "ellipse-dashed",
    // Steel profiles (client: lib/profileShapes.js)
    "profile-w", "profile-c", "profile-l", "profile-hss", "profile-pipe",
  ],
  cloudArc: ["out", "in"],
  labelAlign: ["left", "center", "right"],
  lineStyle: ["solid", "dashed", "dotted", "none"],
  lineEnd: ["dot", "arrow", "none"],
  labelSide: ["center", "auto", "left", "right", "top", "bottom"],
  boxAnchor: ["edge-center", "nearest", "top", "right", "bottom", "left", "center"],
};

/** Keeps only known style keys with valid values; invalid/unknown ones are dropped (client falls back to defaults). */
function parseMarkStyle(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const style = {};
  for (const k of MARK_STYLE_COLORS) if (/^#[0-9a-f]{6}$/i.test(raw[k] || "")) style[k] = raw[k].toLowerCase();
  for (const [k, [lo, hi]] of Object.entries(MARK_STYLE_NUMBERS)) {
    const n = Number(raw[k]);
    if (raw[k] !== undefined && raw[k] !== null && Number.isFinite(n)) style[k] = Math.min(hi, Math.max(lo, n));
  }
  for (const [k, allowed] of Object.entries(MARK_STYLE_ENUMS)) if (allowed.includes(raw[k])) style[k] = raw[k];
  return Object.keys(style).length ? style : undefined;
}

/** `{ [prefix]X, [prefix]Y }` as 0–1 fractions when both are given, else nothing (the point is unset). */
function optionalPoint(prefix, x, y) {
  const has = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  return has(x) && has(y) ? { [`${prefix}X`]: clamp01(x), [`${prefix}Y`]: clamp01(y) } : {};
}

/** `{ [prefix]W, [prefix]H }` as 0–1 fractions when both are given and non-zero, else nothing (auto size). */
function optionalSize(prefix, w, h) {
  const has = (v) => v !== null && v !== undefined && v !== "" && Number(v) > 0;
  return has(w) && has(h) ? { [`${prefix}W`]: clamp01(w), [`${prefix}H`]: clamp01(h) } : {};
}

/** Validates the client's marks list — every coordinate is a 0–1 page fraction. A mark without a question_id is a plain box. */
function parseMarks(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && m.id && Number.isInteger(Number(m.page)) && Number(m.page) >= 1)
    .slice(0, 2000)
    .map((m) => ({
      id: String(m.id).slice(0, 64),
      questionId: String(m.question_id || "").slice(0, 64),
      page: Number(m.page),
      x: clamp01(m.x),
      y: clamp01(m.y),
      w: clamp01(m.w),
      h: clamp01(m.h),
      labelX: clamp01(m.label_x),
      labelY: clamp01(m.label_y),
      ...optionalPoint("lineEnd", m.line_end_x, m.line_end_y),
      ...optionalPoint("lineBend", m.line_bend_x, m.line_bend_y),
      lines: (Array.isArray(m.lines) ? m.lines : [])
        .filter((l) => l && Number.isFinite(Number(l.x)) && Number.isFinite(Number(l.y)))
        .slice(0, 50)
        .map((l) => ({ x: clamp01(l.x), y: clamp01(l.y), ...optionalPoint("bend", l.bend_x, l.bend_y) })),
      ...optionalSize("label", m.label_w, m.label_h),
      style: parseMarkStyle(m.style),
    }));
}

const MAX_NOTE_TEXT = 2000;
const DEFAULT_NOTE_FONT = 14; // keep in step with the client's NOTE_DEFAULT_FONT (RfiMarkupWorkspace.js)

/**
 * Validates the client's placed-items list: images and (kind "text") text notes. Only image
 * files uploaded for this parent (named `${parentId}_img…` by POST …/images) are accepted, so
 * a client can't point a placement at another RFI's / CO's file. Who added each item isn't
 * read from the request — see withAuthorship.
 */
function parseImages(raw, parentId) {
  if (!Array.isArray(raw)) return [];
  const prefix = `${parentId}_img`;
  const isText = (im) => im.kind === "text";
  return raw
    .filter(
      (im) =>
        im && im.id && Number.isInteger(Number(im.page)) && Number(im.page) >= 1 &&
        (isText(im)
          ? typeof im.text === "string"
          : typeof im.filename === "string" && sanitizeFilename(im.filename) === im.filename && im.filename.startsWith(prefix))
    )
    .slice(0, 500)
    .map((im) => ({
      id: String(im.id).slice(0, 64),
      ...(isText(im)
        ? {
            kind: "text",
            filename: "",
            text: im.text.slice(0, MAX_NOTE_TEXT),
            fontSize: Math.min(60, Math.max(6, Number(im.font_size) || DEFAULT_NOTE_FONT)),
          }
        : { kind: "image", filename: im.filename }),
      page: Number(im.page),
      x: clamp01(im.x),
      y: clamp01(im.y),
      w: Math.max(0.005, clamp01(im.w)),
      h: Math.max(0.005, clamp01(im.h)),
      locked: !!im.locked,
      byClient: !!im.by_client,
      questionId: String(im.question_id || "").slice(0, 64),
      ...optionalPoint("linkStart", im.link_start_x, im.link_start_y),
      ...optionalPoint("linkEnd", im.link_end_x, im.link_end_y),
      ...optionalPoint("linkBend", im.link_bend_x, im.link_bend_y),
    }));
}

/**
 * Stamps parsed items with who placed them and when: an item already saved keeps its own
 * (matched by id), a new one gets `username` and now. Shown under the client's images and
 * text notes in the workspace and the exported PDF.
 */
function withAuthorship(items, current, username) {
  const known = new Map((current || []).map((im) => [im.id, im]));
  const now = new Date();
  return items.map((im) => {
    const old = known.get(im.id);
    return old ? { ...im, addedBy: old.addedBy || "", addedAt: old.addedAt || null } : { ...im, addedBy: username || "", addedAt: now };
  });
}

/** Validates the client's page-stamp positions: one per page (the last wins), 0–1 page fractions. */
function parseStamps(raw) {
  if (!Array.isArray(raw)) return [];
  const byPage = new Map();
  for (const s of raw.slice(0, 2000)) {
    const page = Number(s?.page);
    if (!Number.isInteger(page) || page < 1) continue;
    byPage.set(page, { page, x: clamp01(s.x), y: clamp01(s.y) });
  }
  return [...byPage.values()];
}

/**
 * Rotates a 0–1 view-space point a quarter turn with its page: clockwise
 * (dir=1) maps (x, y) → (1−y, x); counter-clockwise (dir=−1) → (y, 1−x).
 */
function rotatePoint(x, y, dir) {
  return dir === 1 ? [1 - y, x] : [y, 1 - x];
}

/**
 * Moves one page's marks and placed images along with a quarter-turn page
 * rotation, so they stay on the same drawing content. Coordinates are
 * fractions of the page as viewed (crop box, /Rotate applied), whose width and
 * height swap. Mark boxes turn with the page; placed images stay upright at
 * the same physical size, re-centred where their centre went.
 * `viewW`/`viewH` are the page's viewed size before the turn.
 */
function rotateDocContent(doc, pageNo, dir, viewW, viewH) {
  const rp = (x, y) => rotatePoint(x, y, dir);
  for (const m of doc.marks || []) {
    if (m.page !== pageNo) continue;
    const [nx, ny] = dir === 1 ? [1 - (m.y + m.h), m.x] : [m.y, 1 - (m.x + m.w)];
    const [w, h] = [m.h, m.w];
    Object.assign(m, { x: clamp01(nx), y: clamp01(ny), w, h });
    [m.labelX, m.labelY] = rp(m.labelX, m.labelY).map(clamp01);
    if (m.lineEndX != null && m.lineEndY != null) [m.lineEndX, m.lineEndY] = rp(m.lineEndX, m.lineEndY).map(clamp01);
    if (m.lineBendX != null && m.lineBendY != null) [m.lineBendX, m.lineBendY] = rp(m.lineBendX, m.lineBendY).map(clamp01);
    for (const l of m.lines || []) {
      [l.x, l.y] = rp(l.x, l.y).map(clamp01);
      if (l.bendX != null && l.bendY != null) [l.bendX, l.bendY] = rp(l.bendX, l.bendY).map(clamp01);
    }
  }
  for (const im of doc.images || []) {
    if (im.page !== pageNo) continue;
    const [cx, cy] = rp(im.x + im.w / 2, im.y + im.h / 2);
    // Same size in points on the turned page (new width = old height, and vice versa).
    const w = Math.min(1, (im.w * viewW) / viewH);
    const h = Math.min(1, (im.h * viewH) / viewW);
    im.w = Math.max(0.005, w);
    im.h = Math.max(0.005, h);
    im.x = Math.min(1 - im.w, Math.max(0, cx - im.w / 2));
    im.y = Math.min(1 - im.h, Math.max(0, cy - im.h / 2));
  }
  // The page-details stamp goes back to its default (top-right) spot on the turned page.
  if (doc.stamps?.length) doc.stamps = doc.stamps.filter((s) => s.page !== pageNo);
}

/** Deletes every uploaded file (PDFs and placed images) of a parent's markupDocs — call after deleting the parent. */
function deleteMarkupFiles(markupDocs) {
  for (const doc of markupDocs || []) {
    deleteRfiMarkupFile(doc.filename);
    for (const img of doc.images || []) deleteRfiMarkupFile(img.filename);
  }
}

/**
 * Registers the markup routes on `router` under `/:id/markups…`:
 *   GET    /:id/markups                        docs + marks, client name, linked submissions
 *   POST   /:id/markups                        upload a PDF (multipart `pdf`)
 *   POST   /:id/markups/:docId/append          append another PDF's pages
 *   POST   /:id/markups/:docId/rotate          rotate a page (or all) in the PDF, moving its marks
 *   GET    /:id/markups/:docId/file            serve the PDF
 *   POST   /:id/markups/:docId/images          upload an image to place (multipart `image`)
 *   GET    /:id/markups/:docId/images/:file    serve a placed image
 *   PUT    /:id/markups/:docId/marks           replace marks (and images when sent)
 *   DELETE /:id/markups/:docId                 remove a PDF and its marks
 *
 * opts:
 *   Model       — the parent model (Rfi, ChangeOrder)
 *   name        — "RFI" / "Change order", for "… not found." errors
 *   logPrefix   — writeLog action prefix, e.g. "RFI" → "RFI-MARKUP-UPLOAD"
 *   logLabel    — (parent doc) → its identifying text in log lines
 *   editRoles   — roles allowed to change markups
 *   checkEdit   — optional async (req, parentId) → error message when this
 *                 user may not edit this parent's markups (403), else null
 */
function mountMarkupRoutes(router, { Model, name, logPrefix, logLabel, editRoles, checkEdit = null }) {
  const NOT_FOUND = `${name} not found.`;
  const canEdit = [requireRole(...editRoles)];
  if (checkEdit) {
    canEdit.push(async (req, res, next) => {
      try {
        const err = mongoose.isValidObjectId(req.params.id) ? await checkEdit(req, req.params.id) : null;
        if (err) return res.status(403).json({ ok: false, error: err });
        next();
      } catch (e) {
        next(e);
      }
    });
  }

  /** GET …/:id/markups — the parent's uploaded PDFs and their marks. */
  router.get("/:id/markups", requireAuth, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: NOT_FOUND });
    const parent = await Model.findById(req.params.id).select("markupDocs project linkedSubmissionIds").lean();
    if (!parent) return res.status(404).json({ ok: false, error: NOT_FOUND });
    // client_name: for the downloaded markup's cover page (rfiMarkupExport.js).
    const project = await Project.findOne({ name: parent.project }).select("client").lean();
    let clientName = project?.client || "";
    if (!clientName) clientName = (await Record.findOne({ project: parent.project, client: { $nin: [null, ""] } }).select("client").lean())?.client || "";
    // linked_submissions: the cover page's "Impacted Submissions" list.
    const linkedIds = parent.linkedSubmissionIds || [];
    const linked = linkedIds.length ? await Record.find({ legacyId: { $in: linkedIds } }).select("legacyId submissionName subDate").lean() : [];
    const byId = new Map(linked.map((r) => [r.legacyId, r]));
    res.json({
      docs: (parent.markupDocs || []).map(toMarkupDocRow),
      client_name: clientName,
      linked_submissions: linkedIds
        .filter((id) => byId.has(id))
        .map((id) => {
          const r = byId.get(id);
          return { id, name: r.submissionName || "", sub_date: r.subDate ? statusEngine.fmtDateOnlyISO(r.subDate) : "" };
        }),
    });
  });

  /** POST …/:id/markups — multipart `pdf`: upload a PDF to mark up. */
  router.post("/:id/markups", ...canEdit, pdfUpload.single("pdf"), async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: "No file uploaded." });
    const isPdf =
      path.extname(file.originalname).toLowerCase() === ".pdf" && file.buffer.subarray(0, 5).toString("latin1") === "%PDF-";
    if (!isPdf) return res.status(400).json({ ok: false, error: "Only PDF files can be marked up." });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: NOT_FOUND });

    const parent = await Model.findById(req.params.id);
    if (!parent) return res.status(404).json({ ok: false, error: NOT_FOUND });

    const prefix = `${parent._id}_${crypto.randomBytes(3).toString("hex")}`;
    const filename = saveUploadedFile(RFI_MARKUPS_DIR, prefix, file.originalname, file.buffer);
    parent.markupDocs.push({ filename, originalName: file.originalname, uploadedBy: req.session.username, uploadedAt: new Date() });
    try {
      await parent.save();
    } catch (e) {
      deleteRfiMarkupFile(filename);
      throw e;
    }
    writeLog(`${logPrefix}-MARKUP-UPLOAD`, `${logLabel(parent)} file='${file.originalname}'`, req.session.username);
    res.json({ ok: true, doc: toMarkupDocRow(parent.markupDocs[parent.markupDocs.length - 1]) });
  });

  /** POST …/:id/markups/:docId/append — multipart `pdf`: append that PDF's pages to the end of an
   * uploaded markup PDF. Existing pages keep their numbers, so marks and placed images stay where
   * they are. The merged file is saved under a new name and the old one removed. */
  router.post("/:id/markups/:docId/append", ...canEdit, pdfUpload.single("pdf"), async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: "No file uploaded." });
    if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return res.status(400).json({ ok: false, error: "Only PDF files can be added." });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: NOT_FOUND });
    const parent = await Model.findById(req.params.id);
    const doc = parent?.markupDocs.id(req.params.docId);
    const resolved = doc && resolveRfiMarkupPath(doc.filename);
    if (!resolved) return res.status(404).json({ ok: false, error: "Markup not found." });

    let merged;
    let added;
    try {
      const base = await PDFDocument.load(fs.readFileSync(resolved), { ignoreEncryption: true });
      const extra = await PDFDocument.load(file.buffer, { ignoreEncryption: true });
      const pages = await base.copyPages(extra, extra.getPageIndices());
      pages.forEach((p) => base.addPage(p));
      added = pages.length;
      merged = Buffer.from(await base.save());
    } catch (e) {
      return res.status(400).json({ ok: false, error: `Couldn't merge the PDFs: ${e.message}` });
    }

    const oldFilename = doc.filename;
    const prefix = `${parent._id}_${crypto.randomBytes(3).toString("hex")}`;
    const filename = saveUploadedFile(RFI_MARKUPS_DIR, prefix, doc.originalName || "markup.pdf", merged);
    doc.filename = filename;
    try {
      await parent.save();
    } catch (e) {
      deleteRfiMarkupFile(filename);
      throw e;
    }
    deleteRfiMarkupFile(oldFilename);
    writeLog(
      `${logPrefix}-MARKUP-APPEND`,
      `${logLabel(parent)} file='${doc.originalName}' added='${file.originalname}' pages=${added}`,
      req.session.username
    );
    res.json({ ok: true, added_pages: added, doc: toMarkupDocRow(doc) });
  });

  /** POST …/:id/markups/:docId/rotate — `{ direction: "cw" | "ccw", page?: n }`: turns one page
   * (or every page when `page` is omitted) a quarter turn in the stored PDF itself (its /Rotate),
   * and moves that page's marks and placed images with it. The rotated file is saved under a new
   * name and the old one removed, like …/append. Send pending mark edits (PUT …/marks) first —
   * this works from the server's copy of the marks. */
  router.post("/:id/markups/:docId/rotate", ...canEdit, async (req, res) => {
    const dir = req.body?.direction === "ccw" ? -1 : req.body?.direction === "cw" ? 1 : 0;
    if (!dir) return res.status(400).json({ ok: false, error: "direction must be 'cw' or 'ccw'." });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: NOT_FOUND });
    const parent = await Model.findById(req.params.id);
    const doc = parent?.markupDocs.id(req.params.docId);
    const resolved = doc && resolveRfiMarkupPath(doc.filename);
    if (!resolved) return res.status(404).json({ ok: false, error: "Markup not found." });

    let rotated;
    let pageNos;
    try {
      const pdfDoc = await PDFDocument.load(fs.readFileSync(resolved), { ignoreEncryption: true });
      const pages = pdfDoc.getPages();
      const wanted = req.body?.page;
      if (wanted !== undefined && wanted !== null && wanted !== "") {
        const n = Number(wanted);
        if (!Number.isInteger(n) || n < 1 || n > pages.length) {
          return res.status(400).json({ ok: false, error: "Page out of range." });
        }
        pageNos = [n];
      } else {
        pageNos = pages.map((_, i) => i + 1);
      }
      for (const n of pageNos) {
        const page = pages[n - 1];
        const cur = ((page.getRotation().angle % 360) + 360) % 360;
        const { width, height } = page.getCropBox();
        const sideways = cur === 90 || cur === 270;
        rotateDocContent(doc, n, dir, sideways ? height : width, sideways ? width : height);
        page.setRotation(degrees((cur + dir * 90 + 360) % 360));
      }
      rotated = Buffer.from(await pdfDoc.save());
    } catch (e) {
      return res.status(400).json({ ok: false, error: `Couldn't rotate the PDF: ${e.message}` });
    }

    const oldFilename = doc.filename;
    const prefix = `${parent._id}_${crypto.randomBytes(3).toString("hex")}`;
    const filename = saveUploadedFile(RFI_MARKUPS_DIR, prefix, doc.originalName || "markup.pdf", rotated);
    doc.filename = filename;
    parent.markModified("markupDocs");
    try {
      await parent.save();
    } catch (e) {
      deleteRfiMarkupFile(filename);
      throw e;
    }
    deleteRfiMarkupFile(oldFilename);
    writeLog(
      `${logPrefix}-MARKUP-ROTATE`,
      `${logLabel(parent)} file='${doc.originalName}' ${dir === 1 ? "cw" : "ccw"} pages=${pageNos.length === 1 ? pageNos[0] : "all"}`,
      req.session.username
    );
    res.json({ ok: true, doc: toMarkupDocRow(doc) });
  });

  /** GET …/:id/markups/:docId/file — authenticated serve of the uploaded PDF. */
  router.get("/:id/markups/:docId/file", requireAuth, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Not found" });
    const parent = await Model.findById(req.params.id).select("markupDocs").lean();
    const doc = (parent?.markupDocs || []).find((d) => String(d._id) === req.params.docId);
    const resolved = doc && resolveRfiMarkupPath(doc.filename);
    if (!resolved) return res.status(404).json({ ok: false, error: "Not found" });
    res.type("application/pdf").sendFile(path.resolve(resolved));
  });

  /** POST …/:id/markups/:docId/images — multipart `image`: store an image to place on the PDF.
   * Returns its filename; the placement itself is saved with the marks (PUT …/marks). */
  router.post("/:id/markups/:docId/images", ...canEdit, imageUpload.single("image"), async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: "No image uploaded." });
    const ext = sniffImageExt(file.buffer);
    if (!ext) return res.status(400).json({ ok: false, error: "Only PNG, JPEG, GIF or WebP images can be placed." });
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) {
      return res.status(404).json({ ok: false, error: "Markup not found." });
    }
    const parent = await Model.findOne({ _id: req.params.id, "markupDocs._id": req.params.docId }).select("_id").lean();
    if (!parent) return res.status(404).json({ ok: false, error: "Markup not found." });

    const prefix = `${parent._id}_img${crypto.randomBytes(3).toString("hex")}`;
    const filename = saveUploadedFile(RFI_MARKUPS_DIR, prefix, `image${ext}`, file.buffer);
    res.json({ ok: true, filename });
  });

  /** GET …/:id/markups/:docId/images/:filename — authenticated serve of an image placed on that PDF. */
  router.get("/:id/markups/:docId/images/:filename", requireAuth, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Not found" });
    const { filename } = req.params;
    // Only files belonging to this parent — also covers a just-uploaded image whose placement hasn't saved yet.
    if (sanitizeFilename(filename) !== filename || !filename.startsWith(`${req.params.id}_img`)) {
      return res.status(404).json({ ok: false, error: "Not found" });
    }
    const resolved = resolveRfiMarkupPath(filename);
    if (!resolved) return res.status(404).json({ ok: false, error: "Not found" });
    res.set("Cache-Control", "private, max-age=86400").sendFile(path.resolve(resolved));
  });

  /** PUT …/:id/markups/:docId/marks — replace one PDF's marks, and its placed images / page-stamp
   * positions when `images` / `stamps` are sent. Image files no longer placed are deleted. */
  router.put("/:id/markups/:docId/marks", ...canEdit, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) {
      return res.status(404).json({ ok: false, error: "Markup not found." });
    }
    const parent = await Model.findOne({ _id: req.params.id, "markupDocs._id": req.params.docId }).select("markupDocs").lean();
    if (!parent) return res.status(404).json({ ok: false, error: "Markup not found." });
    const currentDoc = parent.markupDocs.find((d) => String(d._id) === req.params.docId);
    const current = currentDoc?.images || [];
    // Boxes the client drew stay flagged as theirs (the flag is never taken from the request).
    const clientMarkIds = new Set((currentDoc?.marks || []).filter((m) => m.byClient).map((m) => m.id));
    const marks = parseMarks(req.body.marks).map((m) => (clientMarkIds.has(m.id) ? { ...m, byClient: true } : m));
    const set = { "markupDocs.$.marks": marks };
    const images = Array.isArray(req.body.images) ? withAuthorship(parseImages(req.body.images, req.params.id), current, req.session.username) : null;
    if (images) set["markupDocs.$.images"] = images;
    if (Array.isArray(req.body.stamps)) set["markupDocs.$.stamps"] = parseStamps(req.body.stamps);
    const before = await Model.findOneAndUpdate({ _id: req.params.id, "markupDocs._id": req.params.docId }, { $set: set });
    if (!before) return res.status(404).json({ ok: false, error: "Markup not found." });
    if (images) {
      const kept = new Set(images.map((im) => im.filename).filter(Boolean));
      for (const im of before.markupDocs.id(req.params.docId)?.images || []) {
        if (im.filename && !kept.has(im.filename)) deleteRfiMarkupFile(im.filename);
      }
    }
    res.json({ ok: true });
  });

  /** PUT …/:id/markups/:docId/stamp-settings — the page stamp's text overrides and page numbering
   * for one PDF (see parseStampSettings). Returns the updated doc row. */
  router.put("/:id/markups/:docId/stamp-settings", ...canEdit, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) {
      return res.status(404).json({ ok: false, error: "Markup not found." });
    }
    const { settings, error } = parseStampSettings(req.body);
    if (error) return res.status(400).json({ ok: false, error });
    const parent = await Model.findOneAndUpdate(
      { _id: req.params.id, "markupDocs._id": req.params.docId },
      { $set: { "markupDocs.$.stampSettings": settings } },
      { new: true }
    );
    const doc = parent?.markupDocs.id(req.params.docId);
    if (!doc) return res.status(404).json({ ok: false, error: "Markup not found." });
    writeLog(`${logPrefix}-MARKUP-STAMP`, `${logLabel(parent)} file='${doc.originalName}'`, req.session.username);
    res.json({ ok: true, doc: toMarkupDocRow(doc) });
  });

  /** DELETE …/:id/markups/:docId — remove an uploaded PDF and all its marks. */
  router.delete("/:id/markups/:docId", ...canEdit, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: NOT_FOUND });
    const parent = await Model.findById(req.params.id);
    const doc = parent?.markupDocs.id(req.params.docId);
    if (!doc) return res.status(404).json({ ok: false, error: "Markup not found." });
    const { filename, originalName } = doc;
    const imageFiles = (doc.images || []).map((im) => im.filename);
    doc.deleteOne();
    await parent.save();
    deleteRfiMarkupFile(filename);
    for (const f of imageFiles) deleteRfiMarkupFile(f);
    writeLog(`${logPrefix}-MARKUP-DELETE`, `${logLabel(parent)} file='${originalName}'`, req.session.username);
    res.json({ ok: true });
  });
}

module.exports = { mountMarkupRoutes, deleteMarkupFiles, sniffImageExt, imageUpload, parseImages, withAuthorship, parseMarkStyle, parseMarks };
