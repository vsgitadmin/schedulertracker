const createSafeRouter = require("../utils/safeRouter");
const { requireRole } = require("../middleware/auth");
const { canEditInvoiceReleased } = require("../services/settingsService");
const { writeLog } = require("../services/logging");
const { releaseCosForSubmission, revertCosForSubmission } = require("../services/changeOrderRelease");
const { User } = require("../models");
const { loadRows, applyFilters, findSubmission, saveSubmission, targetRow, targetLabel, filterSortPage, filterOptions } = require("../services/billableSubmissions");

const router = createSafeRouter();

// Columns of the Unbilled by TL / PM table: submission types rolled up into
// Total OFA / Total FAB, same grouping as the Project Dashboard
// (routes/projectDashboard.js). Any other type lands in "Other".
const OFA_TYPES = new Set(["OFA", "REAPPROVAL", "REVISION", "FOR REVIEW"]);
const FAB_TYPES = new Set(["FAB", "FIELD USE"]);
const TYPE_ORDER = ["Total OFA", "Total FAB", "Other"];
function typeGroup(row) {
  const type = String(row.submission_type || "").trim().toUpperCase();
  return OFA_TYPES.has(type) ? "Total OFA" : FAB_TYPES.has(type) ? "Total FAB" : "Other";
}

/** Accumulates amounts per currency: { USD: 1200, EUR: 50 }. */
function addAmount(bucket, row) {
  if (row.amount == null) return;
  const cur = row.currency || "USD";
  bucket[cur] = (bucket[cur] || 0) + (Number(row.amount) || 0);
}
const toTotals = (bucket) =>
  Object.entries(bucket).map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));

/** { by_type: {TYPE: totals}, total: totals, count, projects? } over `rows`. */
function summarizeUnbilled(rows, withProjects) {
  const byType = {};
  const total = {};
  const projects = new Map();
  for (const r of rows) {
    addAmount((byType[typeGroup(r)] ||= {}), r);
    addAmount(total, r);
    if (withProjects) {
      if (!projects.has(r.project)) projects.set(r.project, []);
      projects.get(r.project).push(r);
    }
  }
  const out = {
    by_type: Object.fromEntries(Object.entries(byType).map(([t, b]) => [t, toTotals(b)])),
    total: toTotals(total),
    count: rows.length,
  };
  if (withProjects) {
    out.projects = [...projects]
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
      .map(([project, prows]) => ({ project, ...summarizeUnbilled(prows, false) }));
  }
  return out;
}

/**
 * Unbilled $ (completed billable submissions Finance hasn't entered an invoice
 * number for yet — awaiting release or awaiting invoice #) per Team Lead and
 * per Project Manager (management user), split by submission type and by
 * project. A TL's rows are those whose Team is them; a PM's are their own plus
 * every team in their Allowed Teams (none set = every team).
 */
async function unbilledByPerson(rows) {
  const unbilled = rows.filter((r) => !r.invoice_number);
  const users = await User.find({ role: { $in: ["management", "team_lead"] } }).select("username role allowedTeams").lean();
  const lc = (v) => String(v || "").trim().toLowerCase();
  const roleOf = new Map(users.map((u) => [lc(u.username), u.role]));

  const byTeam = new Map(); // lowercased team → rows
  for (const r of unbilled) {
    const key = lc(r.team);
    if (!byTeam.has(key)) byTeam.set(key, { name: String(r.team || "").trim(), rows: [] });
    byTeam.get(key).rows.push(r);
  }

  const people = [];
  for (const u of users.filter((x) => x.role === "management")) {
    const allowed = (u.allowedTeams || []).map(lc);
    const own = lc(u.username);
    const mine = allowed.length ? unbilled.filter((r) => lc(r.team) === own || allowed.includes(lc(r.team))) : unbilled;
    if (!mine.length) continue;
    const teams = [...new Set(mine.map((r) => String(r.team || "").trim()).filter((t) => lc(t) !== own && t))].sort();
    people.push({ name: u.username, role: "management", all_teams: !allowed.length, teams, ...summarizeUnbilled(mine, true) });
  }
  for (const [key, { name, rows: teamRows }] of byTeam) {
    if (roleOf.get(key) === "management") continue; // a PM's own rows are in their PM row
    people.push({ name: name || "Unassigned", role: key ? roleOf.get(key) || "other" : "unassigned", ...summarizeUnbilled(teamRows, true) });
  }
  const roleRank = { management: 0, team_lead: 1, other: 2, unassigned: 3 };
  people.sort((a, b) => roleRank[a.role] - roleRank[b.role] || a.name.localeCompare(b.name));

  // Total OFA / Total FAB always show; "Other" only when such submissions exist.
  const present = new Set(unbilled.map(typeGroup));
  const types = TYPE_ORDER.filter((t) => t !== "Other" || present.has(t));
  return { types, people, grand: summarizeUnbilled(unbilled, false) };
}

