"use client";
import { avatarColor, initials } from "../lib/avatar";

const Blank = () => <span className="pm-list-blank">—</span>;

/**
 * The Manage Projects page's list view: a header row per client (click to collapse), then one row
 * per project. A client without projects still gets its header, so it can be renamed or deleted.
 * `groups`: [{ name, projects, open, isUnassigned?, projectCount }] — already filtered by the page;
 * `projectCount` is the client's full count. Actions show only when `canManage`, as on the cards.
 */
export default function ProjectListTable({ groups, canManage, onToggle, onEditClient, onDeleteClient, onAddProject, onEditProject, onDeleteProject }) {
  const columns = canManage ? 6 : 5;

  function clientRow({ name, projects, open, isUnassigned, projectCount }) {
    return (
      <tr className="pm-list-group">
        <th colSpan={columns} scope="colgroup">
          <div className="pm-list-group-inner">
            <button type="button" className="pm-list-toggle" aria-expanded={open} onClick={() => onToggle(name)} title={open ? "Collapse" : "Expand"}>
              <i className={`bi bi-chevron-down pm-client-chevron${open ? "" : " collapsed"}`} />
              {isUnassigned ? (
                <span className="pm-client-icon pm-client-icon-muted"><i className="bi bi-question-circle-fill" /></span>
              ) : (
                <span className="avatar-circle" style={{ background: avatarColor(name) }}>{initials(name)}</span>
              )}
              <span className="pm-list-group-name">{name}</span>
              <span className="pm-list-count">{projects.length} project{projects.length === 1 ? "" : "s"}</span>
            </button>
            {canManage && !isUnassigned && (
              <span className="pm-list-actions">
                <button type="button" className="pm-list-add" aria-label={`Add project to ${name}`} onClick={() => onAddProject(name)}>
                  <i className="bi bi-plus-lg" /> Add project
                </button>
                <button type="button" className="pm-icon-btn" title="Rename client" aria-label={`Rename client ${name}`} onClick={() => onEditClient(name)}>
                  <i className="bi bi-pencil" />
                </button>
                <button type="button" className="pm-icon-btn pm-icon-btn-danger" title="Delete client" aria-label={`Delete client ${name}`} onClick={() => onDeleteClient(name, projectCount)}>
                  <i className="bi bi-trash" />
                </button>
              </span>
            )}
          </div>
        </th>
      </tr>
    );
  }

  return (
    <div className="pm-list-wrap">
      <table className={`pm-list-table${canManage ? " has-actions" : ""}`}>
        <colgroup>
          <col className="pm-col-project" />
          <col className="pm-col-team" />
          <col className="pm-col-number" />
          <col className="pm-col-number" />
          <col className="pm-col-pm" />
          {canManage && <col className="pm-col-actions" />}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Project</th>
            <th scope="col">Team</th>
            <th scope="col">Job #</th>
            <th scope="col">PO #</th>
            <th scope="col">Client Project Manager</th>
            {canManage && <th scope="col" className="text-end">Actions</th>}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.isUnassigned ? "unassigned" : `client-${g.name}`}>
            {clientRow(g)}
            {g.open && !g.projects.length && (
              <tr>
                <td colSpan={columns} className="pm-list-empty">No projects for this client yet.</td>
              </tr>
            )}
            {g.open && g.projects.map((p) => (
              <tr key={p.name} className="pm-list-row">
                <td className="pm-list-project">
                  <a className="pm-list-link" href={p.accessible ? `/projects/${encodeURIComponent(p.name)}` : `/no-access?project=${encodeURIComponent(p.name)}`} title="Open project">
                    <i className={`bi ${p.accessible ? "bi-folder-fill" : "bi-lock-fill"}`} />
                    <span>{p.name}</span>
                  </a>
                </td>
                <td>
                  {p.teams?.length ? (
                    <span className="pm-list-teams">
                      {p.teams.map((t) => (
                        <span key={t} className="pm-list-team" title={t === p.team ? "Assigned team" : "Has submissions on this project"}>
                          <span className="pm-list-team-dot" style={{ background: avatarColor(t) }} />
                          {t}
                        </span>
                      ))}
                    </span>
                  ) : <Blank />}
                </td>
                <td>{p.job_number || <Blank />}</td>
                <td>{p.po_number || <Blank />}</td>
                <td>{p.client_project_manager || <Blank />}</td>
                {canManage && (
                  <td className="text-end text-nowrap">
                    <button type="button" className="pm-icon-btn" title="Edit project" aria-label={`Edit project ${p.name}`} onClick={() => onEditProject(p)}>
                      <i className="bi bi-pencil" />
                    </button>
                    <button type="button" className="pm-icon-btn pm-icon-btn-danger" title="Delete project" aria-label={`Delete project ${p.name}`} onClick={() => onDeleteProject(p.name)}>
                      <i className="bi bi-trash" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
