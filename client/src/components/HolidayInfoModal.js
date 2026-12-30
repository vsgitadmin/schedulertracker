"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import Modal from "./Modal";

function TeamBranch({ icon = "bi-people-fill", name, note, projects }) {
  return (
    <li>
      <div className="holiday-tree-team">
        <i className={`bi ${icon}`} /> <span>{name}{note && <span className="text-muted fw-normal"> – {note}</span>}</span>
      </div>
      <ul>
        {projects.map((name) => (
          <li key={name}><a href={`/projects/${encodeURIComponent(name)}`}>{name}</a></li>
        ))}
        {!projects.length && <li className="text-muted small">No jobs</li>}
      </ul>
    </li>
  );
}

/** Holiday Calendar info button: a tree of the teams on `holiday` and, under each, the projects with a
 * submission due on or after that day (GET /holidays/:id/projects). Closed when `holiday` is null. */
export default function HolidayInfoModal({ holiday, dateText, isAdmin, onClose }) {
  const { data, error } = useQuery({
    queryKey: ["holidays", "projects", holiday?._id],
    queryFn: () => api.get(`/holidays/${holiday._id}/projects`),
    enabled: !!holiday,
  });

  return (
    <Modal open={!!holiday} onClose={onClose} title={`${holiday?.name} – ${dateText} (${holiday?.day})`} footer={<button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>}>
      {error ? (
        <div className="alert alert-danger mb-0">{error.message}</div>
      ) : !data ? (
        <div className="text-muted"><span className="spinner-border spinner-border-sm" /> Loading…</div>
      ) : (
        <>
          <p className="small text-muted">Teams on holiday, and their jobs with a submission on or after this day.</p>
          <ul className="holiday-tree">
            {data.teams.map((t) => <TeamBranch key={t.name} name={t.name} note={t.department} projects={t.projects} />)}
            {data.unassigned.length > 0 && <TeamBranch icon="bi-question-circle" name="Team not assigned" projects={data.unassigned} />}
          </ul>
          {!data.teams.length && !data.unassigned.length && <div className="text-muted">No teams are listed for this holiday.</div>}
          {isAdmin && data.unassigned.length > 0 && (
            <p className="small text-muted mt-3 mb-0">To place these under a team, set the team lead&apos;s Department or Zonal Team on the <a href="/users">Users page</a>.</p>
          )}
        </>
      )}
    </Modal>
  );
}
