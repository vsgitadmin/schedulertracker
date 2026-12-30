const express = require("express");
const createSafeRouter = require("../utils/safeRouter");
const { Record, Project, CompletedLog } = require("../models");
const { nextSequence } = require("../models/Counter");
const statusEngine = require("../services/statusEngine");
const { loadRecords, rowToRecord } = require("../services/recordVisibility");
const { listRecords } = require("../services/recordListing");
const {
  getTeamsFromUsers,
  getAllowedTeamsForUser,
  getLinkedTls,
  getDefaultTl,
  getManagementUsersForTeamlead,
  getAllTeamleadsInManagement,
} = require("../services/userHelpers");
const { writeLog, pushNotification, buildAddDetail, buildUpdateDetail, getUnseenCount } = require("../services/logging");
const { archiveRecord, syncCompletedLog, syncCompletedLogByIds } = require("../services/completedLogArchiver");
const { refreshAmounts } = require("../services/billingAmounts");
const { requireAuth, requireRole, viewerOf } = require("../middleware/auth");
const upload = require("../middleware/upload");
const { HOLD_IMAGES_DIR, saveUploadedFile, deleteHoldImage } = require("../utils/fileStorage");
const { canEditInvoiceReleased, canEditCompletedLog, canUpdateRecords, canDeleteRecords, getCustomTeams } = require("../services/settingsService");
const { normalizePct, editedPct } = require("../utils/percentage");
const { percentageLockError } = require("../services/billingLocks");
const { stageCapError, replaceSubmission } = require("../services/stageCap");
const { requiresBfa } = require("../utils/bfa");
const { LINKABLE_TYPE_RE, FAB_TYPES, loadProjectOfas, parseLinkedOfaIds, resolveLinkedOfaIds, resolveDirectFab, ofaLinkError } = require("../services/ofaLinks");

const BILLABLE_ROLES = ["admin", "management", "team_lead"];
// Roles that see the Add Record form (canEdit in RecordsDashboard.js).
const ADD_RECORD_ROLES = ["admin", "management", "team_lead"];

/** Merge team lists, de-duplicated case-insensitively, sorted. */
function mergeTeams(...lists) {
  const byLower = new Map();
  for (const t of lists.flat()) if (t && !byLower.has(t.toLowerCase())) byLower.set(t.toLowerCase(), t);
  return [...byLower.values()].sort((a, b) => a.localeCompare(b));
}

// With FAB_TYPES (services/ofaLinks.js), mirrors client/src/lib/projectLifecycle.js — which
// group a submission_type falls into decides which manual project-level
// signoff (ofaCompleted vs fabCompleted) a fresh submission invalidates.
const OFA_TYPES = new Set(["OFA", "REAPPROVAL", "FOR REVIEW"]);

// A record's creator can edit it for this long after creation, even without
// the Settings-page "update records" permission. Mirrored in
// client/src/lib/recordEditAccess.js.
const OWN_EDIT_WINDOW_MS = 60 * 60 * 1000;

function withinOwnEditWindow(row) {
  if (!row.createdAt) return false;
  const age = Date.now() - new Date(row.createdAt).getTime();
  return age >= 0 && age < OWN_EDIT_WINDOW_MS;
}

/** A submission on hold (status ON HOLD) can't be marked Invoice Released. */
const HOLD_INVOICE_ERROR = "This submission is on hold, so it can't be invoiced. Release the hold first.";
const isOnHold = (status) => String(status || "").trim().toUpperCase() === "ON HOLD";

/** tentative_date arrives from FormData as "true"/"false" (or Yes/No). */
const parseTentative = (v) => ["true", "yes", "1", "on"].includes(String(v ?? "").trim().toLowerCase());

const router = createSafeRouter();

/** GET /api/records/due-date?sub_date=YYYY-MM-DD — sub_date + 7 days. */
router.get("/due-date", requireAuth, (req, res) => {
  const due = statusEngine.dueFromSub(req.query.sub_date);
  res.json({ due_date: due ? statusEngine.fmtDateOnlyISO(due) : "" });
});

/**
 * GET /api/records/dashboard-config — replicates the team-selection logic
 * from Flask's GET /management route (index.html has no equivalent; admin
 * always sees every team). `teams` (client-selected) is optional — when
 * given, it's validated/restricted the same way the original did on POST.
 */
