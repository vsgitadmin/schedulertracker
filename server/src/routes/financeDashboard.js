const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { ChangeOrder, Project } = require("../models");
const { requireRole } = require("../middleware/auth");
const statusEngine = require("../services/statusEngine");
const { writeLog } = require("../services/logging");
const {
  loadRows,
  findSubmission,
  saveSubmission,
  targetRow,
  targetLabel,
  filterSortPage,
  filterOptions,
} = require("../services/billableSubmissions");
const { setInvoiceNumberOnCos } = require("../services/changeOrderRelease");

const router = createSafeRouter();

const iso = (d) => (d ? new Date(d).toISOString() : "");

/**
 * A Change Order released to finance, in the same row shape as a submission
 * (services/billableSubmissions.js toRow) so both share one Finance list.
 * Keyed "co:<_id>". The CO's Date stands in for the due date, its Total for
 * the amount; it has no percentage. "Released" is its Release to Finance.
 */
function coToRow(co, clientByProject) {
  const approved = !!co.financeAcknowledged;
  return {
    id: `co:${co._id}`,
    record_id: null,
    source: "change_order",
    co_number: co.coNumber,
    project: co.project || "",
    submission_name: co.changeType ? `CO${co.coNumber} — ${co.changeType}` : `CO${co.coNumber}`,
    client: clientByProject.get(co.project) || "",
    submission_type: "CHANGE ORDER",
    steel_type: "",
    team: co.team || "",
    sub_date: "",
    due_date: co.date ? statusEngine.fmtDateOnlyISO(co.date) : "",
    completed_at: "",
    status: approved ? "FINANCE APPROVED" : "SENT TO FINANCE",
    status_tag: approved ? "completed" : "ontrack",
    percentage: null,
    billing_stage: "co",
    amount: co.total ?? 0,
    currency: co.currency || "USD",
    transmittal_number: "",
    invoice_released: true,
    invoice_released_by: co.releasedToFinanceBy || "",
    invoice_released_at: iso(co.releasedToFinanceAt),
    invoice_number: co.invoiceNumber || "",
    invoice_number_by: co.invoiceNumberBy || "",
    invoice_number_at: iso(co.invoiceNumberAt),
  };
}

async function loadChangeOrderRows() {
  const [cos, projects] = await Promise.all([
    ChangeOrder.find({ releasedToFinance: true, voided: { $ne: true } }).lean(),
    Project.find({}).select("name client").lean(),
  ]);
  const clientByProject = new Map(projects.map((p) => [p.name, p.client || ""]));
  return cos.map((co) => coToRow(co, clientByProject));
}

/**
 * GET /api/finance-dashboard/submissions — one list for Finance: the
 * Management Dashboard's submissions (billable, percentage > 0, incl.
 * Completed Log-only entries) that it has confirmed as Invoice Released, plus
 * every Change Order released to finance. Admin/finance only.
 * Query: `page`, `status` ("invoiced" | "pending" — has/lacks an invoice
 * number), `kind` ("submission" | "change_order"), `project`, `client`,
 * `team`, `search`, `date_from`/`date_to` (YYYY-MM-DD, due date — a CO's
 * Date), `sort_by`/`sort_dir`. Default order: no invoice number first, then
 * most recently released.
 */
