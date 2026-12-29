const mongoose = require("mongoose");

const TYPES = ["Suggestion", "Requirement"];
const PRIORITIES = ["Low", "Medium", "High"];
const STATUSES = ["New", "Under Review", "In Progress", "Completed", "Declined"];

// One message in a suggestion's thread — a reply from our admins or a follow-up from the client.
const noteSchema = new mongoose.Schema(
  {
    text: { type: String, required: true },
    byUser: { type: String, default: "" },
    byRole: { type: String, default: "" }, // "admin" | "client"
    at: { type: Date, default: Date.now },
  },
  { _id: true }
);

// An image the client attached (screenshot, photo…). The file lives in
// uploads/suggestion_attachments (fileStorage.SUGGESTION_ATTACHMENTS_DIR).
const attachmentSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true },
    originalName: { type: String, default: "" },
    size: { type: Number, default: 0 },
    uploadedBy: { type: String, default: "" },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

/**
 * Suggestions / Requirements raised by client logins (routes/suggestions.js). Each one
 * belongs to the client company of whoever raised it (User.clientName), so every login
 * of that client sees it. Admins see all of them, set the status and reply with notes.
 */
const suggestionSchema = new mongoose.Schema(
  {
    number: { type: Number, index: true },
    type: { type: String, enum: TYPES, default: "Suggestion" },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    project: { type: String, default: "", trim: true }, // optional; one of the client's projects
    priority: { type: String, enum: PRIORITIES, default: "Medium" },
    status: { type: String, enum: STATUSES, default: "New", index: true },
    clientName: { type: String, required: true, index: true },
    createdBy: { type: String, default: "" },
    notes: { type: [noteSchema], default: [] },
    attachments: { type: [attachmentSchema], default: [] },
    statusUpdatedBy: { type: String, default: "" },
    statusUpdatedAt: { type: Date, default: null },
    // Client notification of admin activity: when an admin last replied or changed the status
    // (and which of the two), and which client logins have opened it since. Unread for a client
    // login = lastAdminUpdateAt set and they're not in clientSeenBy. Each new admin reply or
    // status change clears the list (routes/suggestions.js).
    lastAdminUpdateAt: { type: Date, default: null },
    lastAdminUpdateKind: { type: String, enum: ["reply", "status", ""], default: "" },
    clientSeenBy: { type: [String], default: [] },
  },
  { timestamps: true }
);

const Suggestion = mongoose.model("Suggestion", suggestionSchema);
module.exports = Object.assign(Suggestion, { TYPES, PRIORITIES, STATUSES });
