const mongoose = require("mongoose");

const holdSchema = new mongoose.Schema(
  {
    text: { type: String, default: "" },
    imageFilename: { type: String, default: "" },
    user: { type: String, default: "" },
    ts: { type: Date, default: null },
  },
  { _id: false }
);

const recordSchema = new mongoose.Schema({
  legacyId: { type: Number, required: true, unique: true, index: true },
  project: { type: String, required: true },
  submissionName: { type: String, required: true },
  client: { type: String, required: true },
  submissionType: { type: String, required: true },
  steelType: { type: String, default: "" }, // "Main Steel" | "Misc Steel" | "Main & Misc Steel" | "... - CO" variants | ""
  team: { type: String, required: true, index: true },
  subDate: { type: Date, default: null },
  dueDate: { type: Date, default: null },
  // Sub/due dates are only an estimate (no fixed date yet). Tentative
  // records are left out of the Weekly Status report (services/weeklyStatusExport.js).
  tentativeDate: { type: Boolean, default: false },
  remarks: { type: String, default: "" },
  status: { type: String, default: "" }, // raw stored status string (may be "COMPLETED...", "ON HOLD", or blank/auto)
  transmittalNumber: { type: String, default: "" }, // optional; set from the Edit forms only
  createdAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  createdBy: { type: String, default: "", index: true },
  qaqc: { type: String, default: "" }, // "Yes" | "No" | ""
  backComment: { type: String, default: "" }, // "Yes" | "No" | ""
  furtherComment: { type: String, default: "" }, // "Yes" | "No" | ""
  billable: { type: String, default: "" }, // "Yes" | "No" | "" — admin/management only
  invoiceReleased: { type: String, default: "" }, // "Yes" | "No" | "" — admin/management only
  // Who confirmed Invoice Released from the Management Dashboard, and when
  // (routes/managementDashboard.js). Blank for values set via the older
  // Yes/No toggles on the records/completed-log pages.
  invoiceReleasedBy: { type: String, default: "" },
  invoiceReleasedAt: { type: Date, default: null },
  // Entered by Finance on the Finance Dashboard once Invoice Released is Yes
  // (routes/financeDashboard.js).
  invoiceNumber: { type: String, default: "" },
  invoiceNumberBy: { type: String, default: "" },
  invoiceNumberAt: { type: Date, default: null },
  percentage: { type: Number, default: 0, min: 0, max: 100 }, // completion % — admin/management only
  // Hard lock on this submission's percentage (and so its billed amount), toggled
  // per row by admins on the Percentage & Amount page (POST /api/project-billing/:name/lock).
  // While on, nobody (admins included) can change the percentage from any page
  // until it's unlocked — enforced by services/billingLocks.js. Mirrored onto the
  // CompletedLog entry (completedLogArchiver).
  // Stored dollar amount (stage amount × percentage) — see services/billingAmounts.js.
  billingStage: { type: String, default: "" }, // "ifa" | "ifc" | "co" | ""
  billingAmount: { type: Number, default: null },
  billingLocked: { type: Boolean, default: false },
  billingLockedBy: { type: String, default: "" },
  billingLockedAt: { type: Date, default: null },
  // Sent to Finance (invoiceReleased "Yes") locks the percentage too; an admin
  // can lift that on the Percentage & Amount page, which sets this flag.
  // Cleared when the submission is locked again or re-released to Finance.
  billingFinanceUnlocked: { type: Boolean, default: false },
  hold: { type: holdSchema, default: () => ({}) },
  // Project-lifecycle "current stage" completion marker (client's Project
  // Lifecycle widget) — deliberately separate from `status`/`completedAt`
  // above: marking this stage done must NOT complete the record itself
  // (and, when it's the project's only record, must not complete the whole
  // project either — that still requires the real COMPLETED status).
  typeCompleted: { type: Boolean, default: false },
  typeCompletedAt: { type: Date, default: null },
  // Date the customer returned this submission (BFA). Only meaningful once
  // the record is COMPLETED — until it's set, a completed record is "Waiting
  // for BFA", and BFA_WAIT_DAYS after completedAt it goes on the Weekly Status report's
  // BFA Tracking section (services/weeklyStatusExport.js).
  bfaReceivedDate: { type: Date, default: null },
  // legacyIds of the same project's OFA submission(s) this one follows up on
  // (FAB/REVISION/REAPPROVAL/...). Always empty on an OFA itself — see
  // resolveLinkedOfaIds in routes/records.js.
  linkedOfaIds: { type: [Number], default: [] },
  // Type FAB only: fabricated without an OFA, so no link is required (services/ofaLinks.js).
  directFab: { type: Boolean, default: false },
},
  { timestamps: true } // createdAt / updatedAt, kept by Mongoose on every write
);

recordSchema.index({ status: 1 });
recordSchema.index({ linkedOfaIds: 1 });
recordSchema.index({ completedAt: 1 });

module.exports = mongoose.model("Record", recordSchema);
