"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api, API_URL } from "../lib/api";
import { useToast } from "../lib/ToastContext";
import { useAuth } from "../lib/AuthContext";
import { useCompleteRfi, useSaveRfiDrafts } from "../hooks/useClientPortal";
import ApproveRfiModal from "./ApproveRfiModal";
import RfiMarkStylePanel, { DEFAULT_MARK_STYLE, resolveMarkStyle, shapePatch } from "./RfiMarkStylePanel";
import {
  answerAuthorStamp,
  AUTHOR_STAMP_SCALE,
  downloadMarkup,
  extraLeaderLines,
  fillMultiplies,
  fullLabelMarkIds,
  imageLink,
  imageLinkStyle,
  isTextNote,
  leaderLine,
  markBoxPath,
  markStyle,
  NOTE_DEFAULT_FONT,
  NOTE_MAX_FONT,
  NOTE_MIN_FONT,
  PAGE_STAMP,
  pageStampLines,
  pageStampUnit,
  placedAuthorStamp,
  savedPageStamp,
} from "../lib/rfiMarkupExport";
import { CLIENT_RFI_MARKUP, RFI_MARKUP, rfiPageStampDefaults } from "../lib/markupKinds";
import { isProfileShape } from "../lib/profileShapes";
import { imageFileToPdf } from "../lib/imageToPdf";
import { downloadChangeOrderPdf } from "../lib/changeOrderPdf";
import { isReviewer } from "../lib/roles";
import {
  CONNECTION_DESIGN_TYPE,
  INTERNAL_SCOPE,
  RFI_ADDRESSEES,
  RFI_SCOPES,
  RFI_STATUS_SUGGESTIONS,
  RFI_TYPES,
} from "./CreateRfiModal";
import { CHANGE_TYPES, CURRENCIES } from "./CreateChangeOrderModal";
import SearchableDropdown from "./SearchableDropdown";
import ChangeOrderApplicationFields, { applicationValues, cleanApplication } from "./ChangeOrderApplicationFields";

/** "2026-11-02" → "Nov 02, 2026" (date-only, no timezone shift). */
function fmtShortDate(iso) {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? `${iso}T00:00:00` : iso);
  return isNaN(d.getTime()) ? iso || "" : d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
}

/** Today's local date as YYYY-MM-DD (for <input type="date">). */
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const SNAP_PX = 14; // a leader line's end or bend this close to another line's joins it (ends also join anywhere along a line)
const DEFAULT_STYLE_KEY = "rfiMarkupDefaultStyle.v4";
const V3_DEFAULT_STYLE_KEY = "rfiMarkupDefaultStyle.v3"; // v3: the current colors with a paler (40%) box fill
const V2_DEFAULT_STYLE_KEY = "rfiMarkupDefaultStyle.v2"; // v2: the red/yellow standard colors
const LEGACY_DEFAULT_STYLE_KEY = "rfiMarkupDefaultStyle"; // v1: line ran from the label's side to the nearest box point
function loadDefaultStyle() {
  try {
    const saved = localStorage.getItem(DEFAULT_STYLE_KEY);
    if (saved) return resolveMarkStyle(JSON.parse(saved));
    const v3 = JSON.parse(localStorage.getItem(V3_DEFAULT_STYLE_KEY) || "null");
    if (v3) {
      const paleFill = v3.fillColor === DEFAULT_MARK_STYLE.fillColor && v3.fillOpacity === 0.4;
      return resolveMarkStyle(paleFill ? { ...v3, fillOpacity: DEFAULT_MARK_STYLE.fillOpacity } : v3);
    }
    // Older defaults keep their shape/sizes but take on the current standard colors;
    // a v1 default also moves onto the center-to-center line.
    const v2 = JSON.parse(localStorage.getItem(V2_DEFAULT_STYLE_KEY) || "null");
    const v1 = v2 ? null : JSON.parse(localStorage.getItem(LEGACY_DEFAULT_STYLE_KEY) || "null");
    const { borderColor, fillColor, fillOpacity, textColor, labelBg, labelBorder, lineColor, labelSide, boxAnchor } = DEFAULT_MARK_STYLE;
    const colors = { borderColor, fillColor, fillOpacity, textColor, labelBg, labelBorder, lineColor };
    return { ...DEFAULT_MARK_STYLE, ...(v2 || v1 || {}), ...colors, ...(v1 ? { labelSide, boxAnchor } : {}) };
  } catch {
    return { ...DEFAULT_MARK_STYLE };
  }
}
function storeDefaultStyle(style) {
  try {
    localStorage.setItem(DEFAULT_STYLE_KEY, JSON.stringify(style));
  } catch {
    // storage unavailable (private window etc.) — the default just won't persist
  }
}

// Which side of the label the line leaves from → how the label sits around its anchor point.
// "center" puts the anchor at the label's middle; the label (drawn above the
// SVG, opaque) hides the part of the line under it, so it appears to start at its edge.
const LABEL_TRANSFORM = {
  center: "translate(-50%, -50%)",
  left: "translate(0, -50%)",
  right: "translate(-100%, -50%)",
  top: "translate(-50%, 0)",
  bottom: "translate(-50%, -100%)",
};

// pdf.js is loaded lazily (it's large and only needed once someone opens a
// markup), and only in the browser — it touches window/canvas at import time.
let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.js", import.meta.url).toString();
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const SAVE_DEBOUNCE_MS = 500;
const MIN_BOX_PX = 8; // smaller drags count as a click, not a new mark

const MIN_IMAGE_PX = 12;
const IMAGE_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const newMarkId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `m${Date.now()}${Math.random().toString(36).slice(2)}`;

/** Image files on a paste event's clipboard. Screenshots paste as a bare "image.png" — they get a dated name. */
function clipboardImages(e) {
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
  return [...(e.clipboardData?.items || [])]
    .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
    .map((it) => it.getAsFile())
    .filter(Boolean)
    .map((f, i) => {
      if (f.name && !/^image\.\w+$/i.test(f.name)) return f;
      const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg");
      return new File([f], `Pasted image ${stamp}${i ? ` (${i + 1})` : ""}.${ext}`, { type: f.type });
    });
}

const isPdfFile = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name || "");
const isImageFile = (f) => /^image\/(png|jpe?g|gif|webp)$/i.test(f.type || "") || /\.(png|jpe?g|gif|webp)$/i.test(f.name || "");

/** An image file's natural pixel size. */
function imageNaturalSize(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("couldn't read the image"));
    };
    img.src = url;
  });
}

/**
 * Default callout position for a new mark: beside the cloud — right if
 * there's room, else left — vertically centered on it. For centered labels
 * (labelSide "center") the anchor is the label's middle, so it's pushed out
 * by an estimate of half the label's width (sizes are 1000px-page units;
 * a full label wraps at style.labelWidth em) to clear the cloud.
 */
function defaultLabelPos(box, style, labelChars) {
  const gap = 0.03;
  const halfW =
    style.labelSide === "center"
      ? Math.min(labelChars * 0.55 * style.fontSize, (style.labelWidth || 22) * style.fontSize) / 2 / 1000 + 0.01
      : 0;
  const rightX = box.x + box.w + gap + halfW;
  const roomRight = rightX + halfW < 1 || box.x - gap - halfW * 2 < 0;
  return {
    label_x: clamp(roomRight ? rightX : box.x - gap - halfW, 0, 1),
    label_y: clamp(box.y + box.h / 2, 0, 1),
  };
}

/** Grows a text note's textbox to fit what's typed (the note around it grows with it). */
function fitTextarea(el) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

const capitalize = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const NO_ITEMS = [];

/** Matches the breakpoint where globals.css stacks the workspace's panels. */
const isSmallScreen = () => window.matchMedia("(max-width: 900px)").matches;

