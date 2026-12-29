"use client";
import SearchableDropdown from "./SearchableDropdown";
import MultiSelectDropdown from "./MultiSelectDropdown";

/**
 * Project / Client / Team / Search + date-range filter row shared by the
 * Management and Finance dashboards' submission tables. `filters` holds
 * { project, client, team, search, dateFrom, dateTo }; `onChange(patch)`
 * merges a partial update. `options` holds { projects, clients, teams }.
 * With `multi`, project/client/team are arrays picked from checkbox
 * dropdowns (start from EMPTY_MULTI_FILTERS) instead of single values.
 */
export default function DashboardFilterBar({ filters, onChange, options, dateLabel = "Date", searchPlaceholder = "", multi = false, children }) {
  const { project, client, team, search, dateFrom, dateTo } = filters;
  const isSet = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
  const hasActive = [project, client, team, search, dateFrom, dateTo].some(isSet);
  const picker = (key, value, opts, placeholder) =>
    multi ? (
      <MultiSelectDropdown value={value} onChange={(v) => onChange({ [key]: v })} options={opts} placeholder={placeholder} searchable width="100%" small={false} />
    ) : (
      <SearchableDropdown value={value} onChange={(v) => onChange({ [key]: v })} options={opts} placeholder={placeholder} />
    );
  return (
    <>
      <div className="row g-2 mb-2">
        <div className="col-6 col-md-4 col-xl-3">
          <label className="form-label small mb-1">Project</label>
          {picker("project", project, options.projects || [], "All projects")}
        </div>
        <div className="col-6 col-md-4 col-xl-3">
          <label className="form-label small mb-1">Client</label>
          {picker("client", client, options.clients || [], "All clients")}
        </div>
        <div className="col-6 col-md-4 col-xl-2">
          <label className="form-label small mb-1">Team</label>
          {picker("team", team, options.teams || [], "All teams")}
        </div>
        <div className="col-12 col-xl-4">
          <label className="form-label small mb-1">Search</label>
          <input className="form-control" value={search} onChange={(e) => onChange({ search: e.target.value })} placeholder={searchPlaceholder} />
        </div>
      </div>

      <div className="d-flex flex-wrap align-items-end justify-content-between gap-2 mb-3">
        <div className="d-flex flex-wrap align-items-end gap-3">
        <div>
          <label className="form-label small mb-1 d-block">{dateLabel}</label>
          <div className={`date-range-inline${dateFrom || dateTo ? " active" : ""}`}>
            <i className="bi bi-calendar3 date-range-icon" />
            <input type="date" className="date-range-input" value={dateFrom} onChange={(e) => onChange({ dateFrom: e.target.value })} aria-label="From date" />
            <i className="bi bi-arrow-right date-range-sep" />
            <i className="bi bi-calendar3 date-range-icon" />
            <input type="date" className="date-range-input" value={dateTo} onChange={(e) => onChange({ dateTo: e.target.value })} aria-label="To date" />
            {(dateFrom || dateTo) && (
              <button type="button" className="date-range-clear" onClick={() => onChange({ dateFrom: "", dateTo: "" })} aria-label="Clear date range">
                <i className="bi bi-x-lg" />
              </button>
            )}
          </div>
        </div>
        {children}
        </div>
        {hasActive && (
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={() => onChange(multi ? EMPTY_MULTI_FILTERS : EMPTY_FILTERS)}
          >
            <i className="bi bi-x-circle" /> Clear
          </button>
        )}
      </div>
    </>
  );
}

export const EMPTY_FILTERS = { project: "", client: "", team: "", search: "", dateFrom: "", dateTo: "" };
export const EMPTY_MULTI_FILTERS = { ...EMPTY_FILTERS, project: [], client: [], team: [] };

// Several picked values go to the server newline-separated (names can contain
// commas) — services/billableSubmissions.js filterSortPage splits them.
const listParam = (v) => (Array.isArray(v) ? (v.length ? v.join("\n") : undefined) : v || undefined);

/** Maps the filter state to the dashboards' query params. */
export function filtersToParams(f) {
  return {
    project: listParam(f.project),
    client: listParam(f.client),
    team: listParam(f.team),
    search: f.search || undefined,
    date_from: f.dateFrom || undefined,
    date_to: f.dateTo || undefined,
  };
}

/** "#123" for a submission row, "CO001" for a Change Order; Completed Log entries whose live record is gone get a "Log" tag. */
export function SubmissionId({ row, link = false }) {
  const label = submissionLabel(row);
  if (row.source === "change_order") {
    return (
      <span className="text-nowrap" title="Change Order released to finance">
        <span className="stage-tag stage-co">CO</span> {label}
      </span>
    );
  }
  if (row.source === "completed_log") {
    return (
      <span className="text-nowrap" title="From the Completed Log — the live submission no longer exists">
        {label} <span className="badge bg-secondary">Log</span>
      </span>
    );
  }
  const id = link ? <a href={`/records/${row.record_id}`}>{label}</a> : <span>{label}</span>;
  if (!row.change_orders?.length) return id;
  return (
    <span className="text-nowrap">
      {id}
      {row.change_orders.map((c) => (
        <span key={c.id} className="ms-1" title={`Linked Change Order CO${c.co_number}`}>
          <span className="stage-tag stage-co">CO</span> {`CO${c.co_number}`}
        </span>
      ))}
    </span>
  );
}

export function submissionLabel(row) {
  if (row?.source === "change_order") return `CO${row.co_number ?? ""}`;
  return row?.record_id != null ? `#${row.record_id}` : "#—";
}

export function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { month: "short", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" });
}
