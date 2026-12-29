"use client";
import { Fragment, useState } from "react";
import { formatUsd } from "./AmountCell";

const ROLE_LABELS = { management: "PM", team_lead: "TL", other: "—", unassigned: "—" };

// Alternating background per person (white / light gray) — a person's expanded
// project rows share their shade, so each person's block reads as one group.
const ROW_SHADES = ["#ffffff", "#f1f3f5"];

function Totals({ totals, muted = false }) {
  if (!totals?.length) return <span className="text-muted">—</span>;
  return totals.map((t) => (
    <div key={t.currency} className={muted ? "" : "fw-semibold"}>
      {formatUsd(t.amount, t.currency)}
    </div>
  ));
}

/**
 * Unbilled $ per Project Manager and Team Lead on the Management Dashboard —
 * completed billable submissions without an invoice number yet, split by
 * Total OFA / Total FAB (submission types grouped server-side). Click a person to see it per project. Data
 * comes pre-aggregated from GET /api/management-dashboard/submissions
 * (`unbilled`), following the dashboard's filters.
 */
export default function UnbilledByPersonTable({ data }) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(() => new Set());
  const types = data?.types || [];
  const people = data?.people || [];

  function toggle(key) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="mb-3">
      <button type="button" className="btn btn-link p-0 mb-2 fw-semibold text-decoration-none" onClick={() => setOpen((o) => !o)}>
        <i className={`bi ${open ? "bi-chevron-down" : "bi-chevron-right"} me-1`} />
        Unbilled by TL / PM
        {data?.grand && (
          <span className="text-muted fw-normal ms-2 small">
            {data.grand.count} submission{data.grand.count === 1 ? "" : "s"} not yet invoiced
          </span>
        )}
      </button>
      {open && (
        <div className="table-wrap theme-navyblue">
          <table className="table table-sm table-hover align-middle mb-0">
            <thead>
              <tr>
                <th>Name</th>
                <th style={{ width: 56 }}>Role</th>
                {types.map((t) => (
                  <th key={t} className="text-end">{t}</th>
                ))}
                <th className="text-end">Total Unbilled</th>
                <th className="text-end" style={{ width: 80 }}>Subs</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, idx) => {
                const key = `${p.role}:${p.name}`;
                const isOpen = expanded.has(key);
                const shade = ROW_SHADES[idx % ROW_SHADES.length];
                return (
                  <Fragment key={key}>
                    <tr style={{ cursor: "pointer", "--bs-table-bg": shade }} onClick={() => toggle(key)}>
                      <td className="fw-semibold text-nowrap">
                        <i className={`bi ${isOpen ? "bi-dash-square" : "bi-plus-square"} me-2 text-muted`} />
                        {p.name}
                        {p.role === "management" && (
                          <div className="small text-muted fw-normal" style={{ marginLeft: 24 }}>
                            {p.all_teams ? "All teams" : p.teams?.length ? p.teams.join(", ") : "Own projects"}
                          </div>
                        )}
                      </td>
                      <td>{ROLE_LABELS[p.role] || "—"}</td>
                      {types.map((t) => (
                        <td key={t} className="text-end text-nowrap"><Totals totals={p.by_type[t]} /></td>
                      ))}
                      <td className="text-end text-nowrap"><Totals totals={p.total} /></td>
                      <td className="text-end">{p.count}</td>
                    </tr>
                    {isOpen &&
                      p.projects.map((pr) => (
                        <tr key={`${key}|${pr.project}`} className="small" style={{ "--bs-table-bg": shade }}>
                          <td className="text-nowrap" style={{ paddingLeft: 36 }}>
                            <a href={`/projects/${encodeURIComponent(pr.project)}`} onClick={(e) => e.stopPropagation()}>{pr.project || "—"}</a>
                          </td>
                          <td></td>
                          {types.map((t) => (
                            <td key={t} className="text-end text-nowrap"><Totals totals={pr.by_type[t]} muted /></td>
                          ))}
                          <td className="text-end text-nowrap"><Totals totals={pr.total} /></td>
                          <td className="text-end">{pr.count}</td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
              {!people.length && (
                <tr>
                  <td colSpan={types.length + 4} className="text-center text-muted py-3">Nothing unbilled matches this filter.</td>
                </tr>
              )}
            </tbody>
            {!!people.length && data?.grand && (
              <tfoot>
                <tr className="fw-semibold">
                  <td colSpan={2} title="Each submission counted once — a PM's rows overlap with their TLs'">All Unbilled</td>
                  {types.map((t) => (
                    <td key={t} className="text-end text-nowrap"><Totals totals={data.grand.by_type[t]} /></td>
                  ))}
                  <td className="text-end text-nowrap"><Totals totals={data.grand.total} /></td>
                  <td className="text-end">{data.grand.count}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
