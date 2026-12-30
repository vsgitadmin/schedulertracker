const express = require("express");
const path = require("path");
const ExcelJS = require("exceljs");
const createSafeRouter = require("../utils/safeRouter");
const { Project, Client, Record, Rfi, ChangeOrder, CompletedLog, User } = require("../models");
const { requireRole, requireAuth, viewerOf } = require("../middleware/auth");
const upload = require("../middleware/upload");
const { writeLog } = require("../services/logging");
const statusEngine = require("../services/statusEngine");
const { canUpdateRecords } = require("../services/settingsService");
const { getTeamsFromUsers, getAccessUsers } = require("../services/userHelpers");
const {
  PROJECT_IMAGES_DIR,
  sanitizeFilename,
  saveUploadedFile,
  resolveProjectImagePath,
  deleteProjectImage,
} = require("../utils/fileStorage");
const env = require("../config/env");
const { loadRecords, belongsTo, teamOwner } = require("../services/recordVisibility");
const { buildWeeklyStatusData, buildWeeklyStatusWorkbook, buildWeeklyStatusPdf } = require("../services/weeklyStatusExport");
const { filterChangeOrdersForViewer } = require("./changeOrders");
const { BILLING_STAGES, isChangeOrderSteelType } = require("../utils/billingStages");
const { renameProject, renameClient, RenameError } = require("../services/renameCascade");
const { displayPct } = require("../utils/percentage");
const { EMAIL_RE } = require("../services/rfiEmail");

const router = createSafeRouter();

/** "[Record: 12, Rfi: 3]" — how many docs a rename rewrote, for the activity log. */
const formatCounts = (counts) => `[${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(", ") || "no linked data"}]`;

/** Optional job_number / client_project_manager(_email) / po_number from a request body → Project $set fields (only those sent). */
function optionalProjectDetails(b) {
  const set = {};
  if (b.job_number != null) set.jobNumber = String(b.job_number).trim();
  if (b.client_project_manager != null) set.clientProjectManager = String(b.client_project_manager).trim();
  if (b.client_project_manager_email != null) set.clientProjectManagerEmail = String(b.client_project_manager_email).trim().toLowerCase();
  if (b.po_number != null) set.poNumber = String(b.po_number).trim();
  return set;
}

/**
 * `team` from an add/edit body → { team } to $set ({} when not sent), or { error } when it isn't a team lead /
 * management user. A team already saved (`current`) may stay even if that user is gone. Kept out of
 * optionalProjectDetails, which non-admins may also use: the team decides who can open the project.
 */
async function projectTeam(b, current = "") {
  if (b.team == null) return {};
  const team = String(b.team).trim();
  if (!team || team === current) return { team };
  return (await getTeamsFromUsers()).includes(team) ? { team } : { error: "Team not found." };
}

/** An error message when the Client Project Manager email sent isn't a valid address (blank is fine), else null. */
function pmEmailError(b) {
  const { clientProjectManagerEmail: email } = optionalProjectDetails(b);
  return email && !EMAIL_RE.test(email) ? "Enter a valid Client Project Manager email." : null;
}

/**
 * Per stage (IFA/IFC), how its 100% splits into completed submissions,
 * submissions yet to complete and yet to schedule (not covered by any
 * submission). Same sources as GET /api/project-billing's completed/upcoming
 * lists — the Completed Log and live not-completed Records — so it matches
 * that page's Allocation card, and not the viewer's role-scoped list, so
 * everyone sees the real totals. Change Order submissions (isChangeOrderSteelType)
 * are left out, as on that page. `amount` (the stage's dollar value, set on
 * that admin-only page) is only included when `withAmounts`.
 */
async function loadBillingProgress(name, withAmounts) {
  const fields = "submissionType steelType percentage";
  const [completed, upcoming, project] = await Promise.all([
    CompletedLog.find({ project: name }).select(fields).lean(),
    Record.find({ project: name, status: { $not: /^COMPLETED/i } }).select(fields).lean(),
    withAmounts ? Project.findOne({ name }).select("ifaAmount ifcAmount").lean() : null,
  ]);
  const progress = billingProgressFrom(completed, upcoming);
  if (withAmounts) for (const stage of Object.keys(progress)) progress[stage].amount = project?.[`${stage}Amount`] || 0;
  return progress;
}

