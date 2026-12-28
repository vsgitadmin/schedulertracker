const mongoose = require("mongoose");
const { Record, CompletedLog, ChangeOrder } = require("../models");
const statusEngine = require("./statusEngine");
const { displayPct } = require("../utils/percentage");

/**
 * Shared plumbing for the Management Dashboard (billable submissions awaiting
 * Invoice Released) and the Finance Dashboard (released submissions awaiting
 * an invoice number). Rows come from the records collection; optionally
 * (`includeCompletedLog`) also Completed Log entries no longer in it, keyed
 * "c:<entry _id>". Percentage and amount are the
 * stored values the Percentage & Amount page saves (see
 * services/billingAmounts.js for billingAmount/billingStage).
 */

const PAGE_SIZE = 20; // rows per page on the Management & Finance dashboards

const iso = (d) => (d ? new Date(d).toISOString() : "");

function toRow(r) {
  const { status, tag } = statusEngine.computeStatus(r.dueDate, r.status);
  return {
    id: r.legacyId,
    record_id: r.legacyId,
    source: "record",
    project: r.project || "",
    submission_name: r.submissionName || "",
    client: r.client || "",
    submission_type: r.submissionType || "",
    steel_type: r.steelType || "",
    team: r.team || "",
    sub_date: r.subDate ? statusEngine.fmtDateOnlyISO(r.subDate) : "",
    due_date: r.dueDate ? statusEngine.fmtDateOnlyISO(r.dueDate) : "",
    completed_at: iso(r.completedAt),
    status,
    status_tag: tag,
    percentage: displayPct(r.percentage),
    billing_stage: r.billingStage || "",
    amount: r.billingAmount ?? null,
    transmittal_number: r.transmittalNumber || "",
    invoice_released: r.invoiceReleased === "Yes",
    invoice_released_by: r.invoiceReleasedBy || "",
    invoice_released_at: iso(r.invoiceReleasedAt),
    invoice_number: r.invoiceNumber || "",
    invoice_number_by: r.invoiceNumberBy || "",
    invoice_number_at: iso(r.invoiceNumberAt),
  };
}

const SORTABLE_FIELDS = {
  id: (r) => Number(r.record_id) || 0,
  project: (r) => r.project,
  submission_name: (r) => r.submission_name,
  client: (r) => r.client,
  submission_type: (r) => r.submission_type,
  team: (r) => r.team,
  due_date: (r) => r.due_date,
  completed_at: (r) => r.completed_at,
  status: (r) => r.status,
  percentage: (r) => Number(r.percentage) || 0,
  amount: (r) => (r.amount == null ? -1 : r.amount),
  invoice_released: (r) => (r.invoice_released ? 1 : 0),
  invoice_released_at: (r) => r.invoice_released_at,
  invoice_number: (r) => r.invoice_number,
};

/** A Completed Log entry with no live Record, as a dashboard row. */
function entryToRow(e) {
  return {
    id: `c:${e._id}`,
    record_id: e.recordId,
    source: "completed_log",
    project: e.project || "",
    submission_name: e.submissionName || "",
    client: e.client || "",
    submission_type: e.submissionType || "",
    steel_type: e.steelType || "",
    team: e.team || "",
    sub_date: e.subDate || "",
    due_date: e.dueDate || "",
    completed_at: e.completedAt || "",
    status: "COMPLETED",
    status_tag: "completed",
    percentage: displayPct(e.percentage),
    billing_stage: e.billingStage || "",
    amount: e.billingAmount ?? null,
    transmittal_number: "",
    invoice_released: e.invoiceReleased === "Yes",
    invoice_released_by: e.invoiceReleasedBy || "",
    invoice_released_at: iso(e.invoiceReleasedAt),
    invoice_number: e.invoiceNumber || "",
    invoice_number_by: e.invoiceNumberBy || "",
    invoice_number_at: iso(e.invoiceNumberAt),
  };
}

