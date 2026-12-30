"use client";
import { useState } from "react";
import { useClientPortal } from "../hooks/useClientPortal";
import { fmtClientDate, projectHref } from "../lib/clientPortal";

const STATUS_PILL = {
  Active: ["green", "bi-play-circle-fill"],
  "On Hold": ["amber", "bi-pause-circle-fill"],
  Cancelled: ["red", "bi-x-circle-fill"],
  Completed: ["blue", "bi-check-circle-fill"],
};
const STATUS_ORDER = { Active: 0, "On Hold": 1, Completed: 2, Cancelled: 3 };

const PHASE_PILL = {
  Completed: ["green", "bi-check-circle-fill"],
  "In progress": ["amber", "bi-hourglass-split"],
  "Yet to start": ["grey", "bi-circle"],
};

/** A phase's (OFA / FAB) state as a labelled pill. */
function PhaseStatus({ label, title, state }) {
  const [color, icon] = PHASE_PILL[state];
  return (
    <div className="cpc-phase" title={title}>
      <span className="cpc-stage-lbl">{label}</span>
      <span className={`cp-pill cp-pill-${color}`}><i className={`bi ${icon}`} /> {state}</span>
    </div>
  );
}

/** OFA is done once signed off on the project page. FAB likewise; until then it's
 * "Yet to start" while no FAB submission exists, "In progress" once one does. */
function phaseStates(p) {
  return {
    ofa: p.ofa_completed ? "Completed" : "In progress",
    fab: p.fab_completed ? "Completed" : p.fab_total ? "In progress" : "Yet to start",
  };
}

/** One figure in a card's stats row; `tone` colours it when it needs attention. */
function Stat({ value, label, tone }) {
  return (
    <div className={`cpc-stat${tone && value ? ` cpc-stat-${tone}` : ""}`}>
      <div className="cpc-stat-num">{value}</div>
      <div className="cpc-stat-lbl">{label}</div>
    </div>
  );
}

function ProjectCard({ p }) {
  const [color, icon] = STATUS_PILL[p.status] || STATUS_PILL.Active;
  const phase = phaseStates(p);

  return (
    <a className="cpc-card" href={projectHref(p.name)}>
      <div className="cpc-body">
        <div className="cpc-title-row">
          <div className="cpc-name" title={p.name}>
            <i className="bi bi-folder-fill" /> {p.name}
          </div>
          <span className={`cp-pill cp-pill-${color}`}><i className={`bi ${icon}`} /> {p.status}</span>
        </div>
        <div className="cpc-ids">
          <span><b>Project #</b> {p.job_number || "—"}</span>
          <span><b>PO</b> {p.po_number || "—"}</span>
        </div>

        <div className="cpc-stages">
          <PhaseStatus label="OFA" title="OFA submissions" state={phase.ofa} />
          <PhaseStatus label="FAB" title="FAB submissions" state={phase.fab} />
        </div>

        <div className="cpc-stats">
          <Stat value={p.rfis_awaiting} label="RFIs for you" tone="amber" />
          <Stat value={p.change_orders} label="Change orders" />
        </div>

        <div className="cpc-foot">
          {p.next_due ? (
            <span title={p.next_due.name}>
              <i className="bi bi-calendar-event" /> Next due <b>{p.next_due.tentative ? "YTD" : fmtClientDate(p.next_due.date_raw)}</b> · {p.next_due.name}
            </span>
          ) : p.last_submitted ? (
            <span><i className="bi bi-clock-history" /> Last submission {fmtClientDate(p.last_submitted)}</span>
          ) : (
            <span className="text-muted">No submissions yet</span>
          )}
          <i className="bi bi-chevron-right cpc-arrow" />
        </div>
      </div>
    </a>
  );
}

/**
 * Client dashboard: their projects as cards below the submissions table — status, IDs,
 * submission progress, what needs attention and what's next due (GET /client-portal).
 * Active projects first. Each card opens the project page.
 */
export default function ClientProjectCards() {
  const { data, isLoading, error } = useClientPortal();
  const [search, setSearch] = useState("");
  const projects = [...(data?.projects || [])]
    .filter((p) => !search || `${p.name} ${p.job_number} ${p.po_number}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.name.localeCompare(b.name));

  return (
    <section className="cpc-section">
      <div className="cpc-header">
        <div className="section-title mb-0">
          <i className="bi bi-folder-fill" /> Projects ({data?.projects?.length ?? 0})
        </div>
        {(data?.projects?.length || 0) > 6 && (
          <input className="form-control form-control-sm cpc-search" placeholder="Search projects…" aria-label="Search projects" value={search} onChange={(e) => setSearch(e.target.value)} />
        )}
      </div>

      {isLoading ? (
        <div className="text-center text-muted py-4"><span className="spinner-border spinner-border-sm" /> Loading projects…</div>
      ) : error ? (
        <div className="text-danger small py-3">Couldn&apos;t load your projects.</div>
      ) : !projects.length ? (
        <div className="text-center text-muted py-4">{search ? "No projects match your search." : "No projects are linked to your login yet. Please contact Vectorshades."}</div>
      ) : (
        <div className="cpc-grid">
          {projects.map((p) => <ProjectCard key={p.name} p={p} />)}
        </div>
      )}
    </section>
  );
}
