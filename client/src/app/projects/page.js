"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import ClientModal from "../../components/ClientModal";
import ProjectModal from "../../components/ProjectModal";
import ProjectListTable from "../../components/ProjectListTable";
import { api, ApiError } from "../../lib/api";
import { useToast } from "../../lib/ToastContext";
import { useAuth } from "../../lib/AuthContext";
import { avatarColor, initials } from "../../lib/avatar";

const NO_TEAM = "\u0000none"; // Team filter: projects without any team (can't clash with a team's name)
const VIEW_KEY = "projectsView"; // localStorage, per user: "cards" (default) or "list"

/**
 * One client's card: a collapsible header (colored initials avatar, name,
 * project-count badge) over its projects, shown as a chip grid rather than
 * a dense table — scanning "which projects does this client have" is the
 * whole point of this page, so each card leads with that answer and tucks
 * rename/delete behind quiet icon buttons instead of bordered ones. Those
 * (and "Add project") only render when `canManage` (admins only).
 */
function ClientCard({ name, projects, isUnassigned, open, canManage, onToggle, onEditClient, onDeleteClient, onAddProject, onEditProject, onDeleteProject }) {
  return (
    <div className="pm-client-card">
      <div className="pm-client-head" onClick={onToggle} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onToggle()}>
        <div className="pm-client-head-left">
          <i className={`bi bi-chevron-down pm-client-chevron${open ? "" : " collapsed"}`} />
          {isUnassigned ? (
            <span className="pm-client-icon pm-client-icon-muted">
              <i className="bi bi-question-circle-fill" />
            </span>
          ) : (
            <span className="avatar-circle" style={{ background: avatarColor(name) }}>{initials(name)}</span>
          )}
          <div className="pm-client-name">
            {isUnassigned ? "Unassigned" : name}
            <span className="dp-count-badge">{projects.length}</span>
          </div>
        </div>
        {canManage && !isUnassigned && (
          <div className="pm-client-actions" onClick={(e) => e.stopPropagation()}>
            <button className="pm-icon-btn" title="Rename client" onClick={() => onEditClient(name)}>
              <i className="bi bi-pencil" />
            </button>
            <button className="pm-icon-btn pm-icon-btn-danger" title="Delete client" onClick={() => onDeleteClient(name, projects.length)}>
              <i className="bi bi-trash" />
            </button>
          </div>
        )}
      </div>

      {open && (
        <div className="pm-client-body">
          {projects.length ? (
            <div className="pm-project-grid">
              {projects.map((p) => (
                <div key={p.name} className="pm-project-chip">
                  <a
                    className="pm-project-chip-link"
                    href={p.accessible ? `/projects/${encodeURIComponent(p.name)}` : `/no-access?project=${encodeURIComponent(p.name)}`}
                    title={p.po_number ? `Open project · PO ${p.po_number}` : "Open project"}
                  >
                    <i className="bi bi-folder-fill" />
                    <span>{p.name}</span>
                    {p.po_number && <small className="text-muted ms-1">PO {p.po_number}</small>}
                  </a>
                  {canManage && (
                    <span className="pm-project-chip-actions">
                      <button className="pm-icon-btn" title="Rename / move project" onClick={() => onEditProject(p)}>
                        <i className="bi bi-pencil" />
                      </button>
                      <button className="pm-icon-btn pm-icon-btn-danger" title="Delete project" onClick={() => onDeleteProject(p.name)}>
                        <i className="bi bi-trash" />
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="pm-empty-projects">
              <i className="bi bi-inbox" /> No projects {isUnassigned ? "" : "for this client "}yet.
            </div>
          )}
          {canManage && !isUnassigned && (
            <button className="pm-add-project-link" onClick={onAddProject}>
              <i className="bi bi-plus-lg" /> Add project to {name}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ManageProjectsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuth();
  const canManage = user?.role === "admin";
  const canExport = user?.role === "admin" || user?.role === "management";
  const { data } = useQuery({ queryKey: ["projects-master"], queryFn: () => api.get("/projects") });
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [team, setTeam] = useState(""); // Team filter: "" (all), a team, or NO_TEAM
  const [view, setView] = useState("cards");
  const [collapsed, setCollapsed] = useState(() => new Set()); // client names the user has manually collapsed

  const [clientModal, setClientModal] = useState(null); // { name } to edit, or {} to add
  const [projectModal, setProjectModal] = useState(null); // { initial?: {name,client}, presetClient? } or null
  const [deleteTarget, setDeleteTarget] = useState(null); // { kind: "project" | "client", name, projectCount? }
  const [deletePassword, setDeletePassword] = useState("");

  const clients = data?.clients || [];
  const projectDetails = data?.projectDetails || [];

  // The chosen view stays until the user switches back, across refreshes and visits (in this browser).
  const viewKey = user?.username ? `${VIEW_KEY}:${user.username}` : null;
  useEffect(() => {
    if (!viewKey) return;
    try {
      setView(localStorage.getItem(viewKey) === "list" ? "list" : "cards");
    } catch {} // storage blocked: the default view
  }, [viewKey]);

  function changeView(next) {
    setView(next);
    try {
      if (viewKey) localStorage.setItem(viewKey, next);
    } catch {}
  }

  function invalidate() {
    qc.invalidateQueries({ queryKey: ["projects-master"] });
  }

  // A rename rewrites the project/client name on every submission, log, RFI,
  // change order and issue server-side, so every cached query is stale.
  function invalidateAll() {
    qc.invalidateQueries();
  }

  function toggleCollapsed(name) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  // Group projects under their client; anything whose client is blank or no
  // longer exists (deleted client) falls into a dedicated "Unassigned" card
  // rather than disappearing — only shown when it actually has projects.
  const clientNameSet = new Set(clients);
  const teamOptions = [...new Set(projectDetails.flatMap((p) => p.teams || []))].sort((a, b) => a.localeCompare(b));
  const inTeam = (p) => !team || (team === NO_TEAM ? !p.teams?.length : !!p.teams?.includes(team));
  // `total` is the client's full project count, whatever the filters show.
  const groups = clients.map((c) => {
    const all = projectDetails.filter((p) => p.client === c);
    return { name: c, total: all.length, projects: all.filter(inTeam) };
  });
  const unassignedProjects = projectDetails.filter((p) => (!p.client || !clientNameSet.has(p.client)) && inTeam(p));

  const q = search.trim().toLowerCase();
  function groupMatches(groupName, projects) {
    if (team && !projects.length) return false; // no projects of the chosen team
    if (!q) return true;
    if (groupName.toLowerCase().includes(q)) return true;
    return projects.some((p) => (p.name.toLowerCase().includes(q) || (p.po_number || "").toLowerCase().includes(q)));
  }
  function visibleProjects(groupName, projects) {
    if (!q || groupName.toLowerCase().includes(q)) return projects;
    return projects.filter((p) => (p.name.toLowerCase().includes(q) || (p.po_number || "").toLowerCase().includes(q)));
  }
  // A search (or Team filter) should always reveal its matches, even inside a card the user
  // collapsed earlier — collapse state only applies with neither active.
  function isOpen(name) {
    return !!q || !!team || !collapsed.has(name);
  }

  const visibleGroups = groups.filter((g) => groupMatches(g.name, g.projects));
  const showUnassigned = unassignedProjects.length > 0 && groupMatches("Unassigned", unassignedProjects);
  const visibleUnassigned = visibleProjects("Unassigned", unassignedProjects);

  async function handleSaveClient(name) {
    const isEdit = !!clientModal?.name;
    setBusy(true);
    try {
      if (isEdit) {
        await api.post("/projects", { action: "edit_client", old_name: clientModal.name, new_name: name });
        toast.success(`Client renamed to "${name}".`);
      } else {
        await api.post("/projects", { action: "add_client", client_name: name });
        toast.success(`Client "${name}" added.`);
      }
      setClientModal(null);
      if (isEdit) invalidateAll();
      else invalidate();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save client.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveProject({ name, client, team, job_number, client_project_manager, client_project_manager_email, po_number }) {
    const isEdit = !!projectModal?.initial;
    setBusy(true);
    try {
      if (isEdit) {
        await api.post("/projects", { action: "edit", old_name: projectModal.initial.name, new_name: name, client_name: client, team, job_number, client_project_manager, client_project_manager_email, po_number });
        toast.success(`Project "${name}" updated.`);
      } else {
        await api.post("/projects", { action: "add", project_name: name, client_name: client, team, job_number, client_project_manager, client_project_manager_email, po_number });
        toast.success(`Project "${name}" added under "${client}".`);
      }
      setProjectModal(null);
      if (isEdit) invalidateAll();
      else invalidate();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save project.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      await api.download("/projects/export");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to export projects.");
    } finally {
      setExporting(false);
    }
  }

  async function handleDelete() {
    try {
      if (deleteTarget.kind === "client") {
        await api.post("/projects", { action: "delete_client", client_name: deleteTarget.name, delete_password: deletePassword });
      } else {
        await api.post("/projects", { action: "delete", project_name: deleteTarget.name, delete_password: deletePassword });
      }
      const { kind, name } = deleteTarget;
      setDeleteTarget(null);
      setDeletePassword("");
      invalidate();
      toast.success(`${kind === "client" ? "Client" : "Project"} "${name}" deleted.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete.");
    }
  }

  return (
    <AppLayout allow={["admin", "management", "team_lead", "user", "coordinator"]}>
      <PageHero
        theme="navyblue"
        icon="bi-diagram-3-fill"
        title="Manage Projects & Clients"
        meta={`${clients.length} client${clients.length === 1 ? "" : "s"} · ${projectDetails.length} project${projectDetails.length === 1 ? "" : "s"}`}
      />

      <div className="pm-toolbar">
        <div className={`pm-input-icon${search ? " pm-clearable" : ""}`}>
          <i className="bi bi-search" />
          <input className="form-control" placeholder="Search clients, projects or PO numbers…" value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && (
            <button type="button" className="pm-clear-btn" aria-label="Clear search" onClick={() => setSearch("")}>
              <i className="bi bi-x-circle-fill" />
            </button>
          )}
        </div>
        <select className="form-select pm-team-select" aria-label="Team" value={team} onChange={(e) => setTeam(e.target.value)} title="Show only projects assigned to this team, or with its submissions">
          <option value="">All teams</option>
          {teamOptions.map((t) => <option key={t} value={t}>{t}</option>)}
          <option value={NO_TEAM}>No team yet</option>
        </select>
        <span className="pm-search-count">
          Showing {visibleGroups.length} of {clients.length} client{clients.length === 1 ? "" : "s"}
          {unassignedProjects.length > 0 && ` · ${unassignedProjects.length} unassigned`}
        </span>
        <div className="pm-toolbar-actions">
          <div className="btn-group" role="group" aria-label="View">
            {[["cards", "bi-grid-fill", "Cards"], ["list", "bi-list-ul", "List"]].map(([key, icon, label]) => (
              <button key={key} type="button" className={`btn text-nowrap ${view === key ? "btn-secondary" : "btn-outline-secondary"}`} aria-pressed={view === key} onClick={() => changeView(key)} title={`${label} view`}>
                <i className={`bi ${icon}`} /> {label}
              </button>
            ))}
          </div>
          {canExport && (
            <button className="btn btn-outline-success text-nowrap" onClick={handleExport} disabled={exporting || (!clients.length && !projectDetails.length)} title="Download all projects and their clients (.xlsx)">
              <i className="bi bi-file-earmark-excel" /> {exporting ? "Exporting…" : "Export Projects"}
            </button>
          )}
          {canManage && (
            <>
              <button className="btn btn-outline-primary text-nowrap" onClick={() => setClientModal({})}>
                <i className="bi bi-building" /> Add Client
              </button>
              <button className="btn btn-primary text-nowrap" onClick={() => setProjectModal({})} disabled={!clients.length}>
                <i className="bi bi-plus-lg" /> Add Project
              </button>
            </>
          )}
        </div>
      </div>
      {canManage && !clients.length && <p className="text-muted small mb-3"><i className="bi bi-info-circle" /> Add a client first — every project needs one.</p>}

      <div className="pm-client-list">
        {view === "list" && (visibleGroups.length > 0 || showUnassigned) && (
          <ProjectListTable
            groups={[
              ...visibleGroups.map((g) => ({ name: g.name, projects: visibleProjects(g.name, g.projects), projectCount: g.total, open: isOpen(g.name) })),
              ...(showUnassigned ? [{ name: "Unassigned", isUnassigned: true, projects: visibleUnassigned, open: isOpen("Unassigned") }] : []),
            ]}
            canManage={canManage}
            onToggle={toggleCollapsed}
            onEditClient={(name) => setClientModal({ name })}
            onDeleteClient={(name, projectCount) => setDeleteTarget({ kind: "client", name, projectCount })}
            onAddProject={(name) => setProjectModal({ presetClient: name })}
            onEditProject={(p) => setProjectModal({ initial: p })}
            onDeleteProject={(name) => setDeleteTarget({ kind: "project", name })}
          />
        )}

        {view === "cards" && visibleGroups.map((g) => (
          <ClientCard
            key={g.name}
            name={g.name}
            projects={visibleProjects(g.name, g.projects)}
            open={isOpen(g.name)}
            canManage={canManage}
            onToggle={() => toggleCollapsed(g.name)}
            onEditClient={(name) => setClientModal({ name })}
            onDeleteClient={(name) => setDeleteTarget({ kind: "client", name, projectCount: g.total })}
            onAddProject={() => setProjectModal({ presetClient: g.name })}
            onEditProject={(p) => setProjectModal({ initial: p })}
            onDeleteProject={(name) => setDeleteTarget({ kind: "project", name })}
          />
        ))}

        {view === "cards" && showUnassigned && (
          <ClientCard
            name="Unassigned"
            isUnassigned
            projects={visibleUnassigned}
            open={isOpen("Unassigned")}
            canManage={canManage}
            onToggle={() => toggleCollapsed("Unassigned")}
            onEditProject={(p) => setProjectModal({ initial: p })}
            onDeleteProject={(name) => setDeleteTarget({ kind: "project", name })}
          />
        )}

        {!visibleGroups.length && !showUnassigned && clients.length > 0 && (
          <div className="empty-state"><i className="bi bi-search" />No clients or projects match {q ? <>&quot;{search}&quot;{team && " for this team"}</> : "this team"}.</div>
        )}
        {!clients.length && (
          <div className="empty-state"><i className="bi bi-inbox" />No clients yet{canManage ? " — add one above to get started" : ""}.</div>
        )}
      </div>

      {canManage && (
        <p className="text-muted small mt-2">
          <i className="bi bi-info-circle" /> Deleting a client unassigns its projects (they move to “Unassigned” instead of being deleted). Deleting a project or client never touches existing records.
        </p>
      )}

      <ClientModal
        open={!!clientModal}
        initial={clientModal?.name ? clientModal : null}
        submitting={busy}
        onClose={() => setClientModal(null)}
        onSubmit={handleSaveClient}
      />

      <ProjectModal
        open={!!projectModal}
        initial={projectModal?.initial || null}
        presetClient={projectModal?.presetClient}
        clients={clients}
        teams={data?.teams || []}
        submitting={busy}
        onClose={() => setProjectModal(null)}
        onSubmit={handleSaveProject}
      />

      {deleteTarget && (
        <div className="st-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDeleteTarget(null)}>
          <div className="st-modal" style={{ maxWidth: 420 }}>
            <div className="st-modal-header header-danger"><h5 className="m-0">Delete &quot;{deleteTarget.name}&quot;</h5></div>
            <div className="st-modal-body">
              {deleteTarget.kind === "client" && deleteTarget.projectCount > 0 && (
                <p className="text-muted small">
                  {deleteTarget.projectCount} project{deleteTarget.projectCount === 1 ? "" : "s"} under this client will become Unassigned.
                </p>
              )}
              <input type="password" className="form-control" placeholder="Delete password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
            </div>
            <div className="st-modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={handleDelete}>Delete</button>
            </div>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
