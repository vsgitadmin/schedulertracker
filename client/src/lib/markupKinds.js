// What the shared "Mark Up" workspace (RfiMarkupWorkspace) and its PDF export
// (rfiMarkupExport.js) are marking up: an RFI, whose marks tie to its
// questions, or a Change Order, whose marks tie to its points. Server side,
// both mount utils/markupRoutes.js under their own API path.
//
// items(record) → [{ id, text, answer?, response_received_date? }]; marks
// reference an item by `question_id` (named for RFIs, used by both).

import { buildChangeOrderPdf } from "./changeOrderPdf";
import { applicationValues, cleanApplication } from "../components/ChangeOrderApplicationFields";

/** "2026-11-06" (date-only ISO) → "Nov 06, 2026"; anything unparseable is returned as-is. */
export function fmtMarkupDate(iso) {
  if (!iso) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
}

/** Label prefix per RFI type — keep in sync with server/src/services/weeklyStatusExport.js. */
const RFI_TYPE_PREFIX = {
  RFI: "RFI",
  Clarification: "CLR",
  "BFA Clarification": "BFA CLR",
  "Field Verification": "FV",
  "GC to Verify": "GCV",
  "Technical Query": "TQ",
  "Connection Design Query": "CDQ",
  Other: "OTH",
};

/** "RFI" / "CLR" / "BFA CLR"… — the short label prefix for an RFI's type. */
export const rfiTypePrefix = (rfi) => RFI_TYPE_PREFIX[rfi.type] || "RFI";

/** An RFI's number without a "#" the user typed in front ("#23" → "23"), so labels don't read "##23". */
export const rfiNumberText = (rfi) => String(rfi.rfi_number || "").trim().replace(/^#+\s*/, "");

/** "RFI#12" / "BFA CLR#01" / "CLR#01.1"… by type. A number typed with its own prefix
 * (e.g. "RFI-001") is used as-is; no number → "". */
function rfiNumberLabel(rfi) {
  const num = rfiNumberText(rfi);
  if (!num) return "";
  if (!/^\d/.test(num)) return num;
  const prefix = RFI_TYPE_PREFIX[rfi.type] || "RFI";
  return `${prefix}#${num}`;
}

/** "2026-12-08" → "12-08-26" (month-day-year), for the page stamp. */
function fmtStampDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[2]}-${m[3]}-${m[1].slice(2)}` : "";
}

/** The stamp lines generated from the RFI itself: { project, label: "Clarification#22", date: "MM-DD-YY" }. */
export function rfiPageStampDefaults(rfi) {
  const type = rfi.type || "RFI";
  const num = String(rfi.rfi_number || "").trim();
  const label = !num ? type : /^\d+$/.test(num) ? `${type}#${num}` : `${type} ${num}`;
  return { project: rfi.project || "", label, date: fmtStampDate(rfi.date) };
}

/** Page-details stamp lines above "Page No: n OF N": project, "Clarification#22", date. A line
 * typed in the PDF's stamp settings replaces its generated one; blank lines stay generated, so
 * changing the RFI's type/number/date still updates them. */
function rfiPageStampLines(rfi, settings) {
  const auto = rfiPageStampDefaults(rfi);
  const pick = (k) => String(settings?.[k] || "").trim() || auto[k];
  return [pick("project"), pick("label"), pick("date")].filter(Boolean);
}

export const RFI_MARKUP = {
  key: "rfi",
  apiPath: (rfi) => `/rfis/${rfi.id}`,
  queryKey: ["rfis"],
  items: (rfi) => rfi.questions || [],
  prefix: "Q",
  noun: "question",
  nounPlural: "questions",
  addPath: "questions", // POST {apiPath}/questions { text } → { question_id }
  addedIdKey: "question_id",
  hasResponses: true, // per-question "Receive response" in the sidebar
  hasStatusNote: true, // the RFI's free-text Status, editable at the top of the sidebar (PUT {apiPath}/status-note)
  canEditItems: true, // questions are edited/removed in the sidebar (PUT/DELETE {apiPath}/questions/:id)
  // Page-details stamp on every page (draggable; drawn in the export too) — see PAGE_STAMP in rfiMarkupExport.js.
  pageStamp: rfiPageStampLines,
  hasDetailsEdit: true, // Internal/External, Type, Addressed To, number and title editable in the sidebar (PUT {apiPath}/details)
  title: (rfi) => rfi.title,
  pill: (rfi) => rfi.type,
  subtitle: "Link each question to its answer on the drawings",
  hintPick: "Drag to draw a box, or pick a question on the left first to link the box to it.",
  hintBox: (tag) => `Drag a box around the answer to ${tag}.`,
  hintText: (tag) => `Highlight the answer text to ${tag}.`,
  textNeedsItem: "Pick a question on the left first, then select its answer.",
  emptyItems: "This RFI has no questions.",
  emptyDocs: { edit: "Upload a PDF or attach an image above to start marking up this RFI.", view: "No PDFs have been marked up for this RFI yet." },
  noDocsError: "This RFI has no marked-up PDFs.",
  cover: (rfi, { clientName, dueText }) => {
    const type = rfi.type || "RFI";
    return {
      heading: "RFI MARKUP PACKAGE",
      title: rfi.title,
      fields: [
        ["Project Name", rfi.project],
        ["Client", clientName],
        // "Clarification #02" on its own row, with no label above it (the value names the
        // type) — the right-hand cell stays empty.
        ["",[type, rfi.rfi_number ? `#${rfi.rfi_number}` : ""].filter(Boolean).join(" ")],
        null,
        ["Date Issued", fmtMarkupDate(rfi.date)],
        ["Response Due", dueText, true],
      ],
      noLinkedText: "No submissions linked to this RFI.",
      section: "QUESTIONS",
      intro: `Please see the below ${type === "Other" ? "clarification" : type} questions and respond asap.`,
      // Answered questions are left out of the export, so only open ones are listed/counted.
      emptyText: "No open questions on this RFI.",
      countText: (items) => `${items.length} open question${items.length === 1 ? "" : "s"}`,
      // "Response required by" notice pinned to the bottom of page 1.
      notice: {
        title: dueText ? `RESPONSE REQUIRED BY ${dueText.toUpperCase()}` : "RESPONSE REQUIRED",
        body: (subsPhrase) =>
          `Kindly review the questions in this RFI and provide your response on or before ${dueText || "the requested response date"}. ` +
          `Please note that any delay in response beyond this date may impact the schedule of ${subsPhrase}, ` +
          "and the committed delivery dates may need to be revised accordingly.",
      },
      footer: [rfi.project, rfi.rfi_number, rfi.title],
      docTitle: [type, rfi.rfi_number, rfi.title].filter(Boolean).join(" ") + " - Markup",
      fileBase: [rfi.rfi_number, rfi.title].filter(Boolean).join(" - "),
      // Full download name: "Project Name - RFI#12 - Title" (CLR# for clarifications).
      fileName: [rfi.project, rfiNumberLabel(rfi), rfi.title].filter(Boolean).join(" - "),
      creator: "Project One - RFI Markup",
    };
  },
  dueDate: (rfi) => rfi.expected_response_date,
};

