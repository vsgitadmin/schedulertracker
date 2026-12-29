import { API_URL } from "./api";
import { resolveMarkStyle } from "../components/RfiMarkStylePanel";
import { isProfileShape, PROFILE_SHAPES, profilePath } from "./profileShapes";
import { RFI_MARKUP, fmtMarkupDate } from "./markupKinds";

// Mark geometry shared by the Mark Up workspace (SVG on screen) and the PDF
// export below, so a downloaded markup matches what was drawn.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A mark's effective style. Marks saved before styles existed have none —
 * they keep the original side-of-label → nearest-point line rather than
 * jumping to the newer center-to-center default. */
export function markStyle(mark) {
  return mark.style ? resolveMarkStyle(mark.style) : resolveMarkStyle({ labelSide: "auto", boxAnchor: "nearest" });
}

/** Where the leader line meets the box (px), per the style's boxAnchor; null when it'd be hidden inside the box. */
export function boxAnchorPoint(anchor, x, y, w, h, lx, ly) {
  switch (anchor) {
    case "top":
      return [x + w / 2, y];
    case "right":
      return [x + w, y + h / 2];
    case "bottom":
      return [x + w / 2, y + h];
    case "left":
      return [x, y + h / 2];
    case "center":
      return [x + w / 2, y + h / 2];
    case "edge-center": {
      // On the box border, along the line from the box's center to (lx, ly).
      const cx = x + w / 2;
      const cy = y + h / 2;
      const dx = lx - cx;
      const dy = ly - cy;
      const t = Math.min(dx ? w / 2 / Math.abs(dx) : Infinity, dy ? h / 2 / Math.abs(dy) : Infinity);
      return t >= 1 ? null : [cx + dx * t, cy + dy * t];
    }
    default: {
      const ex = clamp(lx, x, x + w);
      const ey = clamp(ly, y, y + h);
      return ex === lx && ey === ly ? null : [ex, ey];
    }
  }
}

/**
 * SVG path for a revision-cloud border around a rectangle: a run of scallop
 * arcs along each edge. The rectangle is walked clockwise, so sweep-flag 1
 * makes every arc bulge outward. A radius a bit larger than half the segment
 * keeps the scallops shallower than full semicircles.
 */
export function cloudPath(x, y, w, h, scallop, inward = false) {
  const pts = [];
  const edge = (x1, y1, x2, y2) => {
    const n = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1) / (scallop * 2)));
    for (let i = 1; i <= n; i++) pts.push([x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n]);
  };
  edge(x, y, x + w, y);
  edge(x + w, y, x + w, y + h);
  edge(x + w, y + h, x, y + h);
  edge(x, y + h, x, y);
  return scallopPath([x, y], pts, inward);
}

/** Arcs from `start` through each point in turn (clockwise walk: sweep 1 bulges out, 0 bulges in). */
function scallopPath(start, pts, inward) {
  let d = `M${start[0]},${start[1]}`;
  let prev = start;
  for (const p of pts) {
    const r = (Math.hypot(p[0] - prev[0], p[1] - prev[1]) / 2) * 1.15;
    d += ` A${r},${r} 0 0 ${inward ? 0 : 1} ${p[0]},${p[1]}`;
    prev = p;
  }
  return `${d} Z`;
}

/** Revision cloud around the ellipse inscribed in the box: scallops evenly spaced along its perimeter. */
export function ellipseCloudPath(x, y, w, h, scallop, inward = false) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const SAMPLES = 360;
  const at = (i) => {
    const t = (i / SAMPLES) * 2 * Math.PI;
    return [cx + (w / 2) * Math.cos(t), cy + (h / 2) * Math.sin(t)]; // y-down, so increasing t walks clockwise
  };
  const cum = [0];
  for (let i = 1; i <= SAMPLES; i++) cum.push(cum[i - 1] + Math.hypot(at(i)[0] - at(i - 1)[0], at(i)[1] - at(i - 1)[1]));
  const total = cum[SAMPLES];
  const n = Math.max(6, Math.round(total / (scallop * 2)));
  const pts = [];
  let j = 0;
  for (let k = 1; k <= n; k++) {
    const target = (total * k) / n;
    while (j < SAMPLES && cum[j + 1] < target) j++;
    if (k === n) {
      pts.push(at(0));
      break;
    }
    const f = (target - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const a = at(j);
    const b = at(j + 1);
    pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return scallopPath(at(0), pts, inward);
}

/**
 * The mark's box outline per its style: { d: SVG path (y-down px), dash: [on, off] | undefined }.
 * Shared by the workspace and the PDF export so both draw the same shape.
 */
export function markBoxPath(s, x, y, w, h, unit) {
  const profile = profilePath(s.borderStyle, x, y, w, h);
  if (profile) return { d: profile };
  const borderW = s.borderWidth * unit;
  const dashed = s.borderStyle === "dashed" || s.borderStyle === "ellipse-dashed";
  const dash = dashed ? [borderW * 4, borderW * 2.5] : undefined;
  const scallop = (min) => Math.min(s.cloudSize * unit, Math.max(2, min / 3));
  const inward = s.cloudArc === "in";
  switch (s.borderStyle) {
    case "cloud":
      return { d: cloudPath(x, y, w, h, scallop(Math.min(w, h)), inward) };
    case "cloud-ellipse":
      return { d: ellipseCloudPath(x, y, w, h, scallop(Math.min(w, h)), inward) };
    case "ellipse":
    case "ellipse-dashed": {
      const rx = w / 2;
      const ry = h / 2;
      return { d: `M${x},${y + ry} A${rx},${ry} 0 1 1 ${x + w},${y + ry} A${rx},${ry} 0 1 1 ${x},${y + ry} Z`, dash };
    }
    default:
      return { d: `M${x},${y} H${x + w} V${y + h} H${x} Z`, dash };
  }
}

/**
 * Whether a box's fill is multiplied onto the page, like highlighter ink: on
 * white paper it is exactly the fill color, and the drawing's lines stay
 * visible through it even at full opacity. White is painted normally —
 * multiplied it would be invisible, and it's the way to blank an area out.
 */
export const fillMultiplies = (s) => String(s.fillColor).toLowerCase() !== "#ffffff";

/** Ids of the marks that get the full "Qn: text" label — each question's first in reading order. */
export function fullLabelMarkIds(marks) {
  const first = new Map();
  for (const m of marks) {
    if (!m.question_id) continue; // plain box, no label
    const cur = first.get(m.question_id);
    if (!cur || m.page < cur.page || (m.page === cur.page && (m.y < cur.y || (m.y === cur.y && m.x < cur.x)))) {
      first.set(m.question_id, m);
    }
  }
  return new Set([...first.values()].map((m) => m.id));
}

/** The leader line's geometry for a mark on a w×h px page: label anchor, optional bend, box end (null = no line, e.g. a plain box without a label). */
export function leaderLine(m, s, pw, ph) {
  const x = m.x * pw;
  const y = m.y * ph;
  const w = m.w * pw;
  const h = m.h * ph;
  const label = [m.label_x * pw, m.label_y * ph];
  const bend = m.line_bend_x != null ? [m.line_bend_x * pw, m.line_bend_y * ph] : null;
  const from = bend || label;
  const end =
    s.lineStyle === "none" || !m.question_id
      ? null
      : m.line_end_x != null
      ? [x + m.line_end_x * w, y + m.line_end_y * h]
      : boxAnchorPoint(s.boxAnchor, x, y, w, h, from[0], from[1]);
  return { label, bend, from, end };
}

/**
 * A mark's extra leader lines (mark.lines) on a w×h px page, same order: each
 * from the label — or the box's edge on a plain box, which has no label — via
 * an optional bend to its end point. `from` is the point before `end`.
 */
export function extraLeaderLines(m, s, pw, ph) {
  if (s.lineStyle === "none") return [];
  const [x, y, w, h] = [m.x * pw, m.y * ph, m.w * pw, m.h * ph];
  return (m.lines || []).map((l) => {
    const end = [l.x * pw, l.y * ph];
    const bend = l.bend_x != null ? [l.bend_x * pw, l.bend_y * ph] : null;
    const start = m.question_id
      ? [m.label_x * pw, m.label_y * ph]
      : boxAnchorPoint("edge-center", x, y, w, h, ...(bend || end)) || [x + w / 2, y + h / 2];
    return { start, bend, from: bend || start, end };
  });
}

/** Where the ray from `from` (inside rect r) toward `to` leaves r; null when `to` is inside r too. */
function rectExit(r, from, to) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (!dx && !dy) return null;
  const tx = dx ? ((dx > 0 ? r.x + r.w : r.x) - from[0]) / dx : Infinity;
  const ty = dy ? ((dy > 0 ? r.y + r.h : r.y) - from[1]) / dy : Infinity;
  const t = Math.min(tx, ty);
  return t >= 1 ? null : [from[0] + dx * t, from[1] + dy * t];
}

