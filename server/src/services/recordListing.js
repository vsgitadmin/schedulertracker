const statusEngine = require("./statusEngine");

/**
 * The Records page's search, filters, sort and paging over rowToRecord-shaped
 * rows the caller may already see. Shared by GET /api/records (staff) and the
 * client login's version of it (routes/clientPortal.js).
 */
function listRecords(records, query) {
  const page = Math.max(1, parseInt(query.page || "1", 10));
  const search = String(query.search || "").trim().toLowerCase();
  const sortCol = String(query.sort || "");
  const sortDir = String(query.dir || "asc");
  const datesStr = String(query.dates || "");
  const dateFrom = String(query.date_from || "").trim();
  const dateTo = String(query.date_to || "").trim();
  // Column filters from the dashboard's filter bar — each is a JSON array of
  // accepted values (a row matches if it equals any of them; a bare string is
  // still accepted as a one-value list). Status matches on the row's tag
  // group, e.g. "completed" covers "completed_overdue" too; an empty list
  // means "any".
  const parseFilter = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return [];
    if (s.startsWith("[")) {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) return arr.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        /* fall through to treating it as a single value */
      }
    }
    return [s];
  };
  const filters = Object.fromEntries(
    ["project", "client", "type", "status", "steel_type", "qaqc", "billable", "invoice_released", "tentative"].map((k) => [k, parseFilter(query[`f_${k}`])])
  );
  const PAGE_SIZE = 100;

  if (datesStr) {
    const today = statusEngine.todayUTC();
    const iso = (d) => statusEngine.fmtDateOnlyISO(d);
    const yest = new Date(today.getTime() - 86400000);
    const tom = new Date(today.getTime() + 86400000);
    const dateMap = { yesterday: iso(yest), today: iso(today), tomorrow: iso(tom) };
    const targets = new Set(datesStr.split(",").filter((d) => dateMap[d]).map((d) => dateMap[d]));
    if (targets.size) records = records.filter((r) => targets.has(r.sub_date_raw || ""));
  }

  // Custom date range on Sub Date — sub_date_raw is yyyy-MM-dd, so plain
  // string comparison sorts the same as a date comparison would.
  if (dateFrom) records = records.filter((r) => (r.sub_date_raw || "") >= dateFrom);
  if (dateTo) records = records.filter((r) => (r.sub_date_raw || "") <= dateTo);

  if (search) {
    records = records.filter((r) =>
      `${r.project} ${r.submission_name} ${r.client} ${r.team} ${r.status} ${r.remarks || ""} ${r.submission_type}`
        .toLowerCase()
        .includes(search)
    );
  }

  // "No" also matches blank — new records leave QA Done/Invoice Released
  // unset, and the toggles render blank the same as "No".
  const yesNo = (v, want) => (want === "Yes" ? v === "Yes" : v !== "Yes");
  // Keep a row if `match(row, value)` holds for any selected value of that filter.
  const applyFilter = (list, match) => {
    if (list.length) records = records.filter((r) => list.some((v) => match(r, v)));
  };
  applyFilter(filters.project, (r, v) => r.project === v);
  applyFilter(filters.client, (r, v) => r.client === v);
  applyFilter(filters.type, (r, v) => r.submission_type === v);
  applyFilter(filters.status, (r, v) => r.tag.startsWith(v));
  applyFilter(filters.steel_type, (r, v) => (v === "__none__" ? !r.steel_type : r.steel_type === v));
  applyFilter(filters.qaqc, (r, v) => yesNo(r.qaqc, v));
  applyFilter(filters.billable, (r, v) => yesNo(r.billable, v));
  applyFilter(filters.invoice_released, (r, v) => yesNo(r.invoice_released, v));
  applyFilter(filters.tentative, (r, v) => (v === "Yes") === !!r.tentative_date);

  const sortKeys = {
    project: (r) => r.project.toLowerCase(),
    submission: (r) => r.submission_name.toLowerCase(),
    client: (r) => r.client.toLowerCase(),
    type: (r) => r.submission_type.toLowerCase(),
    team: (r) => r.team.toLowerCase(),
    sub_date: (r) => r.sub_date_raw || "",
    due_date: (r) => r.due_date_raw || "",
    tentative: (r) => (r.tentative_date ? 1 : 0),
    remarks: (r) => (r.remarks || "").toLowerCase(),
    status: (r) => r.status.toLowerCase(),
    steel_type: (r) => (r.steel_type || "").toLowerCase(),
    percentage: (r) => Number(r.percentage) || 0,
    qaqc: (r) => (r.qaqc === "Yes" ? 1 : 0),
    billable: (r) => (r.billable === "Yes" ? 1 : 0),
    invoice_released: (r) => (r.invoice_released === "Yes" ? 1 : 0),
  };
  if (sortKeys[sortCol]) {
    const keyFn = sortKeys[sortCol];
    records.sort((a, b) => (keyFn(a) < keyFn(b) ? -1 : keyFn(a) > keyFn(b) ? 1 : 0));
    if (sortDir === "desc") records.reverse();
  } else {
    const rank = (tag) => (tag === "hold" ? 0 : tag.startsWith("completed") ? 2 : 1);
    records.sort((a, b) => {
      const ra = rank(a.tag),
        rb = rank(b.tag);
      if (ra !== rb) return ra - rb;
      return (a.sub_date_raw || "") < (b.sub_date_raw || "") ? -1 : (a.sub_date_raw || "") > (b.sub_date_raw || "") ? 1 : 0;
    });
  }

  const total = records.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageClamped = Math.min(page, totalPages);
  const start = (pageClamped - 1) * PAGE_SIZE;
  const pageRecords = records.slice(start, start + PAGE_SIZE).map((r, i) => ({ ...r, row_number: start + i + 1 }));

  return { records: pageRecords, total, page: pageClamped, pages: totalPages, page_size: PAGE_SIZE };
}

module.exports = { listRecords };
