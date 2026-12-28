"use client";

/**
 * "Tentative Date" — the record's Submission/Due dates are only an estimate
 * (no fixed date yet). Tentative records are left out of the Weekly Status
 * report (server/src/services/weeklyStatusExport.js).
 */

/** Form field: label + checkbox, sized to line up with the other inputs in a row. */
export function TentativeDateField({ checked, onChange, className = "col-md-2" }) {
  return (
    <div className={className}>
      <label className="form-label small mb-1">Tentative Date</label>
      <label className="form-control d-flex align-items-center gap-2 mb-0" style={{ cursor: "pointer" }} title="No fixed submission/due date yet — excluded from the Weekly Status report">
        <input type="checkbox" className="form-check-input m-0" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="small text-muted">No fixed date</span>
      </label>
    </div>
  );
}

/** Listing "Ten. Date" cell: a tick when the record's dates aren't fixed, blank otherwise. */
export function TentativeCell({ tentative }) {
  return tentative ? <i className="bi bi-check-lg fw-bold" title="Tentative — no fixed date yet" aria-label="Tentative" /> : null;
}

/** Row class: tentative rows get their own tint (tr.tentative in globals.css), over the status tint. */
export const rowClass = (r) => `${r.tag}${r.tentative_date ? " tentative" : ""}`;