router.get("/dashboard-config", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const requested = (req.query.teams || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const submitted = req.query.submitted === "1";

  const customTeams = await getCustomTeams();

  if (role === "admin") {
    // Admin sees everything, so the Settings > Teams names also become filter
    // pills — otherwise records filed under them would be filtered out.
    const allTeams = mergeTeams(await getTeamsFromUsers(), customTeams);
    return res.json({
      selectableTeams: allTeams,
      selectedTeams: allTeams,
      recordTeams: allTeams,
      hasCrossTeam: false,
      showTeamSelector: true,
      defaultTeam: "",
    });
  }

  const allTeams = await getTeamsFromUsers();
  let selectableTeams;
  if (role === "management") {
    const allowed = await getAllowedTeamsForUser(username);
    selectableTeams = allowed.length ? allowed : allTeams;
    if (!selectableTeams.includes(username)) {
      selectableTeams = [...new Set([...selectableTeams, username])].sort();
    }
  } else if (role === "qaqc" || role === "user" || role === "coordinator") {
    selectableTeams = await getLinkedTls(username);
  } else if (role === "team_lead") {
    const mgmtCross = await getManagementUsersForTeamlead(username);
    if (mgmtCross.length) {
      const peerSet = new Set();
      for (const mu of mgmtCross) {
        peerSet.add(mu);
        for (const tl of await getAllTeamleadsInManagement(mu)) peerSet.add(tl);
      }
      selectableTeams = peerSet.size ? [...peerSet].sort() : [username];
    } else {
      selectableTeams = [username];
    }
  } else {
    selectableTeams = allTeams;
  }

  let selectedTeams = requested;
  if (role === "management" && !submitted && !requested.length) {
    selectedTeams = [...selectableTeams];
  }
  const hasCrossTeamMgmt = role === "team_lead" ? (await getManagementUsersForTeamlead(username)).length > 0 : true;
  if (role === "team_lead" && !hasCrossTeamMgmt) {
    selectedTeams = [username];
  } else if (role === "team_lead" && hasCrossTeamMgmt && !submitted) {
    selectedTeams = [...selectableTeams];
  }
  if (role === "qaqc") {
    if (!submitted) {
      const defaultTl = await getDefaultTl(username);
      if (defaultTl && selectableTeams.includes(defaultTl)) selectedTeams = [defaultTl];
      else if (selectableTeams.length) selectedTeams = [selectableTeams[0]];
      else selectedTeams = [];
    } else {
      const allowedSet = new Set(selectableTeams.map((t) => t.toLowerCase()));
      selectedTeams = requested.filter((t) => allowedSet.has(t.toLowerCase()));
    }
  }
  if (role === "user" || role === "coordinator") {
    if (!submitted) selectedTeams = [...selectableTeams];
    else {
      const allowedSet = new Set(selectableTeams.map((t) => t.toLowerCase()));
      selectedTeams = requested.filter((t) => allowedSet.has(t.toLowerCase()));
    }
  }
  if (role === "team_lead" && submitted) {
    const allowedSet = new Set(selectableTeams.map((t) => t.toLowerCase()));
    const filtered = requested.filter((t) => allowedSet.has(t.toLowerCase()));
    selectedTeams = filtered.length ? filtered : [username];
  }
  if (role === "management") {
    const allowedSet = new Set(selectableTeams);
    selectedTeams = selectedTeams.filter((t) => allowedSet.has(t));
  }

  const showTeamSelector =
    role === "management" ||
    (role === "team_lead" && hasCrossTeamMgmt) ||
    ((role === "qaqc" || role === "user" || role === "coordinator") && selectableTeams.length > 1);
  const defaultTeam = role === "team_lead" || role === "management" ? username : "";

  // Team dropdown options in Add/Edit Record: the user's own teams plus the
  // Settings > Teams names (only for roles that can add records).
  const recordTeams = ADD_RECORD_ROLES.includes(role) ? mergeTeams(selectableTeams, customTeams) : selectableTeams;

  res.json({
    selectableTeams,
    selectedTeams,
    recordTeams,
    hasCrossTeam: hasCrossTeamMgmt,
    showTeamSelector,
    defaultTeam,
  });
});

/**
 * GET /api/records — AJAX list w/ pagination, sort, search, team/date filters.
 * Mirrors Flask's /api/records exactly, but returns JSON rows instead of a
 * rendered HTML partial (the React table renders rows itself).
 */
router.get("/", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const teamsStr = String(req.query.teams || "");
  const selectedTeams = teamsStr
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  // Note: the dashboard always sends `teams` explicitly once mounted (even an
  // intentionally empty selection after "Clear"), so an empty selectedTeams
  // here must mean "show nothing" — it must NOT collapse to "unrestricted".
  let records;
  if (role === "admin") {
    records = await loadRecords(username, "admin");
    const sl = selectedTeams.map((t) => t.toLowerCase());
    records = records.filter((r) => sl.includes(r.team.toLowerCase()) || sl.includes(r.created_by.toLowerCase()));
  } else if (role === "management") {
    records = await loadRecords("", "management", selectedTeams);
  } else {
    records = await loadRecords(username, role, selectedTeams);
  }

  res.json(listRecords(records, req.query));
});