/**
 * The pure part of loadBillingProgress: one project's IFA/IFC split from its
 * Completed Log rows and live not-completed Records. Also used by
 * routes/dashboard.js, which bulk-loads those rows for many projects at once.
 */
function billingProgressFrom(completed, upcoming) {
  const sumFor = (rows, types) =>
    rows
      .filter((s) => !isChangeOrderSteelType(s.steelType) && types.includes(String(s.submissionType || "").trim().toUpperCase()))
      .reduce((sum, s) => sum + (s.percentage || 0), 0);
  const progress = {};
  for (const [stage, types] of Object.entries(BILLING_STAGES)) {
    const done = sumFor(completed, types);
    const pending = sumFor(upcoming, types);
    // Percentages are stored precisely (see utils/percentage.js); rounded here so
    // e.g. 3 × 33.333333% shows as 100% scheduled, not −0.000001% short.
    progress[stage] = { completed: displayPct(done), yet_to_complete: displayPct(pending), yet_to_schedule: displayPct(100 - done - pending) };
  }
  return progress;
}

/**
 * GET /api/projects — list projects + clients master lists. Read-only, and
 * needed by every role's record forms (the project/client pickers), not
 * just admin/management/team_lead — `projects`/`clients` stay flat name
 * arrays for existing consumers (record forms, reports, drilldowns);
 * `projectDetails` adds each project's client for the Manage Projects &
 * Clients page's grouped view. `teams` (team_lead/management usernames)
 * rides along too — the Reports export modal's Team and Created By pickers
 * (submissions are only ever created by a team lead or management user)
 * need the full org-wide list, not just the caller's own allowed teams.
 * Each `projectDetails` entry's `accessible` flag says whether the caller may
 * open that project's detail page from the Manage Projects page: one of the
 * caller's getAccessUsers is the project's assigned `team`, or the Team or Created By on any of its submissions,
 * or the project is still empty (no submission, Completed Log row, RFI or
 * change order yet), so a newly added project can be opened by everyone.
 * Its `teams` are the assigned team plus those on its submissions (live or
 * Completed Log), for that page's Team filter; empty when it has none yet.
 */
router.get("/", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const accessUsers = await getAccessUsers(username, role);
  const accessAll = !accessUsers;
  // Completed Log too — a project whose submissions only survive there
  // (see loadRecords' archivedProject) still belongs to the same team.
  const fields = "project team createdBy";
  // Everyone else needs every row for the access check; here one row per project + team is enough.
  const projectTeams = [{ $group: { _id: { project: "$project", team: "$team" } } }, { $replaceRoot: { newRoot: "$_id" } }];
  const [projects, clients, teams, liveRows, archivedRows, rfiProjects, coProjects] = await Promise.all([
    Project.find({}).sort({ name: 1 }).lean(),
    Client.find({}).sort({ name: 1 }).lean(),
    getTeamsFromUsers(),
    accessAll ? Record.aggregate(projectTeams) : Record.find({}).select(fields).lean(),
    accessAll ? CompletedLog.aggregate(projectTeams) : CompletedLog.find({}).select(fields).lean(),
    accessAll ? [] : Rfi.distinct("project"),
    accessAll ? [] : ChangeOrder.distinct("project"),
  ]);
  const accessLower = (accessUsers || []).map((u) => u.toLowerCase());
  const ownSet = new Set(
    [...liveRows, ...archivedRows].filter((r) => accessLower.some((u) => belongsTo(r, u))).map((r) => r.project)
  );
  // Projects with any data at all; the rest are empty and open to every user.
  const usedSet = new Set([...liveRows, ...archivedRows].map((r) => r.project).concat(rfiProjects, coProjects));
  const assignedToCaller = (p) => !!p.team && accessLower.includes(p.team.toLowerCase());
  const teamsByProject = new Map(projects.filter((p) => p.team).map((p) => [p.name, new Set([p.team])])); // project name → Set of teams
  const ownerOf = new Map(); // stored team value → team, so each is only worked out once
  for (const r of [...liveRows, ...archivedRows]) {
    if (!r.team) continue;
    if (!ownerOf.has(r.team)) ownerOf.set(r.team, teamOwner(r.team, teams));
    if (!teamsByProject.has(r.project)) teamsByProject.set(r.project, new Set());
    if (ownerOf.get(r.team)) teamsByProject.get(r.project).add(ownerOf.get(r.team));
  }
  res.json({
    projects: projects.map((p) => p.name),
    clients: clients.map((c) => c.name),
    projectDetails: projects.map((p) => ({
      name: p.name,
      client: p.client || "",
      job_number: p.jobNumber || "",
      client_project_manager: p.clientProjectManager || "",
      client_project_manager_email: p.clientProjectManagerEmail || "",
      po_number: p.poNumber || "",
      team: p.team || "",
      teams: [...(teamsByProject.get(p.name) || [])].sort((a, b) => a.localeCompare(b)),
      accessible: accessAll || assignedToCaller(p) || ownSet.has(p.name) || !usedSet.has(p.name),
      job_status: p.jobStatus || "active",
      job_status_reason: p.jobStatusReason || "",
      completed: !!p.completed,
    })),
    teams,
  });
});