/**
 * Loads submissions matching `match` (a Mongo filter valid on both Record and
 * CompletedLog, e.g. { billable: "Yes" }) as dashboard rows: every Record in
 * the records collection (completed or not). With `includeCompletedLog`, also
 * the Completed Log entries that are no longer in the records collection.
 */
async function loadRows(match, { includeCompletedLog = false } = {}) {
  const records = await Record.find(match).sort({ legacyId: -1 }).lean();
  let rows = records.map(toRow);
  if (includeCompletedLog) {
    const entries = await CompletedLog.find(match).sort({ recordId: -1 }).lean();
    const ids = entries.map((e) => e.recordId).filter((id) => id != null);
    const live = new Set(await Record.distinct("legacyId", { legacyId: { $in: ids } }));
    rows = rows.concat(entries.filter((e) => e.recordId == null || !live.has(e.recordId)).map(entryToRow));
  }
  await attachChangeOrderAmounts(rows);
  return rows;
}

/**
 * CO-type submissions have no stored billingAmount (they aren't part of the
 * IFA/IFC amounts) — their amount is the Total of the Change Order they're
 * linked to (manual link or legacy auto-add source). A billable submission
 * sits on at most one CO (see routes/changeOrders.js's
 * moveBillableSubmissionsToCo); voided COs are ignored.
 */
async function attachChangeOrderAmounts(rows) {
  const coRows = rows.filter((r) => r.billing_stage === "co" && r.record_id != null);
  if (!coRows.length) return;
  const ids = [...new Set(coRows.map((r) => r.record_id))];
  const cos = await ChangeOrder.find({
    voided: { $ne: true },
    $or: [{ linkedSubmissionIds: { $in: ids } }, { sourceRecordId: { $in: ids } }],
  })
    .select("coNumber linkedSubmissionIds sourceRecordId total currency")
    .lean();
  const byRecord = new Map();
  for (const co of cos) {
    const linked = new Set(co.linkedSubmissionIds || []);
    if (co.sourceRecordId != null) linked.add(co.sourceRecordId);
    const ref = { id: String(co._id), co_number: co.coNumber };
    for (const id of linked) {
      const prev = byRecord.get(id);
      // Defensive: should a submission sit on several COs, sum them (same currency only).
      if (!prev) byRecord.set(id, { amount: Number(co.total) || 0, currency: co.currency || "USD", cos: [ref] });
      else {
        if (prev.currency === (co.currency || "USD")) prev.amount += Number(co.total) || 0;
        prev.cos.push(ref);
      }
    }
  }
  for (const r of coRows) {
    const hit = byRecord.get(r.record_id);
    if (!hit) continue;
    r.amount = Math.round(hit.amount * 100) / 100;
    r.currency = hit.currency;
    // The CO(s) this submission's amount comes from — lets the Finance
    // Dashboard fold the CO into this row instead of listing it twice.
    r.change_orders = hit.cos;
  }
}

/**
 * Resolves a dashboard row id — a Record legacyId, or "c:<CompletedLog _id>"
 * — to { kind: "record" | "log", doc } (a Mongoose doc), or null. A "c:" id
 * whose Record exists after all resolves to that Record, so the two can't
 * diverge.
 */
async function findSubmission(id) {
  const raw = String(id || "");
  if (raw.startsWith("c:")) {
    const entryId = raw.slice(2);
    if (!mongoose.isValidObjectId(entryId)) return null;
    const entry = await CompletedLog.findById(entryId);
    if (!entry) return null;
    if (entry.recordId != null) {
      const record = await Record.findOne({ legacyId: entry.recordId });
      if (record) return { kind: "record", doc: record };
    }
    return { kind: "log", doc: entry };
  }
  const legacyId = Number(raw);
  if (!Number.isFinite(legacyId)) return null;
  const record = await Record.findOne({ legacyId });
  return record ? { kind: "record", doc: record } : null;
}