/**
 * The line from a placed image connected to a question (image.question_id) on a w×h px page:
 * from the image's edge to the edge of that question's nearest label ("Q1: …" callout) on the
 * same page. `labelBoxes`: mark id → its label's box in page px ({ x, y, w, h }); a label not in
 * it counts as its anchor point. Returns { start, end, mark }, or null when the question has no
 * label on the page or the two overlap. Dragged points (link_start_* on the image, link_end_* on
 * the label box, link_bend_* on the page) replace the automatic ones; `bend` is null when unset.
 * Also returns `img` and `box` (the label box), the rects those points are relative to.
 */
export function imageLink(im, marks, pw, ph, labelBoxes) {
  if (!im.question_id) return null;
  const r = { x: im.x * pw, y: im.y * ph, w: im.w * pw, h: im.h * ph };
  const c = [r.x + r.w / 2, r.y + r.h / 2];
  let best = null;
  for (const m of marks || []) {
    if (m.page !== im.page || m.question_id !== im.question_id) continue;
    const b = labelBoxes?.get(m.id) || { x: m.label_x * pw, y: m.label_y * ph, w: 0, h: 0 };
    const d = Math.hypot(b.x + b.w / 2 - c[0], b.y + b.h / 2 - c[1]);
    if (!best || d < best.d) best = { m, b, d };
  }
  if (!best) return null;
  const b = best.b;
  const bc = [b.x + b.w / 2, b.y + b.h / 2];
  const set = (v) => v !== null && v !== undefined;
  const bend = set(im.link_bend_x) && set(im.link_bend_y) ? [im.link_bend_x * pw, im.link_bend_y * ph] : null;
  const end = set(im.link_end_x) && set(im.link_end_y) ? [b.x + im.link_end_x * b.w, b.y + im.link_end_y * b.h] : null;
  const start = set(im.link_start_x) && set(im.link_start_y) ? [r.x + im.link_start_x * r.w, r.y + im.link_start_y * r.h] : null;
  // Automatic ends: where the line, aimed at the next point along it, leaves the image / label box.
  const autoStart = start || rectExit(r, c, bend || end || bc) || (bend ? c : null);
  const autoEnd = end || (b.w || b.h ? rectExit(b, bc, bend || autoStart || c) || (bend ? bc : null) : bc);
  return autoStart && autoEnd ? { start: autoStart, bend, end: autoEnd, mark: best.m, img: r, box: b } : null;
}

/** Image links are always red. */
export const IMAGE_LINK_COLOR = "#dc3545";

/** An image link's line style: its mark's width, dash and end marker (solid when that mark's own
 * line is turned off), in IMAGE_LINK_COLOR. */
export function imageLinkStyle(mark) {
  const s = markStyle(mark);
  return { ...s, lineColor: IMAGE_LINK_COLOR, ...(s.lineStyle === "none" ? { lineStyle: "solid" } : {}) };
}

// ---------------------------------------------------------------------------
// Client additions: text notes the client types onto a page (placed items with
// kind "text", stored alongside images) and the "username · date time" line
// shown under the client's images, notes and answers.
// ---------------------------------------------------------------------------

/** A placed item that's a text note rather than an image. */
export const isTextNote = (im) => im?.kind === "text";

/** Text notes: size in px at a 1000px-wide page (like mark styles); keep in step with the server's DEFAULT_NOTE_FONT. */
export const NOTE_DEFAULT_FONT = 14;
export const NOTE_MIN_FONT = 6;
export const NOTE_MAX_FONT = 60;
export const NOTE_COLOR = "#dc2626";
/** The author line under a client's item: this × the item's font size (images use NOTE_DEFAULT_FONT). */
export const AUTHOR_STAMP_SCALE = 0.75;
export const AUTHOR_STAMP_COLOR = "#374151";
export const AUTHOR_STAMP_BG = "#fef9c3"; // keep in step with .rfi-mk-author in globals.css
export const AUTHOR_STAMP_BORDER = "#e5d97a";

/** "jdoe · Dec 21, 2026, 3:45 PM" — blank without a name; the time is left off when unknown. */
export function fmtAuthorStamp(by, at) {
  if (!by) return "";
  const d = at ? new Date(at) : null;
  const when =
    d && !isNaN(d.getTime())
      ? d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
      : "";
  return when ? `${by} · ${when}` : by;
}

/** The author line under a placed image / note: only for ones the client added. */
export const placedAuthorStamp = (im) => (im?.by_client ? fmtAuthorStamp(im.added_by, im.added_at) : "");

/**
 * The author line under a question's answer when the client gave it: their unsent draft
 * (shown only to the client, `withDraft`) or the answer they sent. Blank otherwise.
 */
export function answerAuthorStamp(q, withDraft = false) {
  if (!q) return "";
  if (withDraft && q.draft) return fmtAuthorStamp(q.draft_by, q.draft_at);
  return q.answer && q.answered_by_client ? fmtAuthorStamp(q.answered_by, q.client_answered_at) : "";
}

/** Which side of the label the line leaves from (resolves "auto" to the side facing the box). */
export const labelSideOf = (m, s) => (s.labelSide !== "auto" ? s.labelSide : m.label_x < m.x + m.w / 2 ? "right" : "left");

// ---------------------------------------------------------------------------
// PDF export — the uploaded PDF with its marks, labels and placed images
// added as editable PDF annotations (pdf-lib, loaded on demand).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Page-details stamp (RFI markups: kind.pageStamp) — project, "Clarification#22",
// MM-DD-YY date and "Page No: n OF N" in a blue box with a magenta border. Shown
// on every page in the workspace (draggable; doc.stamps holds moved positions as
// the box's top-left in 0–1 page fractions) and drawn into the export the same way.
// Sizes are px at a 1000px page on its longer side, so the stamp is the same
// physical size on portrait and landscape sheets.
// ---------------------------------------------------------------------------

export const PAGE_STAMP = {
  fontSize: 11,
  lineHeight: 1.25, // × fontSize
  padX: 10,
  padY: 5,
  margin: 18, // default gap to the page's top and right edges
  borderWidth: 1.2,
  fill: "#a9cdf5",
  border: "#ff00ff",
  text: "#0000cc",
};

/** px per stamp unit on a page `w`×`h` px. */
export const pageStampUnit = (w, h) => Math.max(w, h) / 1000;

/**
 * The page number shown on the stamp: numbering starts at settings.page_start (default 1),
 * and "OF" shows settings.page_total (default: the last page's number) — so a PDF that is
 * part of a larger set can read e.g. "3 OF 10".
 */
export function stampPageNumbers(pageNo, totalPages, settings) {
  const start = Number(settings?.page_start) || 1;
  const total = Number(settings?.page_total) || start - 1 + totalPages;
  return { no: start - 1 + pageNo, total };
}

/** The stamp's lines for a page, or null when this kind has no stamp. `settings` is the PDF's stamp_settings. */
export function pageStampLines(kind, record, pageNo, totalPages, settings = null) {
  if (!kind.pageStamp || !record) return null;
  const { no, total } = stampPageNumbers(pageNo, totalPages, settings);
  return [...kind.pageStamp(record, settings), `Page No: ${no} OF ${total}`];
}

