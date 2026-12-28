import { API_URL } from "./api";
import { resolveMarkStyle } from "../components/RfiMarkStylePanel";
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
/** Ids of the marks that get the full "Qn: text" label — each question's first in reading order. */
export function fullLabelMarkIds(marks) {
  const first = new Map();
  for (const m of marks) {
    const cur = first.get(m.question_id);
    if (!cur || m.page < cur.page || (m.page === cur.page && (m.y < cur.y || (m.y === cur.y && m.x < cur.x)))) {
      first.set(m.question_id, m);
    }
  }
  return new Set([...first.values()].map((m) => m.id));
}

/** The leader line's geometry for a mark on a w×h px page: label anchor, optional bend, box end (null = no line). */
export function leaderLine(m, s, pw, ph) {
  const x = m.x * pw;
  const y = m.y * ph;
  const w = m.w * pw;
  const h = m.h * ph;
  const label = [m.label_x * pw, m.label_y * ph];
  const bend = m.line_bend_x != null ? [m.line_bend_x * pw, m.line_bend_y * ph] : null;
  const from = bend || label;
  const end =
    s.lineStyle === "none"
      ? null
      : m.line_end_x != null
      ? [x + m.line_end_x * w, y + m.line_end_y * h]
      : boxAnchorPoint(s.boxAnchor, x, y, w, h, from[0], from[1]);
  return { label, bend, from, end };
}

/** Which side of the label the line leaves from (resolves "auto" to the side facing the box). */
export const labelSideOf = (m, s) => (s.labelSide !== "auto" ? s.labelSide : m.label_x < m.x + m.w / 2 ? "right" : "left");

// ---------------------------------------------------------------------------
// PDF export — the uploaded PDF with its marks, labels and placed images
// drawn into the pages (pdf-lib, loaded on demand).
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

/** The stamp's lines for a page, or null when this kind has no stamp. */
export function pageStampLines(kind, record, pageNo, totalPages) {
  if (!kind.pageStamp || !record) return null;
  return [...kind.pageStamp(record), `Page No: ${pageNo} OF ${totalPages}`];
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
  if (rot === 90) return { m: [0, 1, -1, 0, x + w, y], W: h, H: w };
  if (rot === 180) return { m: [-1, 0, 0, -1, x + w, y + h], W: w, H: h };
  if (rot === 270) return { m: [0, -1, 1, 0, x, y + h], W: h, H: w };
  return { m: [1, 0, 0, 1, x, y], W: w, H: h };
}

/** Draws one markup doc's marks, labels and images — and the page stamp, when `stampLines(pageNo, total)`
 * gives one — into its loaded pdf-lib document. */
