const mongoose = require("mongoose");

// PDF markup sub-documents shared by Rfi (marks tie to its questions) and
// ChangeOrder (marks tie to its markupPoints). Routes: utils/markupRoutes.js.

// One cloud markup on an uploaded PDF, tying a region of a page to one item
// (an RFI question, or a Change Order point). Coordinates are fractions (0–1)
// of the page's width/height, so they stay put at any zoom level.
// labelX/labelY anchor the callout label.
const markSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    // The question's / point's _id. Named for RFIs, where marks started, and
    // kept so existing RFI markups load unchanged. "" = a plain box, tied to no item.
    questionId: { type: String, default: "" },
    page: { type: Number, required: true }, // 1-based
    x: Number,
    y: Number,
    w: Number,
    h: Number,
    labelX: Number,
    labelY: Number,
    // Dragged leader-line geometry, both optional: lineEnd* is where the line
    // meets the box as a fraction of the box (overrides style.boxAnchor);
    // lineBend* is an elbow point as a fraction of the page.
    lineEndX: { type: Number, default: undefined },
    lineEndY: { type: Number, default: undefined },
    lineBendX: { type: Number, default: undefined },
    lineBendY: { type: Number, default: undefined },
    // Extra leader lines: each runs from the label (or, on a plain box, from the box)
    // to x/y, with an optional elbow at bendX/bendY — all page fractions.
    lines: { type: [{ _id: false, x: Number, y: Number, bendX: Number, bendY: Number }], default: undefined },
    // Callout label size set with its resize handle (page fractions); unset = fit to the text.
    labelW: { type: Number, default: undefined },
    labelH: { type: Number, default: undefined },
    // Appearance overrides from the workspace's Style panel (validated by
    // markupRoutes.js's parseMarkStyle); missing keys fall back to the client default.
    style: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Drawn by the client login (client portal): the client can move, resize and remove only
    // these (routes/clientPortal.js PUT …/client-marks); staff can change any mark.
    byClient: { type: Boolean, default: false },
  },
  { _id: false }
);

// An item placed on a page of a markup PDF: an image pasted or dropped there (its file sits
// next to the PDFs in uploads/rfi_markups), or — kind "text" — a text note the client typed.
// Same 0–1 page fractions as marks. `locked` pins it in place (it can no longer be dragged or resized).
const markupImageSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: ["image", "text"], default: "image" },
    filename: { type: String, default: "" }, // blank on a text note
    text: { type: String, default: "" }, // a text note's text
    fontSize: { type: Number, default: undefined }, // a text note's size: px at a 1000px-wide page, like mark styles
    // Who placed it and when — set by the server (markupRoutes.js withAuthorship), never taken from the request.
    addedBy: { type: String, default: "" },
    addedAt: { type: Date, default: null },
    page: { type: Number, required: true }, // 1-based
    x: Number,
    y: Number,
    w: Number,
    h: Number,
    locked: { type: Boolean, default: false },
    // Pasted by the client login (client portal): the client can move, resize and remove only these
    // (routes/clientPortal.js PUT …/client-images); staff can change any image.
    byClient: { type: Boolean, default: false },
    // The question (or CO point) it's connected to: a line is drawn from the image to that
    // item's nearest mark on the page. Blank = not connected.
    questionId: { type: String, default: "" },
    // That line's dragged points, each unset = automatic: start on the image (0–1 of the image),
    // end on the question's label (0–1 of the label box), bend (0–1 page fractions).
    linkStartX: Number,
    linkStartY: Number,
    linkEndX: Number,
    linkEndY: Number,
    linkBendX: Number,
    linkBendY: Number,
  },
  { _id: false }
);

// Where the page-details stamp (project, type#number, date, page no — RFI markups)
// was dragged to on one page: its top-left corner as 0–1 page fractions. A page
// with no entry shows the stamp in its default spot, the top-right corner.
const pageStampSchema = new mongoose.Schema(
  {
    page: { type: Number, required: true }, // 1-based
    x: Number,
    y: Number,
  },
  { _id: false }
);

// The page-details stamp's text for one uploaded PDF (RFI markups). Each text
// line left blank is generated from the RFI (project / "Type#number" / date), so
// editing the RFI still updates it. Page numbers run from pageStart (default 1)
// and "OF" shows pageTotal (default: pageStart − 1 + the PDF's page count) —
// for a PDF that's part of a larger drawing set.
const pageStampSettingsSchema = new mongoose.Schema(
  {
    project: { type: String, default: "" },
    label: { type: String, default: "" },
    date: { type: String, default: "" },
    pageStart: { type: Number, default: null },
    pageTotal: { type: Number, default: null },
  },
  { _id: false }
);

// A PDF uploaded through the "Mark Up" workspace, plus its marks. The file
// itself lives in uploads/rfi_markups (see fileStorage.RFI_MARKUPS_DIR).
const markupDocSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true },
    originalName: { type: String, default: "" },
    uploadedBy: { type: String, default: "" },
    uploadedAt: { type: Date, default: Date.now },
    marks: { type: [markSchema], default: [] },
    images: { type: [markupImageSchema], default: [] },
    stamps: { type: [pageStampSchema], default: [] },
    stampSettings: { type: pageStampSettingsSchema, default: null },
  },
  { _id: true }
);

module.exports = { markSchema, markupImageSchema, pageStampSchema, markupDocSchema };