/** POST /api/records — add a new record (multipart, may include onhold_file). */
router.post("/", requireAuth, upload.single("onhold_file"), async (req, res) => {
  const user = req.session.username;
  const role = req.session.role;
  try {
    const b = req.body;
    const project = (b.project || "").trim();
    const submissionName = (b.submission_name || "").trim();
    const client = (b.client || "").trim();
    const submissionType = (b.submission_type || "").trim();
    const steelType = (b.steel_type || "").trim();
    const team = (b.team || "").trim();
    const subDateRaw = (b.sub_date || "").trim();
    const remarks = (b.remarks || "").trim();
    const statusOverride = (b.status_override || "").trim();

    if (!project || !submissionName || !client || !submissionType || !team) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields." });
    }

    // Project job status (POST /api/projects/:name/job-status): a Cancelled
    // job takes no new records; a job on Hold still does, with a notice.
    const projectDoc = await Project.findOne({ name: project }).select("jobStatus completed").lean();
    const jobStatus = projectDoc?.jobStatus || "active";
    if (jobStatus === "cancelled") {
      return res.status(403).json({ ok: false, error: "This job is Cancelled — no records can be added to it." });
    }
    // Adding a submission reopens a completed project (see projectReset below),
    // and only an admin may reopen one.
    if (projectDoc?.completed && role !== "admin") {
      return res.status(403).json({ ok: false, error: "This project is Completed — only an admin can reopen it to add records." });
    }

    // A tentative record has no fixed dates yet: it's saved without any, so its
    // status is NO DUE DATE rather than counting down to an estimate.
    const tentativeDate = parseTentative(b.tentative_date);
    const subDate = !tentativeDate && subDateRaw ? statusEngine.parseDate(subDateRaw) : null;
    const dueDateRaw = (b.due_date || "").trim();
    const dueDate = tentativeDate ? null : dueDateRaw ? statusEngine.parseDate(dueDateRaw) : statusEngine.dueFromSub(subDate);

    let status, completedAt;
    if (statusOverride === "COMPLETED") {
      status = statusEngine.resolveCompleteStatus(dueDate).status;
      completedAt = statusEngine.completedAtNow();
    } else if (statusOverride === "ON HOLD") {
      status = "ON HOLD";
      completedAt = null;
    } else {
      status = statusEngine.computeStatus(dueDate).status;
      completedAt = null;
    }

    // Admin/management file a record "as" the team lead they pick. A
    // Settings > Teams name isn't a user, so the record stays owned by the
    // creator — that keeps it visible to them (visibility goes by team/createdBy).
    const isCustomTeam = (await getCustomTeams()).some((t) => t.toLowerCase() === team.toLowerCase());
    const createdBy = (role === "admin" || role === "management") && !isCustomTeam ? team : user;
    const legacyId = await nextSequence("recordId");

    // Billable defaults to "No" and Invoice Released defaults to empty on a
    // new record; only respected here if the request explicitly sends one,
    // subject to the same authoritative role/settings check as the
    // toggle-field route.
    let billable = "No";
    if (BILLABLE_ROLES.includes(role) && ["Yes", "No", ""].includes(b.billable)) {
      billable = b.billable;
    }
    let invoiceReleased = "";
    if (["Yes", "No", ""].includes(b.invoice_released) && (await canEditInvoiceReleased(req.session.userId, role))) {
      invoiceReleased = b.invoice_released;
    }
    if (invoiceReleased === "Yes" && isOnHold(status)) {
      return res.status(400).json({ ok: false, error: HOLD_INVOICE_ERROR });
    }

    let percentage = 0;
    if (b.percentage !== undefined && b.percentage !== "") {
      const pct = Number(b.percentage);
      if (Number.isFinite(pct)) percentage = normalizePct(pct);
    }
    // A new non-OFA submission must follow up on at least one completed OFA or Reapproval,
    // unless its date is tentative or it's a Direct Fab. A FAB can only link ones whose BFA is received.
    const linkedOfaIds = await resolveLinkedOfaIds(b.linked_ofa_ids, project, submissionType);
    const directFab = resolveDirectFab(b.direct_fab, submissionType);
    const linkError = await ofaLinkError({
      project, submissionType, tentativeDate, directFab, requestedIds: parseLinkedOfaIds(b.linked_ofa_ids), linkedOfaIds,
    });
    if (linkError) return res.status(400).json({ ok: false, error: linkError });
    // The project's IFA / IFC submissions can't add up to more than 100%.
    const ownRow = { submissionType, steelType, percentage };
    const capError = await stageCapError(project, (rows) => [...rows, ownRow], ownRow);
    if (capError) return res.status(400).json({ ok: false, error: capError });

    const record = await Record.create({
      legacyId,
      project,
      submissionName,
      client,
      submissionType,
      steelType,
      team,
      subDate,
      dueDate,
      tentativeDate,
      remarks,
      status,
      createdAt: new Date(),
      completedAt,
      createdBy,
      qaqc: "",
      percentage,
      billable,
      invoiceReleased,
      // Created already-COMPLETED — keep the lifecycle widget's "type" stage
      // in sync from the start (see the matching guard in PUT /:id above).
      typeCompleted: statusOverride === "COMPLETED",
      typeCompletedAt: statusOverride === "COMPLETED" ? completedAt : null,
      linkedOfaIds,
      directFab,
    });

    if (statusOverride === "ON HOLD") {
      const ohNote = (b.onhold_note || "").trim();
      let imgFn = "";
      if (req.file) imgFn = saveUploadedFile(HOLD_IMAGES_DIR, legacyId, req.file.originalname, req.file.buffer);
      if (ohNote || imgFn) {
        record.hold = { text: ohNote, imageFilename: imgFn, user, ts: new Date() };
        await record.save();
      }
    }

    // A fresh submission means this project's earlier "Mark Project
    // Completed" signoff (see routes/projects.js action=mark_completed) no
    // longer holds — and, more specifically, whichever of the OFA/
    // Fabrication signoffs (action=mark_ofa_completed / mark_fab_completed)
    // matches this submission's own type-group no longer holds either,
    // since a fresh submission in that group means that stage isn't really
    // done anymore. Overwriting an already-false field is harmless.
    const submissionTypeUpper = submissionType.toUpperCase();
    const projectReset = { completed: false, completedAt: null };
    if (OFA_TYPES.has(submissionTypeUpper)) {
      projectReset.ofaCompleted = false;
      projectReset.ofaCompletedAt = null;
    } else if (FAB_TYPES.has(submissionTypeUpper)) {
      projectReset.fabCompleted = false;
      projectReset.fabCompletedAt = null;
    }
    await Project.updateOne({ name: project }, { $set: projectReset });

    const linkNote = linkedOfaIds.length ? ` linked_ofa=${linkedOfaIds.join(",")}` : "";
    writeLog("ADD", `ID=${legacyId} '${project}'/'${submissionName}' status=${status}${linkNote}`, user);
    pushNotification(
      "ADD",
      buildAddDetail(
        legacyId, project, submissionName, client, submissionType, team,
        statusEngine.fmtDateOnlyISO(subDate), statusEngine.fmtDateOnlyISO(dueDate), remarks, status
      ),
      user
    );
    // Created already-COMPLETED: archive it now, same as completing it via PUT /:id
    // does — otherwise it never reaches the CompletedLog, which the project's
    // Billing Progress, the Percentage & Amount page and the Completed Log read.
    if (statusOverride === "COMPLETED") await archiveRecord(record.toObject(), user);

    const holdNote = jobStatus === "hold" ? " Please note - The Job is on Hold." : "";
    await refreshAmounts(project);
    res.json({ ok: true, message: `Record #${legacyId} added successfully.${holdNote}`, id: legacyId, job_on_hold: jobStatus === "hold" });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** PUT /api/records/:id — update (multipart, may include onhold_file). Gated by the
 * Settings page's "who can update records" list (settingsService.canUpdateRecords),
 * not a shared password. */
router.put("/:id", requireAuth, upload.single("onhold_file"), async (req, res) => {
  const user = req.session.username;
  const role = req.session.role;
  try {
    const recordId = req.params.id;
    if (!(await canUpdateRecords(req.session.userId, role))) {
      // No general permission — any record is still editable for
      // OWN_EDIT_WINDOW_MS after it was created.
      const own = await Record.findOne({ legacyId: recordId }).select("createdAt").lean();
      if (!own || !withinOwnEditWindow(own)) {
        return res.status(403).json({ ok: false, error: "You don't have permission to update records." });
      }
    }
    const b = req.body;

    const project = (b.project || "").trim();
    const submissionName = (b.submission_name || "").trim();
    const client = (b.client || "").trim();
    const submissionType = (b.submission_type || "").trim();
    const team = (b.team || "").trim();
    const subDateRaw = (b.sub_date || "").trim();
    const dueDateRaw = (b.due_date || "").trim();
    const remarks = (b.remarks || "").trim();
    const statusOverride = (b.status_override || "").trim();

    if (![project, submissionName, client, submissionType, team].every(Boolean)) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields." });
    }

    const existing = await Record.findOne({ legacyId: recordId });
    if (!existing) return res.status(404).json({ ok: false, error: "Record not found." });

    // Tentative (as sent, or as stored when this form doesn't send it): no dates — see POST.
    const tentativeDate = b.tentative_date !== undefined ? parseTentative(b.tentative_date) : !!existing.tentativeDate;
    const subDate = !tentativeDate && subDateRaw ? statusEngine.parseDate(subDateRaw) : null;
    const dueDate = tentativeDate ? null : dueDateRaw ? statusEngine.parseDate(dueDateRaw) : statusEngine.dueFromSub(subDate);
    const before = existing.toObject();

    // Reopening: a COMPLETED record saved with any override other than
    // COMPLETED goes back to a live, date-computed status. Admin only.
    const reopening = (existing.status || "").toUpperCase().startsWith("COMPLETED") && statusOverride !== "COMPLETED";
    if (reopening && role !== "admin") {
      return res.status(403).json({ ok: false, error: "This record is Completed — only an admin can reopen it." });
    }

    let status, completedAt;
    if (statusOverride === "COMPLETED") {
      completedAt = existing.completedAt || statusEngine.completedAtNow();
      // Measured to the day it was completed, so re-saving an already
      // completed record later (e.g. to add its BFA date) doesn't grow the overdue count.
      status = statusEngine.resolveCompleteStatus(dueDate, completedAt).status;
    } else if (statusOverride === "ON HOLD") {
      status = "ON HOLD";
      completedAt = null;
    } else if (statusOverride === "__RELEASE__") {
      status = statusEngine.computeStatus(dueDate).status;
      completedAt = null;
    } else if (statusOverride) {
      status = statusEngine.computeStatus(dueDate, statusOverride).status;
      completedAt = statusOverride.includes("COMPLETED") ? existing.completedAt : null;
    } else {
      status = statusEngine.computeStatus(dueDate).status;
      completedAt = null;
    }

    existing.project = project;
    existing.submissionName = submissionName;
    existing.client = client;
    existing.submissionType = submissionType;
    // Not every caller's edit form includes this field (e.g. the project/client
    // drilldown page's Edit form doesn't) — only touch it when explicitly sent,
    // so submitting from a form that omits it doesn't silently clear it.
    if (b.steel_type !== undefined) existing.steelType = (b.steel_type || "").trim();
    existing.team = team;
    existing.subDate = subDate;
    existing.dueDate = dueDate;
    existing.tentativeDate = tentativeDate;
    existing.remarks = remarks;
    // Like steel_type, only touch it when the form sent it.
    if (b.transmittal_number !== undefined) existing.transmittalNumber = String(b.transmittal_number || "").trim();
    existing.status = status;
    existing.completedAt = completedAt;
    // Re-validated even when the form didn't send the field, so changing the
    // project or switching the type to OFA drops links that no longer apply.
    existing.linkedOfaIds = await resolveLinkedOfaIds(
      b.linked_ofa_ids !== undefined ? b.linked_ofa_ids : existing.linkedOfaIds,
      project,
      submissionType,
      existing.legacyId
    );
    existing.directFab = resolveDirectFab(b.direct_fab !== undefined ? b.direct_fab : existing.directFab, submissionType);
    const linkError = await ofaLinkError({
      project,
      submissionType,
      tentativeDate,
      directFab: existing.directFab,
      requestedIds: parseLinkedOfaIds(b.linked_ofa_ids !== undefined ? b.linked_ofa_ids : before.linkedOfaIds),
      linkedOfaIds: existing.linkedOfaIds.map(Number),
      before,
    });
    if (linkError) return res.status(400).json({ ok: false, error: linkError });

    // Completing a submission's status here also marks the Project
    // Lifecycle widget's "type" stage done, so the two can't drift out of
    // sync regardless of which flow completed it — this normal Edit form,
    // or the lifecycle widget's own two-step Complete Stage → Mark Completed
    // flow (which already sets typeCompleted first, hence the guard below).
    if (statusOverride === "COMPLETED" && !existing.typeCompleted) {
      existing.typeCompleted = true;
      existing.typeCompletedAt = completedAt;
    } else if (reopening) {
      // ...and reopening undoes it, so the lifecycle widget doesn't show a done stage.
      existing.typeCompleted = false;
      existing.typeCompletedAt = null;
    }

    // BFA receipt date only applies to a completed OFA / Revision / Reapproval
    // (utils/bfa.js); like steel_type, only touch it when the form sent it.
    if (!status.toUpperCase().startsWith("COMPLETED") || !requiresBfa(submissionType)) {
      existing.bfaReceivedDate = null;
    } else if (b.bfa_received_date !== undefined) {
      const bfaRaw = String(b.bfa_received_date || "").trim();
      existing.bfaReceivedDate = bfaRaw ? statusEngine.parseDate(bfaRaw) : null;
    }

    // Percentage is admin/management-only — silently ignore it from anyone
    // else's edit submission (the field is hidden from their form, but this
    // is the authoritative check regardless of what the client sends).
    if (["admin", "management"].includes(role)) {
      const pct = editedPct(b.percentage, existing.percentage);
      if (pct !== undefined) existing.percentage = pct;
    }
    // Submission locked on the Percentage & Amount page: no percentage change, for any role.
    const pctLockError = percentageLockError(before, existing.percentage);
    if (pctLockError) return res.status(403).json({ ok: false, error: pctLockError });
    // The project's IFA / IFC submissions can't add up to more than 100% (percentage, type or project changed).
    const ownRow = { recordId: existing.legacyId, submissionType: existing.submissionType, steelType: existing.steelType, percentage: existing.percentage || 0 };
    const capError = await stageCapError(existing.project, replaceSubmission(existing.legacyId, ownRow), ownRow);
    if (capError) return res.status(400).json({ ok: false, error: capError });

    // Same idea for Billable (admin/management/team_lead) and Invoice Released
    // (admin, or whoever's on the configured editors list) — authoritative
    // check here regardless of what the client's form sends.
    if (BILLABLE_ROLES.includes(role) && ["Yes", "No", ""].includes(b.billable)) {
      existing.billable = b.billable;
    }
    if (["Yes", "No", ""].includes(b.invoice_released) && (await canEditInvoiceReleased(req.session.userId, role))) {
      // Turning it on while the submission is (or is being put) on hold isn't allowed;
      // one already invoiced before this rule keeps its value.
      if (b.invoice_released === "Yes" && before.invoiceReleased !== "Yes" && isOnHold(status)) {
        return res.status(400).json({ ok: false, error: HOLD_INVOICE_ERROR });
      }
      existing.invoiceReleased = b.invoice_released;
    }

    if (statusOverride === "ON HOLD") {
      const ohNote = (b.onhold_note || "").trim();
      const prevImgFn = existing.hold?.imageFilename || "";
      let imgFn = prevImgFn;
      if (req.file) {
        imgFn = saveUploadedFile(HOLD_IMAGES_DIR, recordId, req.file.originalname, req.file.buffer);
        if (prevImgFn && prevImgFn !== imgFn) deleteHoldImage(prevImgFn); // replacing — drop the old file
      }
      existing.hold = { text: ohNote, imageFilename: imgFn, user, ts: new Date() };
    }

    await existing.save();
    if (reopening) {
      // Reopened: drop its CompletedLog snapshot so it isn't shown as completed on
      // the Completed Log page or counted twice on Project Billing (as a completed
      // entry and as an upcoming live record). Every field it shares with the
      // Record lives on the Record too, so completing it again rebuilds the entry.
      await CompletedLog.deleteMany({ recordId: existing.legacyId });
    } else {
      // Already-completed submissions keep a CompletedLog snapshot — carry this edit into it.
      await syncCompletedLog(existing.toObject());
    }

    const after = { project, submission_name: submissionName, status, remarks };
    writeLog("UPDATE", `ID=${recordId} '${project}' status=${status}${reopening ? " (reopened from COMPLETED)" : ""}`, user);
    pushNotification("UPDATE", buildUpdateDetail(recordId, before, after), user);

    if (statusOverride === "COMPLETED") {
      await archiveRecord(existing.toObject(), user);
    }

    await refreshAmounts(existing.project, before.project);
    res.json({ ok: true, message: `Record #${recordId} updated.` });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** DELETE /api/records/:id — gated by the Settings page's "who can delete records"
 * list (settingsService.canDeleteRecords), not a shared password. */
router.delete("/:id", requireAuth, async (req, res) => {
  const user = req.session.username;
  const role = req.session.role;
  try {
    if (!(await canDeleteRecords(req.session.userId, role))) {
      return res.status(403).json({ ok: false, error: "You don't have permission to delete records." });
    }
    const recordId = req.params.id;
    const row = await Record.findOneAndDelete({ legacyId: recordId });
    if (!row) return res.status(404).json({ ok: false, error: "Record not found." });
    if (row.hold?.imageFilename) deleteHoldImage(row.hold.imageFilename);

    writeLog("DELETE", `ID=${recordId} deleted`, user);
    pushNotification(
      "DELETE",
      `record_id=${recordId}|project=${row.project}|submission=${row.submissionName}|detail=Record permanently deleted`,
      user
    );
    res.json({ ok: true, message: `Record #${recordId} deleted.` });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

// field (client name) -> [Mongoose field, roles allowed to set it]. invoice_released
// isn't role-based — it's checked separately against the configured editors list.
const TOGGLE_FIELDS = {
  back_comment: ["backComment", ["admin", "qaqc"]],
  further_comment: ["furtherComment", ["admin", "qaqc"]],
  billable: ["billable", BILLABLE_ROLES],
};

/** POST /api/records/:id/toggle-field — back_comment/further_comment (admin/qaqc),
 * billable (admin/management/team_lead), or invoice_released (admin, or whoever's
 * on the Settings page's editors list). */
router.post("/:id/toggle-field", requireAuth, async (req, res) => {
  const field = String(req.body.field || "").trim();
  const value = String(req.body.value || "").trim();
  if (!["Yes", "No", ""].includes(value)) {
    return res.status(400).json({ ok: false, error: "Invalid value" });
  }

  let dbField;
  if (field === "invoice_released") {
    if (!(await canEditInvoiceReleased(req.session.userId, req.session.role))) {
      return res.status(403).json({ ok: false, error: "Not allowed." });
    }
    dbField = "invoiceReleased";
    if (value === "Yes") {
      const row = await Record.findOne({ legacyId: req.params.id }).select("status").lean();
      if (row && isOnHold(row.status)) return res.status(400).json({ ok: false, error: HOLD_INVOICE_ERROR });
    }
  } else {
    const entry = TOGGLE_FIELDS[field];
    if (!entry) return res.status(400).json({ ok: false, error: "Invalid field" });
    const [mapped, allowedRoles] = entry;
    if (!allowedRoles.includes(req.session.role)) {
      return res.status(403).json({ ok: false, error: "Not allowed." });
    }
    // Billable follows the record-edit rule: update permission, or within
    // the first hour after the record was created.
    if (field === "billable" && !(await canUpdateRecords(req.session.userId, req.session.role))) {
      const row = await Record.findOne({ legacyId: req.params.id }).select("createdAt").lean();
      if (!row || !withinOwnEditWindow(row)) {
        return res.status(403).json({ ok: false, error: "Not allowed." });
      }
    }
    dbField = mapped;
  }

  try {
    const r = await Record.findOneAndUpdate({ legacyId: req.params.id }, { [dbField]: value });
    if (!r) return res.status(404).json({ ok: false, error: "Record not found" });
    await syncCompletedLogByIds([r.legacyId]);
    writeLog("FIELD-UPDATE", `ID=${req.params.id} ${field}='${value}'`, req.session.username);
    res.json({ ok: true, value });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** POST /api/records/:id/qaqc — QAQC Yes/No/'' toggle (admin/qaqc only). */
router.post("/:id/qaqc", requireRole("admin", "qaqc"), async (req, res) => {
  const value = String(req.body.qaqc_value || "").trim();
  if (!["Yes", "No", ""].includes(value)) {
    return res.status(400).json({ ok: false, error: "Invalid value" });
  }
  try {
    const r = await Record.findOneAndUpdate({ legacyId: req.params.id }, { qaqc: value });
    if (!r) return res.status(404).json({ ok: false, error: "Record not found" });
    await syncCompletedLogByIds([r.legacyId]);
    writeLog("QAQC-UPDATE", `ID=${req.params.id} QAQC='${value}'`, req.session.username);
    res.json({ ok: true, qaqc: value });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/records/:id/type-complete — marks the Project Lifecycle widget's
 * current "type" stage done, with a timestamp. Deliberately separate from
 * the record's own status/completedAt: this must NOT complete the record
 * (or, when it's the project's only record, the whole project) — that still
 * only happens through the normal COMPLETED status flow. One-directional
 * (no un-completing) and idempotent-safe — a second call 400s instead of
 * silently overwriting the original completion timestamp.
 */
router.post("/:id/type-complete", requireRole("admin", "management"), async (req, res) => {
  try {
    const r = await Record.findOne({ legacyId: req.params.id });
    if (!r) return res.status(404).json({ ok: false, error: "Record not found" });
    if (r.typeCompleted) {
      return res.status(400).json({ ok: false, error: "Already marked complete." });
    }
    r.typeCompleted = true;
    r.typeCompletedAt = new Date();
    await r.save();
    writeLog("FIELD-UPDATE", `ID=${req.params.id} typeCompleted=true`, req.session.username);
    res.json({ ok: true, type_completed: true, type_completed_at: r.typeCompletedAt.toISOString() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** GET /api/records/by-project?project=X — role-scoped drill-down listing. Every
 * submission for this project shows up here regardless of the completed-records
 * grace period (see loadRecords' includeAllCompleted) — that cutoff exists to
 * declutter the main dashboard, not to hide history on a project's own page. */
router.get("/by-project", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const project = String(req.query.project || "");
  const records = (await loadRecords(username, role, null, { includeAllCompleted: true, archivedProject: project })).filter(
    (r) => r.project === project
  );
  res.json({ records, unseen_notif: role === "admin" || role === "management" ? await getUnseenCount(username, role) : 0 });
});

/** GET /api/records/ofa-options?project=X — the project's OFA submissions, for
 * the "Linked OFA(s)" picker on the Add/Edit forms. Not role-scoped; see
 * loadProjectOfas. */
router.get("/ofa-options", requireAuth, async (req, res) => {
  const project = String(req.query.project || "").trim();
  res.json({ options: await loadProjectOfas(project) });
});

/** POST /api/records/:id/bfa-received { date: "YYYY-MM-DD" } — sets the BFA Received Date of
 * a completed OFA / Reapproval, from the "Linked OFA(s)" picker. Whoever can add records may
 * fill in a blank date (they need it to link the OFA); changing one takes the permission to
 * edit it: PUT /:id for a live record, PUT /completed-log/:id for one only in the Completed Log. */
router.post("/:id/bfa-received", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const date = statusEngine.parseDate(String(req.body.date || "").trim());
  if (!date) return res.status(400).json({ ok: false, error: "Enter a valid BFA received date." });
  try {
    const { userId, role, username } = req.session;
    const live = Number.isInteger(id) ? await Record.findOne({ legacyId: id }) : null;
    const target = live || (Number.isInteger(id) ? await CompletedLog.findOne({ recordId: id }) : null);
    if (!target) return res.status(404).json({ ok: false, error: "Record not found." });
    const canFillBlank = !target.bfaReceivedDate && ADD_RECORD_ROLES.includes(role);
    const allowed =
      canFillBlank ||
      (live ? (await canUpdateRecords(userId, role)) || withinOwnEditWindow(live) : await canEditCompletedLog(userId, role));
    if (!allowed) return res.status(403).json({ ok: false, error: "You don't have permission to mark this BFA as received." });
    // Every Completed Log entry is completed; a live record has to be.
    const completed = !live || String(live.status || "").toUpperCase().startsWith("COMPLETED");
    if (!completed || !LINKABLE_TYPE_RE.test(target.submissionType || "")) {
      return res.status(400).json({ ok: false, error: "BFA can only be marked received on a completed OFA or Reapproval." });
    }
    if (live) {
      await Record.updateOne({ legacyId: id }, { $set: { bfaReceivedDate: date } });
      await syncCompletedLogByIds([id]);
    } else {
      await CompletedLog.updateMany({ recordId: id }, { $set: { bfaReceivedDate: date } });
    }
    const iso = statusEngine.fmtDateOnlyISO(date);
    writeLog("BFA-RECEIVED", `ID=${id} '${target.project}'/'${target.submissionName}' bfa_received=${iso}`, username);
    res.json({ ok: true, message: `BFA marked received on #${id}.`, bfa_received_date: iso });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** GET /api/records/:id/linked — the OFA(s) this submission follows up on,
 * and (for an OFA) the submissions that link back to it. Same visibility
 * check as GET /:id for the record itself. */
router.get("/:id/linked", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const record = (await loadRecords(username, role)).find((r) => r.id === String(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: "Record not found." });
  const wanted = new Set(record.linked_ofa_ids);
  const linkedOfas = wanted.size ? (await loadProjectOfas(record.project)).filter((r) => wanted.has(r.id)) : [];
  const followUps = (await Record.find({ linkedOfaIds: Number(record.id) }).sort({ subDate: 1 }).lean()).map(rowToRecord);
  res.json({ linked_ofas: linkedOfas, follow_ups: followUps, direct_fab: record.direct_fab });
});

/** GET /api/records/by-client?client=X — role-scoped drill-down listing. */
router.get("/by-client", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const client = String(req.query.client || "");
  const records = (await loadRecords(username, role)).filter((r) => r.client === client);
  res.json({ records, unseen_notif: role === "admin" || role === "management" ? await getUnseenCount(username, role) : 0 });
});

/**
 * GET /api/records/:id — single record, for the submission detail page.
 * Registered last (not near the other GET routes above) so this catch-all
 * `:id` param can never shadow a fixed path like /by-project or /due-date.
 * Same role-based visibility as the list endpoint — just one record instead
 * of the whole set.
 */
router.get("/:id", requireAuth, async (req, res) => {
  const { username, role } = viewerOf(req);
  const records = await loadRecords(username, role);
  const record = records.find((r) => r.id === String(req.params.id));
  if (!record) return res.status(404).json({ ok: false, error: "Record not found." });
  res.json({ record });
});

module.exports = router;
