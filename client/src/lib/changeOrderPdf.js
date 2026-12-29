// Change Order "application" PDF — the client-facing form sent for sign-off
// (layout follows VectorShades' Change Order template, e.g. "2569_VS CO-12.pdf"):
// header with logo / CO # / date, customer & project block, areas revised,
// description of contract change, contract documents vs. updated shop
// drawings, the detailed account (its own field, or the CO's Description of
// Changes when that is blank), the
// additional detailing time & cost, and a blank client-authorization block.
// Built in the browser with pdf-lib (loaded on demand), like rfiMarkupExport.js.

const LOGO_URL = "/vs-logo_full.jpg"; // 572×168
const LOGO_ASPECT = 572 / 168;
// "FROM:" on every CO application, whatever project or user it comes from.
const CO_FROM = "Lee Luck";
const COMPANY_ADDRESS ="4800 Hampden Lane, Suite 200, Bethesda, MD 20814 - Tel: (703)286-7617";

let pdfLibPromise = null;
const loadPdfLib = () => (pdfLibPromise ||= import("pdf-lib"));

/** Text the standard (WinAnsi) fonts can draw — anything else becomes "?". */
function encodable(font, text) {
  text = String(text ?? "");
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

function canEncode(font, text) {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Greedy word-wrap of `text` into lines no wider than maxW. */
function wrap(font, text, size, maxW) {
  const out = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const para = encodable(font, raw.replace(/\t/g, " ")); // per line: a newline itself isn't encodable
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > maxW) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

/** Shortens `text` with "…" until it fits maxW. */
function fit(font, text, size, maxW) {
  let s = encodable(font, text);
  if (font.widthOfTextAtSize(s, size) <= maxW) return s;
  while (s && font.widthOfTextAtSize(`${s}...`, size) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}...`;
}

/** "2026-11-16" → "November 16, 2026". */
export function fmtLongDate(iso) {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/** "2026-10-13" → "10/13/26". */
function fmtShortDate(iso) {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "2-digit" });
}

/** Money as the template shows it — "$1,040", "$1,040.50"; falls back to "INR 1,040" when the symbol can't be drawn. */
function fmtMoney(font, value, currency) {
  const n = Number(value) || 0;
  const digits = Number.isInteger(n) ? 0 : 2;
  try {
    const s = new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD", minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n);
    if (canEncode(font, s)) return s;
  } catch {
    // unknown currency code — fall through
  }
  return `${currency || ""} ${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`.trim();
}

const fmtHours = (h) => {
  const n = Number(h) || 0;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
};

const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|]+/g, "_").trim();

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

/**
 * Builds and downloads the Change Order application PDF.
 *
 * `co`  — the CO form values: co_number, date, hours, amount (rate per hour),
 *         currency, change_items [{ description }].
 * `app` — the application details (all optional): customer, attention, cc,
 *         project, job_number, from, areas_revised, description,
 *         detailed_account (blank = the CO's change_items are listed),
 *         contract_docs [{ text, date }], shop_drawings [{ text, date }].
 */
export async function downloadChangeOrderPdf(co, app = {}) {
  const { pdfDoc, title } = await buildChangeOrderPdf(co, app);
  const bytes = await pdfDoc.save();
  saveBlob(new Blob([bytes], { type: "application/pdf" }), `${safeName(title) || "Change Order"}.pdf`);
}

/**
 * Builds the Change Order application PDF (same arguments as
 * downloadChangeOrderPdf) without downloading it → { pdfDoc, title }. Also used
 * as the front page(s) of the Change Order markup package (rfiMarkupExport.js).
 */
export async function buildChangeOrderPdf(co, app = {}) {
  const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  let logo = null;
  try {
    logo = await pdfDoc.embedJpg(new Uint8Array(await (await fetch(LOGO_URL)).arrayBuffer()));
  } catch (e) {
    console.error("[CO application] logo skipped:", e);
  }

  const [PW, PH] = [612, 792];
  let page = pdfDoc.addPage([PW, PH]);
  const ink = rgb(0, 0, 0);

  // Laid out y-down from the page top; these flip to pdf-lib's y-up.
  const text = (s, x, y, size, f = font, color = ink) => page.drawText(encodable(f, s), { x, y: PH - y, size, font: f, color });
  const textRight = (s, xr, y, size, f = font) => {
    s = encodable(f, s);
    text(s, xr - f.widthOfTextAtSize(s, size), y, size, f);
  };
  const textCenter = (s, cx, y, size, f = font) => {
    s = encodable(f, s);
    text(s, cx - f.widthOfTextAtSize(s, size) / 2, y, size, f);
  };
  const hline = (x1, x2, y, thickness = 0.6) => page.drawLine({ start: { x: x1, y: PH - y }, end: { x: x2, y: PH - y }, thickness, color: ink });
  const vline = (x, y1, y2, thickness = 0.6) => page.drawLine({ start: { x, y: PH - y1 }, end: { x, y: PH - y2 }, thickness, color: ink });
  const underlined = (s, cx, y, size, f) => {
    s = encodable(f, s);
    const w = f.widthOfTextAtSize(s, size);
    text(s, cx - w / 2, y, size, f);
    hline(cx - w / 2, cx + w / 2, y + 1.6, 0.6);
  };

  // Frame
  const L = 36;
  const R = 576;
  const TOP = 34;
  const BOTTOM = 764;
  const MID = 312; // the two-column divider
  const PAD = 14;

  // ── Header ─────────────────────────────────────────────────────────────
  const logoH = 22;
  const logoW = logoH * LOGO_ASPECT;
  if (logo) page.drawImage(logo, { x: L + PAD, y: PH - (TOP + 14) - logoH, width: logoW, height: logoH });
  else text("VECTORSHADES", L + PAD, TOP + 34, 18, bold);
  textCenter("Structural Steel Detailing", L + PAD + logoW / 2, TOP + 46, 6.5, bold);
  text(`Change Order #${co.co_number || ""}`, 343, TOP + 28, 12, bold);
  textRight("DATE:", 452, TOP + 55, 8, bold);
  text(fmtLongDate(co.date), 460, TOP + 55, 8.5);
  hline(456, R, TOP + 58);
  hline(L, R, TOP + 64, 0.9);

  // ── Customer / project block ───────────────────────────────────────────
  let y = TOP + 64;
  const infoRows = [
    ["CUSTOMER:", app.customer, "PROJECT:", app.project],
    ["ATTENTION:", app.attention, "JOB #:", app.job_number],
    ["CC:", app.cc, "FROM:", CO_FROM],
  ];
  const infoTop = y;
  infoRows.forEach(([l1, v1, l2, v2], i) => {
    const by = infoTop + 16 + i * 19;
    textRight(l1, 113, by, 8, bold);
    text(fit(font, v1 || "", 8.5, MID - 22 - 118), 118, by, 8.5);
    hline(116, MID - 20, by + 4);
    textRight(l2, 388, by, 8, bold);
    text(fit(font, v2 || "", 8.5, R - 394), 394, by, 8.5);
    hline(392, R, by + 4);
  });
  y = infoTop + 16 + 2 * 19 + 10;
  vline(MID, infoTop + 4, y - 4);
  hline(L, R, y, 0.9);

  // ── Area(s) revised ────────────────────────────────────────────────────
  text("AREA(s) REVISED:", L + 9, y + 12, 8, bold);
  y += 12;
  const areaLines = wrap(font, app.areas_revised || "", 8, R - L - 30).slice(0, 2);
  const areaCount = Math.max(1, areaLines.length);
  for (let i = 0; i < areaCount; i++) {
    y += 13;
    if (areaLines[i]) text(areaLines[i], L + 18, y, 8);
    hline(L, R, y + 4, 0.5);
  }
  y += 4;

  // ── Description of contract change ─────────────────────────────────────
  text("DESCRIPTION OF CONTRACT CHANGE:", L + 9, y + 12, 8, bold);
  y += 12;
  const descLines = wrap(font, app.description || "", 8, R - L - 30).slice(0, 4);
  const descCount = Math.max(2, descLines.length);
  for (let i = 0; i < descCount; i++) {
    y += 13;
    if (descLines[i]) text(descLines[i], L + 18, y, 8);
    hline(L, R, y + 4, 0.5);
  }
  y += 4;
  hline(L, R, y, 0.9);

  // ── Contract documents | updated shop drawings ─────────────────────────
  const cleanRows = (rows) => (rows || []).filter((r) => (r?.text || "").trim() || r?.date);
  const docs = cleanRows(app.contract_docs);
  const dwgs = cleanRows(app.shop_drawings);
  const COLS = {
    docText: [L + 14, 233],
    docDate: [245, 298],
    dwgText: [MID + 12, 513],
    dwgDate: [525, R - 6],
  };
  const tableTop = y;
  y += 16;
  underlined("CONTRACT DOCUMENTS", (COLS.docText[0] + COLS.docText[1]) / 2, y, 8.5, bold);
  underlined("DATE", (COLS.docDate[0] + COLS.docDate[1]) / 2, y, 8.5, bold);
  underlined("UPDATED SHOP DRAWINGS", (COLS.dwgText[0] + COLS.dwgText[1] - 12) / 2, y, 8.5, bold);
  underlined("DATE", (COLS.dwgDate[0] + COLS.dwgDate[1]) / 2, y, 8.5, bold);
  const tableRows = Math.min(10, Math.max(6, docs.length, dwgs.length));
  for (let i = 0; i < tableRows; i++) {
    y += 14.5;
    const d = docs[i];
    const s = dwgs[i];
    if (d?.text) textCenter(fit(font, d.text, 8, COLS.docText[1] - COLS.docText[0]), (COLS.docText[0] + COLS.docText[1]) / 2, y, 8);
    if (d?.date) textCenter(fmtShortDate(d.date), (COLS.docDate[0] + COLS.docDate[1]) / 2, y, 8);
    if (s?.text) text(fit(font, s.text, 8, COLS.dwgText[1] - COLS.dwgText[0] - 4), COLS.dwgText[0] + 2, y, 8);
    if (s?.date) textCenter(fmtShortDate(s.date), (COLS.dwgDate[0] + COLS.dwgDate[1]) / 2, y, 8);
    for (const [x1, x2] of Object.values(COLS)) hline(x1, x2, y + 4, 0.5);
  }
  y += 12;
  vline(MID, tableTop + 4, y - 3);
  hline(L, R, y, 0.9);

  // ── Detailed account (typed, else the Description of Changes) ─────────────────
  // The bottom section has a fixed height; the account takes whatever room is left.
  const SECTION_TOP = 520;
  text("DETAILED ACCOUNT:", L + 9, y + 12, 8, bold);
  y += 12;
  const items = (co.change_items || []).map((it) => (it?.description || "").trim()).filter(Boolean);
  let acctLines = [];
  if ((app.detailed_account || "").trim()) {
    acctLines = wrap(font, app.detailed_account, 8, R - L - 30);
  } else {
    items.forEach((d, i) => {
      wrap(font, `${i + 1}. ${d}`, 8, R - L - 30).forEach((l, li) => acctLines.push(li ? `    ${l}` : l));
    });
  }
  const room = SECTION_TOP - 6 - y;
  let rowH = 13;
  const wanted = Math.max(Math.floor(room / rowH), acctLines.length);
  if (wanted * rowH > room) rowH = Math.max(11, room / wanted);
  const maxRows = Math.floor(room / rowH);
  // Whatever doesn't fit continues on extra page(s) after this one.
  let overflow = [];
  if (acctLines.length > maxRows) {
    overflow = acctLines.slice(maxRows - 1);
    acctLines = [...acctLines.slice(0, maxRows - 1), "(Detailed account continued on next page)"];
  }
  const acctSize = Math.min(8, rowH * 0.66);
  for (let i = 0; i < maxRows; i++) {
    y += rowH;
    if (acctLines[i]) text(acctLines[i], L + 18, y, acctSize);
    hline(L, R, y + 3.5, 0.5);
  }
  hline(L, R, SECTION_TOP, 0.9);

  // ── Additional detailing time / cost ───────────────────────────────────
  const footerTop = 732;
  vline(MID, SECTION_TOP + 4, footerTop - 4);
  const leftCx = (L + MID) / 2;
  const hours = Number(co.hours) || 0;
  const rate = Number(co.amount) || 0;
  const peFee = Number(co.pe_fee ?? co.peFee) || 0;
  textCenter("ADDITIONAL DETAILING TIME", leftCx, 588, 10, bold);
  hline(L + 14, MID - 14, 606);
  const padU = 8; // underline overhang each side of the underlined values
  // Draws a centred row of [text, size, font, underlined, gapAfter] parts.
  const drawRow = (parts, y) => {
    const widths = parts.map(([s, size, f, u]) => f.widthOfTextAtSize(encodable(f, s), size) + (u ? 2 * padU : 0));
    let px = leftCx - (widths.reduce((a, b) => a + b, 0) + parts.reduce((a, p) => a + p[4], 0)) / 2;
    parts.forEach(([s, size, f, u, gap], i) => {
      text(s, px + (u ? padU : 0), y, size, f);
      if (u) hline(px, px + widths[i], y + 3);
      px += widths[i] + gap;
    });
  };
  // "TOTAL:  16  HRS.  @  $65" with the hours and rate underlined.
  drawRow([
    ["TOTAL:", 9.5, bold, false, 12],
    [fmtHours(hours), 11, bold, true, 10],
    ["HRS.", 7.5, bold, false, 10],
    ["@", 8.5, bold, false, 10],
    [fmtMoney(bold, rate, co.currency), 11, bold, true, 0],
  ], peFee > 0 ? 624 : 634);
  // "PE S&S CALC FEE:  $X" with the fee underlined — only when there is a fee.
  if (peFee > 0) {
    drawRow([
      ["PE S&S CALC FEE:", 9.5, bold, false, 12],
      [fmtMoney(bold, peFee, co.currency), 11, bold, true, 0],
    ], 644);
  }
  hline(L + 14, MID - 14, 656);
  textCenter("TOTAL ADDITIONAL DETAILING COST", leftCx, 676, 10, bold);
  const totalS = fmtMoney(bold, hours * rate + peFee, co.currency);
  const totalW = Math.max(70, bold.widthOfTextAtSize(encodable(bold, totalS), 11.5) + 20);
  textCenter(totalS, leftCx, 698, 11.5, bold);
  hline(leftCx - totalW / 2, leftCx + totalW / 2, 702, 0.9);

  // ── Client authorization (left blank for the client) ───────────────────
  const rightCx = (MID + R) / 2 + 6;
  textCenter("CLIENT AUTHORIZATION", rightCx, SECTION_TOP + 20, 10, bold);
  ["NAME:", "TITLE:", "SIGNATURE:", "DATE:"].forEach((l, i) => {
    const by = SECTION_TOP + 40 + i * 19.5;
    textRight(l, 388, by, 8, bold);
    hline(390, R, by + 3);
  });
  textCenter("(Work will proceed when this form is signed", rightCx + 22, SECTION_TOP + 132, 7.5);
  textCenter("and returned to VS detailing)", rightCx + 22, SECTION_TOP + 141, 7.5);

  // ── Footer / frame ─────────────────────────────────────────────────────
  hline(L, R, footerTop, 0.9);
  textCenter(COMPANY_ADDRESS, (L + R) / 2, footerTop + 18, 6.5, bold);
  page.drawRectangle({ x: L, y: PH - BOTTOM, width: R - L, height: BOTTOM - TOP, borderColor: ink, borderWidth: 1 });

  // ── Continuation page(s) for a long detailed account ───────────────────
  while (overflow.length) {
    page = pdfDoc.addPage([PW, PH]);
    if (logo) page.drawImage(logo, { x: L + PAD, y: PH - (TOP + 14) - logoH, width: logoW, height: logoH });
    else text("VECTORSHADES", L + PAD, TOP + 34, 18, bold);
    text(`Change Order #${co.co_number || ""}`, 343, TOP + 28, 12, bold);
    textRight("DATE:", 452, TOP + 55, 8, bold);
    text(fmtLongDate(co.date), 460, TOP + 55, 8.5);
    hline(456, R, TOP + 58);
    hline(L, R, TOP + 64, 0.9);
    let cy = TOP + 64 + 14;
    text("DETAILED ACCOUNT (CONTINUED):", L + 9, cy, 8, bold);
    const perPage = Math.floor((footerTop - 10 - cy) / 13);
    const chunk = overflow.slice(0, perPage);
    overflow = overflow.slice(perPage);
    chunk.forEach((l) => {
      cy += 13;
      text(l, L + 18, cy, 8);
      hline(L, R, cy + 3.5, 0.5);
    });
    hline(L, R, footerTop, 0.9);
    textCenter(COMPANY_ADDRESS, (L + R) / 2, footerTop + 18, 6.5, bold);
    page.drawRectangle({ x: L, y: PH - BOTTOM, width: R - L, height: BOTTOM - TOP, borderColor: ink, borderWidth: 1 });
  }

  const title = [app.job_number, `VS CO-${co.co_number || ""}`].filter(Boolean).join("_");
  pdfDoc.setTitle(`${title} - ${app.project || "Change Order"}`, { showInWindowTitleBar: true });
  pdfDoc.setSubject([app.project, app.customer].filter(Boolean).join(" - "));
  pdfDoc.setAuthor("VectorShades");
  pdfDoc.setCreator("Project One - Change Order");
  return { pdfDoc, title };
}
