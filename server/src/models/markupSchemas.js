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
    // kept so existing RFI markups load unchanged.
    questionId: { type: String, required: true },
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
    // Callout label size set with its resize handle (page fractions); unset = fit to the text.
    labelW: { type: Number, default: undefined },
    labelH: { type: Number, default: undefined },
    // Appearance overrides from the workspace's Style panel (validated by
    // markupRoutes.js's parseMarkStyle); missing keys fall back to the client default.
    style: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { _id: false }
);

// An image pasted or dropped onto a page of a markup PDF. Same 0–1 page
// fractions as marks; the file sits next to the PDFs in uploads/rfi_markups.
// `locked` pins it in place (it can no longer be dragged or resized).
const markupImageSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    filename: { type: String, required: true },
    page: { type: Number, required: true }, // 1-based
    x: Number,
    y: Number,
    w: Number,
    h: Number,
    locked: { type: Boolean, default: false },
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
  },
  { _id: true }
);

module.exports = { markSchema, markupImageSchema, pageStampSchema, markupDocSchema };
