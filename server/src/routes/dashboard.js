const createSafeRouter = require("../utils/safeRouter");
const { Project, Record, CompletedLog, Rfi, ChangeOrder } = require("../models");
const { requireRole, viewerOf } = require("../middleware/auth");
const { getAccessUsers } = require("../services/userHelpers");
const { belongsTo, loadRecords } = require("../services/recordVisibility");
const { loadBillingProgress, billingProgressFrom } = require("./projects");
const { computeRfiStatus } = require("./rfis");
const { filterChangeOrdersForViewer } = require("./changeOrders");
const { displayPct } = require("../utils/percentage");

const router = createSafeRouter();
const DASHBOARD_ROLES = ["admin", "management", "team_lead"];
const SUBMISSION_TYPES = ["OFA", "FAB", "REAPPROVAL", "REVISION", "FOR REVIEW", "FIELD USE"];
const UPCOMING_LIMIT = 8;
const UPCOMING_LIMIT_ALL = 10;
const PROGRESS_KEYS = ["completed", "yet_to_complete", "yet_to_schedule"];

/**
 * Project names the caller may pick on the Dashboard page, sorted. Same
 * scoping as GET /api/projects' `accessible` flag: admins (and management
 * with no allowedTeams) see every project; everyone else sees projects where
 * one of their getAccessUsers is the Team or Created By on a live or
 * archived (Completed Log) submission.
 */
async function loadDashboardProjects(username, role) {
  // A team lead's projects are exactly those of the submissions they can see:
  // their own (Team / Created By) plus, through each cross-team management
  // user they're linked to, that manager's and fellow team leads' work. Same
  // loadRecords rule as their submissions list, Projects page and the rest of
  // this dashboard, so the picker, Projects Overview and per-project data agree.
  if (role === "team_lead") {
    const records = await loadRecords(username, role, null, { includeAllCompleted: true, includeArchived: true });
    return [...new Set(records.map((r) => r.project).filter(Boolean))].sort();
  }
  const accessUsers = await getAccessUsers(username, role);
  const fields = "project team createdBy";
  const [projects, liveRows, archivedRows] = await Promise.all([
    Project.find({}).select("name").lean(),
    Record.find({}).select(fields).lean(),
    CompletedLog.find({}).select(fields).lean(),
  ]);
  const rows = [...liveRows, ...archivedRows];
  if (!accessUsers) {
    // Every project, including ones that exist only as a name on records.
    return [...new Set([...projects.map((p) => p.name), ...rows.map((r) => r.project)].filter(Boolean))].sort();
  }
  const accessLower = accessUsers.map((u) => u.toLowerCase());
  const own = rows.filter((r) => accessLower.some((u) => belongsTo(r, u))).map((r) => r.project);
  return [...new Set(own.filter(Boolean))].sort();
}

const isCompletedTag = (tag) => tag === "completed" || tag === "completed_overdue";

/** Submission status counts — `open` splits into overdue / duesoon / ontrack / hold / nodue. */
function countSubmissions(records) {
  const counts = { total: records.length, completed: 0, open: 0, overdue: 0, duesoon: 0, ontrack: 0, hold: 0, nodue: 0 };
  for (const r of records) {
    if (isCompletedTag(r.tag)) counts.completed++;
    else {
      counts.open++;
      if (counts[r.tag] !== undefined) counts[r.tag]++;
    }
  }
  return counts;
}

/**
 * The submissions/RFIs/change-orders part of the dashboard, shared by the
 * one-project and all-projects views: status counts, completed vs open per
 * submission type, the next open submissions by due date (overdue first),
 * RFI counts and change order counts/hours.
 */
