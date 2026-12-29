const mongoose = require("mongoose");
const { markupDocSchema } = require("./markupSchemas");

// One question within an RFI/Clarification — each is tracked and answered
// independently, so `responseReceivedDate` lives per-question rather than
// once on the whole RFI.
const rfiQuestionSchema = new mongoose.Schema(
  {
    text: { type: String, required: true },
    answer: { type: String, default: "" }, // optional — the response text itself, separate from responseReceivedDate
    responseReceivedDate: { type: Date, default: null }, // on an Internal RFI, set = the question is Closed
    // Who marked it answered. Once an admin has, only an admin can edit the answer or mark it
    // unanswered (routes/rfis.js). Cleared when it's marked unanswered. Blank on older answers.
    answeredBy: { type: String, default: "" },
    answeredByAdmin: { type: Boolean, default: false },
    // When the client answered it from the client portal (routes/clientPortal.js); null for an
    // answer Vectorshades recorded. Cleared once staff change the answer or unmark it.
    clientAnsweredAt: { type: Date, default: null },
    // The client's answer saved as a draft in the Mark Up workspace (routes/clientPortal.js) — private
    // to the client until they press "Mark complete & proceed", which moves it into `answer`.
    clientDraft: { type: String, default: "" },
    clientDraftAt: { type: Date, default: null },
    clientDraftBy: { type: String, default: "" },
  },
  { _id: true }
);

// The email asking the client to answer an RFI (routes/rfis.js "Email to client"): staff request it,
// an admin edits / approves it, and only then is it sent. Holds the latest one only; earlier
// ones are in the activity log.
const clientEmailSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ["Pending", "Sending", "Sent", "Rejected"] },
    // Goes up with every change, so a request or approval made from an out-of-date screen is refused.
    rev: { type: Number, default: 0 },
    to: { type: [String], default: [] },
    name: { type: String, default: "" }, // what subject / body call the RFI — see services/rfiEmail.js refreshSavedEmail
    subject: { type: String, default: "" },
    body: { type: String, default: "" },
    requestedBy: { type: String, default: "" },
    requestedAt: { type: Date, default: null },
    reviewedBy: { type: String, default: "" }, // the admin who sent or rejected it
    reviewedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { _id: false }
);

/**
 * RFI/Clarification requests — same project-level scoping convention as
 * ChangeOrder (see ChangeOrder.js): tied to `project`, not one specific
 * submission, so any submission under a project sees the same list.
 */
const rfiSchema = new mongoose.Schema({
  project: { type: String, required: true, index: true },
  // Internal = a question for the admins (answered and closed by an admin, kept off
  // the customer weekly report); External = sent to the client side. Existing RFIs are External.
  scope: { type: String, enum: ["Internal", "External"], default: "External" },
  type: { type: String, default: "RFI" }, // RFI | Clarification | BFA Clarification | Technical Query | Connection Design Query | Other (older ones may also be Field Verification | GC to Verify)
  // Who an external RFI is addressed to: Fabricator | EOR / Architect | GC | Other Trades (Deck / Joist / Others).
  // Blank for the internal "Connection Design Query" type (always to the connection engineer).
  addressedTo: { type: String, default: "" },
  rfiNumber: { type: String, default: "" },
  title: { type: String, required: true },
  description: { type: String, default: "" }, // legacy free-text body, kept for RFIs created before per-question tracking
  questions: { type: [rfiQuestionSchema], default: [] },
  date: { type: Date, default: null },
  expectedResponseDate: { type: Date, default: null },
  statusNote: { type: String, default: "" }, // free-text status entered on the form (shown on the weekly status report) — separate from the computed Pending/Overdue/Returned status
  actualReturnDate: { type: Date, default: null }, // legacy whole-RFI received date, used only for RFIs with no `questions`
  // Admin approval — every RFI/Clarification (any type) needs an admin's sign-off
  // before it counts as sent: "Pending" until approved, "Approved" after. Admin-
  // created RFIs are approved on creation. No default on purpose: RFIs created
  // before approval existed have no value and are treated as Approved
  // (see routes/rfis.js isRfiApproved).
  approvalStatus: { type: String, enum: ["Pending", "Approved"] },
  approvedBy: { type: String, default: "" },
  approvedAt: { type: Date, default: null },
  // Internal → External hand-off: approving an Internal RFI closes it and creates an
  // External RFI from it (routes/rfis.js createExternalFromInternal). Each side points at the other.
  externalRfiId: { type: mongoose.Schema.Types.ObjectId, default: null }, // on the Internal RFI
  sourceInternalRfiId: { type: mongoose.Schema.Types.ObjectId, default: null }, // on the auto-created External RFI
  clientEmail: { type: clientEmailSchema, default: undefined },
  createdBy: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now },
  updatedBy: { type: String, default: "" },
  updatedAt: { type: Date, default: null },
  // Submissions (Record.legacyId values) this RFI covers — an RFI can apply
  // to several submissions at once, picked on the create/edit form. Same
  // convention as ChangeOrder.linkedSubmissionIds.
  linkedSubmissionIds: { type: [Number], default: [] },
  markupDocs: { type: [markupDocSchema], default: [] }, // Mark Up workspace PDFs — see markupSchemas.js
});

module.exports = mongoose.model("Rfi", rfiSchema);
