const mongoose = require("mongoose");

const completedLogSchema = new mongoose.Schema({
  archivedAt: { type: Date, default: Date.now, index: true },
  recordId: { type: Number, default: null },
  project: { type: String, default: "" },
  submissionName: { type: String, default: "" },
  client: { type: String, default: "" },
  submissionType: { type: String, default: "" },
  steelType: { type: String, default: "" },
  team: { type: String, default: "" },
  subDate: { type: String, default: "" },
  dueDate: { type: String, default: "" },
  remarks: { type: String, default: "" },
  createdAt: { type: String, default: "" },
  completedAt: { type: String, default: "" },
  createdBy: { type: String, default: "" },
  archivedBy: { type: String, default: "" },
  qaqc: { type: String, default: "" },
  percentage: { type: Number, default: 0 },
  // Stored dollar amount (stage amount × percentage) — see services/billingAmounts.js.
  billingStage: { type: String, default: "" }, // "ifa" | "ifc" | "co" | ""
  billingAmount: { type: Number, default: null },
  billingLocked: { type: Boolean, default: false }, // see Record.billingLocked
  billingLockedBy: { type: String, default: "" },
  billingLockedAt: { type: Date, default: null },
  billingFinanceUnlocked: { type: Boolean, default: false }, // see Record.billingFinanceUnlocked
  billable: { type: String, default: "" }, // "Yes" | "No" | ""
  invoiceReleased: { type: String, default: "" }, // "Yes" | "No" | ""
  // Invoice workflow (Management/Finance dashboards) — mirrored from the
  // Record, or set directly on an entry whose live Record no longer exists.
  invoiceReleasedBy: { type: String, default: "" },
  invoiceReleasedAt: { type: Date, default: null },
  invoiceNumber: { type: String, default: "" },
  invoiceNumberBy: { type: String, default: "" },
  invoiceNumberAt: { type: Date, default: null },
  // Submission details the Edit forms set — copied from the live Record when it's
  // archived (completedLogArchiver) and kept in sync after, so a submission whose
  // live Record is gone can still be edited in full. Entries archived before these
  // existed start blank; they can be filled in from the Edit form (PUT /completed-log/:id).
  tentativeDate: { type: Boolean, default: false },
  transmittalNumber: { type: String, default: "" },
  bfaReceivedDate: { type: Date, default: null }, // see Record.bfaReceivedDate
  linkedOfaIds: { type: [Number], default: [] },
  directFab: { type: Boolean, default: false }, // see Record.directFab
},
  // `createdAt` above is the archived submission's own created date (a display string, used by
  // targets.js) — so only updatedAt is automatic here; when this entry was made is `archivedAt`.
  { timestamps: { createdAt: false, updatedAt: true } }
);

completedLogSchema.index({ recordId: 1 });

module.exports = mongoose.model("CompletedLog", completedLogSchema);