function summarize(records, rfis, changeOrders, upcomingLimit) {
  const typeMap = new Map(SUBMISSION_TYPES.map((t) => [t, { type: t, total: 0, completed: 0 }]));
  for (const r of records) {
    const t = String(r.submission_type || "").trim().toUpperCase() || "OTHER";
    if (!typeMap.has(t)) typeMap.set(t, { type: t, total: 0, completed: 0 });
    const row = typeMap.get(t);
    row.total++;
    if (isCompletedTag(r.tag)) row.completed++;
  }

  const TAG_RANK = { overdue: 0, duesoon: 1, ontrack: 2, hold: 3, nodue: 4 };
  const upcoming = records
    .filter((r) => !isCompletedTag(r.tag))
    .sort((a, b) => (TAG_RANK[a.tag] ?? 9) - (TAG_RANK[b.tag] ?? 9) || (a.due_date_raw || "9999").localeCompare(b.due_date_raw || "9999"))
    .slice(0, upcomingLimit)
    .map((r) => ({
      id: r.id,
      project: r.project,
      submission_name: r.submission_name,
      submission_type: r.submission_type,
      team: r.team,
      due_date: r.due_date,
      status: r.status,
      tag: r.tag,
    }));

  // answered = returned; unanswered = everything else (pending, overdue and awaiting approval).
  const rfiCounts = { total: rfis.length, pending: 0, overdue: 0, returned: 0, awaiting_approval: 0, answered: 0, unanswered: 0 };
  for (const rfi of rfis) {
    const s = computeRfiStatus(rfi);
    if (s === "Returned") rfiCounts.returned++;
    else if (s === "Overdue") rfiCounts.overdue++;
    else if (s === "Awaiting Approval") rfiCounts.awaiting_approval++;
    else rfiCounts.pending++;
    if (s === "Returned") rfiCounts.answered++;
    else rfiCounts.unanswered++;
  }

  // Status mirrors client/src/lib/changeOrderStatus.js.
  // Void COs are left out of every count and total.
  const activeCos = changeOrders.filter((co) => !co.voided);
  const coCounts = { total: activeCos.length, pending: 0, sent: 0, finance: 0, hours: 0, finance_hours: 0, voided: changeOrders.length - activeCos.length };
  for (const co of activeCos) {
    const key = co.financeAcknowledged ? "finance" : co.releasedToFinance ? "sent" : "pending";
    coCounts[key]++;
    coCounts.hours += Number(co.hours) || 0;
    if (key === "finance") coCounts.finance_hours += Number(co.hours) || 0;
  }

  return {
    submissions: { counts: countSubmissions(records), by_type: [...typeMap.values()].filter((t) => t.total > 0), upcoming },
    rfis: rfiCounts,
    change_orders: coCounts,
  };
}

/**
 * IFA/IFC progress for many projects from two bulk queries — the same
 * calculation as the project page's Billing Progress card
 * (projects.js billingProgressFrom), as a Map of name → progress.
 */
async function bulkBillingProgress(names) {
  const fields = "project submissionType steelType percentage";
  const [completed, upcoming] = await Promise.all([
    CompletedLog.find({ project: { $in: names } }).select(fields).lean(),
    Record.find({ project: { $in: names }, status: { $not: /^COMPLETED/i } }).select(fields).lean(),
  ]);
  const group = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.project)) m.set(r.project, []);
      m.get(r.project).push(r);
    }
    return m;
  };
  const done = group(completed);
  const pending = group(upcoming);
  return new Map(names.map((n) => [n, billingProgressFrom(done.get(n) || [], pending.get(n) || [])]));
}

/** GET /api/dashboard/projects — the Dashboard page's project picker options. */
router.get("/projects", requireRole(...DASHBOARD_ROLES), async (req, res) => {
  const { username, role } = viewerOf(req);
  const projects = await loadDashboardProjects(username, role);
  res.json({ projects });
});

/**
 * GET /api/dashboard/summary[?project=NAME] — the Dashboard page's data,
 * pre-aggregated.
 *
 * With `project`: that one project (`scope: "project"`) —
 *  - `project`: client, quoted hours, lifecycle signoffs (OFA / Fabrication / Project)
 *  - `billing_progress`: IFA/IFC completed / yet to complete / yet to schedule %
 *    (same numbers as the project page's Billing Progress card)
 *  - `submissions` / `rfis` / `change_orders`: see summarize()
 * 403s for a project outside the caller's picker list.
 *
 * Without: the total over every project in the caller's picker list that has
 * at least one submission they can see (`scope: "all"`) — the same sections
 * summed, `billing_progress` as the average of those projects' IFA/IFC
 * splits (each project's stage counts equally), `overview` (project counts,
 * total quoted hours) and `projects`, one row per project for the overview table.
 *
 * Submissions and change orders use the same role-scoped lists as the
 * project page / Weekly Status export.
 */