/**
 * GET /api/projects/export — .xlsx of every client and its projects, for the
 * Manage Projects & Clients page's Export button (admin/management only).
 * One row per project, grouped by client; a client with no projects still
 * gets a row (blank project) so the export lists every client, and projects
 * whose client is blank or deleted land under "Unassigned" at the end —
 * mirroring the page's grouped view. The columns are the Add/Edit Project
 * fields, in the order Bulk Upload's Clients & Projects reads them
 * (services/csvBulkUpload.js) — keep the two in step. Registered before /:name so "export"
 * isn't read as a project name.
 */
router.get("/export", requireRole("admin", "management"), async (req, res) => {
  const [projects, clients] = await Promise.all([
    Project.find({}).sort({ name: 1 }).lean(),
    Client.find({}).sort({ name: 1 }).lean(),
  ]);
  const clientNames = new Set(clients.map((c) => c.name));

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Projects & Clients");
  ws.addRow(["Client", "Project", "Team", "Job Number", "Client Project Manager", "Client Project Manager Email", "PO Number"]);
  const projectCells = (p) => [p.name, p.team || "", p.jobNumber || "", p.clientProjectManager || "", p.clientProjectManagerEmail || "", p.poNumber || ""];
  ws.getRow(1).eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
    cell.font = { color: { argb: "FFFFFFFF" }, bold: true };
    cell.alignment = { horizontal: "center" };
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];

  for (const c of clients) {
    const own = projects.filter((p) => p.client === c.name);
    if (!own.length) ws.addRow([c.name]);
    for (const p of own) ws.addRow([c.name, ...projectCells(p)]);
  }
  for (const p of projects.filter((p) => !p.client || !clientNames.has(p.client))) {
    ws.addRow(["Unassigned", ...projectCells(p)]);
  }

  ws.columns.forEach((col) => {
    let maxLen = 10;
    col.eachCell({ includeEmpty: true }, (cell) => {
      maxLen = Math.max(maxLen, String(cell.value ?? "").length);
    });
    col.width = Math.min(Math.max(maxLen + 2, 14), 60);
  });
  ws.autoFilter = { from: "A1", to: "G1" };

  writeLog("EXPORT-PROJECTS", `Exported ${projects.length} projects, ${clients.length} clients`, req.session.username);

  const t = statusEngine.todayUTC();
  const pad = (n) => String(n).padStart(2, "0");
  const filename = `Projects_Clients_${pad(t.getUTCMonth() + 1)}_${pad(t.getUTCDate())}_${String(t.getUTCFullYear()).slice(2)}.xlsx`;
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
});

/**
 * GET /api/projects/:name — one project's own record (currently just its
 * completion signoffs — see action=mark_completed/mark_ofa_completed/
 * mark_fab_completed below), for the Project Lifecycle widget's "Mark
 * Project/OFA/Fabrication Completed" buttons. A project only gets its own
 * `Project` doc once someone explicitly adds it via action=add — plenty of
 * projects exist purely as the `project` field on their records (bulk-
 * imported data, or a name typed straight into a submission) and never go
 * through that flow. Those are still real projects, just with nothing
 * signed off yet, so a missing doc 404s only when there are no records
 * under that name either — otherwise it reports the all-false default.
 */