/**
 * GET /api/management-dashboard/submissions — every completed billable submission
 * (Record.billable === "Yes") with a percentage above 0 across every project, with its Invoice Released
 * state. Admin only.
 *
 * Query: `page`, `status` ("released" | "pending"), `project`, `client`,
 * `team`, `search` (ID, project, submission, type, invoice #, TR #),
 * `date_from`/`date_to` (YYYY-MM-DD, matched against the due date),
 * `sort_by`/`sort_dir`, `include_completed_log` ("1" also lists Completed Log
 * entries that are no longer in the records collection). `summary` and the filter option lists are computed
 * over the full unfiltered set so the pills/dropdowns stay stable.
 * Default order: not-yet-released first.
 */
router.get("/submissions", requireRole("admin"), async (req, res) => {
  const includeCompletedLog = String(req.query.include_completed_log || "") === "1";
  // Only billable submissions with a percentage set (> 0) — 0% has nothing to invoice —
  // that are completed (on time or overdue), since only finished work is released for invoicing.
  const all = (await loadRows({ billable: "Yes", percentage: { $gt: 0 } }, { includeCompletedLog })).filter((r) =>
    String(r.status_tag || "").startsWith("completed")
  );
  const summary = {
    total: all.length,
    released: all.filter((r) => r.invoice_released).length,
    pending: all.filter((r) => !r.invoice_released).length,
  };

  const status = String(req.query.status || "").trim();
  let rows = all;
  if (status === "released") rows = rows.filter((r) => r.invoice_released);
  else if (status === "pending") rows = rows.filter((r) => !r.invoice_released);

  res.json({
    ...filterSortPage(rows, req.query, {
      dateField: "due_date",
      defaultSort: (a, b) => (a.invoice_released === b.invoice_released ? 0 : a.invoice_released ? 1 : -1),
    }),
    ...filterOptions(all),
    summary,
    // Follows the project/client/team/search/date filters but not the status pill.
    unbilled: await unbilledByPerson(applyFilters(all, req.query, { dateField: "due_date" })),
  });
});

/**
 * POST /api/management-dashboard/submissions/:id/invoice-release — body
 * `{ released: bool }`. Confirms a billable submission as Invoice Released
 * (which puts it on the Finance Dashboard), or reverts that. Admin only
 * (the dashboard itself is admin-only); the Invoice Released permission check
 * below is kept as a second guard.
 * Reverting is blocked once Finance has entered an invoice number, so an
 * invoiced submission can't silently drop off the Finance Dashboard.
 * `:id` is a Record legacyId or "c:<CompletedLog _id>"; mirrored onto the
 * Completed Log snapshot.
 */
router.post("/submissions/:id/invoice-release", requireRole("admin"), async (req, res) => {
  if (!(await canEditInvoiceReleased(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to release invoices." });
  }
  const released = req.body.released !== false;
  const user = req.session.username;

  const target = await findSubmission(req.params.id);
  if (!target) return res.status(404).json({ ok: false, error: "Submission not found." });
  const doc = target.doc;
  if (doc.billable !== "Yes") {
    return res.status(400).json({ ok: false, error: "Only billable submissions can be invoice released." });
  }

  let set;
  if (released) {
    if (doc.invoiceReleased === "Yes") return res.status(400).json({ ok: false, error: "Already invoice released." });
    // A fresh release re-locks the percentage, even if an admin unlocked an earlier one.
    set = { invoiceReleased: "Yes", invoiceReleasedBy: user, invoiceReleasedAt: new Date(), billingFinanceUnlocked: false };
  } else {
    if (doc.invoiceReleased !== "Yes") return res.status(400).json({ ok: false, error: "Submission is not invoice released." });
    if (doc.invoiceNumber) {
      return res.status(400).json({ ok: false, error: `Finance has already entered invoice # ${doc.invoiceNumber} — it can't be reverted.` });
    }
    set = { invoiceReleased: "", invoiceReleasedBy: "", invoiceReleasedAt: null, billingFinanceUnlocked: false };
  }
  await saveSubmission(target, set);
  writeLog("INVOICE-RELEASE", `${targetLabel(target)} ${released ? "released" : "reverted"}`, user, doc.project);
  // Carry the release onto the submission's Change Order(s) so their status follows.
  const legacyId = target.kind === "record" ? doc.legacyId : doc.recordId;
  const coCount = released ? await releaseCosForSubmission(legacyId, user) : await revertCosForSubmission(legacyId, user);
  if (coCount) {
    writeLog("CHANGE-ORDER-RELEASE-TO-FINANCE", `${targetLabel(target)} ${released ? "released" : "reverted"} ${coCount} linked CO(s)`, user, doc.project);
  }
  res.json({ ok: true, submission: await targetRow(target) });
});

module.exports = router;
module.exports.unbilledByPerson = unbilledByPerson;