router.get("/summary", requireRole(...DASHBOARD_ROLES), async (req, res) => {
  const name = String(req.query.project || "").trim();
  const { username, role } = viewerOf(req);
  const allowed = await loadDashboardProjects(username, role);

  if (!name) return res.json(await buildAllProjectsSummary(username, role, allowed));
  if (!allowed.includes(name)) return res.status(403).json({ ok: false, error: "Permission denied" });

  const [project, records, rfis, changeOrdersRaw, billingProgress] = await Promise.all([
    Project.findOne({ name }).lean(),
    loadRecords(username, role, null, { includeAllCompleted: true, archivedProject: name }).then((rows) => rows.filter((r) => r.project === name)),
    Rfi.find({ project: name }).lean(),
    ChangeOrder.find({ project: name }).lean(),
    loadBillingProgress(name, false),
  ]);
  const changeOrders = await filterChangeOrdersForViewer(changeOrdersRaw, username, role);

  res.json({
    scope: "project",
    project: {
      name,
      client: project?.client || records[0]?.client || "",
      quoted_hours: project?.quotedHours || 0,
      ofa_completed: !!project?.ofaCompleted,
      fab_completed: !!project?.fabCompleted,
      completed: !!project?.completed,
    },
    billing_progress: billingProgress,
    ...summarize(records, rfis, changeOrders, UPCOMING_LIMIT),
  });
});

async function buildAllProjectsSummary(username, role, allowed) {
  const allowedSet = new Set(allowed);
  const records = (await loadRecords(username, role, null, { includeAllCompleted: true, includeArchived: true })).filter((r) =>
    allowedSet.has(r.project)
  );
  const names = [...new Set(records.map((r) => r.project))].sort((a, b) => a.localeCompare(b));

  const [projectDocs, rfis, changeOrdersRaw, progressByName] = await Promise.all([
    Project.find({ name: { $in: names } }).select("name client quotedHours completed").lean(),
    Rfi.find({ project: { $in: names } }).lean(),
    ChangeOrder.find({ project: { $in: names } }).lean(),
    bulkBillingProgress(names),
  ]);
  const changeOrders = await filterChangeOrdersForViewer(changeOrdersRaw, username, role);
  const docByName = new Map(projectDocs.map((p) => [p.name, p]));

  // Average of each project's stage split, so every project weighs the same.
  const billingProgress = {};
  for (const stage of ["ifa", "ifc"]) {
    billingProgress[stage] = {};
    for (const key of PROGRESS_KEYS) {
      const sum = names.reduce((s, n) => s + (progressByName.get(n)?.[stage]?.[key] || 0), 0);
      billingProgress[stage][key] = names.length ? displayPct(sum / names.length) : 0;
    }
  }

  const recordsByProject = new Map();
  for (const r of records) {
    if (!recordsByProject.has(r.project)) recordsByProject.set(r.project, []);
    recordsByProject.get(r.project).push(r);
  }
  const rfiOpen = new Map();
  for (const rfi of rfis) {
    if (computeRfiStatus(rfi) !== "Returned") rfiOpen.set(rfi.project, (rfiOpen.get(rfi.project) || 0) + 1);
  }

  const projects = names.map((n) => {
    const rows = recordsByProject.get(n) || [];
    const counts = countSubmissions(rows);
    const doc = docByName.get(n);
    const progress = progressByName.get(n);
    return {
      name: n,
      client: doc?.client || rows[0]?.client || "",
      completed_project: !!doc?.completed,
      total: counts.total,
      completed: counts.completed,
      open: counts.open,
      overdue: counts.overdue,
      duesoon: counts.duesoon,
      hold: counts.hold,
      open_rfis: rfiOpen.get(n) || 0,
      ifa_completed: progress?.ifa?.completed ?? 0,
      ifc_completed: progress?.ifc?.completed ?? 0,
    };
  });

  return {
    scope: "all",
    overview: {
      projects: names.length,
      completed_projects: projects.filter((p) => p.completed_project).length,
      quoted_hours: projectDocs.reduce((s, p) => s + (p.quotedHours || 0), 0),
    },
    billing_progress: billingProgress,
    ...summarize(records, rfis, changeOrders, UPCOMING_LIMIT_ALL),
    projects,
  };
}

module.exports = router;