/** A page's saved stamp position ({ x, y } fractions of the box's top-left), or null for the default top-right spot. */
export function savedPageStamp(stamps, pageNo) {
  return (stamps || []).find((s) => s.page === pageNo) || null;
}

let pdfLibPromise = null;
const loadPdfLib = () => (pdfLibPromise ||= import("pdf-lib"));

function hexColor(rgb, hex) {
  const n = parseInt(String(hex || "#000000").slice(1), 16) || 0;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

async function fetchBytes(url) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error(`Couldn't download ${url.split("/").pop()} (${res.status})`);
  return res;
}

/** Embeds a placed image; GIF/WebP aren't supported by pdf-lib, so they're re-encoded to PNG via a canvas. */
async function embedImage(pdfDoc, res) {
  const blob = await res.blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return pdfDoc.embedPng(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return pdfDoc.embedJpg(bytes);
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d").drawImage(bmp, 0, 0);
  const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return pdfDoc.embedPng(new Uint8Array(await png.arrayBuffer()));
}

/** Text the standard (WinAnsi) fonts can draw — anything else becomes "?". */
function encodable(font, text) {
  try {
    font.encodeText(text);
    return text;
  } catch {
    return [...text]
      .map((ch) => {
        try {
          font.encodeText(ch);
          return ch;
        } catch {
          return "?";
        }
      })
      .join("");
  }
}

/** Greedy word-wrap of [{text, font}] runs into lines no wider than maxW (Infinity = one line). */
function wrapRuns(runs, size, maxW) {
  const words = [];
  for (const r of runs) {
    r.text.split(/(\s+)/).forEach((part, i) => {
      if (!part) return;
      if (/^\s+$/.test(part)) words.push({ space: true, font: r.font });
      else words.push({ text: part, font: r.font, glue: i === 0 && words.length > 0 && !words[words.length - 1].space });
    });
  }
  const lines = [[]];
  let lineW = 0;
  let pendingSpace = null;
  for (const w of words) {
    if (w.space) {
      pendingSpace = w;
      continue;
    }
    const wordW = w.font.widthOfTextAtSize(w.text, size);
    const spaceW = pendingSpace && lineW > 0 ? pendingSpace.font.widthOfTextAtSize(" ", size) : 0;
    if (lineW > 0 && !w.glue && lineW + spaceW + wordW > maxW) {
      lines.push([]);
      lineW = 0;
    } else if (spaceW) {
      lines[lines.length - 1].push({ text: " ", font: pendingSpace.font, w: spaceW });
      lineW += spaceW;
    }
    lines[lines.length - 1].push({ text: w.text, font: w.font, w: wordW });
    lineW += wordW;
    pendingSpace = null;
  }
  return lines.map((segs) => ({ segs, w: segs.reduce((a, s) => a + s.w, 0) }));
}

/** Rounded-rectangle SVG path (y-down px). */
function roundRectPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  return `M${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${y + h - r} A${r},${r} 0 0 1 ${x + w - r},${y + h} H${x + r} A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} Z`;
}

/**
 * Maps the page as pdf.js shows it (crop box, /Rotate applied; origin
 * bottom-left, y up) onto the page's own user space, so everything below can
 * draw in the same coordinates the workspace saved fractions against.
 */
function viewMatrix(page) {
  const { x, y, width: w, height: h } = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  if (rot === 90) return { m: [0, 1, -1, 0, x + w, y], W: h, H: w, rot };
  if (rot === 180) return { m: [-1, 0, 0, -1, x + w, y + h], W: w, H: h, rot };
  if (rot === 270) return { m: [0, -1, 1, 0, x, y + h], W: h, H: w, rot };
  return { m: [1, 0, 0, 1, x, y], W: w, H: h, rot };
}