router.get("/submissions", requireRole("admin", "finance"), async (req, res) => {
  const [submissions, changeOrders] = await Promise.all([
    loadRows({ billable: "Yes", percentage: { $gt: 0 }, invoiceReleased: "Yes" }, { includeCompletedLog: true }),
    loadChangeOrderRows(),
  ]);
  // A CO linked to a CO-stage submission listed here is already represented by
  // that submission's row (its amount is the CO Total, and an invoice number
  // entered there carries onto the CO) — don't list it a second time.
  const foldedCoIds = new Set(submissions.flatMap((r) => (r.change_orders || []).map((c) => `co:${c.id}`)));
  const all = [...submissions, ...changeOrders.filter((r) => !foldedCoIds.has(r.id))].sort((a, b) =>
    String(b.invoice_released_at).localeCompare(String(a.invoice_released_at))
  );
  const summary = {
    total: all.length,
    invoiced: all.filter((r) => r.invoice_number).length,
    pending: all.filter((r) => !r.invoice_number).length,
  };

  const status = String(req.query.status || "").trim();
  const kind = String(req.query.kind || "").trim();
  let rows = all;
  if (status === "invoiced") rows = rows.filter((r) => r.invoice_number);
  else if (status === "pending") rows = rows.filter((r) => !r.invoice_number);
  // "Change Orders" = standalone CO rows plus CO-stage submissions (incl. those
  // a released CO was folded into above).
  if (kind === "change_order") rows = rows.filter((r) => r.source === "change_order" || r.billing_stage === "co");
  else if (kind === "submission") rows = rows.filter((r) => r.source !== "change_order" && r.billing_stage !== "co");

  res.json({
    ...filterSortPage(rows, req.query, {
      dateField: "due_date",
      defaultSort: (a, b) => (!!a.invoice_number === !!b.invoice_number ? 0 : a.invoice_number ? 1 : -1),
    }),
    ...filterOptions(all),
    summary,
  });
});

/**
 * POST /api/finance-dashboard/submissions/:id/invoice-number — body
 * `{ invoice_number }`. Sets (or, with a blank value, clears) the invoice
 * number on a released submission (`:id` = Record legacyId or "c:<CompletedLog
 * _id>") or a released Change Order ("co:<_id>"). Entering a CO's invoice
 * number also marks it Finance Approved. Admin/finance only.
 */
router.post("/submissions/:id/invoice-number", requireRole("admin", "finance"), async (req, res) => {
  const invoiceNumber = String(req.body.invoice_number ?? "").trim();
  if (invoiceNumber.length > 100) return res.status(400).json({ ok: false, error: "Invoice number is too long." });
  const user = req.session.username;
  const numberFields = {
    invoiceNumber,
    invoiceNumberBy: invoiceNumber ? user : "",
    invoiceNumberAt: invoiceNumber ? new Date() : null,
  };

  const rawId = String(req.params.id || "");
  if (rawId.startsWith("co:")) {
    const coId = rawId.slice(3);
    if (!mongoose.isValidObjectId(coId)) return res.status(400).json({ ok: false, error: "Invalid change order id." });
    const co = await ChangeOrder.findById(coId);
    if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
    if (!co.releasedToFinance) {
      return res.status(400).json({ ok: false, error: "This change order hasn't been released to finance yet." });
    }
    co.set(numberFields);
    if (invoiceNumber && !co.financeAcknowledged) {
      co.set({ financeAcknowledged: true, financeAcknowledgedBy: user, financeAcknowledgedAt: new Date() });
    }
    await co.save();
    writeLog("INVOICE-NUMBER", `co='${co.coNumber}' invoice_number='${invoiceNumber}'`, user, co.project);
    const project = await Project.findOne({ name: co.project }).select("name client").lean();
    return res.json({ ok: true, submission: coToRow(co.toObject(), new Map([[co.project, project?.client || ""]])) });
  }

  const target = await findSubmission(rawId);
  if (!target) return res.status(404).json({ ok: false, error: "Submission not found." });
  if (target.doc.invoiceReleased !== "Yes") {
    return res.status(400).json({ ok: false, error: "This submission hasn't been invoice released yet." });
  }
  const previousNumber = target.doc.invoiceNumber || "";
  await saveSubmission(target, numberFields);
  writeLog("INVOICE-NUMBER", `${targetLabel(target)} invoice_number='${invoiceNumber}'`, user, target.doc.project);
  // The submission's Change Order(s) take the same invoice number → Finance Approved.
  const legacyId = target.kind === "record" ? target.doc.legacyId : target.doc.recordId;
  await setInvoiceNumberOnCos(legacyId, invoiceNumber, previousNumber, user);
  res.json({ ok: true, submission: await targetRow(target) });
});

module.exports = router;