/** An RFI's markups as the client portal reads them: same content, through the API path a client login may use. */
export const CLIENT_RFI_MARKUP = {
  ...RFI_MARKUP,
  apiPath: (rfi) => `/client-portal/rfis/${rfi.id}`,
  subtitle: "Where each question applies on the drawings",
};

const coTitle = (co) => `Change Order #${co.co_number}${co.change_type ? ` — ${co.change_type}` : ""}`;

export const CHANGE_ORDER_MARKUP = {
  key: "co",
  apiPath: (co) => `/change-orders/${co.id}`,
  queryKey: ["change-orders"],
  items: (co) => co.points || [],
  prefix: "P",
  noun: "point",
  nounPlural: "points",
  addPath: "points", // POST {apiPath}/points { text } → { point_id }; PUT/DELETE …/points/:pid
  addedIdKey: "point_id",
  hasResponses: false,
  canEditItems: true,
  hasDetailsEdit: true, // CO #, date, change, notes, hours, rate and links editable in the sidebar (PUT {apiPath}/details), and the Application Details (POST {apiPath}/application)
  title: coTitle,
  pill: () => "Change Order",
  subtitle: "Connect each point to where it applies on the drawings",
  hintPick: "Drag to draw a box, or pick a point on the left first to link the box to it.",
  hintBox: (tag) => `Drag a box around the area for ${tag}.`,
  hintText: (tag) => `Highlight the text for ${tag}.`,
  textNeedsItem: "Pick a point on the left first, then select the text it applies to.",
  emptyItems: "No points yet — add one, then mark where it applies on the drawings.",
  emptyDocs: { edit: "Upload a PDF or attach an image above to start marking up this change order.", view: "No PDFs have been marked up for this change order yet." },
  noDocsError: "This change order has no marked-up PDFs.",
  cover: (co, { clientName }) => ({
    heading: "CHANGE ORDER MARKUP PACKAGE",
    title: coTitle(co),
    fields: [
      ["Project Name", co.project],
      ["Client", clientName],
      ["CO No.", co.co_number],
      ["Change", co.change_type],
      ["Date", fmtMarkupDate(co.date)],
      ["Hours", co.hours != null ? Number(co.hours).toFixed(2) : ""],
    ],
    noLinkedText: "No submissions linked to this change order.",
    section: "POINTS",
    intro: co.notes ? co.notes : "Each point below is marked on the attached drawings.",
    emptyText: "No points recorded for this change order.",
    countText: (items) => `${items.length} point${items.length === 1 ? "" : "s"}`,
    notice: null,
    footer: [co.project, `CO #${co.co_number}`, co.change_type],
    docTitle: `CO ${co.co_number}${co.change_type ? ` ${co.change_type}` : ""} - Markup`,
    fileBase: [`CO${co.co_number}`, co.change_type].filter(Boolean).join(" - "),
    creator: "Project One - Change Order Markup",
  }),
  // Front page(s) of the markup package: the same Change Order application PDF as
  // "Download application" (saved details over the project defaults), instead of
  // the generic cover. Returns a pdf-lib PDFDocument whose pages go first.
  coverPdf: async (co, { applicationDefaults = {} } = {}) => {
    const app = cleanApplication(applicationValues({ saved: co.application, defaults: applicationDefaults, notes: co.notes }));
    return (await buildChangeOrderPdf(co, app)).pdfDoc;
  },
  dueDate: () => "",
};