const ANNOT_AUTHOR = "VectorShades";
/** "#rrggbb" → [r, g, b] in 0–1, for annotation color entries (/C, /IC). */
function rgbArray(hex) {
  const n = parseInt(String(hex || "#000000").slice(1), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const r3 = (v) => Math.round(v * 1000) / 1000;
/** Annotation line-ending names (/LE) for a mark style's lineEnd. */
const LINE_ENDING = { arrow: "ClosedArrow", dot: "Circle" };
const TEXT_ALIGN_Q = { left: 0, center: 1, right: 2 };

/**
 * Adds one markup doc's marks, labels, images and page stamps (when
 * `stampLines(pageNo, total)` gives one) to its loaded pdf-lib document as PDF
 * annotations — not drawn into the page — so the downloaded file stays
 * editable in Acrobat / Bluebeam: each mark is a Square / Circle annotation
 * (cloudy border for revision clouds) whose comment is its question, each
 * label a FreeText callout with its leader line, each placed image a Stamp
 * (locked when it's locked in the workspace) and each page stamp a FreeText box.
 *
 * Every annotation carries an appearance stream painted with the same drawing
 * code the workspace's shapes follow, so the file looks the same in any viewer
 * until someone edits a markup there.
 */
async function annotateDoc(lib, pdfDoc, { base, doc, items, prefix, stampLines = () => null }) {
  const { rgb, StandardFonts, LineCapStyle, BlendMode, PDFPage, PDFHexString, PDFString } = lib;
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const qIndex = new Map(items.map((q, i) => [q.id, { q, num: i + 1 }]));
  const fullIds = fullLabelMarkIds(doc.marks || []);
  const pages = pdfDoc.getPages();
  const ctx = pdfDoc.context;
  const now = PDFString.fromDate(new Date());
  const hexText = (s) => PDFHexString.fromText(String(s ?? ""));
  let seq = 0;

  const imageCache = new Map();
  const getImage = (filename) => {
    if (!imageCache.has(filename)) {
      imageCache.set(
        filename,
        fetchBytes(`${API_URL}${base}/markups/${doc.id}/images/${encodeURIComponent(filename)}`).then((res) =>
          embedImage(pdfDoc, res)
        )
      );
    }
    return imageCache.get(filename);
  };

  for (let pi = 0; pi < pages.length; pi++) {
    const pageNo = pi + 1;
    const marks = (doc.marks || []).filter((m) => m.page === pageNo);
    const imgs = (doc.images || []).filter((im) => im.page === pageNo);
    const stamp = stampLines(pageNo, pages.length);
    if (!marks.length && !imgs.length && !stamp) continue;

    const page = pages[pi];
    const { m: cm, W, H, rot } = viewMatrix(page);
    const unit = W / 1000; // style sizes are px at a 1000px-wide page (see RfiMarkStylePanel)

    // View space (y-down px from the top-left, as the workspace saves it) → page user space.
    const toUser = ([x, yDown]) => {
      const y = H - yDown;
      return [cm[0] * x + cm[2] * y + cm[4], cm[1] * x + cm[3] * y + cm[5]];
    };
    const userRect = (l, t, r, b) => {
      const pts = [toUser([l, t]), toUser([r, t]), toUser([r, b]), toUser([l, b])];
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };

    /**
     * Adds an annotation covering view box [l, t, r, b] whose appearance is
     * what `draw({ page, svg })` paints — on a scratch page in view space, so
     * the same y-down drawing code serves; its operators become the appearance
     * form, mapped onto the real page by the view matrix.
     */
    const annotate = async ([l, t, r, b], draw, fields) => {
      const scratch = PDFPage.create(pdfDoc);
      scratch.setSize(W, H);
      await draw({ page: scratch, svg: (d, opts) => scratch.drawSvgPath(d, { x: 0, y: H, ...opts }) });
      const ops = scratch.contentStream ? scratch.contentStream.operators : [];
      // The scratch page was never added to the page tree — drop it (and its stream) from the file.
      if (scratch.contentStreamRef) ctx.delete(scratch.contentStreamRef);
      ctx.delete(scratch.ref);
      if (!ops.length) return null;
      const ap = ctx.register(ctx.formXObject(ops, { BBox: [l, H - b, r, H - t], Matrix: cm, Resources: scratch.node.Resources() }));
      const annot = ctx.obj({
        Type: "Annot",
        Rect: userRect(l, t, r, b),
        F: 4, // Print
        T: hexText(ANNOT_AUTHOR),
        M: now,
        CreationDate: now,
        NM: hexText(`vs-${doc.id}-${pageNo}-${++seq}`),
        AP: { N: ap },
        ...fields,
      });
      const ref = ctx.register(annot);
      page.node.addAnnot(ref);
      return ref;
    };


    /** "Q1" tag in a placed item's top-left corner, like .rfi-mk-img-tag. */
    const drawItemTag = (p, im, [l, t, r, b]) => {
      const linked = im.question_id ? qIndex.get(im.question_id) : null;
      if (!linked) return;
      const tag = `${prefix}${linked.num}`;
      const size = Math.max(6, 9 * unit);
      const tw = bold.widthOfTextAtSize(tag, size) + size * 0.8;
      const th = size * 1.5;
      p.drawRectangle({ x: l, y: H - t - th, width: Math.min(tw, r - l), height: Math.min(th, b - t), color: rgb(0.86, 0.21, 0.27) });
      p.drawText(tag, { x: l + size * 0.4, y: H - t - th + size * 0.42, size, font: bold, color: rgb(1, 1, 1) });
    };

    /** The client's "username · date time" line under a placed item whose box ends at `b` (like .rfi-mk-author). */
    const authorLine = (im, baseSize) => {
      const text = placedAuthorStamp(im);
      if (!text) return null;
      const size = baseSize * AUTHOR_STAMP_SCALE;
      return { text: encodable(font, text), size, h: size * 1.75 };
    };
    // On a pale yellow backing (like .rfi-mk-author) so it reads over the drawing's linework.
    const drawAuthorLine = (p, line, l, b) => {
      if (!line) return;
      const padX = line.size * 0.4;
      const top = b + line.size * 0.15;
      const boxH = line.size * 1.5;
      p.drawRectangle({
        x: l,
        y: H - (top + boxH),
        width: font.widthOfTextAtSize(line.text, line.size) + 2 * padX,
        height: boxH,
        color: hexColor(rgb, AUTHOR_STAMP_BG),
        borderColor: hexColor(rgb, AUTHOR_STAMP_BORDER),
        borderWidth: Math.max(0.5, line.size * 0.06),
      });
      p.drawText(line.text, { x: l + padX, y: H - (top + line.size * 1.08), size: line.size, font, color: hexColor(rgb, AUTHOR_STAMP_COLOR) });
    };

    /** A client's text note: its text wrapped to the note's width (red, on a pale backing, like .rfi-mk-note). */
    const noteAnnot = async (im) => {
      const size = Math.max(4 * unit, (im.font_size || NOTE_DEFAULT_FONT) * unit);
      const pad = size * 0.35;
      const lineH = size * 1.3;
      const [l, t, w] = [im.x * W, im.y * H, im.w * W];
      // Wrapped per paragraph, so the note's own line breaks are kept.
      const lines = String(im.text || "")
        .split("\n")
        .flatMap((par) => (par.trim() ? wrapRuns([{ text: encodable(font, par), font }], size, Math.max(size, w - 2 * pad)) : [{ segs: [], w: 0 }]));
      const b = t + Math.max(im.h * H, lines.length * lineH + 2 * pad);
      const author = authorLine(im, size);
      const textColor = hexColor(rgb, NOTE_COLOR);
      await annotate(
        [l, t, l + w, b + (author?.h || 0)],
        ({ page: p }) => {
          p.drawRectangle({ x: l, y: H - b, width: w, height: b - t, color: rgb(1, 1, 1), opacity: 0.85 });
          lines.forEach((line, li) => {
            let tx = l + pad;
            const baseline = t + pad + li * lineH + (lineH - size * 0.925) / 2 + size * 0.718;
            for (const seg of line.segs) {
              p.drawText(seg.text, { x: tx, y: H - baseline, size, font: seg.font, color: textColor });
              tx += seg.w;
            }
          });
          drawItemTag(p, im, [l, t, l + w, b]);
          drawAuthorLine(p, author, l, b);
        },
        {
          Subtype: "FreeText",
          Subj: hexText("Text note"),
          Contents: hexText(`${im.text || ""}${author ? `\n— ${placedAuthorStamp(im)}` : ""}`),
          DA: PDFString.of(`/Helv ${r3(size)} Tf ${rgbArray(NOTE_COLOR).map(r3).join(" ")} rg`),
          F: im.locked ? 4 | 128 : 4, // Print (+ Locked)
          ...(rot ? { Rotate: rot } : {}),
        }
      );
    };

    const imageAnnots = async (list) => {
      for (const im of list) {
        if (isTextNote(im)) {
          await noteAnnot(im);
          continue;
        }
        let img;
        try {
          img = await getImage(im.filename);
        } catch (e) {
          console.error("[markup export] image skipped:", e);
          continue;
        }
        const [l, t, r, b] = [im.x * W, im.y * H, (im.x + im.w) * W, (im.y + im.h) * H];
        const author = authorLine(im, NOTE_DEFAULT_FONT * unit);
        await annotate([l, t, r, b + (author?.h || 0)], ({ page: p }) => {
          p.drawImage(img, { x: l, y: H - b, width: r - l, height: b - t });
          drawItemTag(p, im, [l, t, r, b]);
          drawAuthorLine(p, author, l, b);
        }, {
          Subtype: "Stamp",
          Name: "Image",
          Subj: hexText("Image"),
          ...(author ? { Contents: hexText(placedAuthorStamp(im)) } : {}),
          F: im.locked ? 4 | 128 : 4, // Print (+ Locked)
        });
      }
    };

    // Same stacking as the workspace: locked images under the marks, unlocked ones over them, labels on top.
    await imageAnnots(imgs.filter((im) => im.locked));

    // ── Mark boxes ─────────────────────────────────────────────────────────
    for (const m of marks) {
      const s = markStyle(m);
      const x = m.x * W;
      const y = m.y * H;
      const w = m.w * W;
      const h = m.h * H;
      const borderW = s.borderWidth * unit;
      const outline = markBoxPath(s, x, y, w, h, unit);
      const cloud = s.borderStyle === "cloud" || s.borderStyle === "cloud-ellipse";
      const ellipse = s.borderStyle === "cloud-ellipse" || s.borderStyle === "ellipse" || s.borderStyle === "ellipse-dashed";
      const profile = isProfileShape(s.borderStyle);
      const pad = borderW + (cloud ? s.cloudSize * unit : 0) + 2;
      const info = qIndex.get(m.question_id);
      await annotate(
        [x - pad, y - pad, x + w + pad, y + h + pad],
        ({ svg }) => {
          // Fill and border separately, so only the fill is multiplied onto the page.
          if (s.fillOpacity > 0) {
            svg(outline.d, {
              color: hexColor(rgb, s.fillColor),
              opacity: s.fillOpacity,
              blendMode: fillMultiplies(s) ? BlendMode.Multiply : BlendMode.Normal,
            });
          }
          svg(outline.d, { borderColor: hexColor(rgb, s.borderColor), borderWidth: borderW, borderDashArray: outline.dash });
        },
        {
          // Profiles are stamps: viewers keep a stamp's drawing as is, where they'd redraw a Square as a plain box.
          Subtype: profile ? "Stamp" : ellipse ? "Circle" : "Square",
          ...(profile ? { Name: "Profile" } : {}),
          Subj: hexText(
            profile ? PROFILE_SHAPES.find(([v]) => v === s.borderStyle)?.[1] || "Profile" : cloud ? "Cloud" : ellipse ? "Ellipse" : "Rectangle"
          ),
          // The question it marks — what the markups list / comment pane shows.
          Contents: hexText(info ? `${prefix}${info.num}: ${info.q.text || ""}` : m.question_id ? `${prefix}?` : ""),
          C: rgbArray(s.borderColor),
          // Fill multiplied onto the drawing (as on screen), so it doesn't hide what's underneath
          // when a viewer redraws the box itself (/BM is honoured by Bluebeam and PDF 2.0 readers).
          ...(s.fillOpacity > 0
            ? { IC: rgbArray(s.fillColor), ca: s.fillOpacity, ...(fillMultiplies(s) ? { BM: "Multiply" } : {}) }
            : {}),
          BS: { W: r3(borderW), S: outline.dash ? "D" : "S", ...(outline.dash ? { D: outline.dash.map(r3) } : {}) },
          ...(cloud ? { BE: { S: "C", I: 1 } } : {}),
          // The Rect has room around the box for the scallops and border; /RD says how much, so a
          // viewer that redraws the cloud keeps it on the box instead of growing it to the Rect.
          RD: [pad, pad, pad, pad].map(r3),
        }
      );
    }

    await imageAnnots(imgs.filter((im) => !im.locked));

    /** Draws a leader line through `pts` with its end marker at the last one (px, y-down). */
    const drawLeader = ({ page: p, svg }, s, pts) => {
      const lineW = s.lineWidth * unit;
      const arrowLen = Math.max(6 * unit, lineW * 5);
      const end = pts[pts.length - 1];
      const from = pts[pts.length - 2];
      const lineColor = hexColor(rgb, s.lineColor);
      svg(`M${pts.map((pt) => pt.join(",")).join(" L")}`, {
        borderColor: lineColor,
        borderWidth: lineW,
        borderLineCap: LineCapStyle.Round,
        borderDashArray:
          s.lineStyle === "dashed" ? [lineW * 5, lineW * 3] : s.lineStyle === "dotted" ? [0, lineW * 2.5] : undefined,
      });
      if (s.lineEnd === "dot") {
        p.drawCircle({ x: end[0], y: H - end[1], size: Math.max(2 * unit, lineW * 1.8), color: lineColor });
      } else if (s.lineEnd === "arrow") {
        const a = Math.atan2(end[1] - from[1], end[0] - from[0]);
        const pt = (da) => `${end[0] - arrowLen * Math.cos(a + da)},${end[1] - arrowLen * Math.sin(a + da)}`;
        svg(`M${end[0]},${end[1]} L${pt(0.45)} L${pt(-0.45)} Z`, { color: lineColor });
      }
    };

    // ── Extra leader lines ─────────────────────────────────────────────────
    // A FreeText callout holds only one line, so these are PolyLine annotations, under the labels.
    for (const m of marks) {
      const s = markStyle(m);
      const lineW = s.lineWidth * unit;
      const reach = Math.max(6 * unit, lineW * 5) + 2;
      for (const { start, bend, end } of extraLeaderLines(m, s, W, H)) {
        const pts = [start, ...(bend ? [bend] : []), end];
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        await annotate(
          [Math.min(...xs) - reach, Math.min(...ys) - reach, Math.max(...xs) + reach, Math.max(...ys) + reach],
          (target) => drawLeader(target, s, pts),
          {
            Subtype: "PolyLine",
            Subj: hexText("Leader line"),
            Vertices: pts.flatMap((p) => toUser(p)).map(r3),
            LE: ["None", LINE_ENDING[s.lineEnd] || "None"],
            C: rgbArray(s.lineColor),
            ...(s.lineEnd === "none" ? {} : { IC: rgbArray(s.lineColor) }),
            BS: {
              W: r3(lineW),
              S: s.lineStyle === "solid" ? "S" : "D",
              ...(s.lineStyle === "solid" ? {} : { D: (s.lineStyle === "dashed" ? [lineW * 5, lineW * 3] : [lineW, lineW * 2]).map(r3) }),
            },
          }
        );
      }
    }

    // ── Callout labels (with their leader lines) ───────────────────────────
    // Laid out like .rfi-mk-label: bold "Qn"/"Pn", wrapped at labelWidth em when it carries the item text.
    const labelBoxes = new Map(); // mark id → label box (view px), for the image links below
    for (const m of marks) {
      if (!m.question_id) continue; // plain box, no label
      const s = markStyle(m);
      const info = qIndex.get(m.question_id);
      const full = fullIds.has(m.id) && info;
      const size = Math.max(4 * unit, s.fontSize * unit);
      const padX = size * 0.58;
      const padY = size * 0.17;
      const bw = Math.max(0.5, s.lineWidth * unit);
      const lineH = size * 1.3;
      const tag = info ? `${prefix}${info.num}` : `${prefix}?`;
      const runs = [{ text: encodable(bold, tag), font: bold }];
      if (full) runs.push({ text: encodable(font, `: ${info.q.text}`), font });
      // A resized label (label_w/h) has a fixed width and at least its set height, text centered vertically.
      const sized = m.label_w != null;
      const inset = 2 * (padX + bw);
      const lines = wrapRuns(runs, size, sized ? Math.max(size, m.label_w * W - inset) : full ? s.labelWidth * size - inset : Infinity);
      const textH = lines.length * lineH + 2 * (padY + bw);
      const bw2 = sized ? m.label_w * W : Math.max(...lines.map((l) => l.w)) + inset;
      const bh = sized ? Math.max(m.label_h * H, textH) : textH;
      const textTop = (bh - textH) / 2;

      const [ax, ay] = [m.label_x * W, m.label_y * H];
      const side = labelSideOf(m, s);
      const left = side === "left" ? ax : side === "right" ? ax - bw2 : ax - bw2 / 2;
      const top = side === "top" ? ay : side === "bottom" ? ay - bh : ay - bh / 2;
      labelBoxes.set(m.id, { x: left, y: top, w: bw2, h: bh });

      const { label, bend, end } = leaderLine(m, s, W, H);
      const lineW = s.lineWidth * unit;
      const arrowLen = Math.max(6 * unit, lineW * 5);
      const linePts = end ? [label, ...(bend ? [bend] : []), end] : [];
      // Bounds: the label box plus the leader line and its end marker.
      const reach = Math.max(arrowLen, lineW * 2) + 2;
      const xs = [left, left + bw2, ...linePts.map((p) => p[0] - reach), ...linePts.map((p) => p[0] + reach)];
      const ys = [top, top + bh, ...linePts.map((p) => p[1] - reach), ...linePts.map((p) => p[1] + reach)];
      const bbox = [Math.min(...xs) - bw, Math.min(...ys) - bw, Math.max(...xs) + bw, Math.max(...ys) + bw];

      const draw = ({ page: p, svg }) => {
        if (end) drawLeader({ page: p, svg }, s, linePts);
        svg(roundRectPath(left + bw / 2, top + bw / 2, bw2 - bw, bh - bw, size * 0.33), {
          color: hexColor(rgb, s.labelBg),
          borderColor: hexColor(rgb, s.labelBorder),
          borderWidth: bw,
        });
        const textColor = hexColor(rgb, s.textColor);
        lines.forEach((line, li) => {
          // Per-line offset for the style's text alignment within the label's inner width.
          const spare = bw2 - inset - line.w;
          let tx = left + bw + padX + (s.labelAlign === "center" ? spare / 2 : s.labelAlign === "right" ? spare : 0);
          // Baseline: glyphs centered in the line box (Helvetica's ascent/descent ≈ 0.718/0.207 of the size).
          const baseline = top + textTop + bw + padY + li * lineH + (lineH - size * 0.925) / 2 + size * 0.718;
          for (const seg of line.segs) {
            p.drawText(seg.text, { x: tx, y: H - baseline, size, font: seg.font, color: textColor });
            tx += seg.w;
          }
        });
      };

      // Text box inside the annotation's Rect (/RD), in user space.
      const rect = userRect(...bbox);
      const box = userRect(left, top, left + bw2, top + bh);
      const textRgb = rgbArray(s.textColor);
      await annotate(bbox, draw, {
        Subtype: "FreeText",
        IT: end ? "FreeTextCallout" : "FreeText",
        // Callout line: the point it marks, the bend (if any), then where it meets the label.
        ...(end ? { CL: [...toUser(end), ...(bend ? toUser(bend) : []), ...toUser(label)].map(r3), LE: LINE_ENDING[s.lineEnd] || "None" } : {}),
        Subj: hexText("Callout"),
        Contents: hexText(full ? `${tag}: ${info.q.text}` : tag),
        DA: PDFString.of(`/Helv ${r3(size)} Tf ${textRgb.map(r3).join(" ")} rg`),
        DS: PDFString.of(`font: Helvetica ${r3(size)}pt; text-align:${s.labelAlign || "left"}; color:${s.textColor}`),
        Q: TEXT_ALIGN_Q[s.labelAlign] ?? 0,
        C: rgbArray(s.labelBg),
        BS: { W: r3(bw), S: "S" },
        RD: [box[0] - rect[0], box[1] - rect[1], rect[2] - box[2], rect[3] - box[3]].map((v) => r3(Math.max(0, v))),
        ...(rot ? { Rotate: rot } : {}),
      });
    }

    // ── Lines from placed images to the question they're connected to ───────
    for (const im of imgs) {
      const link = imageLink(im, marks, W, H, labelBoxes);
      if (!link) continue;
      const s = imageLinkStyle(link.mark);
      const lineW = s.lineWidth * unit;
      const reach = Math.max(6 * unit, lineW * 5) + 2;
      const pts = [link.start, ...(link.bend ? [link.bend] : []), link.end];
      const info = qIndex.get(im.question_id);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      await annotate(
        [Math.min(...xs) - reach, Math.min(...ys) - reach, Math.max(...xs) + reach, Math.max(...ys) + reach],
        (target) => drawLeader(target, s, pts),
        {
          Subtype: "PolyLine",
          Subj: hexText("Image link"),
          Contents: hexText(info ? `${prefix}${info.num}: ${info.q.text || ""}` : ""),
          Vertices: pts.flatMap((p) => toUser(p)).map(r3),
          LE: ["None", LINE_ENDING[s.lineEnd] || "None"],
          C: rgbArray(s.lineColor),
          ...(s.lineEnd === "none" ? {} : { IC: rgbArray(s.lineColor) }),
          BS: {
            W: r3(lineW),
            S: s.lineStyle === "solid" ? "S" : "D",
            ...(s.lineStyle === "solid" ? {} : { D: (s.lineStyle === "dashed" ? [lineW * 5, lineW * 3] : [lineW, lineW * 2]).map(r3) }),
          },
        }
      );
    }

    // ── Page-details stamp, on top of everything — same box as the workspace's .rfi-mk-stamp ──
    if (stamp) {
      const u = pageStampUnit(W, H);
      const size = PAGE_STAMP.fontSize * u;
      const lineH = size * PAGE_STAMP.lineHeight;
      const bw = PAGE_STAMP.borderWidth * u;
      const lines = stamp.map((l) => encodable(font, l));
      const boxW = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size))) + 2 * (PAGE_STAMP.padX * u + bw);
      const boxH = lines.length * lineH + 2 * (PAGE_STAMP.padY * u + bw);
      const saved = savedPageStamp(doc.stamps, pageNo);
      const left = clamp(saved ? saved.x * W : W - PAGE_STAMP.margin * u - boxW, 0, Math.max(0, W - boxW));
      const top = clamp(saved ? saved.y * H : PAGE_STAMP.margin * u, 0, Math.max(0, H - boxH));
      await annotate(
        [left, top, left + boxW, top + boxH],
        ({ page: p }) => {
          p.drawRectangle({
            x: left + bw / 2,
            y: H - top - boxH + bw / 2,
            width: boxW - bw,
            height: boxH - bw,
            color: hexColor(rgb, PAGE_STAMP.fill),
            borderColor: hexColor(rgb, PAGE_STAMP.border),
            borderWidth: bw,
          });
          const textColor = hexColor(rgb, PAGE_STAMP.text);
          lines.forEach((l, li) => {
            const baseline = top + bw + PAGE_STAMP.padY * u + li * lineH + (lineH - size * 0.925) / 2 + size * 0.718;
            const tw = font.widthOfTextAtSize(l, size);
            p.drawText(l, { x: left + (boxW - tw) / 2, y: H - baseline, size, font, color: textColor });
          });
        },
        {
          Subtype: "FreeText",
          IT: "FreeText",
          Subj: hexText("Page Details"),
          Contents: hexText(stamp.join("\r")),
          DA: PDFString.of(`/Helv ${r3(size)} Tf ${rgbArray(PAGE_STAMP.text).map(r3).join(" ")} rg`),
          Q: 1,
          C: rgbArray(PAGE_STAMP.fill),
          BS: { W: r3(bw), S: "S" },
          ...(rot ? { Rotate: rot } : {}),
        }
      );
    }
  }
}