router.get("/:name", requireAuth, async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const [p, billingProgress] = await Promise.all([Project.findOne({ name }).lean(), loadBillingProgress(name, viewerOf(req).role === "admin")]);
  if (!p) {
    if (!(await Record.exists({ project: name }))) {
      return res.status(404).json({ ok: false, error: "Project not found." });
    }
    return res.json({
      name,
      client: "",
      job_number: "",
      client_project_manager: "",
      client_project_manager_email: "",
      po_number: "",
      completed: false,
      completed_at: "",
      ofa_completed: false,
      ofa_completed_at: "",
      fab_completed: false,
      fab_completed_at: "",
      image_filename: "",
      quoted_hours: 0,
      job_status: "active",
      job_status_reason: "",
      job_status_updated_by: "",
      job_status_updated_at: "",
      billing_progress: billingProgress,
    });
  }
  res.json({
    name: p.name,
    client: p.client || "",
    job_number: p.jobNumber || "",
    client_project_manager: p.clientProjectManager || "",
    client_project_manager_email: p.clientProjectManagerEmail || "",
    po_number: p.poNumber || "",
    completed: !!p.completed,
    completed_at: p.completedAt ? new Date(p.completedAt).toISOString() : "",
    ofa_completed: !!p.ofaCompleted,
    ofa_completed_at: p.ofaCompletedAt ? new Date(p.ofaCompletedAt).toISOString() : "",
    fab_completed: !!p.fabCompleted,
    fab_completed_at: p.fabCompletedAt ? new Date(p.fabCompletedAt).toISOString() : "",
    image_filename: p.imageFilename || "",
    quoted_hours: p.quotedHours || 0,
    job_status: p.jobStatus || "active",
    job_status_reason: p.jobStatusReason || "",
    job_status_updated_by: p.jobStatusUpdatedBy || "",
    job_status_updated_at: p.jobStatusUpdatedAt ? new Date(p.jobStatusUpdatedAt).toISOString() : "",
    billing_progress: billingProgress,
  });
});

