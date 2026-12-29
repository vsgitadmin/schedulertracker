const mongoose = require("mongoose");
const { markupDocSchema } = require("./markupSchemas");

/**
 * Change Orders are project-level (not tied to one specific submission) —
 * scoped by `project` name, same grouping the app already uses for the
 * project drilldown/lifecycle pages, so a CO created from any submission
 * under a project shows up for all of that project's submissions.
 */
const changeOrderSchema = new mongoose.Schema({
  project: { type: String, required: true, index: true },
  coNumber: { type: String, required: true }, // e.g. "001" — free text, not auto-numbered
  // The team this CO belongs to (a team-lead/management username, same values
  // Record.team uses) — drives the project page's team-scoped visibility (see
  // routes/changeOrders.js's filterChangeOrdersForViewer). Blank means
  // "unattributed" (legacy data, or a manual CO nobody has assigned yet) and
  // stays visible to everyone rather than disappearing.
  team: { type: String, default: "" },
  date: { type: Date, default: null },
  changeType: { type: String, default: "" }, // "Change" field — select-or-type, no fixed enum
  notes: { type: String, default: "" },
  hours: { type: Number, default: 0 },
  approval: { type: String, default: "Pending" }, // "Pending" | "Approved" | "Rejected"
  // Legacy: set on older COs raised by a team lead — those must be Approved by
  // an admin or one of the team's management approvers
  // (userHelpers.getChangeOrderApprovers) before they can be released to
  // finance / invoiced. New COs never set it, whoever creates them.
  requiresApproval: { type: Boolean, default: false },
  approvalBy: { type: String, default: "" }, // who last approved/rejected
  approvalAt: { type: Date, default: null },
  billed: { type: Boolean, default: false },
  // Whether the client has signed off on this CO — separate from the internal
  // `approval` workflow above. `clientApprovedDate` is required (enforced in
  // routes/changeOrders.js) when approved, and cleared again when not.
  clientApproved: { type: Boolean, default: false },
  clientApprovedDate: { type: Date, default: null },
  // The client login's answers to this CO from the project page (routes/clientPortal.js
  // POST /change-orders/:id/respond), oldest first — the last one is the current answer.
  // "Approved" also sets clientApproved / clientApprovedDate above. "Rejected" and "Revise"
  // (revise and resubmit) always carry a comment; an approval's comment is optional.
  clientResponses: {
    type: [
      {
        _id: false,
        decision: { type: String, enum: ["Approved", "Rejected", "Revise"], required: true },
        comment: { type: String, default: "" },
        by: { type: String, default: "" }, // the client user's username
        at: { type: Date, default: null },
      },
    ],
    default: [],
  },
  // "Void" on the form's Approved by Client field — the CO is cancelled: it
  // can't be released to finance / invoiced, and is left out of every CO
  // total (dashboards, billing, targets). Setting it pulls the CO back off
  // the Finance Dashboard (refused once finance has entered an invoice number).
  voided: { type: Boolean, default: false },
  voidedBy: { type: String, default: "" },
  voidedAt: { type: Date, default: null },
  createdBy: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now },
  // Bumped by any edit/approval-decision/billed-toggle — feeds the
  // submission detail page's Activity panel ("Change Order updated").
  updatedBy: { type: String, default: "" },
  updatedAt: { type: Date, default: null },
  // Legacy: set only on COs that were auto-added when their source submission
  // was marked Billable (Record.legacyId). That auto-add has been removed, so
  // new COs always leave this null — kept so those older COs still resolve
  // their source submission (linking, invoice release, completion checks).
  sourceRecordId: { type: Number, default: null, index: true },
  // Manually-linked submissions (Record.legacyId values), picked on the
  // create/edit form — separate from `sourceRecordId` above (the single
  // auto-add source, never touched by the create/edit routes). A CO can
  // reference several submissions at once; this is what drives the linked-
  // submissions list (with each one's percentage/status/due date) shown in
  // the edit form.
  linkedSubmissionIds: { type: [Number], default: [] },
  // Management Dashboard's Invoice Released field — "" | "Yes" | "No", same
  // convention as Record.invoiceReleased, gated by the same
  // settingsService.canEditInvoiceReleased permission. `invoiceReleasedReason`
  // is required (enforced in routes/changeOrders.js) whenever the value is
  // "No", and cleared again whenever it isn't.
  invoiceReleased: { type: String, default: "" },
  invoiceReleasedReason: { type: String, default: "" },
  invoiceReleasedBy: { type: String, default: "" },
  invoiceReleasedAt: { type: Date, default: null },
  // Currency/Amount/Total — Amount is a rate, Total is always server-computed
  // as hours * amount + peFee (see routes/changeOrders.js) rather than typed in
  // directly, so it can never drift out of sync with Hours/Amount edits.
  currency: { type: String, default: "USD" },
  amount: { type: Number, default: 0 },
  // Itemised changes ("Click + to Add" on the create/edit form) — each a
  // description plus a flat amount, added on top of hours * amount in Total.
  changeItems: {
    type: [{ _id: false, description: { type: String, default: "" }, amount: { type: Number, default: 0 } }],
    default: [],
  },
  // PE Stamp & Sign calculation fee — admin-only (enforced in routes/changeOrders.js),
  // added to Total alongside the itemised changes.
  peFee: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  // Separate from the Invoice Released workflow above — Release to Finance
  // hands a CO off to the finance role's own dashboard (routes/financeDashboard.js),
  // which then acknowledges it. Gated by requireRole("admin","management") /
  // requireRole("admin","finance") in routes/changeOrders.js, not a Settings
  // permission list, since it's a plain role split rather than a per-user grant.
  releasedToFinance: { type: Boolean, default: false },
  releasedToFinanceBy: { type: String, default: "" },
  releasedToFinanceAt: { type: Date, default: null },
  financeAcknowledged: { type: Boolean, default: false },
  financeAcknowledgedBy: { type: String, default: "" },
  financeAcknowledgedAt: { type: Date, default: null },
  // Invoice number entered on the Finance Dashboard (routes/financeDashboard.js);
  // entering one also marks the CO Finance Approved (financeAcknowledged).
  invoiceNumber: { type: String, default: "" },
  invoiceNumberBy: { type: String, default: "" },
  invoiceNumberAt: { type: Date, default: null },
  // Extra details for the client-facing CO application PDF (the CO modal's
  // "Application Details" section) — none of it is used anywhere else. Saved by
  // POST /:id/application, or with the CO on create/edit. Dates are kept as the
  // "YYYY-MM-DD" strings the form uses. Null until first saved.
  application: {
    type: {
      _id: false,
      customer: { type: String, default: "" },
      attention: { type: String, default: "" },
      cc: { type: String, default: "" },
      project: { type: String, default: "" },
      jobNumber: { type: String, default: "" },
      from: { type: String, default: "" },
      areasRevised: { type: String, default: "" },
      description: { type: String, default: "" },
      detailedAccount: { type: String, default: "" },
      contractDocs: { type: [{ _id: false, text: { type: String, default: "" }, date: { type: String, default: "" } }], default: [] },
      shopDrawings: { type: [{ _id: false, text: { type: String, default: "" }, date: { type: String, default: "" } }], default: [] },
      savedBy: { type: String, default: "" },
      savedAt: { type: Date, default: null },
    },
    default: null,
  },
  // Mark Up workspace (same one RFIs use): the points this CO calls out, each
  // tied by cloud marks to regions of the uploaded drawings in markupDocs —
  // the CO's counterpart to an RFI's questions. Added/edited/removed from the
  // workspace (routes/changeOrders.js …/points); marks reference a point by
  // its _id (markSchema.questionId).
  markupPoints: {
    type: [new mongoose.Schema({ text: { type: String, required: true } }, { _id: true })],
    default: [],
  },
  markupDocs: { type: [markupDocSchema], default: [] },
});

module.exports = mongoose.model("ChangeOrder", changeOrderSchema);