/** Width available for the page inside the viewer's padding (which shrinks on small screens). */
function viewerInnerWidth(el) {
  const cs = getComputedStyle(el);
  return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

/**
 * Full-screen "Mark Up" workspace: upload PDFs against an RFI or a Change
 * Order (`kind`, see lib/markupKinds.js — RFI_MARKUP by default), then tie
 * regions of their pages to its items (an RFI's questions, a CO's points)
 * with red revision clouds and leader-lined callout labels. Each item's
 * first mark (reading order: page, then top-to-bottom) gets the full
 * "Q1: question text" / "P1: point text" label (a box drawn with no item picked
 * has no label), and any mark can have extra leader lines; later marks — e.g. an answer
 * continuing on the next page — get just "Q1". Marks autosave (see
 * server utils/markupRoutes.js). `record` is the RFI/CO row; `rfi` is the
 * older name for it, still accepted. `submissionOptions`: the project's
 * submissions, offered for linking in the sidebar's Details section. `onDetailsSaved` (COs): called
 * with the fields just saved there.
 */
export default function RfiMarkupWorkspace({ open, onClose, rfi, record = rfi, kind = RFI_MARKUP, canEdit, applicationDefaults, submissionOptions = [], onDetailsSaved }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  // A client login can't mark up, but answers its questions here: `q.can_answer` comes from the
  // server (routes/clientPortal.js canClientAnswer) — open ones, and its own earlier answers.
  const isClient = user?.role === "client" && kind.hasResponses;
  // Client answers are saved as drafts (only the client sees them) and sent all together
  // with "Mark complete & proceed" (clientPortal.js PUT /rfis/:id/drafts, POST /rfis/:id/complete).
  const saveDrafts = useSaveRfiDrafts();
  const completeRfi = useCompleteRfi();
  const [clientDrafts, setClientDrafts] = useState({}); // question id → text typed but not saved yet
  // Client: answer popup opened by clicking a question's mark on the drawing — {qid, x, y} (viewport px).
  const [answerPopup, setAnswerPopup] = useState(null);
  const answerPopupRef = useRef(null);
  // The question last picked by clicking its mark on the drawing — it's answered in the popup,
  // so the sidebar doesn't also open its answer box (until it's picked in the sidebar).
  const [drawingPickedId, setDrawingPickedId] = useState(null);
  const base = record ? kind.apiPath(record) : ""; // e.g. "/rfis/<id>" or "/change-orders/<id>"
  // Client login: can't edit the markup, but can paste/drop its own images onto a page — saved
  // through /client-portal (routes/clientPortal.js …/client-images), whichever page opened this.
  const clientBase = record && isClient ? CLIENT_RFI_MARKUP.apiPath(record) : base;
  /** Whether this user may move, resize or remove a placed image or text note: staff any, a client only its own. */
  const canMoveImage = (im) => !!im && (canEdit || (isClient && !!im.by_client));
  /** A text note's words: staff change staff notes, a client its own. Staff can still move or remove a client's note. */
  const canEditNoteText = (im) => isTextNote(im) && (im.by_client ? isClient : canEdit);
  /** The Style panel: staff, and a client too — it restyles marks, saved via …/client-marks. */
  const canStyle = canEdit || isClient;
  /** Move / Draw box / Select text: a client draws its own boxes too (saved via …/client-marks). */
  const canDraw = canEdit || isClient;
  /** Whether this user may move, resize, reshape or remove a mark: staff any, a client only its own. */
  const canEditMark = (m) => !!m && (canEdit || (isClient && !!m.by_client));
  const [editingNoteId, setEditingNoteId] = useState(null); // text note whose text is being typed
  const P = kind.prefix; // label prefix: "Q" (question) / "P" (point)
  const Noun = capitalize(kind.noun);

  const [docs, setDocs] = useState([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [activeDocId, setActiveDocId] = useState(null);
  const [uploading, setUploading] = useState(false);
  const attachImageInputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);

  const [pdf, setPdf] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scale, setScale] = useState(1);
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 }); // rendered CSS px at current scale

  const [marks, setMarks] = useState([]);
  const [saveState, setSaveState] = useState("idle"); // idle | saving | saved | error
  const [activeQuestionId, setActiveQuestionId] = useState(null);
  const [selectedMarkId, setSelectedMarkId] = useState(null);
  const [scrollTargetId, setScrollTargetId] = useState(null);
  const [tool, setTool] = useState("box"); // box | text | pan (touch screens only: drag scrolls the drawing)
  const [drawing, setDrawing] = useState(null); // {x0,y0,x1,y1} in page px while dragging a new box
  const [defaultStyle, setDefaultStyle] = useState(DEFAULT_MARK_STYLE); // style given to new marks
  const [styleOpen, setStyleOpen] = useState(true);
  const [listOpen, setListOpen] = useState(true); // question list — only collapsible on small screens
  const [addingLine, setAddingLine] = useState(false); // next click on the page ends a new leader line of the selected mark
  // Images pasted/dropped onto pages: {id, filename, page, x, y, w, h, locked}, coords as 0–1 page fractions.
  const [images, setImages] = useState([]);
  // Page-details stamp positions the user dragged ({ page, x, y } fractions); pages without one use the default spot.
  const [stamps, setStamps] = useState([]);
  const [stampDragPos, setStampDragPos] = useState(null); // { left, top } px while the stamp is being dragged
  const [selectedImageId, setSelectedImageId] = useState(null);
  const [placingImage, setPlacingImage] = useState(false);
  const [viewerDragOver, setViewerDragOver] = useState(false);
  const [appending, setAppending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateAll, setRotateAll] = useState(false); // rotate buttons turn every page instead of just the open one
  const [pdfVersion, setPdfVersion] = useState(0); // bumped to reload the active PDF after pages are added
  const [addingQuestion, setAddingQuestion] = useState(false); // "Add question" form open in the sidebar
  const [newQuestionText, setNewQuestionText] = useState("");
  const [savingQuestion, setSavingQuestion] = useState(false);
  // Per-question response UI: {qid, mode: "receive" | "undo"} — at most one open at a time.
  const [responseEdit, setResponseEdit] = useState(null);
  const [responseText, setResponseText] = useState("");
  const [responseDate, setResponseDate] = useState(""); // YYYY-MM-DD for the received date picker
  const [savingResponseId, setSavingResponseId] = useState(null);
  // Questions / CO points are edited/removed right here (kind.canEditItems): {id, text} while editing one.
  const [itemEdit, setItemEdit] = useState(null);
  const [savingItemId, setSavingItemId] = useState(null);

  useEffect(() => setDefaultStyle(loadDefaultStyle()), []);

  const fileInputRef = useRef(null);
  const appendInputRef = useRef(null);
  const keepPageRef = useRef(false); // set when reloading after "Add pages", so the view stays put
  const viewerRef = useRef(null);
  const pageRef = useRef(null);
  const canvasRef = useRef(null);
  const textLayerRef = useRef(null);
  const renderTaskRef = useRef(null);
  const fitPendingRef = useRef(false);
  const saveTimerRef = useRef(null);
  const pendingSaveRef = useRef(null); // {docId, marks} not yet sent
  const labelDragRef = useRef(null);
  const labelResizeRef = useRef(null);
  const lineDragRef = useRef(null);
  const [snapAt, setSnapAt] = useState(null); // page fractions of the line point being snapped to (ring on the drawing)
  const boxDragRef = useRef(null);
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const stampsRef = useRef(stamps);
  stampsRef.current = stamps;
  const stampDragRef = useRef(null);
  const imageFileInputRef = useRef(null);
  const imageDragRef = useRef(null);
  const activeDocIdRef = useRef(activeDocId);
  activeDocIdRef.current = activeDocId;
  const placeImagesRef = useRef(null);
  // Rendered callout labels (mark id → element) and their boxes in page px — the lines from
  // placed images run to these (imageLink). Labels are HTML and size themselves, so they're measured.
  const labelElsRef = useRef(new Map());
  const [labelBoxes, setLabelBoxes] = useState(() => new Map());
  const labelBoxesSigRef = useRef("");

  // The kind's items — an RFI's questions or a CO's points; `question_id` on a mark points at one.
  const questions = useMemo(() => (record ? kind.items(record) : NO_ITEMS), [record, kind]);
  const questionIndex = useMemo(() => {
    const m = new Map();
    questions.forEach((q, i) => m.set(q.id, { q, num: i + 1 }));
    return m;
  }, [questions]);
  const activeDoc = docs.find((d) => d.id === activeDocId) || null;

  // Re-measure the labels after every render; state only changes when a box moved or resized.
  useLayoutEffect(() => {
    const page = pageRef.current?.getBoundingClientRect();
    const next = new Map();
    if (page) {
      for (const [id, el] of labelElsRef.current) {
        const r = el.getBoundingClientRect();
        next.set(id, { x: r.left - page.left, y: r.top - page.top, w: r.width, h: r.height });
      }
    }
    const sig = [...next].map(([id, b]) => `${id}:${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}`).join("|");
    if (sig !== labelBoxesSigRef.current) {
      labelBoxesSigRef.current = sig;
      setLabelBoxes(next);
    }
  });

  // ---- saving -------------------------------------------------------------

  const flushSave = useCallback(async () => {
    clearTimeout(saveTimerRef.current);
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    setSaveState("saving");
    try {
      if (isClient && !canEdit) {
        const images = (pending.images || []).filter((im) => im.by_client);
        // Every mark: the server keeps staff marks' geometry (only their style is taken) and saves the client's own boxes.
        await Promise.all([
          api.put(`${clientBase}/markups/${pending.docId}/client-images`, { images }),
          api.put(`${clientBase}/markups/${pending.docId}/client-marks`, { marks: pending.marks || [] }),
        ]);
      } else {
        await api.put(`${base}/markups/${pending.docId}/marks`, { marks: pending.marks, images: pending.images, stamps: pending.stamps });
      }
      setSaveState(pendingSaveRef.current ? "saving" : "saved");
    } catch (e) {
      setSaveState("error");
      toast.error(`Couldn't save markup: ${e.message}`);
    }
  }, [base, clientBase, isClient, canEdit, toast]);

  /** Schedules an autosave of the active doc's current marks, images and stamp positions. */
  const scheduleSave = useCallback(() => {
    const nextMarks = marksRef.current;
    const nextImages = imagesRef.current;
    const nextStamps = stampsRef.current;
    // Mirrored into docs too, so switching tabs and back shows unsaved edits.
    setDocs((ds) => ds.map((d) => (d.id === activeDocId ? { ...d, marks: nextMarks, images: nextImages, stamps: nextStamps } : d)));
    pendingSaveRef.current = { docId: activeDocId, marks: nextMarks, images: nextImages, stamps: nextStamps };
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    setSaveState("saving");
  }, [activeDocId, flushSave]);

  /** Applies a change to the active doc's marks and schedules an autosave. */
  const updateMarks = useCallback(
    (updater) => {
      const next = updater(marksRef.current);
      marksRef.current = next;
      setMarks(next);
      scheduleSave();
    },
    [scheduleSave]
  );

  /** Same as updateMarks, for the active doc's placed images. */
  const updateImages = useCallback(
    (updater) => {
      const next = updater(imagesRef.current);
      imagesRef.current = next;
      setImages(next);
      scheduleSave();
    },
    [scheduleSave]
  );

  // Small screens stack the panels, so start with Style closed to leave room for the
  // drawing; touch screens start on "Move" so a swipe scrolls instead of drawing.
  useEffect(() => {
    if (!open) return;
    setStyleOpen(!isSmallScreen());
    setListOpen(true);
    setTool(window.matchMedia("(pointer: coarse)").matches ? "pan" : "box");
  }, [open]);

  // ---- docs list ----------------------------------------------------------

  useEffect(() => {
    if (!open || !record) return;
    let cancelled = false;
    setDocsLoading(true);
    api
      .get(`${base}/markups`)
      .then((res) => {
        if (cancelled) return;
        setDocs(res.docs || []);
        setActiveDocId((cur) => cur || res.docs?.[0]?.id || null);
      })
      .catch((e) => !cancelled && toast.error(e.message))
      .finally(() => !cancelled && setDocsLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, base]);

  useEffect(() => {
    if (open) return;
    setDocs([]);
    setActiveDocId(null);
    setSelectedMarkId(null);
    setSelectedImageId(null);
    setActiveQuestionId(null);
    setAddingQuestion(false);
    setNewQuestionText("");
    setResponseEdit(null);
    setItemEdit(null);
    setClientDrafts({});
    setAnswerPopup(null);
    setDrawingPickedId(null);
    setApproveOpen(false);
  }, [open]);

  /** Marks a question's response received (with optional response text) or not received — rfis.js POST /:id/questions/:qid/response. */
  async function setQuestionResponse(q, received) {
    setSavingResponseId(q.id);
    try {
      if (received && !responseDate) {
        toast.error("Pick the date the response was received.");
        return false;
      }
      // A response can only be marked received with its answer (rfis.js enforces this too).
      if (received && !responseText.trim()) {
        toast.error("Enter the response before marking it received.");
        return false;
      }
      const body = received ? { received, answer: responseText, date: responseDate } : { received };
      await api.post(`${base}/questions/${q.id}/response`, body);
      await qc.invalidateQueries({ queryKey: kind.queryKey });
      setResponseEdit(null);
      setResponseText("");
      toast.success(received ? "Response marked received." : "Marked as not received.");
      return true;
    } catch (e) {
      toast.error(`Couldn't update response: ${e.message}`);
      return false;
    } finally {
      setSavingResponseId(null);
    }
  }

  // ---- admin: answer + approve without leaving the workspace ----------------------------------
  const awaitingApproval = kind.hasResponses && !isClient && record?.approval_status === "Pending";
  const [approving, setApproving] = useState(false);

  const [approveOpen, setApproveOpen] = useState(false); // the approve dialog (ApproveRfiModal); workspace shortcuts are off while it's up

  /** Admin: approves this RFI (POST {base}/approve). Approving an Internal RFI closes it and sends its
   * unanswered questions out as a new External RFI (rfis.js createExternalFromInternal).
   * Resolves to the RFI that went out (true when none did), or false when it failed — see ApproveRfiModal. */
  async function approveRfi() {
    if (!isAdmin || approving) return false;
    setApproving(true);
    try {
      await flushSave(); // the External RFI gets a copy of the markups as saved
      const res = await api.post(`${base}/approve`, { approved: true });
      qc.invalidateQueries({ queryKey: kind.queryKey });
      toast.success(res.message || "Approved.");
      return (record.scope === "Internal" ? res.external_rfi : res.rfi) || true;
    } catch (e) {
      toast.error(`Couldn't approve: ${e.message}`);
      return false;
    } finally {
      setApproving(false);
    }
  }

  /** Admin: "Save & approve" from a question's answer box — saves the answer, then asks to approve the RFI. */
  async function saveAndApprove(q) {
    if (await setQuestionResponse(q, true)) setApproveOpen(true);
  }

  /** Admin: clicking a question (in the list, or its mark on the drawing) opens its answer box —
   * "receive" if unanswered, "edit" if answered. Doesn't replace an answer being typed for another
   * question. `focus` = put the cursor in it (not when the click was on the drawing, so the mark
   * stays selected for dragging / Delete). */
  function openAdminAnswer(qId, focus = true) {
    if (!isAdmin || !kind.hasResponses || !canEdit || qId === "legacy") return;
    const q = questions.find((x) => x.id === qId);
    if (!q || responseEdit?.qid === qId) return;
    if (responseEdit && responseEdit.mode !== "undo") {
      const current = questions.find((x) => x.id === responseEdit.qid);
      if (current && responseText.trim() !== (current.answer || "").trim()) return; // unsaved typing — keep it
    }
    openResponseEdit(q, q.response_received_date ? "edit" : "receive", focus);
  }

  const setClientDraft = (id, text) => setClientDrafts((d) => ({ ...d, [id]: text }));
  const dropClientDraft = (id) => setClientDrafts(({ [id]: _, ...rest }) => rest);
  /** Client: what a question's answer box starts with — the saved draft, else the answer already sent. */
  const savedClientText = (q) => q.draft || q.answer || "";
  const clientText = (q) => clientDrafts[q.id] ?? savedClientText(q);
  const unsentAnswers = isClient && questions.some((q) => clientDrafts[q.id] !== undefined && clientDrafts[q.id].trim() !== savedClientText(q));
  const draftCount = isClient ? questions.filter((q) => q.can_answer && q.draft).length : 0;

  /** Client login: saves one answer as a draft — nothing is sent or shown to Vectorshades yet. */
  async function saveClientDraft(q, { quiet = false } = {}) {
    const answer = clientText(q).trim();
    if (!answer || answer === savedClientText(q) || saveDrafts.isPending) return false;
    try {
      await saveDrafts.mutateAsync({ id: record.id, responses: [{ question_id: q.id, answer }] });
      dropClientDraft(q.id);
      if (!quiet) toast.success("Draft saved. Press \"Mark complete\" to send it, or \"Mark complete & proceed\" to send all your answers.");
      return true;
    } catch (e) {
      toast.error(e.message || "Couldn't save your draft."); // what was typed stays, nothing is lost
      return false;
    } finally {
      qc.invalidateQueries({ queryKey: kind.queryKey });
    }
  }

  /** Client login: "Mark complete" on one question — saves what's typed (if it changed), then sends
   * just this question's answer to Vectorshades (POST …/complete with question_ids). Other drafts stay drafts. */
  async function completeOneAnswer(q, num) {
    if (completeRfi.isPending || saveDrafts.isPending) return false;
    const typed = clientText(q).trim();
    if (!typed) {
      toast.error("Type your answer first.");
      return false;
    }
    if (!window.confirm(`Send your answer to ${P}${num} to Vectorshades?`)) return false;
    if (typed !== savedClientText(q) && !(await saveClientDraft(q, { quiet: true }))) return false;
    try {
      const res = await completeRfi.mutateAsync({ id: record.id, questionIds: [q.id] });
      dropClientDraft(q.id);
      toast.success(res.message || "Answer sent. Thank you.");
      return true;
    } catch (e) {
      toast.error(e.message || "Couldn't send your answer."); // the draft is kept, nothing is lost
      return false;
    } finally {
      qc.invalidateQueries({ queryKey: kind.queryKey });
    }
  }

  /** Client login: "Mark complete & proceed" — sends every saved draft answer on this RFI. */
  async function completeClientAnswers() {
    if (!draftCount || completeRfi.isPending) return;
    if (unsentAnswers) {
      toast.error("Save or cancel the answer you're typing first.");
      return;
    }
    const open = questions.filter((q) => q.can_answer && !q.response_received_date && !q.draft).length;
    const note = open ? `\n\n${open} question${open === 1 ? " has" : "s have"} no answer yet and will stay open.` : "";
    if (!window.confirm(`Send your ${draftCount} draft answer${draftCount === 1 ? "" : "s"} to Vectorshades?${note}`)) return;
    try {
      const res = await completeRfi.mutateAsync({ id: record.id });
      toast.success(res.message || "Answers sent. Thank you.");
    } catch (e) {
      toast.error(e.message || "Couldn't send your answers.");
    } finally {
      qc.invalidateQueries({ queryKey: kind.queryKey });
    }
  }

  function openResponseEdit(q, mode, focus = true) {
    setResponseEdit({ qid: q.id, mode, focus });
    setResponseText(q.answer || "");
    setResponseDate(q.response_received_date || todayISO());
  }

  /** Appends a question/point (POST {base}/questions or …/points) and selects it, ready to mark. */
  async function addQuestion() {
    const text = newQuestionText.trim();
    if (!text || savingQuestion) return;
    setSavingQuestion(true);
    try {
      const res = await api.post(`${base}/${kind.addPath}`, { text });
      await qc.invalidateQueries({ queryKey: kind.queryKey });
      setActiveQuestionId(res[kind.addedIdKey]);
      setNewQuestionText("");
      setAddingQuestion(false);
      toast.success(`${Noun} added.`);
    } catch (e) {
      toast.error(`Couldn't add ${kind.noun}: ${e.message}`);
    } finally {
      setSavingQuestion(false);
    }
  }

  /** Saves an edited question/point's text (PUT {base}/questions/:id or …/points/:id) — kind.canEditItems only. */
  async function saveItemEdit() {
    const text = itemEdit?.text.trim();
    if (!text || savingItemId) return;
    setSavingItemId(itemEdit.id);
    try {
      await api.put(`${base}/${kind.addPath}/${itemEdit.id}`, { text });
      await qc.invalidateQueries({ queryKey: kind.queryKey });
      setItemEdit(null);
    } catch (e) {
      toast.error(`Couldn't save ${kind.noun}: ${e.message}`);
    } finally {
      setSavingItemId(null);
    }
  }

  /** Removes a question/point and its marks on every PDF (DELETE {base}/questions/:id or …/points/:id, which also drops the marks server-side). */
  async function deleteItem(q, num) {
    const n = (marksByQuestion.get(q.id) || []).length;
    const markNote = n ? ` Its ${n} mark${n === 1 ? "" : "s"} on this PDF will be removed too.` : "";
    if (!window.confirm(`Remove ${P}${num}: "${q.text}"?${markNote}`)) return;
    setSavingItemId(q.id);
    try {
      await flushSave(); // so the server's copy of this PDF's marks is current before it prunes them
      await api.delete(`${base}/${kind.addPath}/${q.id}`);
      // Mirror the server's pruning locally, without scheduling another save.
      const keep = (ms) => (ms || []).filter((m) => m.question_id !== q.id);
      marksRef.current = keep(marksRef.current);
      setMarks(marksRef.current);
      setDocs((ds) => ds.map((d) => ({ ...d, marks: keep(d.marks) })));
      setSelectedMarkId(null);
      if (activeQuestionId === q.id) setActiveQuestionId(null);
      await qc.invalidateQueries({ queryKey: kind.queryKey });
      toast.success(`${Noun} removed.`);
    } catch (e) {
      toast.error(`Couldn't remove ${kind.noun}: ${e.message}`);
    } finally {
      setSavingItemId(null);
    }
  }

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    const pdfs = files.filter(isPdfFile);
    // Attached images become their own one-page sheet, marked up like a PDF.
    const imgs = files.filter((f) => !pdfs.includes(f) && isImageFile(f));
    if (pdfs.length + imgs.length < files.length) toast.error("Only PDF and image files can be marked up — other files were skipped.");
    if (!pdfs.length && !imgs.length) return;
    setUploading(true);
    try {
      const uploads = [...pdfs];
      for (const img of imgs) uploads.push(await imageFileToPdf(img));
      let lastId = null;
      for (const f of uploads) {
        const fd = new FormData();
        fd.append("pdf", f);
        const res = await api.post(`${base}/markups`, fd);
        setDocs((ds) => [...ds, res.doc]);
        lastId = res.doc.id;
      }
      await switchDoc(lastId);
      qc.invalidateQueries({ queryKey: kind.queryKey });
      toast.success(uploads.length > 1 ? `${uploads.length} files uploaded.` : imgs.length ? "Image attached." : "PDF uploaded.");
    } catch (e) {
      toast.error(`Upload failed: ${e.message}`);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  /** Appends the picked PDFs' pages (an image becomes one page) to the end of the open PDF (server merges them into one file). */
  async function appendPages(fileList) {
    const files = [...(fileList || [])].filter((f) => isPdfFile(f) || isImageFile(f));
    if (appendInputRef.current) appendInputRef.current.value = "";
    if (!files.length || !activeDocId) return;
    const docId = activeDocId;
    setAppending(true);
    try {
      await flushSave();
      let added = 0;
      for (const f of files) {
        const fd = new FormData();
        fd.append("pdf", isPdfFile(f) ? f : await imageFileToPdf(f));
        const res = await api.post(`${base}/markups/${docId}/append`, fd);
        added += res.added_pages || 0;
      }
      keepPageRef.current = true;
      setPdfVersion((v) => v + 1);
      toast.success(`${added} page${added === 1 ? "" : "s"} added to the end of this PDF.`);
    } catch (e) {
      toast.error(`Couldn't add pages: ${e.message}`);
    } finally {
      setAppending(false);
    }
  }

  /** Turns the open page (or every page when `allPages`) a quarter turn in the stored PDF itself;
   * the server moves the marks and placed images with it (POST …/rotate). */
  async function rotatePages(direction, allPages = false) {
    if (!activeDocId || rotating) return;
    const docId = activeDocId;
    setRotating(true);
    try {
      await flushSave(); // the server rotates its own copy of the marks
      const res = await api.post(`${base}/markups/${docId}/rotate`, allPages ? { direction } : { direction, page: pageNum });
      const doc = res.doc;
      setDocs((ds) => ds.map((d) => (d.id === docId ? doc : d)));
      if (activeDocIdRef.current === docId) {
        marksRef.current = doc.marks || [];
        imagesRef.current = doc.images || [];
        stampsRef.current = doc.stamps || [];
        setMarks(marksRef.current);
        setImages(imagesRef.current);
        setStamps(stampsRef.current);
        setSelectedMarkId(null);
        setSelectedImageId(null);
        keepPageRef.current = true;
        setPdfVersion((v) => v + 1);
      }
    } catch (e) {
      toast.error(`Couldn't rotate: ${e.message}`);
    } finally {
      setRotating(false);
    }
  }

  async function downloadActive() {
    if (!activeDoc) return;
    setDownloading(true);
    try {
      await flushSave();
      await downloadMarkup(kind, record, [{ ...activeDoc, marks: marksRef.current, images: imagesRef.current, stamps: stampsRef.current }], { applicationDefaults });
    } catch (e) {
      toast.error(`Download failed: ${e.message}`);
    } finally {
      setDownloading(false);
    }
  }

  async function switchDoc(id) {
    if (id === activeDocId) return;
    await flushSave();
    setActiveDocId(id);
  }

  async function deleteDoc(doc) {
    if (!window.confirm(`Remove "${doc.original_name}" and all of its marks?`)) return;
    if (pendingSaveRef.current?.docId === doc.id) {
      clearTimeout(saveTimerRef.current);
      pendingSaveRef.current = null;
    }
    try {
      await api.delete(`${base}/markups/${doc.id}`);
      const remaining = docs.filter((d) => d.id !== doc.id);
      setDocs(remaining);
      if (activeDocId === doc.id) setActiveDocId(remaining[0]?.id || null);
      qc.invalidateQueries({ queryKey: kind.queryKey });
    } catch (e) {
      toast.error(e.message);
    }
  }

  // ---- PDF loading & rendering ---------------------------------------------

  // Marks are owned locally while a doc is active; reset them when it changes.
  useEffect(() => {
    setMarks(activeDoc?.marks || []);
    setImages(activeDoc?.images || []);
    setStamps(activeDoc?.stamps || []);
    setStampDragPos(null);
    setSelectedMarkId(null);
    setSelectedImageId(null);
    setEditingNoteId(null);
    setSaveState("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDocId]);

  useEffect(() => {
    if (!open || !activeDocId) {
      setPdf(null);
      return;
    }
    let cancelled = false;
    let loaded = null;
    const keepPage = keepPageRef.current;
    keepPageRef.current = false;
    setPdfLoading(true);
    setPdfError("");
    if (!keepPage) setPdf(null);
    (async () => {
      try {
        const [pdfjs, res] = await Promise.all([
          loadPdfjs(),
          fetch(`${API_URL}${base}/markups/${activeDocId}/file`, { credentials: "include" }),
        ]);
        if (!res.ok) throw new Error(`Couldn't load the PDF (${res.status})`);
        const data = new Uint8Array(await res.arrayBuffer());
        loaded = await pdfjs.getDocument({ data }).promise;
        if (cancelled) return loaded.destroy();
        if (!keepPage) {
          fitPendingRef.current = true;
          setPageNum(1);
        }
        setPdf(loaded);
      } catch (e) {
        if (!cancelled) setPdfError(e.message || "Couldn't open this PDF.");
      } finally {
        if (!cancelled) setPdfLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (loaded) loaded.destroy();
    };
  }, [open, activeDocId, base, pdfVersion]);

  useEffect(() => setPageInput(String(pageNum)), [pageNum]);

  const fitWidth = useCallback(async () => {
    if (!pdf || !viewerRef.current) return;
    const page = await pdf.getPage(pageNum);
    const base = page.getViewport({ scale: 1 });
    const avail = viewerInnerWidth(viewerRef.current);
    setScale(clamp(avail / base.width, MIN_SCALE, MAX_SCALE));
  }, [pdf, pageNum]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    (async () => {
      const page = await pdf.getPage(pageNum);
      if (cancelled) return;
      if (fitPendingRef.current) {
        fitPendingRef.current = false;
        const base = page.getViewport({ scale: 1 });
        const avail = viewerRef.current ? viewerInnerWidth(viewerRef.current) : 852;
        const fitted = clamp(avail / base.width, MIN_SCALE, MAX_SCALE);
        if (Math.abs(fitted - scale) > 0.001) return setScale(fitted); // re-runs this effect at the fitted scale
      }
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      setPageSize({ width: viewport.width, height: viewport.height });

      renderTaskRef.current?.cancel();
      const task = page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      renderTaskRef.current = task;
      try {
        await task.promise;
      } catch (e) {
        if (e?.name !== "RenderingCancelledException") console.error(e);
        return;
      }
      if (cancelled) return;

      // Selectable text layer, used by the "Select text" tool.
      const tl = textLayerRef.current;
      if (!tl) return;
      tl.innerHTML = "";
      tl.style.setProperty("--scale-factor", String(scale));
      const pdfjs = await loadPdfjs();
      const textContent = await page.getTextContent();
      if (cancelled) return;
      pdfjs.renderTextLayer({ textContentSource: textContent, container: tl, viewport, textDivs: [] });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, pageNum, scale]);

  function goToPage(n) {
    if (!pdf) return;
    setPageNum(clamp(n, 1, pdf.numPages));
    setSelectedMarkId(null);
    setSelectedImageId(null);
    viewerRef.current?.scrollTo({ top: 0 });
  }

  const zoomBy = (factor) => setScale((s) => clamp(Math.round(s * factor * 100) / 100, MIN_SCALE, MAX_SCALE));

  // Ctrl + mouse wheel (or trackpad pinch) zooms around the cursor. Registered natively with
  // passive: false so preventDefault() stops the browser's own page zoom.
  const zoomAnchorRef = useRef(null); // {fx, fy: page fraction under cursor, cx, cy: cursor in viewer px}
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !pdf) return;
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const page = pageRef.current;
      if (page) {
        const pr = page.getBoundingClientRect();
        const vr = viewer.getBoundingClientRect();
        if (pr.width && pr.height) {
          zoomAnchorRef.current = {
            fx: (e.clientX - pr.left) / pr.width,
            fy: (e.clientY - pr.top) / pr.height,
            cx: e.clientX - vr.left,
            cy: e.clientY - vr.top,
          };
        }
      }
      const delta = clamp(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY, -200, 200);
      const factor = Math.exp(-delta * 0.0025);
      setScale((s) => clamp(Math.round(s * factor * 1000) / 1000, MIN_SCALE, MAX_SCALE));
    };
    viewer.addEventListener("wheel", onWheel, { passive: false });
    return () => viewer.removeEventListener("wheel", onWheel);
  }, [pdf]);

  // After a wheel zoom re-sizes the page, scroll so the same spot stays under the cursor.
  useEffect(() => {
    const a = zoomAnchorRef.current;
    const viewer = viewerRef.current;
    const page = pageRef.current;
    if (!a || !viewer || !page) return;
    zoomAnchorRef.current = null;
    const pr = page.getBoundingClientRect();
    const vr = viewer.getBoundingClientRect();
    const targetX = pr.left - vr.left + a.fx * pr.width;
    const targetY = pr.top - vr.top + a.fy * pr.height;
    viewer.scrollLeft += targetX - a.cx;
    viewer.scrollTop += targetY - a.cy;
  }, [pageSize]);

  // Middle mouse button + drag pans the view. Handled in the capture phase so mark/label/image
  // handlers never see the middle-button press.
  const [panning, setPanning] = useState(false);
  function onViewerPointerDownCapture(e) {
    if (e.button !== 1 || !viewerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const viewer = viewerRef.current;
    const start = { x: e.clientX, y: e.clientY, left: viewer.scrollLeft, top: viewer.scrollTop };
    setPanning(true);
    const onMove = (ev) => {
      viewer.scrollLeft = start.left - (ev.clientX - start.x);
      viewer.scrollTop = start.top - (ev.clientY - start.y);
    };
    const onUp = () => {
      setPanning(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  // Blocks the browser's middle-click autoscroll cursor.
  function onViewerMouseDownCapture(e) {
    if (e.button === 1) e.preventDefault();
  }

  // ---- marks: creation, labels, deletion -------------------------------------

  /** Pointer position relative to the rendered page, in CSS px. */
  function pagePoint(e) {
    const r = pageRef.current.getBoundingClientRect();
    return { x: clamp(e.clientX - r.left, 0, r.width), y: clamp(e.clientY - r.top, 0, r.height) };
  }

  /** Adds a mark for the active item — or, with none picked, a plain box without a label. */
  function addMark(box, style = defaultStyle) {
    // The item's first mark gets the full "Qn: text" label (see fullLabelIds), later ones just "Qn".
    const info = activeQuestionId ? questionIndex.get(activeQuestionId) : null;
    const isFirst = !marks.some((m) => m.question_id === activeQuestionId);
    const labelChars = isFirst && info ? `${P}${info.num}: ${info.q.text}`.length : 3;
    const mark = {
      id: newMarkId(),
      question_id: activeQuestionId || "",
      page: pageNum,
      ...box,
      ...(activeQuestionId ? defaultLabelPos(box, style, labelChars) : { label_x: box.x + box.w / 2, label_y: box.y + box.h / 2 }),
      style: { ...style },
      ...(canEdit ? {} : { by_client: true }),
    };
    updateMarks((ms) => [...ms, mark]);
    setSelectedMarkId(mark.id);
  }

  function onOverlayPointerDown(e) {
    if (e.button !== 0 || tool !== "box") return;
    setSelectedMarkId(null);
    const p = pagePoint(e);
    // Locked images sit under the overlay: a click selects one, but a drag still
    // draws a box over it (for editors the click is resolved on pointer-up instead).
    setSelectedImageId(canDraw ? null : lockedImageAt(p)?.id ?? null);
    if (!canDraw) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrawing({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  }

  function onOverlayPointerMove(e) {
    if (!drawing) return;
    const p = pagePoint(e);
    setDrawing((d) => {
      if (!d) return d;
      if (defaultStyle.borderStyle !== "profile-pipe") return { ...d, x1: p.x, y1: p.y };
      // A pipe is round, so its box is kept square (and on the page).
      const sx = p.x < d.x0 ? -1 : 1;
      const sy = p.y < d.y0 ? -1 : 1;
      const side = Math.min(
        Math.max(Math.abs(p.x - d.x0), Math.abs(p.y - d.y0)),
        sx < 0 ? d.x0 : pageSize.width - d.x0,
        sy < 0 ? d.y0 : pageSize.height - d.y0
      );
      return { ...d, x1: d.x0 + sx * side, y1: d.y0 + sy * side };
    });
  }

  function onOverlayPointerUp() {
    if (!drawing) return;
    const { x0, y0, x1, y1 } = drawing;
    setDrawing(null);
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    if (w < MIN_BOX_PX || h < MIN_BOX_PX) {
      setSelectedImageId(lockedImageAt({ x: x1, y: y1 })?.id ?? null);
      return;
    }
    addMark({
      x: Math.min(x0, x1) / pageSize.width,
      y: Math.min(y0, y1) / pageSize.height,
      w: w / pageSize.width,
      h: h / pageSize.height,
    });
  }

  // "Select text" tool: when a selection in the text layer ends, cloud the
  // bounding box of everything selected.
  function onTextLayerMouseUp() {
    if (tool !== "text" || !canDraw) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    if (!activeQuestionId) {
      toast.error(kind.textNeedsItem);
      return;
    }
    const pr = pageRef.current.getBoundingClientRect();
    const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    sel.removeAllRanges();
    if (!rects.length) return;
    const pad = 4;
    const left = clamp(Math.min(...rects.map((r) => r.left)) - pr.left - pad, 0, pr.width);
    const top = clamp(Math.min(...rects.map((r) => r.top)) - pr.top - pad, 0, pr.height);
    const right = clamp(Math.max(...rects.map((r) => r.right)) - pr.left + pad, 0, pr.width);
    const bottom = clamp(Math.max(...rects.map((r) => r.bottom)) - pr.top + pad, 0, pr.height);
    if (right - left < MIN_BOX_PX || bottom - top < MIN_BOX_PX) return;
    addMark(
      { x: left / pr.width, y: top / pr.height, w: (right - left) / pr.width, h: (bottom - top) / pr.height },
      // Selected text gets a cloud around it, never a profile drawn over it.
      isProfileShape(defaultStyle.borderStyle) ? { ...defaultStyle, ...shapePatch(defaultStyle, "cloud") } : defaultStyle
    );
  }

  function onLabelPointerDown(e, mark) {
    e.stopPropagation();
    setSelectedMarkId(mark.id);
    focusQuestionFromMark(mark, e);
    if (!canEditMark(mark) || e.button !== 0) return;
    e.preventDefault();
    const p = pagePoint(e);
    labelDragRef.current = {
      id: mark.id,
      dx: mark.label_x * pageSize.width - p.x,
      dy: mark.label_y * pageSize.height - p.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onLabelPointerMove(e) {
    const drag = labelDragRef.current;
    if (!drag) return;
    const p = pagePoint(e);
    const lx = clamp((p.x + drag.dx) / pageSize.width, 0, 1);
    const ly = clamp((p.y + drag.dy) / pageSize.height, 0, 1);
    drag.moved = true;
    // Local-only while dragging; saved once on release.
    const next = marksRef.current.map((m) => (m.id === drag.id ? { ...m, label_x: lx, label_y: ly } : m));
    marksRef.current = next;
    setMarks(next);
  }

  function endLabelDrag() {
    const drag = labelDragRef.current;
    labelDragRef.current = null;
    if (drag?.moved) updateMarks((ms) => ms);
  }

  // Label resize: the corner handle sets an explicit box size (label_w / label_h,
  // page fractions). The label stays anchored per its labelSide, so a centered
  // label grows both ways (×2) and one anchored on the right grows leftward (×-1).
  function onLabelResizePointerDown(e, mark, side) {
    e.stopPropagation();
    if (!canEditMark(mark) || e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget.parentElement; // the label
    labelResizeRef.current = {
      id: mark.id,
      start: pagePoint(e),
      w: el.offsetWidth,
      h: el.offsetHeight,
      fx: side === "right" ? -1 : side === "left" ? 1 : 2,
      fy: side === "bottom" ? -1 : side === "top" ? 1 : 2,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onLabelResizePointerMove(e) {
    const drag = labelResizeRef.current;
    if (!drag) return;
    const p = pagePoint(e);
    const w = Math.max(24, drag.w + (p.x - drag.start.x) * drag.fx);
    const h = Math.max(14, drag.h + (p.y - drag.start.y) * drag.fy);
    drag.moved = true;
    const next = marksRef.current.map((m) =>
      m.id === drag.id ? { ...m, label_w: clamp(w / pageSize.width, 0, 1), label_h: clamp(h / pageSize.height, 0, 1) } : m
    );
    marksRef.current = next;
    setMarks(next);
  }

  function endLabelResize() {
    const drag = labelResizeRef.current;
    labelResizeRef.current = null;
    if (drag?.moved) updateMarks((ms) => ms);
  }

  /** Back to the label's automatic (fit-to-text) size. */
  function resetLabelSize(id) {
    if (!canEditMark(marksRef.current.find((m) => m.id === id))) return;
    updateMarks((ms) => ms.map((m) => (m.id === id ? { ...m, label_w: null, label_h: null } : m)));
  }

  // Dragging a mark's box moves it. Its label stays put (the line follows the box), and
  // extra leader lines ending inside the box, from any mark on the page, move along with it.
  function onBoxPointerDown(e, mark) {
    if (!canEditMark(mark) || tool !== "box" || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const EPS = 1e-6; // a line joined right on the border still counts
    const inside = (l) =>
      l.x >= mark.x - EPS && l.x <= mark.x + mark.w + EPS && l.y >= mark.y - EPS && l.y <= mark.y + mark.h + EPS;
    const attached = new Map(); // mark id → its lines, with `follow` on those that end in this box
    for (const m of marksRef.current) {
      if (m.page === mark.page && canEditMark(m) && m.lines?.some(inside)) attached.set(m.id, m.lines.map((l) => ({ ...l, follow: inside(l) })));
    }
    boxDragRef.current = { mark, attached, start: pagePoint(e), moved: false };
  }

  function onBoxPointerMove(e) {
    const drag = boxDragRef.current;
    if (!drag) return;
    const p = pagePoint(e);
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 3) return; // still a click
    drag.moved = true;
    const o = drag.mark;
    const x = clamp(o.x + (p.x - drag.start.x) / pageSize.width, 0, Math.max(0, 1 - o.w));
    const y = clamp(o.y + (p.y - drag.start.y) / pageSize.height, 0, Math.max(0, 1 - o.h));
    // Local-only while dragging; saved once on release.
    const next = marksRef.current.map((m) => {
      const lines = drag.attached
        .get(m.id)
        ?.map(({ follow, ...l }) => (follow ? { ...l, x: clamp(l.x + x - o.x, 0, 1), y: clamp(l.y + y - o.y, 0, 1) } : l));
      const moved = lines ? { ...m, lines } : m;
      if (m.id !== o.id) return moved;
      return { ...moved, x, y, ...(m.question_id ? {} : { label_x: x + o.w / 2, label_y: y + o.h / 2 }) };
    });
    marksRef.current = next;
    setMarks(next);
  }

  function endBoxDrag() {
    const drag = boxDragRef.current;
    boxDragRef.current = null;
    if (drag?.moved) updateMarks((ms) => ms);
  }

  /**
   * The nearest end or bend of another leader line on the page within SNAP_PX of `p`
   * (page px), so lines brought together meet at exactly the same point: { fx, fy,
   * autoEndOf } or null. With no such point near, a line's end joins the nearest spot
   * along another line instead (bends don't, so a line can be bent past others). `drag` (as in lineDragRef) is the point being moved, if any.
   */
  function snapPoint(p, drag = null) {
    const { width: pw, height: ph } = pageSize;
    const points = [];
    const segments = [];
    let own = null; // the dragged line's other point — joining it would fold the line onto itself
    let box = null; // the main line's end has to stay in its box
    for (const m of marksRef.current) {
      if (m.page !== pageNum) continue;
      const s = markStyle(m);
      const main = leaderLine(m, s, pw, ph);
      const lines = [
        ...(main.end ? [{ line: null, start: main.label, end: main.end, bend: main.bend }] : []),
        ...extraLeaderLines(m, s, pw, ph).map((l, line) => ({ line, start: l.start, end: l.end, bend: l.bend })),
      ];
      for (const { line, start, end, bend } of lines) {
        if (drag && m.id === drag.id && line === drag.line) {
          own = drag.kind === "end" ? bend : end;
          if (line == null && drag.kind === "end") box = [m.x * pw, m.y * ph, (m.x + m.w) * pw, (m.y + m.h) * ph];
          continue;
        }
        points.push({ at: end, autoEndOf: line == null && m.line_end_x == null ? m.id : null });
        if (bend) points.push({ at: bend, autoEndOf: null });
        if (bend) segments.push([start, bend], [bend, end]);
        else segments.push([start, end]);
      }
    }
    const nearest = (candidates) => {
      let best = null;
      let bestDist = SNAP_PX;
      for (const pt of candidates) {
        const [x, y] = pt.at;
        const dist = Math.hypot(x - p.x, y - p.y);
        if (dist > bestDist || (dist === bestDist && best)) continue;
        if (own && Math.hypot(x - own[0], y - own[1]) < 1) continue;
        if (box && (x < box[0] - 0.5 || x > box[2] + 0.5 || y < box[1] - 0.5 || y > box[3] + 0.5)) continue;
        best = { fx: x / pw, fy: y / ph, autoEndOf: pt.autoEndOf };
        bestDist = dist;
      }
      return best;
    };
    const joint = nearest(points);
    if (joint || drag?.kind === "bend") return joint;
    return nearest(
      segments.map(([a, b]) => {
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const t = clamp(((p.x - a[0]) * dx + (p.y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        return { at: [a[0] + dx * t, a[1] + dy * t], autoEndOf: null };
      })
    );
  }

  /** Fixes an automatic line end where it is, so a line joined to it stays joined when the label moves. */
  function pinLineEnd(ms, snap) {
    if (!snap?.autoEndOf || !canEditMark(ms.find((m) => m.id === snap.autoEndOf))) return ms;
    return ms.map((m) =>
      m.id === snap.autoEndOf
        ? { ...m, line_end_x: clamp((snap.fx - m.x) / m.w, 0, 1), line_end_y: clamp((snap.fy - m.y) / m.h, 0, 1) }
        : m
    );
  }

  // Leader-line handles: "end" moves where the line meets the box (stored
  // relative to the box, kept inside it); "bend" adds/moves an elbow point.
  // `line` is the index of an extra leader line (mark.lines), whose end goes anywhere.
  function onLineHandlePointerDown(e, mark, kind, line = null) {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    lineDragRef.current = { id: mark.id, kind, line, moved: false };
  }

  function onLineHandlePointerMove(e) {
    const drag = lineDragRef.current;
    if (!drag) return;
    const p = pagePoint(e);
    const snap = e.altKey ? null : snapPoint(p, drag); // Alt: place freely
    drag.snap = snap;
    setSnapAt(snap);
    const fx = snap ? snap.fx : p.x / pageSize.width;
    const fy = snap ? snap.fy : p.y / pageSize.height;
    const next = marksRef.current.map((m) => {
      if (m.id !== drag.id) return m;
      if (drag.line != null) {
        const patch = drag.kind === "end" ? { x: fx, y: fy } : { bend_x: fx, bend_y: fy };
        return { ...m, lines: (m.lines || []).map((l, i) => (i === drag.line ? { ...l, ...patch } : l)) };
      }
      if (drag.kind === "end") {
        return { ...m, line_end_x: clamp((fx - m.x) / m.w, 0, 1), line_end_y: clamp((fy - m.y) / m.h, 0, 1) };
      }
      return { ...m, line_bend_x: fx, line_bend_y: fy };
    });
    drag.moved = true;
    marksRef.current = next;
    setMarks(next);
  }

  function endLineHandleDrag() {
    const drag = lineDragRef.current;
    lineDragRef.current = null;
    setSnapAt(null);
    if (drag?.moved) updateMarks((ms) => pinLineEnd(ms, drag.snap));
  }

  /** Clears a dragged line end and/or bend, back to the style's automatic line. */
  function resetLine(id, { end = false, bend = false } = {}) {
    if (!canEditMark(marksRef.current.find((m) => m.id === id))) return;
    updateMarks((ms) =>
      ms.map((m) =>
        m.id !== id
          ? m
          : {
              ...m,
              ...(end ? { line_end_x: null, line_end_y: null } : {}),
              ...(bend ? { line_bend_x: null, line_bend_y: null } : {}),
            }
      )
    );
  }

  /** Changes a mark's list of extra leader lines and saves. */
  function updateLines(id, updater) {
    if (!canEditMark(marksRef.current.find((m) => m.id === id))) return;
    updateMarks((ms) => ms.map((m) => (m.id === id ? { ...m, lines: updater(m.lines || []) } : m)));
  }

  // While "Add leader line" is on, the next click anywhere on the page — other marks,
  // labels and images included, hence the capture phase — is where the new line ends.
  function onPagePointerDownCapture(e) {
    if (!addingLine || !selectedMarkId || e.button !== 0 || e.target.closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pagePoint(e);
    const snap = e.altKey ? null : snapPoint(p);
    const line = { x: snap ? snap.fx : p.x / pageSize.width, y: snap ? snap.fy : p.y / pageSize.height, bend_x: null, bend_y: null };
    updateMarks((ms) => pinLineEnd(ms, snap).map((m) => (m.id === selectedMarkId ? { ...m, lines: [...(m.lines || []), line] } : m)));
    setAddingLine(false);
  }

  useEffect(() => setAddingLine(false), [selectedMarkId]);
  useEffect(() => setSnapAt(null), [addingLine, pageNum]);

  const removeMark = useCallback(
    (id) => {
      updateMarks((ms) => ms.filter((m) => m.id !== id));
      setSelectedMarkId((cur) => (cur === id ? null : cur));
    },
    [updateMarks]
  );

  // ---- images: paste/drop, move, resize, lock --------------------------------

  // Selecting a mark (from anywhere — label, line, sidebar chip) drops the image selection.
  useEffect(() => {
    if (selectedMarkId) setSelectedImageId(null);
  }, [selectedMarkId]);

  // Selecting anything else (or changing page) ends typing in a text note.
  useEffect(() => {
    if (editingNoteId && selectedImageId !== editingNoteId) finishNoteEdit(editingNoteId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedImageId]);

  /** The topmost locked image on this page under a page-px point. */
  function lockedImageAt(p) {
    const { width: pw, height: ph } = pageSize;
    for (let i = images.length - 1; i >= 0; i--) {
      const im = images[i];
      if (im.page !== pageNum || !im.locked) continue;
      if (p.x >= im.x * pw && p.x <= (im.x + im.w) * pw && p.y >= im.y * ph && p.y <= (im.y + im.h) * ph) return im;
    }
    return null;
  }

  /** Center of the part of the page currently scrolled into view, in page px. */
  function visiblePageCenter() {
    const vr = viewerRef.current?.getBoundingClientRect();
    const pr = pageRef.current?.getBoundingClientRect();
    if (!vr || !pr) return { x: pageSize.width / 2, y: pageSize.height / 2 };
    const left = Math.max(vr.left, pr.left);
    const right = Math.min(vr.right, pr.right);
    const top = Math.max(vr.top, pr.top);
    const bottom = Math.min(vr.bottom, pr.bottom);
    if (right <= left || bottom <= top) return { x: pr.width / 2, y: pr.height / 2 };
    return { x: (left + right) / 2 - pr.left, y: (top + bottom) / 2 - pr.top };
  }

  /** Uploads image files and places them on the current page, centered on `at` (page px) or the visible area. */
  async function placeImages(files, at) {
    const imgs = files.filter(isImageFile);
    if (!imgs.length || !(canEdit || isClient)) return;
    if (!pdf) {
      if (canEdit) return uploadFiles(imgs); // nothing open: attach the images as their own sheets
      toast.error("Open a drawing first, then paste the image onto it.");
      return;
    }
    if (!pageSize.width) {
      toast.error("The page is still loading — try again in a moment.");
      return;
    }
    const docId = activeDocId;
    const page = pageNum;
    const { width: pw, height: ph } = pageSize;
    const center = at || visiblePageCenter();
    setPlacingImage(true);
    try {
      const placed = [];
      for (const [i, f] of imgs.entries()) {
        const natural = await imageNaturalSize(f);
        const fd = new FormData();
        fd.append("image", f, f.name || "pasted.png");
        const res = await api.post(canEdit ? `${base}/markups/${docId}/images` : `${clientBase}/markups/${docId}/client-images`, fd);
        // Actual size at the current zoom, shrunk to fit within 40% of the page.
        const fit = Math.min(scale, (pw * 0.4) / natural.w, (ph * 0.4) / natural.h);
        const w = Math.max(MIN_IMAGE_PX, natural.w * fit);
        const h = Math.max(MIN_IMAGE_PX, natural.h * fit);
        const x = clamp(center.x + i * 20 - w / 2, 0, Math.max(0, pw - w));
        const y = clamp(center.y + i * 20 - h / 2, 0, Math.max(0, ph - h));
        placed.push({ id: newMarkId(), filename: res.filename, page, x: x / pw, y: y / ph, w: w / pw, h: h / ph, locked: false, by_client: !canEdit, ...addedNow() });
      }
      if (activeDocIdRef.current !== docId) return; // switched PDFs mid-upload
      updateImages((ims) => [...ims, ...placed]);
      setSelectedMarkId(null);
      setSelectedImageId(placed[placed.length - 1].id);
    } catch (e) {
      toast.error(`Couldn't add image: ${e.message}`);
    } finally {
      setPlacingImage(false);
      if (imageFileInputRef.current) imageFileInputRef.current.value = "";
    }
  }
  placeImagesRef.current = placeImages;

  /** Who/when for an item placed now — shown until the save comes back; the server records its own (markupRoutes.js withAuthorship). */
  function addedNow() {
    return { added_by: user?.username || "", added_at: new Date().toISOString() };
  }

  /** Adds an empty text note in the middle of the visible part of the page and starts typing in it. */
  function addTextNote() {
    if (!(canEdit || isClient) || !pdf || !pageSize.width) return;
    const { width: pw, height: ph } = pageSize;
    const w = Math.min(pw * 0.9, Math.max(160, pw * 0.25));
    const h = Math.max(MIN_IMAGE_PX, (NOTE_DEFAULT_FONT * pw) / 1000 * 2.2);
    const c = visiblePageCenter();
    const note = {
      id: newMarkId(),
      kind: "text",
      text: "",
      font_size: NOTE_DEFAULT_FONT,
      filename: "",
      page: pageNum,
      x: clamp(c.x - w / 2, 0, Math.max(0, pw - w)) / pw,
      y: clamp(c.y - h / 2, 0, Math.max(0, ph - h)) / ph,
      w: w / pw,
      h: h / ph,
      locked: false,
      by_client: !canEdit,
      question_id: activeQuestionId || "",
      ...addedNow(),
    };
    updateImages((ims) => [...ims, note]);
    setSelectedMarkId(null);
    setSelectedImageId(note.id);
    setEditingNoteId(note.id);
  }

  /** Changes a text note's words or size (autosaved like any move). */
  function updateNote(id, patch) {
    updateImages((ims) => ims.map((im) => (im.id === id ? { ...im, ...patch } : im)));
  }

  /** Done typing in a note: one left empty is removed rather than kept as a blank box. */
  function finishNoteEdit(id) {
    setEditingNoteId((cur) => (cur === id ? null : cur));
    const note = imagesRef.current.find((im) => im.id === id);
    if (note && isTextNote(note) && !note.text.trim()) removeImage(id);
  }

  // Ctrl+V an image (screenshot, copied picture) onto the current page.
  useEffect(() => {
    if (!open || approveOpen || (!canEdit && !isClient)) return;
    function onPaste(e) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
      const files = clipboardImages(e);
      if (!files.length) return;
      e.preventDefault();
      placeImagesRef.current?.(files, null);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, approveOpen, canEdit, isClient]);

  function onViewerDragOver(e) {
    if (!(canEdit || isClient) || ![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault();
    setViewerDragOver(true);
  }

  // Dropping images on the viewer places them where they land; dropped PDFs upload as usual.
  function onViewerDrop(e) {
    if (!(canEdit || isClient)) return;
    e.preventDefault();
    setViewerDragOver(false);
    const files = [...(e.dataTransfer?.files || [])];
    if (!canEdit) {
      // Client: only images, placed where they land.
      const imgs = files.filter(isImageFile);
      if (imgs.length < files.length) toast.error("Only images can be added to the drawing.");
      if (imgs.length) placeImages(imgs, pdf && pageRef.current ? pagePoint(e) : null);
      return;
    }
    const imgs = files.filter(isImageFile);
    if (imgs.length && pdf) placeImages(imgs, pageRef.current ? pagePoint(e) : null);
    const rest = files.filter((f) => !imgs.includes(f));
    const toUpload = pdf ? rest : files;
    if (toUpload.length) uploadFiles(toUpload);
  }

  function onImagePointerDown(e, im, handle = "move") {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedMarkId(null);
    setSelectedImageId(im.id);
    if (!canMoveImage(im) || im.locked) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { width: pw, height: ph } = pageSize;
    imageDragRef.current = {
      id: im.id,
      handle,
      free: isTextNote(im), // a text note's corners resize freely — its text just rewraps
      start: pagePoint(e),
      // A text note grows past its saved height to fit its text, so resizing starts from what's shown.
      orig: { x: im.x * pw, y: im.y * ph, w: im.w * pw, h: Math.max(im.h * ph, (isTextNote(im) && e.currentTarget.closest(".rfi-mk-img")?.offsetHeight) || 0) },
      moved: false,
    };
  }

  // Body drag moves; corner handles scale keeping the aspect ratio (Shift: free); edge handles stretch.
  function onImagePointerMove(e) {
    const drag = imageDragRef.current;
    if (!drag) return;
    const { width: pw, height: ph } = pageSize;
    const p = pagePoint(e);
    const dx = p.x - drag.start.x;
    const dy = p.y - drag.start.y;
    const o = drag.orig;
    let { x, y, w, h } = o;
    if (drag.handle === "move") {
      x = clamp(o.x + dx, 0, Math.max(0, pw - o.w));
      y = clamp(o.y + dy, 0, Math.max(0, ph - o.h));
    } else {
      const hz = drag.handle.includes("e") ? 1 : drag.handle.includes("w") ? -1 : 0;
      const vt = drag.handle.includes("s") ? 1 : drag.handle.includes("n") ? -1 : 0;
      if (hz && vt && !e.shiftKey && !drag.free) {
        const s = Math.max(MIN_IMAGE_PX / Math.min(o.w, o.h), 1 + ((hz * dx) / o.w + (vt * dy) / o.h) / 2);
        w = o.w * s;
        h = o.h * s;
      } else {
        if (hz) w = Math.max(MIN_IMAGE_PX, o.w + hz * dx);
        if (vt) h = Math.max(MIN_IMAGE_PX, o.h + vt * dy);
      }
      w = Math.min(w, pw);
      h = Math.min(h, ph);
      if (hz < 0) x = o.x + o.w - w;
      if (vt < 0) y = o.y + o.h - h;
    }
    drag.moved = true;
    // Local-only while dragging; saved once on release.
    const next = imagesRef.current.map((im) =>
      im.id === drag.id ? { ...im, x: clamp(x / pw, 0, 1), y: clamp(y / ph, 0, 1), w: w / pw, h: h / ph } : im
    );
    imagesRef.current = next;
    setImages(next);
  }

  // ---- image → question lines: dragging their ends / bend (saved on the image, see imageLink) ----

  const linkDragRef = useRef(null);
  const LINK_FIELDS = { start: ["link_start_x", "link_start_y"], end: ["link_end_x", "link_end_y"], bend: ["link_bend_x", "link_bend_y"] };

  function onLinkPointerDown(e, im, part, link) {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedMarkId(null);
    setSelectedImageId(im.id);
    if (!canMoveImage(im)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    linkDragRef.current = { id: im.id, part, img: link.img, box: link.box, moved: false };
  }

  function onLinkPointerMove(e) {
    const drag = linkDragRef.current;
    if (!drag) return;
    const { width: pw, height: ph } = pageSize;
    const p = pagePoint(e);
    // The ends stay on their image / label box (0–1 of it); the bend is anywhere on the page.
    const rel = (r) => [clamp((p.x - r.x) / (r.w || 1), 0, 1), clamp((p.y - r.y) / (r.h || 1), 0, 1)];
    const [vx, vy] = drag.part === "bend" ? [p.x / pw, p.y / ph] : rel(drag.part === "start" ? drag.img : drag.box);
    const [kx, ky] = LINK_FIELDS[drag.part];
    drag.moved = true;
    const next = imagesRef.current.map((im) => (im.id === drag.id ? { ...im, [kx]: vx, [ky]: vy } : im));
    imagesRef.current = next;
    setImages(next);
  }

  function endLinkDrag() {
    const drag = linkDragRef.current;
    linkDragRef.current = null;
    if (drag?.moved) updateImages((ims) => ims);
  }

  /** Double-click a line handle: that point goes back to automatic. */
  function resetLinkPoint(id, part) {
    const [kx, ky] = LINK_FIELDS[part];
    updateImages((ims) => ims.map((im) => (im.id === id ? { ...im, [kx]: null, [ky]: null } : im)));
  }

  function endImageDrag() {
    const drag = imageDragRef.current;
    imageDragRef.current = null;
    if (drag?.moved) updateImages((ims) => ims);
  }

  // ---- page-details stamp (kind.pageStamp) ----------------------------------

  /** Sets (or with `pos` null, clears back to the default top-right spot) the open page's stamp position and saves. */
  function setPageStamp(pos) {
    const others = stampsRef.current.filter((s) => s.page !== pageNum);
    const next = pos ? [...others, { page: pageNum, x: pos.x, y: pos.y }] : others;
    stampsRef.current = next;
    setStamps(next);
    scheduleSave();
  }

  function onStampPointerDown(e) {
    if (e.button !== 0 || !canEdit) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const el = e.currentTarget;
    stampDragRef.current = {
      start: pagePoint(e),
      orig: { left: el.offsetLeft, top: el.offsetTop },
      size: { w: el.offsetWidth, h: el.offsetHeight },
      moved: false,
    };
  }

  function onStampPointerMove(e) {
    const drag = stampDragRef.current;
    if (!drag) return;
    const p = pagePoint(e);
    const left = clamp(drag.orig.left + p.x - drag.start.x, 0, Math.max(0, pageSize.width - drag.size.w));
    const top = clamp(drag.orig.top + p.y - drag.start.y, 0, Math.max(0, pageSize.height - drag.size.h));
    drag.moved = true;
    drag.pos = { left, top };
    setStampDragPos(drag.pos); // local while dragging; saved once on release
  }

  function endStampDrag() {
    const drag = stampDragRef.current;
    stampDragRef.current = null;
    setStampDragPos(null);
    if (drag?.moved && pageSize.width) setPageStamp({ x: drag.pos.left / pageSize.width, y: drag.pos.top / pageSize.height });
  }

  function toggleImageLock(id) {
    updateImages((ims) => ims.map((im) => (im.id === id ? { ...im, locked: !im.locked } : im)));
  }

  /** Connects a placed image to a question/point (a line runs to its nearest mark on the page); "" disconnects it. */
  function linkImage(id, questionId) {
    const im = imagesRef.current.find((x) => x.id === id);
    if (!im) return;
    // A different question has its own label: the line's dragged end and bend start over.
    const reset = { link_end_x: null, link_end_y: null, link_bend_x: null, link_bend_y: null };
    updateImages((ims) => ims.map((x) => (x.id === id ? { ...x, question_id: questionId, ...(x.question_id !== questionId ? reset : {}) } : x)));
    if (questionId && !marksRef.current.some((m) => m.page === im.page && m.question_id === questionId)) {
      const num = questionIndex.get(questionId)?.num;
      toast.info(`${P}${num} has no label on this page, so no line is drawn — the image is tagged ${P}${num}.`);
    }
  }

  function removeImage(id) {
    updateImages((ims) => ims.filter((im) => im.id !== id));
    setSelectedImageId((cur) => (cur === id ? null : cur));
    setEditingNoteId((cur) => (cur === id ? null : cur));
  }

  // ---- styling ---------------------------------------------------------------

  const selectedMark = marks.find((m) => m.id === selectedMarkId) || null;
  const canAddLine = !!selectedMark && canEditMark(selectedMark) && selectedMark.page === pageNum && markStyle(selectedMark).lineStyle !== "none";

  /** Style panel edits: the selected mark's style, or the default for new marks when none is selected. */
  function changeStyle(patch) {
    if (selectedMark) {
      // Picking a "Meets box at" option replaces any dragged line end.
      // (On a staff mark a client can only restyle — the line's geometry stays as staff placed it.)
      const clearEnd = patch.boxAnchor && canEditMark(selectedMark) ? { line_end_x: null, line_end_y: null } : {};
      updateMarks((ms) =>
        ms.map((m) => (m.id === selectedMark.id ? { ...m, ...clearEnd, style: { ...markStyle(m), ...patch } } : m))
      );
    } else {
      setDefaultStyle((s) => {
        const next = { ...s, ...patch };
        storeDefaultStyle(next);
        return next;
      });
    }
  }

  function resetStyle() {
    if (selectedMark) updateMarks((ms) => ms.map((m) => (m.id === selectedMark.id ? { ...m, style: { ...DEFAULT_MARK_STYLE } } : m)));
    else {
      setDefaultStyle({ ...DEFAULT_MARK_STYLE });
      storeDefaultStyle(DEFAULT_MARK_STYLE);
    }
  }

  function applyStyleTo(predicate) {
    const style = selectedMark ? markStyle(selectedMark) : defaultStyle;
    updateMarks((ms) => ms.map((m) => (predicate(m) ? { ...m, style: { ...style } } : m)));
  }

  function jumpToMark(mark) {
    setActiveQuestionId(mark.question_id || null);
    if (mark.page !== pageNum) goToPage(mark.page);
    setSelectedMarkId(mark.id);
    setScrollTargetId(mark.id);
  }

  // Picking a question highlights its marks; if none are on this page, jump to the first one.
  function toggleQuestion(qId) {
    setDrawingPickedId(null);
    if (qId === activeQuestionId) {
      setActiveQuestionId(null);
      return;
    }
    setActiveQuestionId(qId);
    const qMarks = marksByQuestion.get(qId) || [];
    const target = qMarks.find((m) => m.page === pageNum) || qMarks[0];
    if (!target) return;
    if (target.page !== pageNum) goToPage(target.page);
    setScrollTargetId(target.id);
  }

  /** Client login: clicking a question's box or label on the drawing highlights that question and,
   * if the client can answer it, opens the answer popup next to the click. Submitting there
   * updates the question's answer in the sidebar. */
  function focusQuestionFromMark(mark, e) {
    if (!mark.question_id) return;
    if (!isClient) {
      if (!isAdmin || !kind.hasResponses || !questionIndex.has(mark.question_id)) return;
      setActiveQuestionId(mark.question_id);
      setListOpen(true);
      openAdminAnswer(mark.question_id, false);
      requestAnimationFrame(() =>
        document.getElementById(`rfi-mk-q-${mark.question_id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
      );
      return;
    }
    const info = questionIndex.get(mark.question_id);
    if (!info) return;
    setActiveQuestionId(mark.question_id);
    setDrawingPickedId(mark.question_id);
    if (info.q.can_answer) setAnswerPopup({ qid: mark.question_id, x: e.clientX, y: e.clientY });
    requestAnimationFrame(() =>
      document.getElementById(`rfi-mk-q-${mark.question_id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    );
  }

  function closeAnswerPopup(discard) {
    if (discard && answerPopup) dropClientDraft(answerPopup.qid);
    setAnswerPopup(null);
  }

  // The answer popup closes on a click outside it (what was typed is kept as a draft).
  useEffect(() => {
    if (!answerPopup) return;
    const onDown = (e) => {
      if (answerPopupRef.current && !answerPopupRef.current.contains(e.target)) setAnswerPopup(null);
    };
    // Deferred so the click that opened it doesn't close it straight away.
    const t = setTimeout(() => document.addEventListener("pointerdown", onDown, true));
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [answerPopup]);

  // Scroll the viewer so a jumped-to mark is in view once its page has laid out.
  useEffect(() => {
    const { width: pw, height: ph } = pageSize;
    if (!scrollTargetId || !pw || !ph) return;
    const m = marks.find((x) => x.id === scrollTargetId);
    if (!m || m.page !== pageNum) return;
    const viewer = viewerRef.current;
    const page = pageRef.current;
    if (viewer && page) {
      const vr = viewer.getBoundingClientRect();
      const pr = page.getBoundingClientRect();
      const top = Math.min(m.y, m.label_y ?? m.y) * ph;
      const left = Math.min(m.x, m.label_x ?? m.x) * pw;
      viewer.scrollTo({
        top: Math.max(0, viewer.scrollTop + pr.top - vr.top + top - 60),
        left: Math.max(0, viewer.scrollLeft + pr.left - vr.left + left - 40),
        behavior: "smooth",
      });
    }
    setScrollTargetId(null);
  }, [scrollTargetId, pageNum, pageSize, marks]);

  // Esc deselects the selected mark/image, otherwise closes the workspace (even from a focused
  // field); Delete removes the selected mark, or the selected image unless it's locked.
  // Q (Bluebeam's Callout key) starts / cancels adding a leader line to the selected mark.
  useEffect(() => {
    if (!open || approveOpen) return;
    function onKey(e) {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (addingLine) {
          setAddingLine(false);
        } else if (selectedMarkId || selectedImageId) {
          setSelectedMarkId(null);
          setSelectedImageId(null);
        } else {
          if (typing) document.activeElement.blur(); // commits e.g. the page-number field before closing
          handleClose();
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && (canEdit || isClient) && !typing) {
        const img = selectedImageId ? imagesRef.current.find((im) => im.id === selectedImageId) : null;
        if (selectedMarkId && canEditMark(marksRef.current.find((m) => m.id === selectedMarkId))) {
          e.preventDefault();
          removeMark(selectedMarkId);
        } else if (img && !img.locked && (canEdit || img.by_client)) {
          e.preventDefault();
          removeImage(selectedImageId);
        }
      } else if (e.key.toLowerCase() === "q" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && canAddLine) {
        // Sliders and color pickers keep focus after use but take no text, so the key still works there.
        const el = document.activeElement;
        if ((typing && !/^(range|color)$/.test(el.type)) || el?.isContentEditable) return;
        e.preventDefault();
        setAddingLine((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, approveOpen, selectedMarkId, selectedImageId, addingLine, canAddLine, canEdit, isClient, removeMark, unsentAnswers]);

  async function handleClose() {
    if (unsentAnswers && !window.confirm("Close without saving your draft? What you typed will be lost.")) return;
    await flushSave();
    onClose();
  }

  // Which mark of each question gets the full "Qn: text" label — its first in reading order.
  const fullLabelIds = useMemo(() => fullLabelMarkIds(marks), [marks]);

  const marksByQuestion = useMemo(() => {
    const g = new Map();
    for (const m of [...marks].sort((a, b) => a.page - b.page || a.y - b.y)) {
      if (!g.has(m.question_id)) g.set(m.question_id, []);
      g.get(m.question_id).push(m);
    }
    return g;
  }, [marks]);
  const plainMarks = marksByQuestion.get("") || NO_ITEMS; // boxes drawn without picking a question/point
  const orphanMarks = marks.filter((m) => m.question_id && !questionIndex.has(m.question_id));
  const pageMarks = marks.filter((m) => m.page === pageNum);
  const pageImages = images.filter((im) => im.page === pageNum);
  const selectedImage = pageImages.find((im) => im.id === selectedImageId) || null;

  if (!open || !record) return null;

  // ---- render ----------------------------------------------------------------

  const { width: pw, height: ph } = pageSize;
  const unit = pw / 1000; // style sizes are px at a 1000px-wide page (see RfiMarkStylePanel)
  const activeQ = activeQuestionId ? questionIndex.get(activeQuestionId) : null;
  const selectedQ = selectedMark ? questionIndex.get(selectedMark.question_id) : null;

  const hint = isClient
    ? selectedImage && isTextNote(selectedImage) && canMoveImage(selectedImage)
      ? "Drag the note to move it, or its handles to resize it. Double-click it (or use the pencil) to change the text; A− / A+ change its size."
      : addingLine
      ? "Click where the new leader line should end. Press Esc to cancel."
      : tool === "pan"
      ? "Drag to move around the drawing. Choose Draw box to mark it up."
      : tool === "text" && activeQ
      ? `Select text on the drawing to cloud it for ${P}${activeQ.num}.`
      : tool === "text"
      ? kind.textNeedsItem
      : activeQ
      ? `Drag on the drawing to draw a box for ${P}${activeQ.num} — or click its mark to answer it.`
      : "Pick a question on the left to see where it applies and answer it, or drag on the drawing to draw a box. Paste (Ctrl+V) or drop an image, or use Add text, to add to the drawing."
    : !canEdit
    ? "View only — you don't have permission to edit markups."
    : addingLine
    ? "Click where the new leader line should end. Press Esc to cancel."
    : selectedImage && isTextNote(selectedImage) && !selectedImage.locked
    ? `Drag the note to move it, or its handles to resize it.${canEditNoteText(selectedImage) ? " Double-click it (or use the pencil) to change the text; A− / A+ change its size." : ""}`
    : selectedImage && !selectedImage.locked
    ? "Drag the image to move it, or its handles to resize (hold Shift on a corner to stretch). Lock it to keep it in place and draw marks over it."
    : tool === "pan"
    ? `Drag to move around the drawing. Choose Draw box, or pick a ${kind.noun}, to mark it up.`
    : !activeQ && tool === "text"
    ? kind.textNeedsItem
    : !activeQ
    ? `${kind.hintPick} Paste (Ctrl+V) or drop an image, or use Add text, to add to the page.`
    : tool === "box"
    ? kind.hintBox(`${P}${activeQ.num}`)
    : kind.hintText(`${P}${activeQ.num}`);

  const workspace = (
    <div className="rfi-mk-backdrop" role="dialog" aria-modal="true" aria-label={`Mark up: ${kind.title(record)}`}>
      <div className="rfi-mk-shell">
        {/* Header */}
        <div className="rfi-mk-header">
          <div className="co-modal-header-icon co-modal-header-icon-amber">
            <i className="bi bi-pencil-square" />
          </div>
          <div className="rfi-mk-header-title">
            <div className="co-modal-title">Mark Up — {kind.title(record)}</div>
            <div className="co-modal-subtitle">
              <span className="rfi-type-pill">{kind.pill(record)}</span> {kind.subtitle}
            </div>
          </div>
          <span className={`rfi-mk-save rfi-mk-save-${saveState}`} aria-live="polite">
            {saveState === "saving" && (
              <>
                <span className="spinner-border spinner-border-sm" /> Saving…
              </>
            )}
            {saveState === "saved" && (
              <>
                <i className="bi bi-check2-circle" /> Saved
              </>
            )}
            {saveState === "error" && (
              <button type="button" className="btn btn-link btn-sm p-0 text-danger" onClick={() => updateMarks((ms) => ms)}>
                <i className="bi bi-exclamation-triangle" /> Not saved — retry
              </button>
            )}
          </span>
          {activeDoc && (
            <div className="rfi-mk-header-actions">
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    onClick={() => imageFileInputRef.current?.click()}
                    disabled={!pdf || placingImage}
                    title="Add an image to this page — you can also paste (Ctrl+V) or drag one onto the page"
                  >
                    {placingImage ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-image" />} Image
                  </button>
                  <input
                    ref={imageFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    multiple
                    hidden
                    onChange={(e) => placeImages([...(e.target.files || [])], null)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    onClick={() => appendInputRef.current?.click()}
                    disabled={!pdf || appending}
                    title="Add the pages of another PDF, or an image as a page, to the end of this one"
                  >
                    {appending ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-file-earmark-plus" />} Add page
                  </button>
                  <input
                    ref={appendInputRef}
                    type="file"
                    accept="application/pdf,.pdf,image/png,image/jpeg,image/gif,image/webp"
                    multiple
                    hidden
                    onChange={(e) => appendPages(e.target.files)}
                  />
                </>
              )}
              {!isReviewer(user) && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary"
                  onClick={downloadActive}
                  disabled={!pdf || downloading}
                  title="Download this PDF with its marks drawn in"
                >
                  {downloading ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-download" />} Download
                </button>
              )}
            </div>
          )}
          {isAdmin && awaitingApproval && (
            <button
              type="button"
              className="btn btn-sm btn-success rfi-mk-approve"
              onClick={() => setApproveOpen(true)}
              disabled={approving}
              title={record?.scope === "Internal" ? "Approve — closes this Internal RFI and sends its unanswered questions out as a new External RFI" : `Approve this ${record?.type || "RFI"}`}
            >
              {approving ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check2-all" />} Approve
            </button>
          )}
          <button type="button" className="rfi-mk-close" onClick={handleClose} aria-label="Close" title="Close (Esc)">
            <i className="bi bi-x-lg" /> Close
          </button>
        </div>

        {/* Upload + document tabs */}
        <div className="rfi-mk-topbar">
          {canEdit && (
            <div
              className={`rfi-mk-dropzone${dragOver ? " rfi-mk-dropzone-over" : ""}${uploading ? " rfi-mk-dropzone-busy" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                uploadFiles(e.dataTransfer.files);
              }}
              onClick={() => !uploading && fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileInputRef.current?.click()}
            >
              {uploading ? (
                <>
                  <span className="spinner-border spinner-border-sm" /> Uploading…
                </>
              ) : (
                <>
                  <i className="bi bi-cloud-arrow-up" /> Drag and drop PDF or image files here, or <span className="rfi-mk-browse">browse to upload</span>
                </>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf,image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                onChange={(e) => uploadFiles(e.target.files)}
              />
            </div>
          )}
          {canEdit && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-outline-danger rfi-mk-attach-image"
                onClick={() => attachImageInputRef.current?.click()}
                disabled={uploading}
                title="Attach a photo or screenshot as its own sheet to mark up"
              >
                <i className="bi bi-image" /> Attach image
              </button>
              <input
                ref={attachImageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  const files = e.target.files;
                  uploadFiles(files).finally(() => {
                    if (attachImageInputRef.current) attachImageInputRef.current.value = "";
                  });
                }}
              />
            </>
          )}
          <div className="rfi-mk-doc-tabs">
            {docsLoading && <span className="text-muted small">Loading…</span>}
            {docs.map((d) => (
              <div key={d.id} className={`rfi-mk-doc-tab${d.id === activeDocId ? " active" : ""}`}>
                <button type="button" className="rfi-mk-doc-tab-name" onClick={() => switchDoc(d.id)} title={d.original_name}>
                  <i className="bi bi-file-earmark-pdf" /> {d.original_name}
                </button>
                {canEdit && (
                  <button type="button" className="rfi-mk-doc-tab-del" onClick={() => deleteDoc(d)} aria-label={`Remove ${d.original_name}`}>
                    <i className="bi bi-x" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="rfi-mk-body">
          {/* Question list */}
          <aside className={`rfi-mk-sidebar${listOpen ? "" : " collapsed"}`}>
            {kind.hasStatusNote && !isClient && (
              <RfiStatusNoteField base={base} value={record?.status_note || ""} canEdit={canEdit} queryKey={kind.queryKey} />
            )}
            {kind.hasDetailsEdit && !isClient && canEdit && record && (
              kind.key === "co" ? (
                <>
                  <CoDetailsFields key={record.id} base={base} record={record} queryKey={kind.queryKey} submissionOptions={submissionOptions} onSaved={onDetailsSaved} />
                  <CoApplicationFields key={`app-${record.id}`} base={base} record={record} queryKey={kind.queryKey} defaults={applicationDefaults} onSaved={onDetailsSaved} />
                </>
              ) : (
                <RfiDetailsFields base={base} record={record} queryKey={kind.queryKey} submissionOptions={submissionOptions} />
              )
            )}
            {kind.pageStamp && !isClient && canEdit && record && activeDoc && (
              <PageStampSettingsFields
                key={activeDoc.id}
                base={base}
                doc={activeDoc}
                record={record}
                onSaved={(doc) => setDocs((ds) => ds.map((d) => (d.id === doc.id ? { ...d, stamp_settings: doc.stamp_settings } : d)))}
              />
            )}
            {awaitingApproval && (
              <div className="rfi-mk-approval">
                <span className="rfi-mk-resp-chip pending">
                  <i className="bi bi-hourglass-split" /> Awaiting approval
                </span>
                {!isAdmin && <span className="small text-muted">An admin will review it.</span>}
                {isAdmin && record?.scope === "Internal" && (
                  <div className="small text-muted w-100">Answer what you can — unanswered questions go out as a new External {record.type} on approval.</div>
                )}
              </div>
            )}
            <div className="rfi-questions-label rfi-mk-questions-head">
              <span>
                <i className="bi bi-list-check" /> {capitalize(kind.nounPlural)} ({questions.length})
              </span>
              <button type="button" className="rfi-mk-addq-btn rfi-mk-list-toggle" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen}>
                <i className={`bi ${listOpen ? "bi-chevron-up" : "bi-chevron-down"}`} /> {listOpen ? "Hide" : "Show"}
              </button>
              {isClient && (
                <button
                  type="button"
                  className="btn btn-sm btn-success rfi-mk-complete-btn"
                  onClick={completeClientAnswers}
                  disabled={!draftCount || completeRfi.isPending}
                  title={draftCount ? "Send your saved draft answers to Vectorshades" : "Save an answer as a draft first"}
                >
                  {completeRfi.isPending ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-send-check" />} Mark complete &amp; proceed
                  {draftCount > 0 && ` (${draftCount})`}
                </button>
              )}
              {canEdit && !addingQuestion && (
                <button type="button" className="rfi-mk-addq-btn" onClick={() => {
                  setListOpen(true);
                  setAddingQuestion(true);
                }}>
                  <i className="bi bi-plus-lg" /> Add {kind.noun}
                </button>
              )}
            </div>
            {canEdit && addingQuestion && (
              <div className="rfi-mk-addq">
                <textarea
                  className="form-control form-control-sm"
                  rows={3}
                  autoFocus
                  placeholder={`${P}${questions.length + 1}: type the ${kind.noun}…`}
                  value={newQuestionText}
                  onChange={(e) => setNewQuestionText(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation(); // keep workspace shortcuts (Delete, arrows…) out of the textbox
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) addQuestion();
                    if (e.key === "Escape") setAddingQuestion(false);
                  }}
                  disabled={savingQuestion}
                />
                <div className="rfi-mk-addq-actions">
                  <span className="text-muted">Ctrl+Enter to add</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-light"
                    onClick={() => {
                      setAddingQuestion(false);
                      setNewQuestionText("");
                    }}
                    disabled={savingQuestion}
                  >
                    Cancel
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={addQuestion} disabled={!newQuestionText.trim() || savingQuestion}>
                    {savingQuestion ? <span className="spinner-border spinner-border-sm" /> : "Add"}
                  </button>
                </div>
              </div>
            )}
            {questions.length === 0 && !addingQuestion && <div className="text-muted small">{kind.emptyItems}</div>}
            {questions.map((q, idx) => {
              const qMarks = marksByQuestion.get(q.id) || [];
              const active = q.id === activeQuestionId;
              return (
                <div key={q.id} id={`rfi-mk-q-${q.id}`} className={`rfi-mk-q${active ? " active" : ""}${q.response_received_date ? " received" : ""}`}>
                  <button
                    type="button"
                    className="rfi-mk-q-main"
                    onClick={() => {
                      toggleQuestion(q.id);
                      if (!active) openAdminAnswer(q.id); // admin: answer it right here
                      // Picked one to mark up — make way for the drawing.
                      if (!active && canEdit && isSmallScreen()) setListOpen(false);
                      if (!active && tool === "pan") setTool("box");
                    }}
                    aria-pressed={active}
                  >
                    <span className={`rfi-question-badge${q.response_received_date ? " rfi-question-badge-received" : ""}`}>
                      <span>
                        {P}
                        {idx + 1}
                      </span>
                    </span>
                    <span className="rfi-mk-q-text">
                      {q.text}
                      {q.answer && (
                        <span className="rfi-mk-q-answer">
                          <i className="bi bi-reply-fill" /> {q.answer}
                          {answerAuthorStamp(q) && <span className="rfi-mk-q-answer-author">{answerAuthorStamp(q)}</span>}
                        </span>
                      )}
                      {isClient && q.draft && (
                        <span className="rfi-mk-q-answer draft" title="Draft — sent when you press Mark complete & proceed">
                          <i className="bi bi-pencil-fill" /> {q.draft}
                          {answerAuthorStamp(q, true) && <span className="rfi-mk-q-answer-author">{answerAuthorStamp(q, true)}</span>}
                        </span>
                      )}
                    </span>
                    <span className={`rfi-mk-q-count${qMarks.length ? " has" : ""}`} title={`${qMarks.length} mark(s)`}>
                      <i className="bi bi-cloud" /> {qMarks.length}
                    </span>
                  </button>
                  {kind.canEditItems && canEdit && q.id !== "legacy" && itemEdit?.id !== q.id && (
                    <div className="rfi-mk-q-resp">
                      <div className="rfi-mk-q-resp-row">
                        <span className="rfi-mk-resp-actions ms-auto">
                          <button type="button" className="rfi-mk-resp-link" onClick={() => setItemEdit({ id: q.id, text: q.text })} title={`Edit the text of ${kind.noun} ${P}${idx + 1}`}>
                            <i className="bi bi-pencil" /> Edit {P}{idx + 1}
                          </button>
                          <button
                            type="button"
                            className="rfi-mk-resp-link muted"
                            onClick={() => deleteItem(q, idx + 1)}
                            disabled={savingItemId === q.id}
                            title={`Remove ${kind.noun} ${P}${idx + 1}`}
                          >
                            <i className="bi bi-trash" /> Remove {P}{idx + 1}
                          </button>
                        </span>
                      </div>
                    </div>
                  )}
                  {kind.canEditItems && canEdit && itemEdit?.id === q.id && (
                    <div className="rfi-mk-resp-form">
                      <textarea
                        className="form-control form-control-sm"
                        rows={3}
                        autoFocus
                        aria-label={`Edit ${P}${idx + 1}`}
                        value={itemEdit.text}
                        onChange={(e) => setItemEdit({ id: q.id, text: e.target.value })}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) saveItemEdit();
                          if (e.key === "Escape") setItemEdit(null);
                        }}
                        disabled={savingItemId === q.id}
                      />
                      <div className="rfi-mk-addq-actions">
                        <span className="text-muted">Ctrl+Enter to save</span>
                        <button type="button" className="btn btn-sm btn-light" onClick={() => setItemEdit(null)} disabled={savingItemId === q.id}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={saveItemEdit}
                          disabled={!itemEdit.text.trim() || savingItemId === q.id}
                        >
                          {savingItemId === q.id ? <span className="spinner-border spinner-border-sm" /> : "Save"}
                        </button>
                      </div>
                    </div>
                  )}
                  {kind.hasResponses && (() => {
                    const received = !!q.response_received_date;
                    const editing = responseEdit?.qid === q.id ? responseEdit.mode : null;
                    const saving = savingResponseId === q.id;
                    // Once an admin answered it (or on an Internal RFI), only an admin can change the response — rfis.js canChangeAnswer.
                    const adminOnly = !!q.answered_by_admin || record?.scope === "Internal";
                    const editable = canEdit && q.id !== "legacy" && (isAdmin || !adminOnly);
                    // Client: picking an unanswered question opens its answer box (kept open while there's
                    // unsaved text). Once a draft is saved or an answer sent it stays closed — "Edit"
                    // reopens it, pre-filled. Not for a question picked on the drawing (that's the popup).
                    const draft = clientText(q);
                    const hasSaved = received || !!q.draft;
                    const clientForm =
                      isClient && q.can_answer && drawingPickedId !== q.id &&
                      (hasSaved ? clientDrafts[q.id] !== undefined : active || !!draft.trim());
                    return (
                      <div className="rfi-mk-q-resp">
                        <div className="rfi-mk-q-resp-row">
                          {received ? (
                            <span className="rfi-mk-resp-chip received">
                              <i className="bi bi-check-circle-fill" /> Received {fmtShortDate(q.response_received_date)}
                            </span>
                          ) : (
                            <span className="rfi-mk-resp-chip pending">
                              <i className="bi bi-hourglass-split" /> Awaiting {isClient && q.can_answer ? "your " : ""}response
                            </span>
                          )}
                          {isClient && q.can_answer && q.draft && (
                            <span className="rfi-mk-resp-chip draft" title="Saved — sent when you press Mark complete & proceed">
                              <i className="bi bi-file-earmark-text" /> Draft saved
                            </span>
                          )}
                          {isClient && q.can_answer && !clientForm && (
                            <button
                              type="button"
                              className="rfi-mk-resp-btn"
                              onClick={() => {
                                if (hasSaved) setClientDraft(q.id, savedClientText(q));
                                if (active) setDrawingPickedId(null);
                                else toggleQuestion(q.id);
                              }}
                            >
                              <i className={`bi ${hasSaved ? "bi-pencil" : "bi-reply-fill"}`} />{" "}
                              {q.draft ? "Edit draft" : received ? "Edit answer" : "Answer"}
                            </button>
                          )}
                          {isClient && q.can_answer && q.draft && !clientForm && (
                            <button
                              type="button"
                              className="rfi-mk-resp-btn complete"
                              onClick={() => completeOneAnswer(q, idx + 1)}
                              disabled={completeRfi.isPending}
                              title="Send this answer to Vectorshades now"
                            >
                              <i className="bi bi-check2-circle" /> Mark complete
                            </button>
                          )}
                          {editable && !editing && (
                            received ? (
                              <span className="rfi-mk-resp-actions">
                                <button type="button" className="rfi-mk-resp-link" onClick={() => openResponseEdit(q, "edit")} title={`Edit the answer to ${P}${idx + 1}`}>
                                  <i className="bi bi-pencil-square" /> Edit answer
                                </button>
                                <button type="button" className="rfi-mk-resp-link muted" onClick={() => openResponseEdit(q, "undo")} title={`Mark the answer to ${P}${idx + 1} as not received`}>
                                  <i className="bi bi-arrow-counterclockwise" /> Undo received
                                </button>
                              </span>
                            ) : (
                              <button type="button" className="rfi-mk-resp-btn" onClick={() => openResponseEdit(q, "receive")}>
                                <i className="bi bi-reply-fill" /> Receive response
                              </button>
                            )
                          )}
                        </div>

                        {clientForm && (
                          <div className="rfi-mk-resp-form">
                            <textarea
                              className="form-control form-control-sm"
                              rows={3}
                              maxLength={5000}
                              autoFocus={!isSmallScreen()} // on phones the keyboard would cover the drawing
                              placeholder="Type your answer…"
                              aria-label={`Answer to ${P}${idx + 1}`}
                              value={draft}
                              onChange={(e) => setClientDraft(q.id, e.target.value)}
                              onKeyDown={(e) => {
                                e.stopPropagation(); // keep workspace shortcuts (arrows, Esc…) out of the textbox
                                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) saveClientDraft(q);
                                if (e.key === "Escape") e.currentTarget.blur();
                              }}
                              disabled={saveDrafts.isPending}
                            />
                            <div className="rfi-mk-addq-actions justify-content-end">
                              <button
                                type="button"
                                className="btn btn-sm btn-light"
                                onClick={() => {
                                  dropClientDraft(q.id);
                                  if (active) toggleQuestion(q.id);
                                }}
                                disabled={saveDrafts.isPending}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-success"
                                onClick={() => saveClientDraft(q)}
                                disabled={saveDrafts.isPending || !draft.trim() || draft.trim() === savedClientText(q)}
                              >
                                {saveDrafts.isPending ? <span className="spinner-border spinner-border-sm" /> : "Save draft"}
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-primary rfi-mk-save-approve"
                                onClick={() => completeOneAnswer(q, idx + 1)}
                                disabled={saveDrafts.isPending || completeRfi.isPending || !draft.trim()}
                                title="Send this answer to Vectorshades now"
                              >
                                {completeRfi.isPending ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-check2-circle" /> Save &amp; mark complete</>}
                              </button>
                            </div>
                          </div>
                        )}

                        {(editing === "receive" || editing === "edit") && (
                          <div className="rfi-mk-resp-form">
                            <textarea
                              className="form-control form-control-sm"
                              rows={3}
                              autoFocus={responseEdit?.focus !== false}
                              placeholder="Response (required) — e.g. what the client answered"
                              value={responseText}
                              onChange={(e) => setResponseText(e.target.value)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) setQuestionResponse(q, true);
                                if (e.key === "Escape") setResponseEdit(null);
                              }}
                              disabled={saving}
                            />
                            <div className="rfi-mk-addq-actions">
                              <label className="rfi-mk-resp-date" title="Date the response was received">
                                <input
                                  aria-label="Response received date"
                                  type="date"
                                  className="form-control form-control-sm"
                                  value={responseDate}
                                  max={todayISO()}
                                  onChange={(e) => setResponseDate(e.target.value)}
                                  onKeyDown={(e) => e.stopPropagation()}
                                  disabled={saving}
                                />
                              </label>
                              <button type="button" className="btn btn-sm btn-light" onClick={() => setResponseEdit(null)} disabled={saving}>
                                Cancel
                              </button>
                              <button type="button" className="btn btn-sm btn-success" onClick={() => setQuestionResponse(q, true)} disabled={saving || approving || !responseText.trim()}>
                                {saving ? <span className="spinner-border spinner-border-sm" /> : received ? "Save" : "Mark received"}
                              </button>
                              {isAdmin && awaitingApproval && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary rfi-mk-save-approve"
                                  onClick={() => saveAndApprove(q)}
                                  disabled={saving || approving || !responseText.trim()}
                                  title={`Save this answer, then approve the ${record?.type || "RFI"}`}
                                >
                                  {approving ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-check2-all" /> Save &amp; approve</>}
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {editing === "undo" && (
                          <div className="rfi-mk-resp-form undo">
                            <span>
                              Mark {P}
                              {idx + 1} as not received?
                            </span>
                            <div className="rfi-mk-addq-actions">
                              <span />
                              <button type="button" className="btn btn-sm btn-light" onClick={() => setResponseEdit(null)} disabled={saving}>
                                Cancel
                              </button>
                              <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setQuestionResponse(q, false)} disabled={saving}>
                                {saving ? <span className="spinner-border spinner-border-sm" /> : "Not received"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  {qMarks.length > 0 && (
                    <div className="rfi-mk-q-marks">
                      {qMarks.map((m, i) => (
                        <span key={m.id} className={`rfi-mk-mark-chip${m.id === selectedMarkId ? " selected" : ""}`}>
                          <button type="button" onClick={() => jumpToMark(m)} title="Go to this mark">
                            p.{m.page}
                            {i === 0 ? " · full label" : ""}
                          </button>
                          {canEdit && (
                            <button type="button" className="rfi-mk-mark-chip-del" onClick={() => removeMark(m.id)} aria-label="Remove mark">
                              <i className="bi bi-x" />
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {plainMarks.length > 0 && (
              <div className="rfi-mk-orphans">
                <div className="small text-muted mb-1">
                  <i className="bi bi-bounding-box" /> {plainMarks.length} box{plainMarks.length === 1 ? "" : "es"} without a {kind.noun}
                </div>
                <div className="rfi-mk-q-marks">
                  {plainMarks.map((m) => (
                    <span key={m.id} className={`rfi-mk-mark-chip${m.id === selectedMarkId ? " selected" : ""}`}>
                      <button type="button" onClick={() => jumpToMark(m)} title="Go to this box">p.{m.page}</button>
                      {canEdit && (
                        <button type="button" className="rfi-mk-mark-chip-del" onClick={() => removeMark(m.id)} aria-label="Remove box">
                          <i className="bi bi-x" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {orphanMarks.length > 0 && (
              <div className="rfi-mk-orphans">
                <div className="small text-muted mb-1">
                  <i className="bi bi-exclamation-circle" /> {orphanMarks.length} mark(s) for removed {kind.nounPlural}
                </div>
                <div className="rfi-mk-q-marks">
                  {orphanMarks.map((m) => (
                    <span key={m.id} className="rfi-mk-mark-chip">
                      <button type="button" onClick={() => jumpToMark(m)}>p.{m.page}</button>
                      {canEdit && (
                        <button type="button" className="rfi-mk-mark-chip-del" onClick={() => removeMark(m.id)} aria-label="Remove mark">
                          <i className="bi bi-x" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </aside>

          {/* Viewer */}
          <section className="rfi-mk-main">
            {activeDoc && (
              <div className="rfi-mk-toolbar">
                <div className="btn-group btn-group-sm">
                  <button type="button" className="btn btn-outline-secondary" onClick={() => goToPage(pageNum - 1)} disabled={!pdf || pageNum <= 1} aria-label="Previous page">
                    <i className="bi bi-chevron-left" />
                  </button>
                  <button type="button" className="btn btn-outline-secondary" onClick={() => goToPage(pageNum + 1)} disabled={!pdf || pageNum >= (pdf?.numPages || 1)} aria-label="Next page">
                    <i className="bi bi-chevron-right" />
                  </button>
                </div>
                <span className="rfi-mk-pageinfo">
                  Page
                  <input
                    className="form-control form-control-sm"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
                    onBlur={() => goToPage(Number(pageInput) || pageNum)}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    aria-label="Page number"
                    disabled={!pdf}
                  />
                  of {pdf?.numPages || "—"}
                </span>
                <div className="btn-group btn-group-sm">
                  <button type="button" className="btn btn-outline-secondary" onClick={() => zoomBy(1 / 1.2)} disabled={!pdf} aria-label="Zoom out">
                    <i className="bi bi-zoom-out" />
                  </button>
                  <span className="btn btn-outline-secondary disabled rfi-mk-zoom">{Math.round(scale * 100)}%</span>
                  <button type="button" className="btn btn-outline-secondary" onClick={() => zoomBy(1.2)} disabled={!pdf} aria-label="Zoom in">
                    <i className="bi bi-zoom-in" />
                  </button>
                  <button type="button" className="btn btn-outline-secondary" onClick={fitWidth} disabled={!pdf} title="Fit to width">
                    <i className="bi bi-arrows-expand-vertical" /> Fit
                  </button>
                </div>
                {canEdit && (
                  <div className="btn-group btn-group-sm" role="group" aria-label="Rotate">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={() => rotatePages("ccw", rotateAll)}
                      disabled={!pdf || rotating}
                      title={`Rotate ${rotateAll ? "all pages" : "this page"} left — saved to the PDF`}
                      aria-label="Rotate left"
                    >
                      <i className="bi bi-arrow-counterclockwise" />
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={() => rotatePages("cw", rotateAll)}
                      disabled={!pdf || rotating}
                      title={`Rotate ${rotateAll ? "all pages" : "this page"} right — saved to the PDF`}
                      aria-label="Rotate right"
                    >
                      {rotating ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-arrow-clockwise" />}
                    </button>
                    <select
                      className="form-select form-select-sm"
                      style={{ width: "auto", borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }}
                      value={rotateAll ? "all" : "page"}
                      onChange={(e) => setRotateAll(e.target.value === "all")}
                      disabled={!pdf || rotating}
                      aria-label="Pages to rotate"
                    >
                      <option value="page">This page</option>
                      <option value="all">All pages</option>
                    </select>
                  </div>
                )}
                {canDraw && (
                  <div className="btn-group btn-group-sm ms-auto" role="group" aria-label="Markup tool">
                    <button type="button" className={`btn rfi-mk-tool-move ${tool === "pan" ? "btn-danger" : "btn-outline-danger"}`} onClick={() => setTool("pan")}>
                      <i className="bi bi-arrows-move" /> Move
                    </button>
                    <button type="button" className={`btn ${tool === "box" ? "btn-danger" : "btn-outline-danger"}`} onClick={() => setTool("box")}>
                      <i className="bi bi-bounding-box" /> Draw box
                    </button>
                    <button type="button" className={`btn ${tool === "text" ? "btn-danger" : "btn-outline-danger"}`} onClick={() => setTool("text")}>
                      <i className="bi bi-cursor-text" /> Select text
                    </button>
                  </div>
                )}
                {canDraw && (
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger"
                    onClick={addTextNote}
                    disabled={!pdf || !pageSize.width}
                    title="Add a text note to this page — drag it where it belongs, and resize it from its handles"
                  >
                    <i className="bi bi-fonts" /> Add text
                  </button>
                )}
              </div>
            )}
            {activeDoc && <div className={`rfi-mk-hint${activeQ && canDraw ? " armed" : ""}`}>{hint}</div>}

            <div
              className={`rfi-mk-viewer${viewerDragOver ? " rfi-mk-viewer-dragover" : ""}${panning ? " rfi-mk-panning" : ""}`}
              ref={viewerRef}
              onPointerDownCapture={onViewerPointerDownCapture}
              onMouseDownCapture={onViewerMouseDownCapture}
              onAuxClick={(e) => e.button === 1 && e.preventDefault()}
              onDragOver={onViewerDragOver}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setViewerDragOver(false)}
              onDrop={onViewerDrop}
            >
              {!activeDoc && !docsLoading && (
                <div className="rfi-mk-empty">
                  <i className="bi bi-file-earmark-pdf" />
                  <div>{canEdit ? kind.emptyDocs.edit : kind.emptyDocs.view}</div>
                </div>
              )}
              {activeDoc && pdfLoading && (
                <div className="rfi-mk-empty">
                  <span className="spinner-border" />
                </div>
              )}
              {activeDoc && pdfError && (
                <div className="rfi-mk-empty text-danger">
                  <i className="bi bi-exclamation-triangle" />
                  <div>{pdfError}</div>
                </div>
              )}
              {activeDoc && pdf && (
                <div
                  className={`rfi-mk-page rfi-mk-tool-${canDraw ? tool : "view"}${canDraw ? " armed" : ""}${addingLine ? " adding-line" : ""}`}
                  ref={pageRef}
                  onPointerDownCapture={onPagePointerDownCapture}
                  onPointerMove={addingLine ? (e) => setSnapAt(e.altKey ? null : snapPoint(pagePoint(e))) : undefined}
                  style={{ width: pw || undefined, height: ph || undefined }}
                >
                  <canvas ref={canvasRef} />
                  {/* Placed images. Locked ones sit under the text layer and marks overlay (so
                      marks draw over them and clicks pass through); unlocked ones float above to be dragged. */}
                  {pageImages.map((im) => {
                    const selected = im.id === selectedImageId;
                    const movable = canMoveImage(im) && !im.locked;
                    const note = isTextNote(im);
                    const editingNote = note && editingNoteId === im.id && canEditNoteText(im);
                    const fontPx = Math.max(4, (note ? im.font_size || NOTE_DEFAULT_FONT : NOTE_DEFAULT_FONT) * unit);
                    const author = placedAuthorStamp(im);
                    return (
                      <div
                        key={im.id}
                        className={`rfi-mk-img${note ? " rfi-mk-note" : ""}${im.locked ? " locked" : ""}${selected ? " selected" : ""}${movable ? " movable" : ""}${editingNote ? " editing" : ""}`}
                        style={{
                          left: im.x * pw,
                          top: im.y * ph,
                          width: im.w * pw,
                          // A note grows to fit its text; an image keeps its box.
                          ...(note ? { minHeight: im.h * ph, fontSize: fontPx } : { height: im.h * ph }),
                        }}
                        onPointerDown={(e) => !editingNote && onImagePointerDown(e, im)}
                        onPointerMove={onImagePointerMove}
                        onPointerUp={endImageDrag}
                        onPointerCancel={endImageDrag}
                        onDoubleClick={canEditNoteText(im) && !im.locked ? () => setEditingNoteId(im.id) : undefined}
                        title={canEditNoteText(im) && !editingNote ? "Drag to move · double-click to edit the text" : undefined}
                      >
                        {!note ? (
                          <img
                            src={`${API_URL}${base}/markups/${activeDocId}/images/${encodeURIComponent(im.filename)}`}
                            alt=""
                            draggable={false}
                          />
                        ) : editingNote ? (
                          <textarea
                            className="rfi-mk-note-input"
                            value={im.text}
                            autoFocus
                            maxLength={2000}
                            placeholder="Type your note…"
                            aria-label="Note text"
                            onFocus={(e) => {
                              e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length);
                              fitTextarea(e.currentTarget);
                            }}
                            onChange={(e) => {
                              fitTextarea(e.target);
                              updateNote(im.id, { text: e.target.value });
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              e.stopPropagation(); // keep workspace shortcuts (Delete, Esc…) out of the note
                              if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) e.currentTarget.blur();
                            }}
                            onBlur={() => finishNoteEdit(im.id)}
                          />
                        ) : (
                          <div className={`rfi-mk-note-text${im.text.trim() ? "" : " empty"}`}>{im.text.trim() ? im.text : "Empty note"}</div>
                        )}
                        {author && (
                          <span className="rfi-mk-author" style={{ fontSize: Math.max(4, fontPx * AUTHOR_STAMP_SCALE) }}>
                            {author}
                          </span>
                        )}
                        {im.question_id && questionIndex.get(im.question_id) && (
                          <span className="rfi-mk-img-tag" title={questionIndex.get(im.question_id).q.text}>
                            {P}
                            {questionIndex.get(im.question_id).num}
                          </span>
                        )}
                        {selected &&
                          movable &&
                          IMAGE_HANDLES.map((hd) => (
                            <span
                              key={hd}
                              className={`rfi-mk-img-handle rfi-mk-img-handle-${hd}`}
                              onPointerDown={(e) => onImagePointerDown(e, im, hd)}
                            />
                          ))}
                      </div>
                    );
                  })}
                  {/* Box fills, in their own layer so they can be multiplied onto the page (see fillMultiplies) */}
                  <svg className="rfi-mk-fills" width={pw} height={ph} aria-hidden="true">
                    {pageMarks.map((m) => {
                      const s = markStyle(m);
                      if (!fillMultiplies(s)) return null;
                      const dimmed = activeQuestionId && m.question_id !== activeQuestionId;
                      return (
                        <path
                          key={m.id}
                          className={dimmed ? "dimmed" : undefined}
                          d={markBoxPath(s, m.x * pw, m.y * ph, m.w * pw, m.h * ph, unit).d}
                          fill={s.fillColor}
                          fillOpacity={s.fillOpacity}
                        />
                      );
                    })}
                  </svg>
                  <div className="textLayer rfi-mk-textlayer" ref={textLayerRef} onMouseUp={onTextLayerMouseUp} />
                  <svg
                    className="rfi-mk-overlay"
                    width={pw}
                    height={ph}
                    onPointerDown={onOverlayPointerDown}
                    onPointerMove={onOverlayPointerMove}
                    onPointerUp={onOverlayPointerUp}
                    onPointerCancel={() => setDrawing(null)}
                  >
                    {pageMarks.map((m) => {
                      const x = m.x * pw;
                      const y = m.y * ph;
                      const w = m.w * pw;
                      const h = m.h * ph;
                      const s = markStyle(m);
                      const borderW = s.borderWidth * unit;
                      const lineW = s.lineWidth * unit;
                      // Leader line: label anchor → optional dragged bend point → the box,
                      // either at a dragged spot (line_end_*, relative to the box) or where the style picks.
                      // Then any extra leader lines (index = position in m.lines; null = the main one).
                      const main = leaderLine(m, s, pw, ph);
                      const leaders = [
                        ...(main.end ? [{ index: null, start: main.label, bend: main.bend, from: main.from, end: main.end }] : []),
                        ...extraLeaderLines(m, s, pw, ph).map((l, index) => ({ ...l, index })),
                      ];
                      const selected = m.id === selectedMarkId;
                      const selectMark = (e) => {
                        if (tool === "text" && canDraw) return;
                        e.stopPropagation();
                        setSelectedMarkId(m.id);
                        focusQuestionFromMark(m, e);
                      };
                      const arrowPoints = ({ from, end }) => {
                        const a = Math.atan2(end[1] - from[1], end[0] - from[0]);
                        const len = Math.max(6, lineW * 5);
                        const pt = (da) => `${end[0] - len * Math.cos(a + da)},${end[1] - len * Math.sin(a + da)}`;
                        return `${end[0]},${end[1]} ${pt(0.45)} ${pt(-0.45)}`;
                      };
                      const focus = activeQuestionId ? (m.question_id === activeQuestionId ? " focus" : " dimmed") : "";
                      return (
                        <g key={m.id} className={`rfi-mk-mark${selected ? " selected" : ""}${focus}`}>
                          {focus === " focus" && (
                            <rect x={x - 6} y={y - 6} width={w + 12} height={h + 12} rx={6} className="rfi-mk-focus-halo" />
                          )}
                          {(() => {
                            const outline = markBoxPath(s, x, y, w, h, unit);
                            const handlers = {
                              onPointerDown: (e) => {
                                selectMark(e);
                                onBoxPointerDown(e, m);
                              },
                              onPointerMove: onBoxPointerMove,
                              onPointerUp: endBoxDrag,
                              onPointerCancel: endBoxDrag,
                            };
                            return (
                              <>
                              <path
                                d={outline.d}
                                fill={fillMultiplies(s) ? "transparent" : s.fillColor} // otherwise painted in .rfi-mk-fills
                                fillOpacity={s.fillOpacity}
                                stroke={s.borderColor}
                                strokeWidth={borderW}
                                strokeLinejoin="round"
                                strokeDasharray={outline.dash ? outline.dash.join(" ") : undefined}
                                {...handlers}
                              />
                              {/* A profile is mostly open space: its whole box takes the click / drag */}
                              {isProfileShape(s.borderStyle) && <rect className="rfi-mk-profile-hit" x={x} y={y} width={w} height={h} fill="transparent" {...handlers} />}
                              </>
                            );
                          })()}
                          {leaders.map((l) => {
                            const { start, bend, end } = l;
                            const linePoints = [start, ...(bend ? [bend] : []), end].map((p) => p.join(",")).join(" ");
                            return (
                            <g key={l.index ?? "main"}>
                              <polyline
                                points={linePoints}
                                fill="none"
                                stroke={s.lineColor}
                                strokeWidth={lineW}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeDasharray={
                                  s.lineStyle === "dashed" ? `${lineW * 5} ${lineW * 3}` : s.lineStyle === "dotted" ? `0 ${lineW * 2.5}` : undefined
                                }
                              />
                              {s.lineEnd === "dot" && <circle cx={end[0]} cy={end[1]} r={Math.max(2, lineW * 1.8)} fill={s.lineColor} />}
                              {s.lineEnd === "arrow" && <polygon points={arrowPoints(l)} fill={s.lineColor} />}
                              {/* Wide invisible hit area: click the line to select the mark, drag it to bend it */}
                              <polyline
                                points={linePoints}
                                className="rfi-mk-line-hit"
                                strokeWidth={Math.max(12, lineW * 4)}
                                onPointerDown={(e) => {
                                  selectMark(e);
                                  if (canEditMark(m)) onLineHandlePointerDown(e, m, "bend", l.index);
                                }}
                                onPointerMove={onLineHandlePointerMove}
                                onPointerUp={endLineHandleDrag}
                                onPointerCancel={endLineHandleDrag}
                              />
                            </g>
                            );
                          })}
                          {selected && (
                            <rect x={x - 4} y={y - 4} width={w + 8} height={h + 8} className="rfi-mk-selbox" />
                          )}
                          {selected && canEditMark(m) && leaders.map(({ index, start, bend, end }) => {
                            const midHandle = bend || [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
                            return (
                            <g key={index ?? "main"}>
                              <circle
                                cx={midHandle[0]}
                                cy={midHandle[1]}
                                r={6}
                                className={`rfi-mk-handle${bend ? "" : " rfi-mk-handle-ghost"}`}
                                onPointerDown={(e) => onLineHandlePointerDown(e, m, "bend", index)}
                                onPointerMove={onLineHandlePointerMove}
                                onPointerUp={endLineHandleDrag}
                                onPointerCancel={endLineHandleDrag}
                                onDoubleClick={() =>
                                  index == null
                                    ? resetLine(m.id, { bend: true })
                                    : updateLines(m.id, (ls) => ls.map((l, i) => (i === index ? { ...l, bend_x: null, bend_y: null } : l)))
                                }
                              >
                                <title>{bend ? "Drag to move the bend — double-click to straighten" : "Drag to bend the line"}</title>
                              </circle>
                              <circle
                                cx={end[0]}
                                cy={end[1]}
                                r={7}
                                className="rfi-mk-handle"
                                onPointerDown={(e) => onLineHandlePointerDown(e, m, "end", index)}
                                onPointerMove={onLineHandlePointerMove}
                                onPointerUp={endLineHandleDrag}
                                onPointerCancel={endLineHandleDrag}
                                onDoubleClick={() => index == null && resetLine(m.id, { end: true })}
                              >
                                <title>
                                  {index == null ? "Drag to move where the line meets the box — double-click to reset" : "Drag to move where the line ends"}
                                </title>
                              </circle>
                            </g>
                            );
                          })}
                        </g>
                      );
                    })}
                    {snapAt && <circle cx={snapAt.fx * pw} cy={snapAt.fy * ph} r={12} className="rfi-mk-snap" />}
                    {drawing && (
                      <rect
                        x={Math.min(drawing.x0, drawing.x1)}
                        y={Math.min(drawing.y0, drawing.y1)}
                        width={Math.abs(drawing.x1 - drawing.x0)}
                        height={Math.abs(drawing.y1 - drawing.y0)}
                        className="rfi-mk-drawing"
                      />
                    )}
                  </svg>

                  {/* Page-details stamp (RFIs): top-right by default; drag to move (saved per page),
                      double-click to put it back. Drawn into the export at the same spot. */}
                  {(() => {
                    const lines = pageStampLines(kind, record, pageNum, pdf.numPages, activeDoc?.stamp_settings);
                    if (!lines || !pw) return null;
                    const u = pageStampUnit(pw, ph);
                    const saved = savedPageStamp(stamps, pageNum);
                    const pos = stampDragPos
                      ? { left: stampDragPos.left, top: stampDragPos.top }
                      : saved
                      ? { left: saved.x * pw, top: saved.y * ph }
                      : { right: PAGE_STAMP.margin * u, top: PAGE_STAMP.margin * u };
                    return (
                      <div
                        className={`rfi-mk-stamp${canEdit ? " movable" : ""}`}
                        style={{
                          ...pos,
                          fontSize: PAGE_STAMP.fontSize * u,
                          lineHeight: PAGE_STAMP.lineHeight,
                          padding: `${PAGE_STAMP.padY * u}px ${PAGE_STAMP.padX * u}px`,
                          borderWidth: PAGE_STAMP.borderWidth * u,
                          background: PAGE_STAMP.fill,
                          borderColor: PAGE_STAMP.border,
                          color: PAGE_STAMP.text,
                        }}
                        title={canEdit ? "Drag to move · double-click to reset to the top-right corner" : undefined}
                        onPointerDown={onStampPointerDown}
                        onPointerMove={onStampPointerMove}
                        onPointerUp={endStampDrag}
                        onPointerCancel={endStampDrag}
                        onDoubleClick={() => canEdit && saved && setPageStamp(null)}
                      >
                        {lines.map((l, i) => (
                          <div key={i}>{l}</div>
                        ))}
                      </div>
                    );
                  })()}

                  {/* Callout labels (HTML so long question/point text wraps naturally) */}
                  {pageMarks.filter((m) => m.question_id).map((m) => {
                    const info = questionIndex.get(m.question_id);
                    const tag = info ? `${P}${info.num}` : `${P}?`;
                    const full = fullLabelIds.has(m.id) && info;
                    const s = markStyle(m);
                    const side = s.labelSide !== "auto" ? s.labelSide : m.label_x < m.x + m.w / 2 ? "right" : "left";
                    const sized = m.label_w != null;
                    const selected = m.id === selectedMarkId;
                    return (
                      <div
                        key={m.id}
                        ref={(el) => (el ? labelElsRef.current.set(m.id, el) : labelElsRef.current.delete(m.id))}
                        className={`rfi-mk-label${full ? " full" : ""}${sized ? " sized" : ""}${selected ? " selected" : ""}${canEditMark(m) ? " draggable" : ""}${
                          activeQuestionId ? (m.question_id === activeQuestionId ? " focus" : " dimmed") : ""
                        }`}
                        style={{
                          left: m.label_x * pw,
                          top: m.label_y * ph,
                          fontSize: Math.max(4, s.fontSize * unit),
                          ...(sized ? { width: m.label_w * pw, minHeight: m.label_h * ph, maxWidth: "none" } : { maxWidth: `${s.labelWidth}em` }),
                          textAlign: s.labelAlign,
                          justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[s.labelAlign],
                          color: s.textColor,
                          background: s.labelBg,
                          borderColor: s.labelBorder,
                          borderWidth: Math.max(1, s.lineWidth * unit),
                          transform: LABEL_TRANSFORM[side] || LABEL_TRANSFORM.left,
                        }}
                        onPointerDown={(e) => onLabelPointerDown(e, m)}
                        onPointerMove={onLabelPointerMove}
                        onPointerUp={endLabelDrag}
                        onPointerCancel={endLabelDrag}
                        title={info ? `${P}${info.num}: ${info.q.text}` : `${Noun} was removed`}
                      >
                        <span className="rfi-mk-label-text">
                          <strong>{tag}</strong>
                          {full && <span>: {info.q.text}</span>}
                          {/* The answer under the question, in red — a client sees their unsent draft first. */}
                          {full && ((isClient && info.q.draft) || info.q.answer) && (
                            <span className="rfi-mk-label-answer">
                              <strong>A:</strong> {(isClient && info.q.draft) || info.q.answer}
                            </span>
                          )}
                          {/* Who answered and when — for an answer the client gave. */}
                          {full && answerAuthorStamp(info.q, isClient) && (
                            <span className="rfi-mk-label-author">{answerAuthorStamp(info.q, isClient)}</span>
                          )}
                        </span>
                        {selected && canEditMark(m) && (
                          <span
                            className={`rfi-mk-label-resize ${side === "bottom" ? "top" : "bottom"}-${side === "right" ? "left" : "right"}`}
                            title="Drag to resize the box — double-click to fit it to the text"
                            onPointerDown={(e) => onLabelResizePointerDown(e, m, side)}
                            onPointerMove={onLabelResizePointerMove}
                            onPointerUp={endLabelResize}
                            onPointerCancel={endLabelResize}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              resetLabelSize(m.id);
                            }}
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* Remove buttons for the selected mark's extra leader lines */}
                  {canEditMark(selectedMark) &&
                    !addingLine &&
                    selectedMark?.page === pageNum &&
                    extraLeaderLines(selectedMark, markStyle(selectedMark), pw, ph).map((l, i) => (
                      <button
                        key={i}
                        type="button"
                        className="rfi-mk-line-del"
                        style={{ left: l.end[0], top: l.end[1] }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => updateLines(selectedMark.id, (ls) => ls.filter((_, n) => n !== i))}
                        aria-label="Remove this leader line"
                        title="Remove this leader line"
                      >
                        <i className="bi bi-x" />
                      </button>
                    ))}

                  {/* Delete button for the selected mark */}
                  {pageMarks
                      .filter((m) => m.id === selectedMarkId && canEditMark(m))
                      .map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className="rfi-mk-mark-del"
                          style={{ left: (m.x + m.w) * pw, top: m.y * ph }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => removeMark(m.id)}
                          aria-label="Remove this mark"
                          title="Remove mark (Del)"
                        >
                          <i className="bi bi-trash" />
                        </button>
                      ))}

                  {/* Lines from placed images to the question they're connected to (imageLink). Whoever may
                      move the image (a client: its own) can drag the line's ends and bend it — see onLinkPointerDown. */}
                  <svg className="rfi-mk-links" width={pw} height={ph} aria-hidden="true">
                    {pageImages.map((im) => {
                      const link = imageLink(im, pageMarks, pw, ph, labelBoxes);
                      if (!link) return null;
                      const ls = imageLinkStyle(link.mark);
                      const lw = ls.lineWidth * unit;
                      const pts = [link.start, ...(link.bend ? [link.bend] : []), link.end];
                      const linePoints = pts.map((p) => p.join(",")).join(" ");
                      const [ex, ey] = link.end;
                      const [fx, fy] = pts[pts.length - 2];
                      const a = Math.atan2(ey - fy, ex - fx);
                      const len = Math.max(6, lw * 5);
                      const pt = (da) => `${ex - len * Math.cos(a + da)},${ey - len * Math.sin(a + da)}`;
                      const dimmed = activeQuestionId && im.question_id !== activeQuestionId;
                      const editable = canMoveImage(im);
                      const showHandles = editable && im.id === selectedImageId;
                      // Bend handle: the dragged bend, else a ghost at the middle of the straight line.
                      const bendAt = link.bend || [(link.start[0] + ex) / 2, (link.start[1] + ey) / 2];
                      const handle = (part, [hx, hy], ghost = false, title = "") => (
                        <circle
                          key={part}
                          cx={hx}
                          cy={hy}
                          r={6}
                          className={`rfi-mk-handle${ghost ? " rfi-mk-handle-ghost" : ""}`}
                          onPointerDown={(e) => onLinkPointerDown(e, im, part, link)}
                          onPointerMove={onLinkPointerMove}
                          onPointerUp={endLinkDrag}
                          onPointerCancel={endLinkDrag}
                          onDoubleClick={() => resetLinkPoint(im.id, part)}
                        >
                          <title>{title}</title>
                        </circle>
                      );
                      return (
                        <g key={im.id} className={dimmed ? "dimmed" : undefined}>
                          <polyline
                            points={linePoints}
                            fill="none"
                            stroke={ls.lineColor}
                            strokeWidth={lw}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeDasharray={ls.lineStyle === "dashed" ? `${lw * 5} ${lw * 3}` : ls.lineStyle === "dotted" ? `0 ${lw * 2.5}` : undefined}
                          />
                          {ls.lineEnd === "dot" && <circle cx={ex} cy={ey} r={Math.max(2, lw * 1.8)} fill={ls.lineColor} />}
                          {ls.lineEnd === "arrow" && <polygon points={`${ex},${ey} ${pt(0.45)} ${pt(-0.45)}`} fill={ls.lineColor} />}
                          {editable && (
                            // Wide invisible hit area: click to select the image, drag to bend the line.
                            <polyline
                              points={linePoints}
                              className="rfi-mk-line-hit"
                              strokeWidth={Math.max(12, lw * 4)}
                              onPointerDown={(e) => onLinkPointerDown(e, im, "bend", link)}
                              onPointerMove={onLinkPointerMove}
                              onPointerUp={endLinkDrag}
                              onPointerCancel={endLinkDrag}
                            />
                          )}
                          {showHandles && (
                            <>
                              {handle("start", link.start, false, "Drag to move this end along the image · double-click to reset")}
                              {handle("bend", bendAt, !link.bend, "Drag to bend the line · double-click to straighten")}
                              {link.box.w > 0 && handle("end", link.end, false, "Drag to move this end along the label · double-click to reset")}
                            </>
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  {/* Lock / delete for the selected image */}
                  {canMoveImage(selectedImage) && (
                    <div
                      className="rfi-mk-img-toolbar"
                      style={{ left: (selectedImage.x + selectedImage.w) * pw, top: selectedImage.y * ph }}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {canEditNoteText(selectedImage) && !selectedImage.locked && (
                        <>
                          <button
                            type="button"
                            className={editingNoteId === selectedImage.id ? "active" : ""}
                            onClick={() => setEditingNoteId(selectedImage.id)}
                            title="Edit the text"
                            aria-label="Edit the note's text"
                          >
                            <i className="bi bi-pencil" />
                          </button>
                          <button
                            type="button"
                            onClick={() => updateNote(selectedImage.id, { font_size: Math.max(NOTE_MIN_FONT, (selectedImage.font_size || NOTE_DEFAULT_FONT) - 2) })}
                            disabled={(selectedImage.font_size || NOTE_DEFAULT_FONT) <= NOTE_MIN_FONT}
                            title="Smaller text"
                            aria-label="Smaller text"
                          >
                            A−
                          </button>
                          <button
                            type="button"
                            onClick={() => updateNote(selectedImage.id, { font_size: Math.min(NOTE_MAX_FONT, (selectedImage.font_size || NOTE_DEFAULT_FONT) + 2) })}
                            disabled={(selectedImage.font_size || NOTE_DEFAULT_FONT) >= NOTE_MAX_FONT}
                            title="Larger text"
                            aria-label="Larger text"
                          >
                            A+
                          </button>
                        </>
                      )}
                      {questions.length > 0 && (
                        <select
                          className="rfi-mk-img-link"
                          value={questionIndex.has(selectedImage.question_id) ? selectedImage.question_id : ""}
                          onChange={(e) => linkImage(selectedImage.id, e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          title={`Connect this ${isTextNote(selectedImage) ? "note" : "image"} to a ${kind.noun} with a line`}
                          aria-label={`Connect to ${kind.noun}`}
                        >
                          <option value="">Link to {kind.noun}…</option>
                          {questions.map((q, i) => (
                            <option key={q.id} value={q.id}>
                              {P}
                              {i + 1} — {q.text.length > 40 ? `${q.text.slice(0, 40)}…` : q.text}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className={selectedImage.locked ? "active" : ""}
                        onClick={() => toggleImageLock(selectedImage.id)}
                        title={selectedImage.locked ? "Unlock — allow moving and resizing" : "Lock in place"}
                        aria-pressed={selectedImage.locked}
                      >
                        <i className={`bi ${selectedImage.locked ? "bi-lock-fill" : "bi-unlock"}`} /> {selectedImage.locked ? "Locked" : "Lock"}
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => removeImage(selectedImage.id)}
                        title={`Remove ${isTextNote(selectedImage) ? "note" : "image"}${selectedImage.locked ? "" : " (Del)"}`}
                        aria-label={`Remove ${isTextNote(selectedImage) ? "note" : "image"}`}
                      >
                        <i className="bi bi-trash" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Collapsed Style panel: an always-visible rail to reopen it (the toolbar's
              Style button only exists once a PDF is open). */}
          {canStyle && !styleOpen && (
            <button type="button" className="rfi-mk-style-rail" onClick={() => setStyleOpen(true)} title="Show style panel">
              <i className="bi bi-chevron-left" />
              <i className="bi bi-palette" />
              <span>Style</span>
            </button>
          )}

          {canStyle && styleOpen && (
            <RfiMarkStylePanel
              style={selectedMark ? markStyle(selectedMark) : defaultStyle}
              target={
                selectedMark
                  ? `Editing selected mark — ${selectedQ ? `${P}${selectedQ.num}` : selectedMark.question_id ? `removed ${kind.noun}` : `box without a ${kind.noun}`}, page ${selectedMark.page}`
                  : "Default for new marks — select a mark on the drawing to style just that one"
              }
              editTips={!selectedMark || canEditMark(selectedMark)}
              onChange={changeStyle}
              onReset={resetStyle}
              onApplyAll={() => applyStyleTo(() => true)}
              onApplyQuestion={
                selectedMark && selectedQ
                  ? { label: `${P}${selectedQ.num}`, fn: () => applyStyleTo((m) => m.question_id === selectedMark.question_id) }
                  : null
              }
              onMakeDefault={
                selectedMark
                  ? () => {
                      const style = markStyle(selectedMark);
                      setDefaultStyle(style);
                      storeDefaultStyle(style);
                      toast.success("Saved as the default style for new marks.");
                    }
                  : null
              }
              onClose={() => setStyleOpen(false)}
              labelSection={`${Noun} label`}
              lineCustomEnd={selectedMark?.line_end_x != null}
              onAddLine={canAddLine ? () => setAddingLine((v) => !v) : null}
              addingLine={addingLine}
              onResetLine={
                canEditMark(selectedMark) && (selectedMark.line_end_x != null || selectedMark.line_bend_x != null)
                  ? () => resetLine(selectedMark.id, { end: true, bend: true })
                  : null
              }
            />
          )}
        </div>
      </div>

      {/* Client: answer popup for a question clicked on the drawing (see focusQuestionFromMark). */}
      {answerPopup && (() => {
        const info = questionIndex.get(answerPopup.qid);
        if (!info) return null;
        const { q, num } = info;
        const received = !!q.response_received_date;
        const draft = clientText(q);
        const W = 340;
        const left = Math.max(8, Math.min(answerPopup.x + 10, window.innerWidth - W - 8));
        const top = Math.max(8, Math.min(answerPopup.y + 10, window.innerHeight - 260));
        const submit = async () => {
          if (await saveClientDraft(q)) setAnswerPopup(null);
        };
        return (
          <div ref={answerPopupRef} className="rfi-mk-answer-pop" style={{ left, top, width: W }} role="dialog" aria-label={`Answer ${P}${num}`}>
            <div className="rfi-mk-answer-pop-head">
              <span className={`rfi-question-badge${received ? " rfi-question-badge-received" : ""}`}>
                <span>
                  {P}
                  {num}
                </span>
              </span>
              <span className="rfi-mk-answer-pop-q">{q.text}</span>
              <button type="button" className="btn-close btn-sm" aria-label="Close" onClick={() => closeAnswerPopup(false)} />
            </div>
            <textarea
              className="form-control form-control-sm"
              rows={4}
              maxLength={5000}
              autoFocus
              placeholder="Type your answer…"
              aria-label={`Answer to ${P}${num}`}
              value={draft}
              onChange={(e) => setClientDraft(q.id, e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation(); // keep workspace shortcuts (arrows, Esc…) out of the textbox
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
                if (e.key === "Escape") closeAnswerPopup(false);
              }}
              disabled={saveDrafts.isPending}
            />
            <div className="rfi-mk-addq-actions">
              <span className="text-muted">Saved as a draft · Ctrl+Enter</span>
              <button type="button" className="btn btn-sm btn-light" onClick={() => closeAnswerPopup(true)} disabled={saveDrafts.isPending}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-success"
                onClick={submit}
                disabled={saveDrafts.isPending || !draft.trim() || draft.trim() === savedClientText(q)}
              >
                {saveDrafts.isPending ? <span className="spinner-border spinner-border-sm" /> : "Save draft"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary rfi-mk-save-approve"
                onClick={async () => {
                  if (await completeOneAnswer(q, num)) setAnswerPopup(null);
                }}
                disabled={saveDrafts.isPending || completeRfi.isPending || !draft.trim()}
                title="Send this answer to Vectorshades now"
              >
                {completeRfi.isPending ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-check2-circle" /> Save &amp; mark complete</>}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Inside the backdrop, so it shows above the workspace. */}
      <ApproveRfiModal rfi={approveOpen ? record : null} onClose={() => setApproveOpen(false)} onApprove={approveRfi} />
    </div>
  );

  // Portaled to <body> so no transformed/animated ancestor (e.g. .st-modal's
  // slide-up) can become the containing block for this position:fixed overlay.
  return createPortal(workspace, document.body);
}

/**
 * The RFI's free-text Status (same field as "Status" on the RFI form, shown on the weekly status
 * report), editable at the top of the Mark Up sidebar. Saves with PUT {base}/status-note on
 * Save / Enter; Escape puts back the saved value. Read-only (and hidden when blank) without edit rights.
 */
function RfiStatusNoteField({ base, value, canEdit, queryKey }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(value), [value]); // picks up the saved value after a refetch
  const dirty = draft.trim() !== value.trim();

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await api.put(`${base}/status-note`, { status_note: draft.trim() });
      await qc.invalidateQueries({ queryKey });
      toast.success("Status updated.");
    } catch (e) {
      toast.error(`Couldn't update status: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  if (!canEdit) {
    if (!value) return null;
    return (
      <div className="rfi-mk-status">
        <div className="rfi-mk-status-label">Status</div>
        <div className="rfi-mk-status-text">{value}</div>
      </div>
    );
  }
  return (
    <div className="rfi-mk-status">
      <label className="rfi-mk-status-label" htmlFor="rfi-mk-status-input">
        Status <span className="co-optional-label">optional</span>
      </label>
      <div className="d-flex gap-1">
        <input
          id="rfi-mk-status-input"
          type="text"
          className="form-control form-control-sm"
          list="rfi-mk-status-suggestions"
          placeholder="e.g. Awaiting response from architect"
          maxLength={500}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
            if (e.key === "Escape" && dirty) {
              e.stopPropagation(); // first Esc undoes the edit; with nothing to undo, Esc closes the workspace as usual
              setDraft(value);
            }
          }}
        />
        <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={!dirty || saving} title="Save status">
          {saving ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />}
        </button>
      </div>
      <datalist id="rfi-mk-status-suggestions">
        {RFI_STATUS_SUGGESTIONS.map((sug) => (
          <option key={sug} value={sug} />
        ))}
      </datalist>
    </div>
  );
}

/**
 * The RFI's header fields — Internal/External, Type, Addressed To, RFI Number, Title, Date and
 * Expected Response Date — and its linked submissions, editable
 * in the Mark Up sidebar (same rules as the RFI form; saved with PUT {base}/details). The page
 * stamp's type/number line is generated from these, so it updates as soon as they're saved.
 */
function RfiDetailsFields({ base, record, queryKey, submissionOptions }) {
  const qc = useQueryClient();
  const toast = useToast();
  const savedLinks = (record.linked_submission_ids || []).join(","); // a string, so an unchanged refetch doesn't reset the form
  const saved = useMemo(
    () => ({
      scope: record.scope === INTERNAL_SCOPE ? INTERNAL_SCOPE : "External",
      type: record.type || "RFI",
      addressed_to: record.addressed_to || "",
      rfi_number: record.rfi_number || "",
      title: record.title || "",
      date: record.date || "",
      expected_response_date: record.expected_response_date || "",
      linked_submission_ids: savedLinks ? savedLinks.split(",") : [],
    }),
    [record.scope, record.type, record.addressed_to, record.rfi_number, record.title, record.date, record.expected_response_date, savedLinks]
  );
  const [form, setForm] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(saved), [saved]); // picks up the saved values after a refetch
  const dirty = Object.keys(saved).some((k) => String(form[k]).trim() !== String(saved[k]).trim());
  const isInternal = form.scope === INTERNAL_SCOPE;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  async function save() {
    if (!dirty || saving) return;
    if (!form.title.trim()) {
      toast.error("Title is required.");
      return;
    }
    if (!form.date || !form.expected_response_date) {
      toast.error("Date and Expected Response Date are required.");
      return;
    }
    if (isInternal && saved.scope !== INTERNAL_SCOPE && !window.confirm("Switching to Internal sends this RFI back for admin approval. Continue?")) return;
    setSaving(true);
    try {
      const res = await api.put(`${base}/details`, { ...form, title: form.title.trim(), rfi_number: form.rfi_number.trim() });
      await qc.invalidateQueries({ queryKey });
      toast.success(res?.message || "RFI updated.");
    } catch (e) {
      toast.error(`Couldn't update the RFI: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rfi-mk-status rfi-mk-section">
      <summary className="rfi-mk-status-label">
        <i className="bi bi-pencil-square" /> # Details {dirty && <span className="rfi-mk-unsaved">unsaved</span>}
      </summary>
      <div className="rfi-mk-fields">
        <label>
          <span>Internal / External</span>
          <select
            className="form-select form-select-sm"
            value={form.scope}
            onChange={(e) => set({ scope: e.target.value, ...(e.target.value === INTERNAL_SCOPE ? { addressed_to: "" } : {}) })}
          >
            {RFI_SCOPES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Type</span>
          <select
            className="form-select form-select-sm"
            value={form.type}
            onChange={(e) => set({ type: e.target.value, ...(e.target.value === CONNECTION_DESIGN_TYPE ? { addressed_to: "" } : {}) })}
          >
            {/* An older RFI saved as a type no longer offered keeps it. */}
            {(RFI_TYPES.includes(saved.type) ? RFI_TYPES : [...RFI_TYPES, saved.type]).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Addressed To</span>
          {isInternal ? (
            <input className="form-control form-control-sm" value="Admin (internal)" disabled readOnly />
          ) : form.type === CONNECTION_DESIGN_TYPE ? (
            <input className="form-control form-control-sm" value="Connection Engineer (internal)" disabled readOnly />
          ) : (
            <select className="form-select form-select-sm" value={form.addressed_to} onChange={(e) => set({ addressed_to: e.target.value })}>
              <option value="">Select…</option>
              {RFI_ADDRESSEES.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          )}
        </label>
        <label>
          <span>RFI Number</span>
          <input
            type="text"
            className="form-control form-control-sm"
            placeholder="e.g. RFI-001"
            value={form.rfi_number}
            onChange={(e) => set({ rfi_number: e.target.value })}
          />
        </label>
        <label className="wide">
          <span>
            Title <span className="text-danger">*</span>
          </span>
          <input type="text" className="form-control form-control-sm" placeholder="Brief subject" value={form.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label>
          <span>
            Date <span className="text-danger">*</span>
          </span>
          <input type="date" className="form-control form-control-sm" value={form.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
        <label>
          <span>
            Expected Response <span className="text-danger">*</span>
          </span>
          <input
            type="date"
            className="form-control form-control-sm"
            value={form.expected_response_date}
            onChange={(e) => set({ expected_response_date: e.target.value })}
          />
        </label>
        <RfiLinkedSubmissionsField
          ids={form.linked_submission_ids}
          options={submissionOptions}
          onChange={(ids) => set({ linked_submission_ids: ids })}
        />
      </div>
      <div className="rfi-mk-section-actions">
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setForm(saved)} disabled={!dirty || saving}>
          Undo
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={!dirty || saving}>
          {saving ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />} Save details
        </button>
      </div>
    </details>
  );
}

/**
 * A Change Order's main fields — CO #, Date, Change, Notes, Hours, Currency, Amount per hour — and its
 * linked submissions, editable in the Mark Up sidebar (same rules as the CO form). Only the changed
 * fields are sent (PUT {base}/details), and then passed to `onSaved`.
 */
function CoDetailsFields({ base, record, queryKey, submissionOptions, onSaved }) {
  const qc = useQueryClient();
  const toast = useToast();
  const savedLinks = (record.linked_submission_ids || []).join(","); // a string, so an unchanged refetch doesn't reset the form
  const saved = useMemo(
    () => ({
      co_number: record.co_number || "",
      date: record.date || "",
      change_type: record.change_type || "",
      notes: record.notes || "",
      hours: String(record.hours ?? ""),
      currency: record.currency || "USD",
      amount: String(record.amount ?? ""),
      linked_submission_ids: savedLinks ? savedLinks.split(",") : [],
    }),
    [record.co_number, record.date, record.change_type, record.notes, record.hours, record.currency, record.amount, savedLinks]
  );
  const [form, setForm] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(saved), [saved]); // picks up the saved values after a refetch
  const changedKeys = Object.keys(saved).filter((k) => String(form[k]).trim() !== String(saved[k]).trim());
  const dirty = changedKeys.length > 0;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const total = (Number(form.hours) || 0) * (Number(form.amount) || 0) + (Number(record.pe_fee) || 0);
  // Completed submissions aren't offered (as on the CO form), but ones already linked keep their name.
  const linkOptions = submissionOptions.filter((s) => saved.linked_submission_ids.includes(String(s.id)) || !String(s.tag || "").startsWith("completed"));

  async function save() {
    if (!dirty || saving) return;
    if (!form.co_number.trim() || !form.date || !form.change_type.trim()) {
      toast.error("CO #, Date and Change are required.");
      return;
    }
    const changes = Object.fromEntries(changedKeys.map((k) => [k, typeof form[k] === "string" ? form[k].trim() : form[k]]));
    setSaving(true);
    try {
      const res = await api.put(`${base}/details`, changes);
      onSaved?.(changes);
      await qc.invalidateQueries({ queryKey });
      toast.success(res?.message || "Change order updated.");
    } catch (e) {
      toast.error(`Couldn't update the change order: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rfi-mk-status rfi-mk-section">
      <summary className="rfi-mk-status-label">
        <i className="bi bi-pencil-square" /> # Details {dirty && <span className="rfi-mk-unsaved">unsaved</span>}
      </summary>
      <div className="rfi-mk-fields">
        <label>
          <span>
            CO # <span className="text-danger">*</span>
          </span>
          <input type="text" className="form-control form-control-sm" placeholder="e.g. 001" value={form.co_number} onChange={(e) => set({ co_number: e.target.value })} />
        </label>
        <label>
          <span>
            Date <span className="text-danger">*</span>
          </span>
          <input type="date" className="form-control form-control-sm" value={form.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
        <div className="wide">
          <label htmlFor="rfi-mk-co-change">
            <span>
              Change <span className="text-danger">*</span>
            </span>
          </label>
          <SearchableDropdown
            id="rfi-mk-co-change"
            className="form-control form-control-sm"
            value={form.change_type}
            onChange={(v) => set({ change_type: v })}
            options={CHANGE_TYPES}
            placeholder="Select or type a change type"
          />
        </div>
        <label className="wide">
          <span>Notes</span>
          <textarea className="form-control form-control-sm" rows={3} placeholder="Additional details…" value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </label>
        <label>
          <span>Hours</span>
          <input type="number" step="0.1" min="0" className="form-control form-control-sm" placeholder="0.0" value={form.hours} onChange={(e) => set({ hours: e.target.value })} />
        </label>
        <label>
          <span>Currency</span>
          <select className="form-select form-select-sm" value={form.currency} onChange={(e) => set({ currency: e.target.value })}>
            {(CURRENCIES.includes(saved.currency) ? CURRENCIES : [...CURRENCIES, saved.currency]).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Amount (per hour)</span>
          <input type="number" step="0.01" min="0" className="form-control form-control-sm" placeholder="0.00" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
        </label>
        <label>
          <span>Total</span>
          <input className="form-control form-control-sm" value={`${form.currency} ${total.toFixed(2)}`} title="Hours × rate + PE S&S Calc Fee" disabled readOnly />
        </label>
        <RfiLinkedSubmissionsField ids={form.linked_submission_ids} options={linkOptions} onChange={(ids) => set({ linked_submission_ids: ids })} />
      </div>
      <div className="rfi-mk-section-actions">
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setForm(saved)} disabled={!dirty || saving}>
          Undo
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={!dirty || saving}>
          {saving ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />} Save details
        </button>
      </div>
    </details>
  );
}

/**
 * A Change Order's Application Details (the same fields as on the CO form, printed on the CO application
 * PDF that also fronts the markup export), editable in the Mark Up sidebar. Saved with
 * POST {base}/application, then passed to `onSaved` with the keys that changed. Download saves any
 * changes first, like Download Application on the CO form, and uses the CO's saved main fields.
 */
function CoApplicationFields({ base, record, queryKey, defaults, onSaved }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [edits, setEdits] = useState({}); // only what the user has changed, as on the CO form
  const [saving, setSaving] = useState(false);
  const source = { saved: record.application, defaults, notes: record.notes };
  const values = applicationValues({ ...source, edits });
  const before = cleanApplication(applicationValues(source));
  const application = cleanApplication(values);
  const changedKeys = Object.keys(edits).filter((k) => JSON.stringify(application[k]) !== JSON.stringify(before[k]));
  const dirty = changedKeys.length > 0;
  const [downloading, setDownloading] = useState(false);
  const busy = saving || downloading;

  /** → false when saving failed. */
  async function save() {
    if (!dirty) return true;
    setSaving(true);
    try {
      await api.post(`${base}/application`, { application });
      onSaved?.({ application, applicationKeys: changedKeys });
      await qc.invalidateQueries({ queryKey });
      setEdits({});
      toast.success("Application details saved.");
      return true;
    } catch (e) {
      toast.error(`Couldn't save the application details: ${e.message}`);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function download() {
    setDownloading(true);
    try {
      if (await save()) await downloadChangeOrderPdf(record, application);
    } catch (e) {
      console.error("[CO application]", e);
      toast.error(`Couldn't generate the Change Order PDF: ${e.message}`);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <details className="rfi-mk-status rfi-mk-section">
      <summary className="rfi-mk-status-label">
        <i className="bi bi-file-earmark-pdf" /> Application Details {dirty && <span className="rfi-mk-unsaved">unsaved</span>}
      </summary>
      <fieldset disabled={busy}>
        <ChangeOrderApplicationFields compact values={values} onChange={(key, value) => setEdits((prev) => ({ ...prev, [key]: value }))} />
      </fieldset>
      <div className="rfi-mk-section-actions flex-wrap">
        <button
          type="button"
          className="btn btn-sm btn-outline-primary me-auto"
          onClick={download}
          disabled={busy}
          title={dirty ? "Save the application details and download the Change Order PDF" : "Download the Change Order PDF"}
        >
          {downloading ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-download" />} Download
        </button>
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setEdits({})} disabled={!dirty || busy}>
          Undo
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={!dirty || busy}>
          {saving && !downloading ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />} Save
        </button>
      </div>
    </details>
  );
}

/** Linked Submissions in the Details section: search the project's submissions to link, × to unlink. `ids` are strings. */
function RfiLinkedSubmissionsField({ ids, options, onChange }) {
  const [query, setQuery] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const q = query.trim().toLowerCase();
  const matches = options
    .filter((s) => !ids.includes(String(s.id)))
    .filter((s) => !q || String(s.id).includes(q) || (s.submission_name || "").toLowerCase().includes(q))
    .slice(0, 8);

  return (
    <div className="wide">
      <label className="rfi-mk-links-label" htmlFor="rfi-mk-link-input">
        <span>
          Linked Submissions <span className="co-optional-label">optional</span>
        </span>
      </label>
      <div className="sd-wrap co-link-search">
        <i className="bi bi-search co-link-search-icon" />
        <input
          id="rfi-mk-link-input"
          type="text"
          className="form-control form-control-sm"
          placeholder="Search by submission # or name…"
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setListOpen(true);
          }}
          onFocus={() => setListOpen(true)}
          onClick={() => setListOpen(true)}
          onBlur={() => setListOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && listOpen) {
              e.stopPropagation(); // first Esc closes the list, not the workspace
              setListOpen(false);
            }
          }}
        />
        {listOpen && (matches.length > 0 || q) && (
          <div className="sd-list">
            {matches.map((s) => (
              <div
                key={s.id}
                className="sd-item co-link-sd-item"
                onMouseDown={(e) => {
                  e.preventDefault(); // keep focus in the search box
                  onChange([...ids, String(s.id)]);
                  setQuery("");
                  setListOpen(false);
                }}
              >
                <span className="co-link-sd-main">
                  <span className="co-link-sd-id">#{s.id}</span>
                  <span>{s.submission_name || "Untitled"}</span>
                </span>
              </div>
            ))}
            {!matches.length && <div className="small text-muted px-2 py-1">No matching submissions.</div>}
          </div>
        )}
      </div>
      {ids.length > 0 && (
        <div className="co-linked-submissions rfi-mk-linked-subs">
          {ids.map((id) => {
            const name = options.find((s) => String(s.id) === id)?.submission_name || "Unknown submission";
            return (
              <div className="co-linked-row" key={id}>
                <span className="co-linked-row-name" title={name}>
                  <span className="co-linked-row-id">#{id}</span> {name}
                </span>
                <button type="button" className="co-link-remove" onClick={() => onChange(ids.filter((x) => x !== id))} aria-label={`Unlink submission #${id}`}>
                  <i className="bi bi-x-lg" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The page-details stamp's text for the open PDF: each line can be typed over (blank = generated
 * from the RFI, so it still follows type/number/date changes), and page numbering can start at
 * any number with any total ("Page No: 3 OF 10"). Saved with PUT {base}/markups/:docId/stamp-settings.
 */
function PageStampSettingsFields({ base, doc, record, onSaved }) {
  const toast = useToast();
  const toForm = (s) => ({
    project: s?.project || "",
    label: s?.label || "",
    date: s?.date || "",
    page_start: s?.page_start != null ? String(s.page_start) : "",
    page_total: s?.page_total != null ? String(s.page_total) : "",
  });
  const saved = useMemo(() => toForm(doc.stamp_settings), [doc.stamp_settings]);
  const [form, setForm] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(saved), [saved]);
  const dirty = Object.keys(saved).some((k) => form[k].trim() !== saved[k].trim());
  const auto = rfiPageStampDefaults(record);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const customized = Object.values(saved).some((v) => v.trim());

  async function save(next = form) {
    if (saving) return;
    setSaving(true);
    try {
      const res = await api.put(`${base}/markups/${doc.id}/stamp-settings`, next);
      onSaved(res.doc);
      toast.success("Page stamp updated.");
    } catch (e) {
      toast.error(`Couldn't update the page stamp: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  const textField = (key, label) => (
    <label className="wide">
      <span>{label}</span>
      <input
        type="text"
        className="form-control form-control-sm"
        maxLength={120}
        placeholder={auto[key] ? `${auto[key]} (automatic)` : "(automatic)"}
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );
  const pageField = (key, label, placeholder) => (
    <label>
      <span>{label}</span>
      <input
        type="number"
        min={1}
        max={9999}
        step={1}
        className="form-control form-control-sm"
        placeholder={placeholder}
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );

  return (
    <details className="rfi-mk-status rfi-mk-section">
      <summary className="rfi-mk-status-label">
        <i className="bi bi-card-heading" /> Page stamp <span className="co-optional-label">this PDF</span>
        {dirty && <span className="rfi-mk-unsaved">unsaved</span>}
      </summary>
      <div className="small text-muted mb-2">Leave a line blank to use the RFI&apos;s own value — it then updates when the RFI changes.</div>
      <div className="rfi-mk-fields">
        {textField("project", "Project line")}
        {textField("label", "Type / number line")}
        {textField("date", "Date line")}
        {pageField("page_start", "First page no.", "1")}
        {pageField("page_total", "Total pages (OF)", "auto")}
      </div>
      <div className="rfi-mk-section-actions">
        {customized && (
          <button type="button" className="btn btn-sm btn-outline-secondary me-auto" onClick={() => save(toForm(null))} disabled={saving} title="Clear every override">
            Reset to automatic
          </button>
        )}
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setForm(saved)} disabled={!dirty || saving}>
          Undo
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => save()} disabled={!dirty || saving}>
          {saving ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />} Save stamp
        </button>
      </div>
    </details>
  );
}
