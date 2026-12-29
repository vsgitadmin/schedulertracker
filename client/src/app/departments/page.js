"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import Modal from "../../components/Modal";
import PageHero from "../../components/PageHero";
import { api, ApiError } from "../../lib/api";
import { useToast } from "../../lib/ToastContext";
import { useAuth } from "../../lib/AuthContext";
import { isReviewer } from "../../lib/roles";

// `linkedId`: for a zonal team, its department's id; for a department, its zonal team's id ("" = none).
// The link is one-to-one.
const EMPTY_FORM = { name: "", description: "", kind: "department", linkedId: "" };
const LABEL = { department: "Department", zonal: "Zonal Team" };
const KIND_FILTERS = [
  ["", "All"],
  ["department", "Departments"],
  ["zonal", "Zonal Teams"],
];

/**
 * Admin-only CRUD for departments and zonal teams (Department docs with kind "zonal").
 * Users link to one of each on the Users page; a Zonal Holiday puts its zonal teams on leave.
 */
export default function DepartmentsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = !isReviewer(user);
  const { data, isLoading } = useQuery({ queryKey: ["departments"], queryFn: () => api.get("/departments") });
  const departments = data?.departments || [];
  const counts = { department: departments.filter((d) => d.kind !== "zonal").length, zonal: departments.filter((d) => d.kind === "zonal").length };
  const nameById = new Map(departments.map((d) => [d._id, d.name]));
  const linkedName = (d) => (d.linked_id && nameById.get(d.linked_id)) || "";

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const filtered = departments.filter(
    (d) => (!kindFilter || d.kind === kindFilter) && (!search || `${d.name} ${d.description} ${linkedName(d)}`.toLowerCase().includes(search.toLowerCase()))
  );

  // editingId: null = modal closed, "" = adding, otherwise the item's _id.
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const label = LABEL[form.kind] || LABEL.department;
  // The other kind's items, which this one can be linked to.
  const linkOptions = departments.filter((d) => (form.kind === "zonal" ? d.kind !== "zonal" : d.kind === "zonal"));
  const otherLabel = form.kind === "zonal" ? LABEL.department : LABEL.zonal;
  // Picking an option already linked elsewhere moves it here; say so.
  const movedFrom = (() => {
    const opt = linkOptions.find((o) => o._id === form.linkedId);
    return opt?.linked_id && opt.linked_id !== editingId ? nameById.get(opt.linked_id) : "";
  })();

  function openAdd(kind = "department") {
    setForm({ ...EMPTY_FORM, kind });
    setEditingId("");
  }
  function openEdit(d) {
    setForm({ name: d.name, description: d.description, kind: d.kind, linkedId: d.linked_id || "" });
    setEditingId(d._id);
  }

  function refresh() {
    qc.invalidateQueries({ queryKey: ["departments"] });
    qc.invalidateQueries({ queryKey: ["users"] });
    qc.invalidateQueries({ queryKey: ["holidays"] });
  }

  async function submit() {
    if (!form.name.trim()) {
      toast.error(`${label} name is required.`);
      return;
    }
    setSaving(true);
    try {
      const body = { ...form, linkedId: form.linkedId || null };
      const res = editingId ? await api.put(`/departments/${editingId}`, body) : await api.post("/departments", body);
      setEditingId(null);
      refresh();
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : `Failed to save ${label.toLowerCase()}.`);
    } finally {
      setSaving(false);
    }
  }

  const [deleteTarget, setDeleteTarget] = useState(null);
  const deleteLabel = LABEL[deleteTarget?.kind] || LABEL.department;
  async function confirmDelete() {
    try {
      const res = await api.delete(`/departments/${deleteTarget._id}`);
      setDeleteTarget(null);
      refresh();
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : `Failed to delete ${deleteLabel.toLowerCase()}.`);
    }
  }

  return (
    <AppLayout allow={["admin"]}>
      <PageHero
        theme="emerald"
        icon="bi-diagram-3-fill"
        title="Departments & Zonal Teams"
        meta={`${counts.department} department${counts.department === 1 ? "" : "s"} · ${counts.zonal} zonal team${counts.zonal === 1 ? "" : "s"}`}
        right={canEdit &&
          <div className="d-flex gap-2">
            <button className="btn btn-sm btn-warning" onClick={() => openAdd("department")}>
              <i className="bi bi-plus-lg" /> Add Department
            </button>
            <button className="btn btn-sm btn-light" onClick={() => openAdd("zonal")}>
              <i className="bi bi-geo-alt-fill" /> Create Zonal Team
            </button>
          </div>
        }
      />

      <div className="filter-bar d-flex flex-wrap gap-3 align-items-center">
        <div className="btn-group btn-group-sm" role="group" aria-label="Show">
          {KIND_FILTERS.map(([key, text]) => (
            <button key={key || "all"} type="button" className={`btn ${kindFilter === key ? "btn-primary" : "btn-outline-primary"}`} onClick={() => setKindFilter(key)}>
              {text}
            </button>
          ))}
        </div>
        <input className="form-control" style={{ maxWidth: 280 }} placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <span className="ms-auto align-self-center text-muted small text-nowrap">{filtered.length} shown</span>
      </div>

      <div className="table-wrap theme-emerald">
        <table className="table table-sm mb-0 log-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>Linked To</th>
              <th>Description</th>
              <th>Users</th>
              {canEdit && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {filtered.map((d) => (
              <tr key={d._id}>
                <td className="fw-semibold">{d.name}</td>
                <td>
                  {d.kind === "zonal" ? (
                    <span className="badge bg-info text-dark"><i className="bi bi-geo-alt-fill" /> Zonal Team</span>
                  ) : (
                    <span className="badge bg-secondary">Department</span>
                  )}
                </td>
                <td>
                  {linkedName(d) ? (
                    <span className={`badge ${d.kind === "zonal" ? "bg-secondary" : "bg-info text-dark"}`}>
                      {d.kind !== "zonal" && <i className="bi bi-geo-alt-fill" />} {linkedName(d)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td>{d.description || "—"}</td>
                <td>{d.user_count}</td>
                {canEdit && <td>
                  <button className="btn btn-sm btn-outline-primary" title="Edit" onClick={() => openEdit(d)}><i className="bi bi-pencil" /></button>
                  <button className="btn btn-sm btn-outline-danger ms-1" title="Delete" onClick={() => setDeleteTarget(d)}><i className="bi bi-trash" /></button>
                </td>}
              </tr>
            ))}
            {!isLoading && filtered.length === 0 && (
              <tr>
                <td colSpan={canEdit ? 6 : 5} className="text-center text-muted py-3">
                  {departments.length ? "Nothing matches your search." : "No departments or zonal teams yet. Add one to get started."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={editingId !== null}
        onClose={() => setEditingId(null)}
        title={editingId ? `Edit ${label}` : `Add ${label}`}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setEditingId(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={submit} disabled={saving}>{editingId ? "Save" : "Add"}</button>
          </>
        }
      >
        <label className="form-label">Type</label>
        {editingId ? (
          // The type is fixed once created — users are linked to it as a department or as a zonal team.
          <div className="mb-2"><span className={`badge ${form.kind === "zonal" ? "bg-info text-dark" : "bg-secondary"}`}>{label}</span></div>
        ) : (
          <div className="d-flex gap-3 mb-2">
            {Object.entries(LABEL).map(([kind, text]) => (
              <div className="form-check" key={kind}>
                <input className="form-check-input" type="radio" name="dept-kind" id={`dept-kind-${kind}`} checked={form.kind === kind} onChange={() => setForm((f) => ({ ...f, kind, linkedId: "" }))} />
                <label className="form-check-label" htmlFor={`dept-kind-${kind}`}>{text}</label>
              </div>
            ))}
          </div>
        )}
        {form.kind === "zonal" && (
          <div className="small text-muted mb-2">Link users to this team on the Users page. A Zonal Holiday for this team marks its submissions as &quot;team on leave&quot;.</div>
        )}
        <label className="form-label">Name</label>
        <input className="form-control mb-2" autoFocus value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        <label className="form-label">Description (optional)</label>
        <textarea className="form-control mb-2" rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
        <label className="form-label">Linked {otherLabel}</label>
        <select className="form-select" value={form.linkedId} onChange={(e) => setForm((f) => ({ ...f, linkedId: e.target.value }))}>
          <option value="">— None —</option>
          {linkOptions.map((o) => (
            <option key={o._id} value={o._id}>
              {o.name}
              {o.linked_id && o.linked_id !== editingId ? ` (linked to ${nameById.get(o.linked_id) || "another"})` : ""}
            </option>
          ))}
        </select>
        {movedFrom && (
          <div className="small text-warning mt-1">
            This will unlink it from &quot;{movedFrom}&quot; — each {LABEL.department.toLowerCase()} and {LABEL.zonal.toLowerCase()} can only be linked one-to-one.
          </div>
        )}
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title={`Delete ${deleteLabel}`}
        theme="danger"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={confirmDelete}>Delete</button>
          </>
        }
      >
        <p className="mb-1">Delete {deleteLabel.toLowerCase()} &quot;{deleteTarget?.name}&quot;? This cannot be undone.</p>
        {deleteTarget?.user_count > 0 && (
          <p className="text-danger small mb-0">
            {deleteTarget.user_count} user(s) in this {deleteLabel.toLowerCase()} will be left without one.
          </p>
        )}
        <p className="text-muted small mb-0">It will also be removed from any holiday it is linked to.</p>
      </Modal>
    </AppLayout>
  );
}