async function annotateDoc(lib, pdfDoc, { base, doc, items, prefix, stampLines = () => null }) {
  const { rgb, StandardFonts, LineCapStyle, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = lib;
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const qIndex = new Map(items.map((q, i) => [q.id, { q, num: i + 1 }]));
  const fullIds = fullLabelMarkIds(doc.marks || []);
  const pages = pdfDoc.getPages();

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
    const { m: cm, W, H } = viewMatrix(page);
    const unit = W / 1000; // style sizes are px at a 1000px-wide page (see RfiMarkStylePanel)
    const svg = (d, opts) => page.drawSvgPath(d, { x: 0, y: H, ...opts }); // paths are y-down from the top-left

    // Isolate the original content's graphics state, then draw in view space.
    page.node.normalize();
    const ctx = pdfDoc.context;
    page.node.wrapContentStreams(
      ctx.register(ctx.contentStream([pushGraphicsState()])),
      ctx.register(ctx.contentStream([popGraphicsState()]))
    );
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...cm));

    const drawImages = async (list) => {
      for (const im of list) {
        try {
          const img = await getImage(im.filename);
          page.drawImage(img, { x: im.x * W, y: H - (im.y + im.h) * H, width: im.w * W, height: im.h * H });
        } catch (e) {
          console.error("[markup export] image skipped:", e);
        }
      }
    };

    // Same stacking as the workspace: locked images under the marks, unlocked ones over them, labels on top.
    await drawImages(imgs.filter((im) => im.locked));

    for (const m of marks) {
      const s = markStyle(m);
      const x = m.x * W;
      const y = m.y * H;
      const w = m.w * W;
      const h = m.h * H;
      const borderW = s.borderWidth * unit;
      const box = {
        color: hexColor(rgb, s.fillColor),
        opacity: s.fillOpacity,
        borderColor: hexColor(rgb, s.borderColor),
        borderWidth: borderW,
      };
      const outline = markBoxPath(s, x, y, w, h, unit);
      svg(outline.d, { ...box, borderDashArray: outline.dash });

      const { label, bend, from, end } = leaderLine(m, s, W, H);
      if (!end) continue;
      const lineW = s.lineWidth * unit;
      const lineColor = hexColor(rgb, s.lineColor);
      const pts = [label, ...(bend ? [bend] : []), end];
      svg(`M${pts.map((p) => p.join(",")).join(" L")}`, {
        borderColor: lineColor,
        borderWidth: lineW,
        borderLineCap: LineCapStyle.Round,
        borderDashArray:
          s.lineStyle === "dashed" ? [lineW * 5, lineW * 3] : s.lineStyle === "dotted" ? [0, lineW * 2.5] : undefined,
      });
      if (s.lineEnd === "dot") {
        page.drawCircle({ x: end[0], y: H - end[1], size: Math.max(2 * unit, lineW * 1.8), color: lineColor });
      } else if (s.lineEnd === "arrow") {
        const a = Math.atan2(end[1] - from[1], end[0] - from[0]);
        const len = Math.max(6 * unit, lineW * 5);
        const pt = (da) => `${end[0] - len * Math.cos(a + da)},${end[1] - len * Math.sin(a + da)}`;
        svg(`M${end[0]},${end[1]} L${pt(0.45)} L${pt(-0.45)} Z`, { color: lineColor });
      }
    }

    await drawImages(imgs.filter((im) => !im.locked));

    // Callout labels — laid out like .rfi-mk-label: bold "Qn"/"Pn", wrapped at labelWidth em when it carries the item text.
    for (const m of marks) {
      const s = markStyle(m);
      const info = qIndex.get(m.question_id);
      const full = fullIds.has(m.id) && info;
      const size = Math.max(4 * unit, s.fontSize * unit);
      const padX = size * 0.58;
      const padY = size * 0.17;
      const bw = Math.max(0.5, s.lineWidth * unit);
      const lineH = size * 1.3;
      const runs = [{ text: encodable(bold, info ? `${prefix}${info.num}` : `${prefix}?`), font: bold }];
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

      svg(roundRectPath(left + bw / 2, top + bw / 2, bw2 - bw, bh - bw, size * 0.33), {
        color: hexColor(rgb, s.labelBg),
        borderColor: hexColor(rgb, s.lineStyle === "none" ? s.borderColor : s.lineColor),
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
          page.drawText(seg.text, { x: tx, y: H - baseline, size, font: seg.font, color: textColor });
          tx += seg.w;
        }
      });
    }

    // Page-details stamp, on top of everything — same box as the workspace's .rfi-mk-stamp.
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
      page.drawRectangle({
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
        page.drawText(l, { x: left + (boxW - tw) / 2, y: H - baseline, size, font, color: textColor });
      });
    }

    page.pushOperators(popGraphicsState());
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
 * Builds and downloads the marked-up PDF for `record` (an RFI or Change
 * Order, per `kind` — see markupKinds.js): each of `docs` (from GET
 * {apiPath}/markups) with its marks drawn in; several docs are combined into
 * one file, in order, behind a branded cover page (see addCoverPages).
 * `clientName` / `linkedSubmissions` come from that same GET's `client_name` /
 * `linked_submissions`; when not given they're fetched here.
 */
export async function downloadMarkup(kind, record, docs, { clientName, linkedSubmissions, applicationDefaults } = {}) {
  if (!docs?.length) throw new Error(kind.noDocsError);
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
  // Answered questions are left out of the export — drop their marks from the drawings too.
  const answeredIds = new Set(items.filter((q) => q.response_received_date).map((q) => q.id));
  const annotated = [];
  for (const doc of docs) {
    const res = await fetchBytes(`${API_URL}${base}/markups/${doc.id}/file`);
    const pdfDoc = await lib.PDFDocument.load(await res.arrayBuffer(), { ignoreEncryption: true });
    await annotateDoc(lib, pdfDoc, {
      base,
      doc: { ...doc, marks: (doc.marks || []).filter((m) => !answeredIds.has(m.question_id)) },
      items,
      prefix: kind.prefix,
      // Page numbers count within each uploaded PDF, as in the workspace.
      stampLines: (pageNo, total) => pageStampLines(kind, record, pageNo, total),
    });
    annotated.push(pdfDoc);
  }

  let out = annotated[0];
  if (annotated.length > 1) {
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
    saveBlob(new Blob([bytes], { type: "application/pdf" }), `${safeName(cover.fileName)}.pdf`);
    return;
  }
  const fileBase = safeName(cover.fileBase);
  const name = docs.length === 1 ? `${fileBase} - ${safeName(docs[0].original_name.replace(/\.pdf$/i, ""))}` : fileBase;
  saveBlob(new Blob([bytes], { type: "application/pdf" }), `${name} (markup).pdf`);
}

/** downloadMarkup for an RFI (kept for existing callers). */
export function downloadRfiMarkup(rfi, docs, opts) {
  return downloadMarkup(RFI_MARKUP, rfi, docs, opts);
}