const LOGO_URL = "/vs-logo_full.jpg"; // same logo as the Weekly Project Status PDF (572×168)
const LOGO_ASPECT = 572 / 168;

const fmtCoverDate = fmtMarkupDate;

/**
 * Inserts the cover page(s) at the front of `pdfDoc`:
 * a branded header, the title, an info card (kind.cover's fields — for an
 * RFI: project, client, RFI no., type, date issued, response due), the
 * impacted submissions, then the numbered items (questions with any recorded
 * response, or a CO's points). For an RFI, page 1 ends with a "response
 * required by" notice pinned above the footer. Long item lists flow onto
 * continuation pages with a compact header; every cover page gets a footer
 * with "Page i of N" counted across the whole file.
 */
async function addCoverPages(lib, pdfDoc, kind, record, { clientName = "", linkedSubmissions = [] } = {}) {
  const { rgb, StandardFonts } = lib;
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  let logo = null;
  try {
    logo = await pdfDoc.embedJpg(new Uint8Array(await (await fetch(LOGO_URL)).arrayBuffer()));
  } catch (e) {
    console.error("[markup export] logo skipped:", e);
  }

  const [PW, PH] = [612, 792];
  const M = 48; // side margin
  const CW = PW - 2 * M; // content width
  const FOOTER_Y = PH - 36; // y-down; content must end above this
  const C = {
    ink: rgb(0.12, 0.13, 0.16),
    muted: rgb(0.42, 0.45, 0.5),
    faint: rgb(0.62, 0.65, 0.7),
    rule: rgb(0.88, 0.89, 0.91),
    card: rgb(0.965, 0.97, 0.978),
    red: rgb(0.84, 0.15, 0.18),
    redSoft: rgb(0.99, 0.93, 0.93),
    green: rgb(0.1, 0.5, 0.27),
    white: rgb(1, 1, 1),
  };

  // Everything below is laid out y-down from the page top; these flip to pdf-lib's y-up.
  let page;
  const text = (s, x, y, size, f = font, color = C.ink) => page.drawText(encodable(f, s), { x, y: PH - y, size, font: f, color });
  const rect = (x, y, w, h, opts) => page.drawRectangle({ x, y: PH - y - h, width: w, height: h, ...opts });
  const rrect = (x, y, w, h, r, opts) => page.drawSvgPath(roundRectPath(x, y, w, h, r), { x: 0, y: PH, ...opts });
  const hline = (x, y, w, color = C.rule, thickness = 0.75) =>
    page.drawLine({ start: { x, y: PH - y }, end: { x: x + w, y: PH - y }, thickness, color });
  const wrap = (s, f, size, maxW) =>
    wrapRuns([{ text: encodable(f, String(s || "").replace(/\s*\n\s*/g, " ").trim()), font: f }], size, maxW).map((l) =>
      l.segs.map((sg) => sg.text).join("")
    );
  const fit = (s, f, size, maxW) => {
    s = encodable(f, String(s || ""));
    if (f.widthOfTextAtSize(s, size) <= maxW) return s;
    while (s && f.widthOfTextAtSize(`${s}…`, size) > maxW) s = s.slice(0, -1);
    return `${s.trimEnd()}…`;
  };
  const textRight = (s, xRight, y, size, f = font, color = C.ink) => {
    s = encodable(f, s);
    text(s, xRight - f.widthOfTextAtSize(s, size), y, size, f, color);
  };

  const dueText = fmtCoverDate(kind.dueDate(record));
  const cover = kind.cover(record, { clientName, dueText });
  const prefix = kind.prefix;
  const pages = [];
  const newPage = () => {
    page = pdfDoc.insertPage(pages.length, [PW, PH]);
    pages.push(page);
    rect(0, 0, PW, 5, { color: C.red }); // brand stripe
  };

  // ── Page 1 header ──────────────────────────────────────────────────────
  newPage();
  const logoH = 40;
  if (logo) page.drawImage(logo, { x: M, y: PH - 30 - logoH, width: logoH * LOGO_ASPECT, height: logoH });
  else text("VECTORSHADES", M, 58, 22, bold);
  textRight(cover.heading, PW - M, 52, 9, bold, C.red);
  hline(M, 88, CW);

  // ── Response-due notice (RFIs), pinned to the bottom of page 1 ─────────
  // Drawn first so its height is known; page 1's items stop above it.
  const linkedSubs = (linkedSubmissions || []).filter((sub) => sub && (sub.name || sub.id != null));
  const subsPhrase = linkedSubs.length
    ? `the submission${linkedSubs.length === 1 ? "" : "s"} listed above`
    : "the related submissions";
  let contentBottom = FOOTER_Y - 10; // page 1 only; continuation pages reset it
  if (cover.notice) {
    const NOTICE_PAD = 14;
    const NOTICE_TX = M + NOTICE_PAD + 30;
    const NOTICE_TW = PW - M - NOTICE_PAD - NOTICE_TX;
    const noticeBody = wrap(cover.notice.body(subsPhrase), font, 9.5, NOTICE_TW);
    const noticeH = NOTICE_PAD * 2 + 16 + noticeBody.length * 13;
    const noticeY = FOOTER_Y - 16 - noticeH;
    rrect(M, noticeY, CW, noticeH, 6, { color: C.redSoft, borderColor: C.red, borderWidth: 0.6 });
    rect(M, noticeY + 6, 3, noticeH - 12, { color: C.red });
    const iconCx = M + NOTICE_PAD + 10;
    const iconCy = noticeY + NOTICE_PAD + 6;
    page.drawCircle({ x: iconCx, y: PH - iconCy, size: 9, color: C.red });
    text("!", iconCx - bold.widthOfTextAtSize("!", 11) / 2, iconCy + 4, 11, bold, C.white);
    text(cover.notice.title, NOTICE_TX, noticeY + NOTICE_PAD + 10, 10, bold, C.red);
    noticeBody.forEach((l, i) => text(l, NOTICE_TX, noticeY + NOTICE_PAD + 28 + i * 13, 9.5, font, C.ink));
    contentBottom = noticeY - 14;
  }

  // ── Title ──────────────────────────────────────────────────────────────
  // Optional: a kind with no cover title (RFIs) starts the info card right under the header.
  let y = 108;
  const titleLines = cover.title ? wrap(cover.title, bold, 20, CW).slice(0, 3) : [];
  if (titleLines.length) {
    y = 124;
    titleLines.forEach((l, i) => text(l, M, y + i * 25, 20, bold));
    y += (titleLines.length - 1) * 25 + 22;
  }

  // ── Info card: label/value pairs in two columns ────────────────────────
  // Number first so an item keeps its Qn even when answered ones are dropped;
  // answered questions (response recorded) are not included in the export.
  const questions = kind
    .items(record)
    .filter((q) => (q.text || "").trim())
    .map((q, i) => ({ ...q, num: i + 1 }))
    .filter((q) => !q.response_received_date);
  const fields = cover.fields;
  const PAD = 14;
  const colW = (CW - 2 * PAD - 20) / 2;
  const rows = [];
  for (let i = 0; i < fields.length; i += 2) {
    // A `null` field leaves its cell blank (e.g. a row with only a left-hand value).
    const cells = fields.slice(i, i + 2).map((f) =>
      f
        ? { label: f[0], accent: f[2] && !!f[1], lines: wrap(f[1] || "—", font, 10.5, colW).slice(0, 2) }
        : { label: "", accent: false, lines: [] }
    );
    // A row with no labels (e.g. the RFI number) drops the label line and sits tighter.
    const labelled = cells.some((c) => c.label);
    rows.push({ cells, labelled, h: (labelled ? 22 : 8) + Math.max(...cells.map((c) => c.lines.length)) * 13.5 });
  }
  const cardH = rows.reduce((a, r) => a + r.h, 0) + 2 * PAD - 8;
  rrect(M, y, CW, cardH, 6, { color: C.card, borderColor: C.rule, borderWidth: 0.75 });
  rect(M, y + 6, 3, cardH - 12, { color: C.red }); // accent edge
  let ry = y + PAD;
  rows.forEach((r, ri) => {
    r.cells.forEach((c, ci) => {
      const cx = M + PAD + 4 + ci * (colW + 20);
      if (c.label) text(c.label.toUpperCase(), cx, ry + 7, 7, bold, C.muted);
      const vy = r.labelled ? ry + 21 : ry + 7;
      c.lines.forEach((l, li) =>
        text(l, cx, vy + li * 13.5, 10.5, c.accent || (ri === 0 && li === 0) ? bold : font, c.accent ? C.red : C.ink)
      );
    });
    ry += r.h;
  });
  y += cardH + 28;

  // ── Impacted submissions ───────────────────────────────────────────────
  text("IMPACTED SUBMISSIONS", M, y, 11, bold);
  if (linkedSubs.length) textRight(`${linkedSubs.length} submission${linkedSubs.length === 1 ? "" : "s"}`, PW - M, y, 8.5, font, C.muted);
  rect(M, y + 6, 28, 2, { color: C.red });
  hline(M + 28, y + 7, CW - 28);
  y += 24;
  if (!linkedSubs.length) {
    text(cover.noLinkedText, M, y, 10, italic, C.muted);
    y += 14;
  } else {
    const MAX_SUBS = 10;
    const shown = linkedSubs.length > MAX_SUBS ? linkedSubs.slice(0, MAX_SUBS - 1) : linkedSubs;
    const items = shown.map((sub) => ({ id: "", name: sub.name || "Untitled submission", date: fmtCoverDate(sub.sub_date) }));
    if (shown.length < linkedSubs.length) items.push({ name: `+ ${linkedSubs.length - shown.length} more`, more: true });
    const twoCols = items.length > 4;
    const subColW = twoCols ? (CW - 16) / 2 : CW;
    const perCol = twoCols ? Math.ceil(items.length / 2) : items.length;
    items.forEach((it, i) => {
      const iy = y + (i % perCol) * 18;
      const ix = M + Math.floor(i / perCol) * (subColW + 16);
      if (it.more) {
        text(it.name, ix, iy, 9.5, italic, C.muted);
        return;
      }
      const idW = it.id ? bold.widthOfTextAtSize(it.id, 8) + 10 : 0;
      if (it.id) {
        rrect(ix, iy - 10, idW, 14, 3, { color: C.card, borderColor: C.rule, borderWidth: 0.6 });
        text(it.id, ix + 5, iy, 8, bold, C.muted);
      }
      // Submission date right-aligned across from the name, on the column's far edge.
      const dateW = it.date ? font.widthOfTextAtSize(encodable(font, it.date), 9) + 12 : 0;
      if (it.date) textRight(it.date, ix + subColW, iy, 9, font, C.muted);
      text(fit(it.name, font, 10, subColW - idW - 8 - dateW), ix + idW + (it.id ? 7 : 0), iy, 10);
    });
    y += perCol * 18 - 4;
  }
  y += 26;

  // ── Questions ──────────────────────────────────────────────────────────
  const sectionHead = (label) => {
    text(label, M, y, 11, bold);
    textRight(cover.countText(questions), PW - M, y, 8.5, font, C.muted);
    rect(M, y + 6, 28, 2, { color: C.red });
    hline(M + 28, y + 7, CW - 28);
    y += 30;
  };
  const continuation = () => {
    newPage();
    contentBottom = FOOTER_Y - 10;
    const h = 22;
    if (logo) page.drawImage(logo, { x: M, y: PH - 24 - h, width: h * LOGO_ASPECT, height: h });
    else text("VECTORSHADES", M, 42, 12, bold);
    textRight(fit(cover.title || cover.heading, bold, 9, CW - 110), PW - M, 34, 9, bold);
    textRight(`${cover.section.charAt(0)}${cover.section.slice(1).toLowerCase()} (continued)`, PW - M, 46, 8.5, font, C.muted);
    hline(M, 60, CW);
    y = 86;
    sectionHead(`${cover.section} (CONTINUED)`);
  };

  sectionHead(cover.section);
  if (!questions.length) {
    text(cover.emptyText, M, y, 10, italic, C.muted);
  } else {
    wrap(cover.intro, italic, 10, CW).forEach((l) => {
      text(l, M, y, 10, italic, C.muted);
      y += 14;
    });
    y += 8;
  }

  const BADGE_W = 28;
  const TX = M + BADGE_W + 12; // question text column
  const TW = PW - M - TX;
  questions.forEach((q, i) => {
    const qLines = wrap(q.text, font, 10.5, TW);
    const aLines = q.answer ? wrap(q.answer, font, 9.5, TW - 10) : [];
    const blockH = qLines.length * 14.5 + (aLines.length ? 8 + 12 + aLines.length * 13 : 0) + (q.response_received_date ? 15 : 0) + 18;
    // Keep a question whole when it fits on a page; otherwise at least start it with a few lines of room.
    if (y + Math.min(blockH, 80) > contentBottom) continuation();

    rrect(M, y - 11, BADGE_W, 16, 4, { color: q.response_received_date ? C.green : C.red });
    const badge = `${prefix}${q.num}`;
    text(badge, M + (BADGE_W - bold.widthOfTextAtSize(badge, 8.5)) / 2, y, 8.5, bold, C.white);

    qLines.forEach((l) => {
      if (y > contentBottom - 4) continuation();
      text(l, TX, y, 10.5);
      y += 14.5;
    });
    if (aLines.length) {
      y += 6;
      const top = y - 10;
      text("RESPONSE", TX + 10, y, 7, bold, C.muted);
      y += 12;
      aLines.forEach((l) => {
        if (y > contentBottom - 4) continuation();
        text(l, TX + 10, y, 9.5, font, C.ink);
        y += 13;
      });
      rect(TX, top, 2, y - top - 9, { color: C.faint });
    }
    if (q.response_received_date) {
      y += 2;
      text(`Response received ${fmtCoverDate(q.response_received_date)}`, TX, y, 8.5, bold, C.green);
      y += 13;
    }
    y += 4;
    if (i < questions.length - 1) hline(TX, y, TW);
    y += 16;
  });

  // ── Footers (page numbers count the whole file; cover pages come first) ─
  const total = pdfDoc.getPageCount();
  const footLeft = fit(cover.footer.filter(Boolean).join("  ·  "), font, 8, CW - 90);
  pages.forEach((p, i) => {
    page = p;
    hline(M, FOOTER_Y, CW);
    text(footLeft, M, FOOTER_Y + 14, 8, font, C.faint);
    textRight(`Page ${i + 1} of ${total}`, PW - M, FOOTER_Y + 14, 8, font, C.faint);
  });
}

