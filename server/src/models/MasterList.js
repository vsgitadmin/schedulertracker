const mongoose = require("mongoose");

// Same shape used for teams, projects and clients — three separate
// collections (not one shared collection) so each keeps its own
// uniqueness constraint, mirroring the three separate Postgres tables.
const nameSchema = { name: { type: String, required: true, unique: true, trim: true } };

const Team = mongoose.model("Team", new mongoose.Schema(nameSchema, { timestamps: true }));

// A project belongs to exactly one client, referenced by name (matching the
// name-string convention Record already uses for `project`/`client` rather
// than an ObjectId ref) — "" means unassigned (legacy projects predating
// this field, or a project whose client was deleted). A client, in turn,
// carries no back-reference: it's looked up by querying Project.client.
const projectSchema = new mongoose.Schema({
  ...nameSchema,
  client: { type: String, default: "", trim: true },
  // The team (a team lead / management username) the project is assigned to, optional. Set by an admin
  // in the Add/Edit Project modal; gives that team access to the project's detail page even before it
  // has submissions there (GET /api/projects `accessible`). Submissions keep their own `team`.
  team: { type: String, default: "", trim: true },
  // Optional details shown in the Weekly Project Status report's header
  // ("Project #" and "Client Project Manager"). Set from the Add/Edit
  // Project modal, or from the prompt shown before downloading the report.
  jobNumber: { type: String, default: "", trim: true },
  clientProjectManager: { type: String, default: "", trim: true },
  // The client PM's email(s), optional, ", " between them: RFI emails to the client are addressed to them (services/rfiEmail.js),
  // and only client logins with one of these emails see the project (services/clientScope.js).
  clientProjectManagerEmail: { type: String, default: "", trim: true, lowercase: true },
  // The client's Purchase Order number for the project (optional), set from the
  // Add/Edit Project modal on the Manage Projects page.
  poNumber: { type: String, default: "", trim: true },
  // Project-level completion signoff (Project Lifecycle widget's "Mark
  // Project Completed" button) — distinct from any individual record's own
  // `status`/`completedAt`: it's only settable once every record under this
  // project is itself completed (checked server-side in POST /api/projects
  // action=mark_completed), and gets cleared again the moment a fresh
  // record is added to the project (POST /api/records — a new submission
  // means the project isn't done anymore, so the signoff no longer holds).
  completed: { type: Boolean, default: false },
  completedAt: { type: Date, default: null },
  // Manual per-stage signoffs for the Project Lifecycle widget's OFA/
  // Fabrication circles — unlike `completed` above these are fully manual
  // (no "every record already completed" gate; POST /api/projects
  // action=mark_ofa_completed / mark_fab_completed just sets them
  // directly), but they're cleared the same way: a fresh submission of the
  // matching type added to the project (POST /api/records) means that
  // stage isn't really done anymore, so the signoff no longer holds.
  ofaCompleted: { type: Boolean, default: false },
  ofaCompletedAt: { type: Date, default: null },
  fabCompleted: { type: Boolean, default: false },
  fabCompletedAt: { type: Date, default: null },
  // Filename of the project's cover/reference image (see fileStorage.js's
  // PROJECT_IMAGES_DIR) — empty string means no image uploaded yet.
  imageFilename: { type: String, default: "" },
  // Hours quoted to the client for the base scope of this project — set by
  // whoever can edit records (settingsService.canUpdateRecords), shown next
  // to the project name alongside the CO earnings summary. Separate from any
  // individual Change Order's own `hours`.
  quotedHours: { type: Number, default: 0 },
  // Dollar value of the project, split into its two billing stages — set by
  // admins on the Percentage & Amount page (routes/projectBilling.js). IFA
  // (Issued for Approval: OFA / REAPPROVAL / FOR REVIEW submissions) and IFC
  // (Issued for Construction: FAB / FIELD USE / REVISION) each count as 100%
  // for their own submissions: a submission's amount is its stage's amount ×
  // its percentage / 100, never stored, so changing a stage amount re-prices
  // every submission in it at once. `amount` is kept as ifaAmount + ifcAmount.
  ifaAmount: { type: Number, default: 0 },
  ifcAmount: { type: Number, default: 0 },
  amount: { type: Number, default: 0 },
  // Job status, set by admin/management from the project page's Project
  // Status card (POST /api/projects/:name/job-status). "hold" still lets new
  // records be added but warns "Please note - The Job is on Hold";
  // "cancelled" blocks new records entirely (enforced in POST /api/records).
  jobStatus: { type: String, enum: ["active", "hold", "cancelled"], default: "active" },
  // Why the job is on Hold / Cancelled (optional; cleared on
  // Active), plus who last changed the status and when.
  jobStatusReason: { type: String, default: "", trim: true },
  jobStatusUpdatedBy: { type: String, default: "" },
  jobStatusUpdatedAt: { type: Date, default: null },
},
  { timestamps: true } // createdAt / updatedAt, kept by Mongoose on every write
);
const Project = mongoose.model("Project", projectSchema);
const Client = mongoose.model("Client", new mongoose.Schema(nameSchema, { timestamps: true }));

module.exports = { Team, Project, Client };