/** Applies `set` to the submission and mirrors it onto the Record's Completed Log snapshot. */
async function saveSubmission(target, set) {
  target.doc.set(set);
  await target.doc.save();
  if (target.kind === "record") await CompletedLog.updateMany({ recordId: target.doc.legacyId }, { $set: set });
}

/** Dashboard row for a findSubmission() result. */
async function targetRow(target) {
  const obj = target.doc.toObject();
  const row = target.kind === "record" ? toRow(obj) : entryToRow(obj);
  await attachChangeOrderAmounts([row]);
  return row;
}

/** Short label for logs: "ID=123" or "log=<_id>". */
function targetLabel(target) {
  return target.kind === "record" ? `ID=${target.doc.legacyId}` : `log=${target.doc._id}`;
}

/**
 * The common query-string filters (project/client/team/search/date range on
 * `dateField`) — no sorting or paging.
 */
function applyFilters(rows, q, { dateField } = {}) {
  // project/client/team may each hold several newline-separated values (any match).
  const list = (v) => String(v || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const projects = list(q.project);
  const clients = list(q.client);
  const teams = list(q.team);
  const search = String(q.search || "").trim().toLowerCase();
  const dateFrom = String(q.date_from || "").trim();
  const dateTo = String(q.date_to || "").trim();

  let out = rows;
  if (projects.length) out = out.filter((r) => projects.includes(r.project));
  if (clients.length) out = out.filter((r) => clients.includes(r.client));
  if (teams.length) out = out.filter((r) => teams.includes(r.team));
  if (search) {
    out = out.filter((r) =>
      `${r.id} ${r.project} ${r.submission_name} ${r.submission_type} ${r.invoice_number} ${r.transmittal_number} ${(r.change_orders || [])
        .map((c) => `CO${c.co_number}`)
        .join(" ")}`
        .toLowerCase()
        .includes(search)
    );
  }
  if (dateField && (dateFrom || dateTo)) {
    out = out.filter((r) => {
      const d = (r[dateField] || "").slice(0, 10);
      if (!d) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    });
  }
  return out;
}

/**
 * Applies the common query-string filters (project/client/team/search/
 * date range on `dateField`), sorting and pagination. `defaultSort` is used
 * when no valid `sort_by` is given. Returns the response fragment.
 */
function filterSortPage(rows, q, { dateField, defaultSort }) {
  let out = applyFilters(rows, q, { dateField });
  const sortBy = String(q.sort_by || "").trim();
  const sortDir = String(q.sort_dir || "").trim().toLowerCase() === "desc" ? -1 : 1;

  const getVal = SORTABLE_FIELDS[sortBy];
  if (getVal) {
    out = [...out].sort((a, b) => {
      const va = getVal(a);
      const vb = getVal(b);
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * sortDir;
      return String(va ?? "").localeCompare(String(vb ?? "")) * sortDir;
    });
  } else if (defaultSort) {
    out = [...out].sort(defaultSort); // stable — keeps legacyId-desc within groups
  }

  // Sum of Amount over every filtered row (all pages), per currency — rows
  // with no amount are skipped.
  const sums = new Map();
  for (const r of out) {
    if (r.amount == null) continue;
    const cur = r.currency || "USD";
    sums.set(cur, (sums.get(cur) || 0) + (Number(r.amount) || 0));
  }
  const amount_totals = [...sums].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));

  const total = out.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, parseInt(q.page || "1", 10) || 1), pages);
  const start = (page - 1) * PAGE_SIZE;
  return { submissions: out.slice(start, start + PAGE_SIZE), total, page, pages, page_size: PAGE_SIZE, amount_totals };
}

/** Option lists for the filter dropdowns, from the full (unfiltered) set. */
function filterOptions(rows) {
  const uniq = (key) => [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { projects: uniq("project"), clients: uniq("client"), teams: uniq("team") };
}

module.exports = { toRow, loadRows, applyFilters, findSubmission, saveSubmission, targetRow, targetLabel, filterSortPage, filterOptions };
