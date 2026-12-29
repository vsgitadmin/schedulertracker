"use client";
import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import Modal from "../../components/Modal";
import PageHero from "../../components/PageHero";
import StatPill from "../../components/StatPill";
import UserRoleFields from "../../components/UserRoleFields";
import { api, ApiError, API_URL } from "../../lib/api";
import { useToast } from "../../lib/ToastContext";
import { toastUserSaved } from "../../lib/emailStatus";
import { useAuth } from "../../lib/AuthContext";
import { isReviewer } from "../../lib/roles";

const EMPTY_USER_FORM = { username: "", password: "", confirm_password: "", role: "team_lead", allowed_teams_chk: [], cross_team: "0", linked_tls_chk: [], default_tl_radio: "", client_name: "", department_id: "", zonal_team_id: "", email: "", bday_month: "", bday_day: "" };

export default function UsersPage() {
  const { user: me } = useAuth();
  const canEdit = !isReviewer(me);
  const qc = useQueryClient();
  const toast = useToast();
  const { data } = useQuery({ queryKey: ["users"], queryFn: () => api.get("/users") });
  const users = data?.users || [];
  const teamLeadAndMgmt = users.filter((u) => ["team_lead", "management"].includes(u.role)).map((u) => u.username).sort();

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const filtered = users.filter((u) => {
    if (roleFilter && u.role !== roleFilter) return false;
    if (search) {
      const s = search.toLowerCase();
      if (!`${u.username} ${u.role} ${u.allowed_teams.join(",")} ${u.linked_tls.join(",")} ${u.client_name} ${u.department_name} ${u.zonal_team_name} ${u.email}`.toLowerCase().includes(s)) return false;
    }
    return true;
  });

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_USER_FORM);
  const [saving, setSaving] = useState(false); // saving waits for the login-details email
  async function submitAdd() {
    setSaving(true);
    try {
      const res = await api.post("/users", {
        new_username: addForm.username,
        new_password: addForm.password,
        confirm_password: addForm.confirm_password,
        new_role: addForm.role,
        allowed_teams_chk: addForm.allowed_teams_chk,
        cross_team: addForm.cross_team,
        linked_tls_chk: addForm.linked_tls_chk,
        default_tl_radio: addForm.default_tl_radio,
        client_name: addForm.client_name,
        department_id: addForm.department_id,
        zonal_team_id: addForm.zonal_team_id,
        email: addForm.email,
        bday_month: addForm.bday_month,
        bday_day: addForm.bday_day,
      });
      setAddOpen(false);
      setAddForm(EMPTY_USER_FORM);
      qc.invalidateQueries({ queryKey: ["users"] });
      toastUserSaved(toast, `User "${addForm.username}" added.`, res.email_status);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to add user.");
    } finally {
      setSaving(false);
    }
  }

  const [editingUser, setEditingUser] = useState(null);
  const [editForm, setEditForm] = useState(null);
  function openEdit(u) {
    setEditingUser(u.username);
    setEditForm({
      username: u.username,
      password: "",
      role: u.role,
      allowed_teams_chk: u.allowed_teams,
      cross_team: u.cross_team ? "1" : "0",
      linked_tls_chk: u.linked_tls,
      default_tl_radio: u.default_tl,
      client_name: u.client_name,
      department_id: u.department_id,
      zonal_team_id: u.zonal_team_id,
      email: u.email,
      bday_month: u.birthday ? u.birthday.slice(0, 2) : "",
      bday_day: u.birthday ? u.birthday.slice(3, 5) : "",
    });
  }
  async function submitEdit() {
    setSaving(true);
    try {
      const res = await api.put(`/users/${editingUser}`, {
        edit_username: editForm.username,
        edit_password: editForm.password,
        edit_role: editForm.role,
        allowed_teams_chk: editForm.allowed_teams_chk,
        cross_team: editForm.cross_team,
        linked_tls_chk: editForm.linked_tls_chk,
        default_tl_radio: editForm.default_tl_radio,
        client_name: editForm.client_name,
        department_id: editForm.department_id,
        zonal_team_id: editForm.zonal_team_id,
        email: editForm.email,
        bday_month: editForm.bday_month,
        bday_day: editForm.bday_day,
      });
      setEditingUser(null);
      qc.invalidateQueries({ queryKey: ["users"] });
      toastUserSaved(toast, `User "${editForm.username}" updated.`, res.email_status);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to update user.");
    } finally {
      setSaving(false);
    }
  }

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [reassignTo, setReassignTo] = useState("");
  const [deleting, setDeleting] = useState(false);
  // What the user owns by name, and who it can be handed to (team leads / management).
  const { data: deleteInfo, isFetching: deleteInfoLoading } = useQuery({
    queryKey: ["user-delete-info", deleteTarget],
    queryFn: () => api.get(`/users/${encodeURIComponent(deleteTarget)}/delete-info`),
    enabled: !!deleteTarget,
    gcTime: 0,
  });
  const owned = deleteInfo?.owned;
  const ownedTotal = owned ? owned.records + owned.completed_log + owned.change_orders : 0;
  function openDelete(username) {
    setReassignTo("");
    setDeleteTarget(username);
  }
  async function confirmDeleteUser() {
    setDeleting(true);
    try {
      const res = await api.delete(`/users/${encodeURIComponent(deleteTarget)}`, { reassign_to: reassignTo });
      setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ["users"] });
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete user.");
    } finally {
      setDeleting(false);
    }
  }

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  async function submitBulk() {
    try {
      const res = await api.post("/users/bulk-birthday", { bulk_data: bulkText });
      toast.success(`Updated: ${res.updated}, skipped (format): ${res.skipped_fmt}, skipped (unknown user): ${res.skipped_user}`);
      setBulkOpen(false);
      setBulkText("");
      qc.invalidateQueries({ queryKey: ["users"] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed.");
    }
  }

  async function handleImport(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("users_file", file);
    try {
      const res = await api.post("/users/import", fd);
      toast.success(`Updated: ${res.updated}, skipped (unknown user): ${res.skipped_user}, skipped (invalid role/client/department/zonal team/email): ${res.skipped_invalid}`);
      qc.invalidateQueries({ queryKey: ["users"] });
    } catch (e2) {
      toast.error(e2 instanceof ApiError ? e2.message : "Import failed.");
    }
    e.target.value = "";
  }

  const roleCounts = users.reduce((acc, u) => ((acc[u.role] = (acc[u.role] || 0) + 1), acc), {});

  return (
    <AppLayout allow={["admin"]}>
      <PageHero
        theme="emerald"
        icon="bi-people-fill"
        title="Users"
        meta={`${users.length} total`}
        right={canEdit &&
          <>
            <a className="btn btn-sm btn-light" href={`${API_URL}/users/export`} target="_blank" rel="noreferrer">
              <i className="bi bi-download" /> Export
            </a>
            <label className="btn btn-sm btn-light mb-0">
              <i className="bi bi-upload" /> Import
              <input type="file" hidden accept=".xlsx" onChange={handleImport} />
            </label>
            <a className="btn btn-sm btn-light" href="/departments">
              <i className="bi bi-diagram-3" /> Departments
            </a>
            <button className="btn btn-sm btn-light" onClick={() => setBulkOpen(true)}>
              <i className="bi bi-calendar-event" /> Bulk Birthdays
            </button>
            <button className="btn btn-sm btn-warning" onClick={() => setAddOpen(true)}>
              <i className="bi bi-person-plus" /> Add User
            </button>
          </>
        }
      />

      <div className="stats-bar">
        <StatPill num={users.length} label="All" active={roleFilter === ""} onClick={() => setRoleFilter("")} />
        {["admin", "management", "team_lead", "qaqc", "user", "coordinator", "client", "reviewer"].map((r) => (
          <StatPill key={r} num={roleCounts[r] || 0} label={r} active={roleFilter === r} onClick={() => setRoleFilter(r)} />
        ))}
      </div>

      <div className="filter-bar d-flex gap-3">
        <input className="form-control" style={{ maxWidth: 280 }} placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <span className="ms-auto align-self-center text-muted small text-nowrap">{filtered.length} shown</span>
      </div>

      <div className="table-wrap theme-emerald">
        <table className="table table-sm mb-0 log-table users-table">
          <thead>
            <tr>
              <th>Username</th>
              <th>Email</th>
              <th>Role</th>
              <th>Department</th>
              <th>Zonal Team</th>
              <th>Teams / Client</th>
              <th>Cross Team</th>
              <th>Birthday</th>
              {canEdit && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => {
              const teams = u.role === "management" || u.role === "admin" ? u.allowed_teams : u.role === "qaqc" || u.role === "user" || u.role === "coordinator" ? u.linked_tls : [];
              return (
                <Fragment key={u.username}>
                  <tr>
                    <td>{u.username}</td>
                    <td>{u.email ? <a href={`mailto:${u.email}`}>{u.email}</a> : "—"}</td>
                    <td><span className={`role-pill role-pill-${u.role}`}>{u.role}</span></td>
                    <td>{u.department_name || "—"}</td>
                    <td>{u.zonal_team_name || "—"}</td>
                    <td>
                      {u.role === "client"
                        ? u.client_name || <span className="text-danger">Not linked</span>
                        : teams.length ? teams.join(", ") : "—"}
                    </td>
                    <td>{u.role === "management" ? (u.cross_team ? "Yes" : "No") : "—"}</td>
                    <td>{u.birthday ? `🎂 ${u.birthday}` : "—"}</td>
                    {canEdit && <td>
                      <button className="btn btn-sm btn-outline-primary" onClick={() => openEdit(u)}><i className="bi bi-pencil" /></button>
                      <button className="btn btn-sm btn-outline-danger ms-1" onClick={() => openDelete(u.username)}><i className="bi bi-trash" /></button>
                    </td>}
                  </tr>
                  {editingUser === u.username && editForm && (
                    <tr>
                      <td colSpan={9} className="bg-light">
                        <div className="p-2" style={{ maxWidth: 480 }}>
                          <label className="form-label">Username</label>
                          <input className="form-control mb-2" value={editForm.username} onChange={(e) => setEditForm((f) => ({ ...f, username: e.target.value }))} />
                          <label className="form-label">New Password (blank = keep existing)</label>
                          <input type="password" className="form-control mb-2" value={editForm.password} onChange={(e) => setEditForm((f) => ({ ...f, password: e.target.value }))} />
                          <UserRoleFields form={editForm} setForm={setEditForm} teamLeadAndMgmtUsernames={teamLeadAndMgmt} />
                          <div className="d-flex gap-2 mt-2">
                            <button className="btn btn-primary" onClick={submitEdit} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
                            <button className="btn btn-secondary" onClick={() => setEditingUser(null)}>Cancel</button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add User"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setAddOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={submitAdd} disabled={saving}>{saving ? "Adding…" : "Add"}</button>
          </>
        }
      >
        <label className="form-label">Username</label>
        <input className="form-control mb-2" value={addForm.username} onChange={(e) => setAddForm((f) => ({ ...f, username: e.target.value }))} />
        <label className="form-label">Password</label>
        <input type="password" className="form-control mb-2" value={addForm.password} onChange={(e) => setAddForm((f) => ({ ...f, password: e.target.value }))} />
        <label className="form-label">Confirm Password</label>
        <input type="password" className="form-control mb-2" value={addForm.confirm_password} onChange={(e) => setAddForm((f) => ({ ...f, confirm_password: e.target.value }))} />
        <UserRoleFields form={addForm} setForm={setAddForm} teamLeadAndMgmtUsernames={teamLeadAndMgmt} />
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete User"
        theme="danger"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={confirmDeleteUser} disabled={deleting || deleteInfoLoading}>
              {reassignTo ? "Reassign & Delete" : "Delete"}
            </button>
          </>
        }
      >
        <p>Delete user &quot;{deleteTarget}&quot;? This cannot be undone.</p>
        {deleteInfoLoading && <div className="text-muted small">Checking this user&apos;s records…</div>}
        {!deleteInfoLoading && owned && ownedTotal === 0 && <div className="text-muted small">This user has no records, completed log entries or change orders.</div>}
        {!deleteInfoLoading && owned && ownedTotal > 0 && (
          <div className="border rounded p-2">
            <div className="small mb-2">
              This user has <strong>{owned.records}</strong> record(s), <strong>{owned.completed_log}</strong> completed log entr{owned.completed_log === 1 ? "y" : "ies"} and{" "}
              <strong>{owned.change_orders}</strong> change order(s) under their name.
            </div>
            <label className="form-label fw-semibold mb-1">Reassign them to (optional)</label>
            <select className="form-select" value={reassignTo} onChange={(e) => setReassignTo(e.target.value)}>
              <option value="">— Don&apos;t reassign —</option>
              {(deleteInfo.reassign_options || []).map((o) => (
                <option key={o.username} value={o.username}>
                  {o.username} ({o.role === "team_lead" ? "Team Lead" : "Management"})
                </option>
              ))}
            </select>
            <div className="small text-muted mt-1">
              {reassignTo
                ? `Their team and "created by" become "${reassignTo}", so they show up wherever ${reassignTo}'s do.`
                : "Left as they are, they stay under the deleted name and drop out of the dashboards (still visible on project pages)."}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title="Bulk Birthdays"
        theme="bulkBirthday"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setBulkOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={submitBulk}>Submit</button>
          </>
        }
      >
        <p className="text-muted small">One per line: <code>username,MM-DD</code>. Blank date clears the birthday.</p>
        <textarea className="form-control" rows={8} value={bulkText} onChange={(e) => setBulkText(e.target.value)} />
      </Modal>
    </AppLayout>
  );
}