/** Downloads a Blob as `filename`. */
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|]+/g, "_").trim() || "Markup";

/**
 * Builds the marked-up PDF → { blob, filename } for `record` (an RFI or Change
 * Order, per `kind` — see markupKinds.js): each of `docs` (from GET
 * {apiPath}/markups) with its marks drawn in; several docs are combined into
 * one file, in order, behind a branded cover page (see addCoverPages).
 * `clientName` / `linkedSubmissions` come from that same GET's `client_name` /
 * `linked_submissions`; when not given they're fetched here.
 */
async function buildMarkup(kind, record, docs, { clientName, linkedSubmissions, applicationDefaults } = {}) {
  const base = kind.apiPath(record);
  if (clientName === undefined || linkedSubmissions === undefined) {
    let info = {};
    try {
      info = await (await fetchBytes(`${API_URL}${base}/markups`)).json();
    } catch {
      // cover page just goes without client / impacted submissions
    }
    clientName ??= info.client_name || "";
    linkedSubmissions ??= info.linked_submissions || [];
  }
  const lib = await loadPdfLib();
  const items = kind.items(record);
  const annotated = [];
  for (const doc of docs) {
    const res = await fetchBytes(`${API_URL}${base}/markups/${doc.id}/file`);
    const pdfDoc = await lib.PDFDocument.load(await res.arrayBuffer(), { ignoreEncryption: true });
    await annotateDoc(lib, pdfDoc, {
      base,
      // Every mark is exported, answered questions' included: each cloud and its callout label stay
      // on the drawing as editable annotations (movable in Acrobat / Bluebeam).
      doc,
      items,
      prefix: kind.prefix,
      // Page numbers count within each uploaded PDF, as in the workspace.
      stampLines: (pageNo, total) => pageStampLines(kind, record, pageNo, total, doc.stamp_settings),
    });
    annotated.push(pdfDoc);
  }

  let out = annotated[0];
  if (annotated.length !== 1) {
    out = await lib.PDFDocument.create();
    for (const d of annotated) (await out.copyPages(d, d.getPageIndices())).forEach((p) => out.addPage(p));
  }
  if (kind.coverPdf) {
    // Kinds with their own front page (Change Orders: the application PDF) put it first.
    const given = Object.fromEntries(Object.entries(applicationDefaults || {}).filter(([, v]) => v));
    const coverDoc = await kind.coverPdf(record, { applicationDefaults: { customer: clientName, project: record.project, ...given } });
    const coverPages = await out.copyPages(coverDoc, coverDoc.getPageIndices());
    coverPages.forEach((p, i) => out.insertPage(i, p));
  } else {
    await addCoverPages(lib, out, kind, record, { clientName, linkedSubmissions });
  }
  // A single uploaded PDF is annotated in place, so it still carries its own
  // metadata (e.g. "Weekly Project Status") — which viewers show as the tab title.
  const cover = kind.cover(record, { clientName, dueText: fmtCoverDate(kind.dueDate(record)) });
  out.setTitle(cover.docTitle, { showInWindowTitleBar: true });
  out.setSubject([record.project, clientName].filter(Boolean).join(" - "));
  out.setAuthor("VectorShades");
  out.setCreator(cover.creator);
  out.setKeywords([]);
  const bytes = await out.save();
  // A kind with a fixed `fileName` (RFIs) uses it as-is; otherwise base + source PDF name.
  if (cover.fileName) {
    return { blob: new Blob([bytes], { type: "application/pdf" }), filename: `${safeName(cover.fileName)}.pdf` };
  }
  const fileBase = safeName(cover.fileBase);
  const name = docs.length === 1 ? `${fileBase} - ${safeName(docs[0].original_name.replace(/\.pdf$/i, ""))}` : fileBase;
  return { blob: new Blob([bytes], { type: "application/pdf" }), filename: `${name} (markup).pdf` };
}

/** Builds (see buildMarkup) and downloads the marked-up PDF. */
export async function downloadMarkup(kind, record, docs, opts) {
  if (!docs?.length) throw new Error(kind.noDocsError);
  const { blob, filename } = await buildMarkup(kind, record, docs, opts);
  saveBlob(blob, filename);
}

/** An RFI's PDF as { blob, filename }, for emailing. With no marked-up drawings it's just the
 * cover page(s), which list the questions. */
export function buildRfiMarkup(rfi, docs, opts) {
  return buildMarkup(RFI_MARKUP, rfi, docs, opts);
}

/** downloadMarkup for an RFI (kept for existing callers). */
export function downloadRfiMarkup(rfi, docs, opts) {
  return downloadMarkup(RFI_MARKUP, rfi, docs, opts);
}
