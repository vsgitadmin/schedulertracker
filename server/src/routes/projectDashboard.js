const createSafeRouter = require("../utils/safeRouter");
const { Project } = require("../models");
const { requireRole } = require("../middleware/auth");
const { loadRows } = require("../services/billableSubmissions");

const router = createSafeRouter();

/**
 * Type grouping for this dashboard only. OFA deliberately includes REVISION
 * (and FAB excludes it) — unlike the IFA/IFC pricing split in
 * utils/billingStages.js, which prices a REVISION from the project's IFC
 * amount. A submission's stored billingAmount is used as-is; only the column
 * it's summed into follows this grouping.
 */
const OFA_TYPES = new Set(["OFA", "REAPPROVAL", "REVISION", "FOR REVIEW"]);
const FAB_TYPES = new Set(["FAB", "FIELD USE"]);

const round2 = (n) => Math.round(n * 100) / 100;

/** Project status as the project page's Project Status card shows it. */
function projectStatus(p) {
  const job = p.jobStatus || "active";
  return job === "active" && p.completed ? "completed" : job;
}

/**
 * GET /api/project-dashboard — admin/finance. One row per project: its
 * status, OFA / FAB values (Project.ifaAmount / ifcAmount, set on the
 * Percentage & Amount page) and their total as the PO value, the PO number
 * (set on the Manage Projects page), the amount already invoiced in each (sum of the
 * stored amounts of submissions that have an invoice number from the Finance
 * Dashboard, grouped by OFA_TYPES / FAB_TYPES), and the backlog (value −
 * invoiced). Change-Order-billed submissions are left out — they aren't part
 * of the OFA/FAB values.
 *
 * Projects with nothing left to invoice (OFA and FAB backlog both zero, which
 * includes projects with no amounts set) are left out; an over-invoiced
 * (negative) backlog stays listed. `counts` (all + per status) is computed
 * after that filter so the status pills match the list. Search/status
 * filtering and sorting stay client-side.
 */
router.get("/", requireRole("admin", "finance"), async (req, res) => {
  const [projects, invoicedRows] = await Promise.all([
    Project.find({}).select("name client poNumber jobStatus completed ifaAmount ifcAmount").sort({ name: 1 }).lean(),
    loadRows({ invoiceNumber: { $nin: ["", null] } }, { includeCompletedLog: true }),
  ]);

  const invoiced = new Map(); // project name → { ofa, fab, ofaCount, fabCount }
  for (const r of invoicedRows) {
    if (r.billing_stage === "co") continue;
    const type = String(r.submission_type || "").trim().toUpperCase();
    const group = OFA_TYPES.has(type) ? "ofa" : FAB_TYPES.has(type) ? "fab" : null;
    if (!group) continue;
    const acc = invoiced.get(r.project) || { ofa: 0, fab: 0, ofaCount: 0, fabCount: 0 };
    acc[group] += Number(r.amount) || 0;
    acc[`${group}Count`] += 1;
    invoiced.set(r.project, acc);
  }

  const allRows = projects.map((p) => {
    const ofa = round2(Number(p.ifaAmount) || 0);
    const fab = round2(Number(p.ifcAmount) || 0);
    const inv = invoiced.get(p.name) || { ofa: 0, fab: 0, ofaCount: 0, fabCount: 0 };
    const invoicedOfa = round2(inv.ofa);
    const invoicedFab = round2(inv.fab);
    return {
      project: p.name,
      client: p.client || "",
      status: projectStatus(p),
      po_number: p.poNumber || "",
      // PO value = the total project amount (OFA + FAB).
      po_value: round2(ofa + fab),
      ofa,
      fab,
      invoiced_ofa: invoicedOfa,
      invoiced_fab: invoicedFab,
      invoiced_ofa_count: inv.ofaCount,
      invoiced_fab_count: inv.fabCount,
      ofa_backlog: round2(ofa - invoicedOfa),
      fab_backlog: round2(fab - invoicedFab),
    };
  });

  const rows = allRows.filter((r) => r.ofa_backlog || r.fab_backlog);

  const counts = { all: rows.length, active: 0, hold: 0, cancelled: 0, completed: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;

  res.json({ projects: rows, counts });
});

module.exports = router;