/** Sends built weekly-status data as the download: .xlsx, or .pdf with ?format=pdf. Also used by the client login (routes/clientPortal.js). */
async function sendWeeklyStatus(req, res, name, data) {
  const asPdf = req.query.format === "pdf";
  const t = statusEngine.todayUTC();
  const pad = (n) => String(n).padStart(2, "0");
  // "<Project name>_Weekly_status_mm_dd_yy" — project name kept as typed (spaces
  // included); only characters invalid in file names / HTTP headers are dropped.
  const safeName = name.replace(/[\\/:*?"<>|\x00-\x1f\x7f-￿]/g, "").trim() || "Project";
  const filename = `${safeName}_Weekly_status_${pad(t.getUTCMonth() + 1)}_${pad(t.getUTCDate())}_${String(t.getUTCFullYear()).slice(2)}.${asPdf ? "pdf" : "xlsx"}`;

  writeLog("WEEKLY-STATUS-EXPORT", `'${name}' (${asPdf ? "pdf" : "xlsx"})`, req.session.username);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  if (asPdf) {
    res.setHeader("Content-Type", "application/pdf");
    buildWeeklyStatusPdf(data, res);
    return;
  }
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const wb = await buildWeeklyStatusWorkbook(data);
  await wb.xlsx.write(res);
  res.end();
}

/**
 * GET /api/projects/:name/weekly-status — downloads the project's Weekly
 * Project Status report — .xlsx by default, .pdf with ?format=pdf (see
 * services/weeklyStatusExport.js). Uses the
 * same role-scoped submissions and change orders the project page shows.
 */
router.get("/:name/weekly-status", requireAuth, async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const { username, role } = viewerOf(req);
  const [project, records, rfis, changeOrders] = await Promise.all([
    Project.findOne({ name }).lean(),
    loadRecords(username, role, null, { includeAllCompleted: true, archivedProject: name }).then((rows) => rows.filter((r) => r.project === name)),
    Rfi.find({ project: name }).lean(),
    ChangeOrder.find({ project: name }).lean(),
  ]);
  if (!project && !records.length) return res.status(404).json({ ok: false, error: "Project not found." });

  const linkedIds = [...new Set(rfis.flatMap((r) => r.linkedSubmissionIds || []))];
  const linked = linkedIds.length ? await Record.find({ legacyId: { $in: linkedIds } }).select("legacyId submissionName").lean() : [];

  const data = buildWeeklyStatusData({
    projectName: name,
    clientName: project?.client || records[0]?.client || "",
    jobNumber: project?.jobNumber || "",
    clientProjectManager: project?.clientProjectManager || "",
    createdBy: username || "",
    records,
    rfis,
    changeOrders: await filterChangeOrdersForViewer(changeOrders, username, role),
    submissionNames: new Map(linked.map((r) => [r.legacyId, r.submissionName])),
  });

  await sendWeeklyStatus(req, res, name, data);
});

/**
 * POST /api/projects/:name/quoted-hours — sets the project's quoted hours.
 * Gated by the same "who can update records" permission as editing records
 * (settingsService.canUpdateRecords), not the admin/management/team_lead
 * role check the rest of this router's mutations use — this is meant to be
 * editable by the same people who can edit submissions/change orders.
 */
router.post("/:name/quoted-hours", requireAuth, async (req, res) => {
  if (!(await canUpdateRecords(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to update this project." });
  }
  const name = decodeURIComponent(req.params.name);
  const hours = Number(req.body.quoted_hours);
  if (!Number.isFinite(hours) || hours < 0) {
    return res.status(400).json({ ok: false, error: "Quoted hours must be a non-negative number." });
  }
  await Project.updateOne({ name }, { $set: { quotedHours: hours } }, { upsert: true });
  writeLog("PROJECT-QUOTED-HOURS", `'${name}' set to ${hours}h`, req.session.username);
  res.json({ ok: true, quoted_hours: hours });
});

/** Why `name` can't be marked completed yet (null when it can): every submission
 * under it must itself be completed. Shared by action=mark_completed and the
 * Status card's "Completed" option. */
async function completionBlocker(name) {
  const rows = await Record.find({ project: name }).select("dueDate status").lean();
  if (!rows.length) return "This project has no submissions yet.";
  const allCompleted = rows.every((r) => {
    const { tag } = statusEngine.computeStatus(r.dueDate, r.status);
    return tag === "completed" || tag === "completed_overdue";
  });
  return allCompleted ? null : "Every submission in this project must be completed first.";
}

/**
 * POST /api/projects/:name/job-status — sets the project's job status
 * (active / hold / cancelled) with an optional `reason` for hold/cancelled.
 * Admin and management only. Hold shows a
 * warning when a record is added; Cancelled blocks new records (see
 * POST /api/records).
 */
const JOB_STATUSES = ["active", "hold", "cancelled", "completed"];
router.post("/:name/job-status", requireRole("admin", "management"), async (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const status = String(req.body.job_status || "").toLowerCase();
  if (!JOB_STATUSES.includes(status)) {
    return res.status(400).json({ ok: false, error: "Job status must be Active, Hold, Cancelled or Completed." });
  }
  const reason = status === "hold" || status === "cancelled" ? String(req.body.reason || "").trim() : "";
  // A completed project's status is locked — an admin reopens it first (action=reopen_project).
  if (req.session.role !== "admin" && (await Project.exists({ name, completed: true }))) {
    return res.status(403).json({ ok: false, error: "This project is Completed — only an admin can reopen it." });
  }
  const set = { jobStatusReason: reason, jobStatusUpdatedBy: req.session.username, jobStatusUpdatedAt: new Date() };
  if (status === "completed") {
    // "Completed" is the same signoff as the lifecycle's "Mark Project Completed" button
    // (same every-submission-completed gate); the underlying job status goes back to active.
    const error = await completionBlocker(name);
    if (error) return res.status(400).json({ ok: false, error });
    Object.assign(set, { jobStatus: "active", completed: true, completedAt: new Date() });
  } else {
    set.jobStatus = status;
  }
  await Project.updateOne({ name }, { $set: set }, { upsert: true });
  writeLog("PROJECT-JOB-STATUS", `'${name}' set to ${status}${reason ? ` — ${reason}` : ""}`, req.session.username);
  res.json({ ok: true, job_status: status, job_status_reason: reason });
});

/**
 * POST /api/projects/:name/report-details — sets the project's optional Job
 * Number and Client Project Manager (Weekly Status report header). Used by
 * the prompt shown before downloading the report when either is missing, so
 * it's gated like quoted hours (canUpdateRecords) rather than admin-only.
 * Only the fields sent are changed.
 */
router.post("/:name/report-details", requireAuth, async (req, res) => {
  if (!(await canUpdateRecords(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to update this project." });
  }
  const name = decodeURIComponent(req.params.name);
  const emailError = pmEmailError(req.body);
  if (emailError) return res.status(400).json({ ok: false, error: emailError });
  const set = optionalProjectDetails(req.body);
  if (!Object.keys(set).length) return res.json({ ok: true });
  await Project.updateOne({ name }, { $set: set }, { upsert: true });
  writeLog("PROJECT-REPORT-DETAILS", `'${name}' ${JSON.stringify(set)}`, req.session.username);
  res.json({ ok: true, job_number: set.jobNumber, client_project_manager: set.clientProjectManager });
});

/**
 * POST /api/projects/:name/image — multipart `image` file, upserts the
 * project's cover image. Gated by the same "who can update records"
 * permission as editing records (settingsService.canUpdateRecords) — the
 * client's canEdit prop on SubmissionOverview rides the same flag.
 */
router.post("/:name/image", requireAuth, upload.single("image"), async (req, res) => {
  if (!(await canUpdateRecords(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to update this project." });
  }
  const name = decodeURIComponent(req.params.name);
  if (!req.file) return res.status(400).json({ ok: false, error: "No image provided." });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!env.allowedImageExts.includes(ext)) {
    return res.status(400).json({ ok: false, error: "Invalid image type." });
  }
  try {
    const filename = saveUploadedFile(PROJECT_IMAGES_DIR, sanitizeFilename(name), req.file.originalname, req.file.buffer);
    const prev = await Project.findOne({ name }).lean();
    await Project.updateOne({ name }, { $set: { imageFilename: filename } }, { upsert: true });
    if (prev?.imageFilename && prev.imageFilename !== filename) deleteProjectImage(prev.imageFilename);
    writeLog("PROJECT-IMAGE-UPLOAD", `'${name}'`, req.session.username);
    res.json({ ok: true, image_filename: filename });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** POST /api/projects/:name/image/delete — removes the project's cover image. */
router.post("/:name/image/delete", requireAuth, async (req, res) => {
  if (!(await canUpdateRecords(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to update this project." });
  }
  const name = decodeURIComponent(req.params.name);
  const prev = await Project.findOneAndUpdate({ name }, { $set: { imageFilename: "" } });
  if (prev?.imageFilename) deleteProjectImage(prev.imageFilename);
  writeLog("PROJECT-IMAGE-DELETE", `'${name}'`, req.session.username);
  res.json({ ok: true });
});

/** GET /api/projects/image/:filename — authenticated file serve. */
router.get("/image/:filename", requireAuth, (req, res) => {
  const resolved = resolveProjectImagePath(req.params.filename);
  if (!resolved) return res.status(404).json({ ok: false, error: "Not found" });
  res.sendFile(path.resolve(resolved));
});

/**
 * POST /api/projects — single action-based endpoint, mirrors the Flask
 * `/projects` route's `action` field: add | edit | delete | add_client |
 * edit_client | delete_client. delete/delete_client require delete_password.
 * A project always belongs to a client (by name); renaming/deleting a
 * client cascades to the projects that reference it (rename follows,
 * delete unassigns — existing projects and records are never deleted).
 * The project/client CRUD actions (ADMIN_ONLY_ACTIONS) are admin-only.
 */
// reopen_project: only an admin can undo a project's "Mark Project Completed" signoff.
const ADMIN_ONLY_ACTIONS = new Set(["add", "edit", "delete", "add_client", "edit_client", "delete_client", "reopen_project"]);

router.post("/", requireRole("admin", "management", "team_lead"), async (req, res) => {
  const b = req.body;
  const action = String(b.action || "").trim();
  const user = req.session.username;
  // Adding/renaming/deleting projects and clients is admin-only; the mark_*
  // lifecycle actions below stay open to every role this route allows.
  if (ADMIN_ONLY_ACTIONS.has(action) && req.session.role !== "admin") {
    return res.status(403).json({ ok: false, error: "Only admins can manage projects and clients." });
  }

  // Checked before anything is saved (an edit renames the project first).
  const emailError = ["add", "edit"].includes(action) ? pmEmailError(b) : null;
  if (emailError) return res.status(400).json({ ok: false, error: emailError });

  try {
    switch (action) {
      case "add": {
        const name = String(b.project_name || "").trim();
        const clientName = String(b.client_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Project name required." });
        if (!clientName) return res.status(400).json({ ok: false, error: "Client required." });
        if (!(await Client.exists({ name: clientName }))) {
          return res.status(400).json({ ok: false, error: "Client not found." });
        }
        const team = await projectTeam(b);
        if (team.error) return res.status(400).json({ ok: false, error: team.error });
        await Project.updateOne({ name }, { $set: { name, client: clientName, ...team, ...optionalProjectDetails(b) } }, { upsert: true });
        writeLog("ADD-PROJECT", `'${name}' (client: '${clientName}'${team.team ? `, team: '${team.team}'` : ""})`, user);
        return res.json({ ok: true, message: `Project '${name}' added under '${clientName}'.` });
      }
      case "edit": {
        const oldName = String(b.old_name || "").trim();
        const newName = String(b.new_name || "").trim();
        const clientName = b.client_name != null ? String(b.client_name).trim() : undefined;
        if (!oldName || !newName) return res.status(400).json({ ok: false, error: "Both names required." });
        if (clientName !== undefined) {
          if (!clientName) return res.status(400).json({ ok: false, error: "Client required." });
          if (!(await Client.exists({ name: clientName }))) {
            return res.status(400).json({ ok: false, error: "Client not found." });
          }
        }
        const currentTeam = (await Project.findOne({ name: oldName }).select("team").lean())?.team || "";
        const team = await projectTeam(b, currentTeam);
        if (team.error) return res.status(400).json({ ok: false, error: team.error });
        const counts = await renameProject(oldName, newName, clientName);
        const details = { ...team, ...optionalProjectDetails(b) };
        if (Object.keys(details).length) await Project.updateOne({ name: newName }, { $set: details });
        writeLog("EDIT-PROJECT", `'${oldName}'→'${newName}'${clientName !== undefined ? ` (client: '${clientName}')` : ""}${team.team !== undefined && team.team !== currentTeam ? ` (team: '${currentTeam}'→'${team.team}')` : ""} ${formatCounts(counts)}`, user, newName);
        return res.json({ ok: true, message: "Project updated." });
      }
      case "delete": {
        const name = String(b.project_name || "").trim();
        if (String(b.delete_password || "").trim() !== env.deletePassword) {
          return res.status(403).json({ ok: false, error: "Wrong password." });
        }
        await Project.deleteOne({ name });
        writeLog("DEL-PROJECT", `'${name}'`, user);
        return res.json({ ok: true, message: `Project '${name}' deleted. Existing records are not affected.` });
      }
      case "add_client": {
        const name = String(b.client_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Client name required." });
        await Client.updateOne({ name }, { name }, { upsert: true });
        writeLog("ADD-CLIENT", `'${name}'`, user);
        return res.json({ ok: true, message: `Client '${name}' added.` });
      }
      case "edit_client": {
        const oldName = String(b.old_name || "").trim();
        const newName = String(b.new_name || "").trim();
        if (!oldName || !newName) return res.status(400).json({ ok: false, error: "Both names required." });
        const counts = await renameClient(oldName, newName);
        writeLog("EDIT-CLIENT", `'${oldName}'→'${newName}' ${formatCounts(counts)}`, user);
        return res.json({ ok: true, message: "Client renamed." });
      }
      case "delete_client": {
        const name = String(b.client_name || "").trim();
        if (String(b.delete_password || "").trim() !== env.deletePassword) {
          return res.status(403).json({ ok: false, error: "Wrong password." });
        }
        await Client.deleteOne({ name });
        // Projects under this client aren't deleted — they just fall back to
        // unassigned, same "deleting doesn't touch what already points at it"
        // rule the "existing records are not affected" note documents below.
        await Project.updateMany({ client: name }, { $set: { client: "" } });
        // Its client logins lose their link too, so they see nothing until re-linked.
        await User.updateMany({ clientName: name }, { $set: { clientName: "" } });
        writeLog("DEL-CLIENT", `'${name}'`, user);
        return res.json({ ok: true, message: `Client '${name}' deleted. Its projects are now unassigned; existing records are not affected.` });
      }
      case "mark_completed": {
        const name = String(b.project_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Project name required." });
        // Re-check on the server (not just the client's disabled button) —
        // every record under this project must itself be completed. This
        // also doubles as the "does this project actually exist" check —
        // most projects never go through action=add and so have no `Project`
        // doc of their own (see GET /:name above), so gating on Project.exists
        // would 404 real, submission-backed projects.
        const blocker = await completionBlocker(name);
        if (blocker) return res.status(400).json({ ok: false, error: blocker });
        const completedAt = new Date();
        await Project.updateOne({ name }, { $set: { completed: true, completedAt } }, { upsert: true });
        writeLog("PROJECT-COMPLETED", `'${name}'`, user);
        return res.json({ ok: true, message: `Project '${name}' marked completed.`, completed_at: completedAt.toISOString() });
      }
      case "reopen_project": {
        const name = String(b.project_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Project name required." });
        const result = await Project.updateOne({ name, completed: true }, { $set: { completed: false, completedAt: null } });
        if (!result.matchedCount) return res.status(400).json({ ok: false, error: "This project isn't marked completed." });
        writeLog("PROJECT-REOPENED", `'${name}'`, user);
        return res.json({ ok: true, message: `Project '${name}' reopened.` });
      }
      // mark_ofa_completed / mark_fab_completed are fully manual — unlike
      // mark_completed above, there's no "every record already completed"
      // gate; the button that calls these is always enabled. Each is
      // cleared again the moment a fresh submission of the matching type
      // is added to the project (see POST /api/records). Gated on having any
      // submissions at all (see mark_completed's comment above) rather than
      // Project.exists, for the same reason.
      case "mark_ofa_completed": {
        const name = String(b.project_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Project name required." });
        if (!(await Record.exists({ project: name }))) {
          return res.status(404).json({ ok: false, error: "Project not found." });
        }
        const completedAt = new Date();
        await Project.updateOne({ name }, { $set: { ofaCompleted: true, ofaCompletedAt: completedAt } }, { upsert: true });
        writeLog("OFA-COMPLETED", `'${name}'`, user);
        return res.json({ ok: true, message: `OFA marked completed for '${name}'.`, completed_at: completedAt.toISOString() });
      }
      case "mark_fab_completed": {
        const name = String(b.project_name || "").trim();
        if (!name) return res.status(400).json({ ok: false, error: "Project name required." });
        if (!(await Record.exists({ project: name }))) {
          return res.status(404).json({ ok: false, error: "Project not found." });
        }
        const completedAt = new Date();
        await Project.updateOne({ name }, { $set: { fabCompleted: true, fabCompletedAt: completedAt } }, { upsert: true });
        writeLog("FAB-COMPLETED", `'${name}'`, user);
        return res.json({ ok: true, message: `Fabrication marked completed for '${name}'.`, completed_at: completedAt.toISOString() });
      }
      default:
        return res.status(400).json({ ok: false, error: "Unknown action." });
    }
  } catch (e) {
    if (e instanceof RenameError) return res.status(e.status).json({ ok: false, error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
// Shared with routes/dashboard.js so its charts match the project page's Billing Progress card.
module.exports.loadBillingProgress = loadBillingProgress;
module.exports.billingProgressFrom = billingProgressFrom;
module.exports.sendWeeklyStatus = sendWeeklyStatus;
