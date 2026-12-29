"use client";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import Modal from "../../components/Modal";
import PageHero from "../../components/PageHero";
import StatPill from "../../components/StatPill";
import ImageLightboxModal from "../../components/ImageLightboxModal";
import { AttachmentTile, PendingTile } from "../../components/IssueModal";
import { api, ApiError, API_URL } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import { useToast } from "../../lib/ToastContext";
import { isAdminView, isReviewer } from "../../lib/roles";

/**
 * Suggestions / Requirements — client logins raise them (and may edit or withdraw one
 * while it's still New); admins see every client's, set the status and reply with notes.
 * Both sides can add to a suggestion's notes thread. See server routes/suggestions.js.
 */

const STATUS_STYLE = {
  New: { bg: "#e3f2fd", fg: "#0d6efd", icon: "bi-stars" },
  "Under Review": { bg: "#fff3e0", fg: "#c96a00", icon: "bi-hourglass-split" },
  "In Progress": { bg: "#f3e8ff", fg: "#7c3aed", icon: "bi-gear-fill" },
  Completed: { bg: "#e8f8ee", fg: "#1e8a4c", icon: "bi-check-circle-fill" },
  Declined: { bg: "#f1f1f1", fg: "#6c757d", icon: "bi-x-circle-fill" },
};
const PRIORITY_CLS = { High: "text-danger fw-semibold", Medium: "text-warning-emphasis", Low: "text-muted" };
const EMPTY_FORM = { type: "Suggestion", title: "", description: "", project: "", priority: "Medium" };
// Same limits as the server (routes/suggestions.js).
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A pasted screenshot arrives as "image.png" — give it a unique, readable name. */
function nameFile(file) {
  if (file.name && file.name !== "image.png") return file;
  const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg");
  return new File([file], `screenshot-${Date.now()}.${ext}`, { type: file.type });
}

function StatusPill({ status }) {
  const s = STATUS_STYLE[status] || STATUS_STYLE.New;
  return (
    <span className="badge rounded-pill" style={{ background: s.bg, color: s.fg, fontWeight: 600 }}>
      <i className={`bi ${s.icon} me-1`} />
      {status}
    </span>
  );
}

function TypePill({ type }) {
  return (
    <span className={`badge ${type === "Requirement" ? "text-bg-primary" : "text-bg-info"}`}>
      <i className={`bi ${type === "Requirement" ? "bi-list-check" : "bi-lightbulb-fill"} me-1`} />
      {type}
    </span>
  );
}

const fmtDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "");

export default function SuggestionsPage() {
  const { user } = useAuth();
  const isAdmin = isAdminView(user); // the all-clients view
  const canWrite = !isReviewer(user);
  const qc = useQueryClient();
  const toast = useToast();
  // Clients poll like the nav badge (ClientReplyBadge) so new admin replies highlight here too.
  const { data, isLoading } = useQuery({
    queryKey: ["suggestions"],
    queryFn: () => api.get("/suggestions"),
    enabled: !!user,
    refetchInterval: user?.role === "client" ? 120000 : false,
  });
  const suggestions = data?.suggestions || [];
  const statuses = data?.statuses || Object.keys(STATUS_STYLE);
  const types = data?.types || ["Suggestion", "Requirement"];
  const priorities = data?.priorities || ["Low", "Medium", "High"];

  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [search, setSearch] = useState("");

  const clients = useMemo(() => [...new Set(suggestions.map((s) => s.client_name))].sort(), [suggestions]);
  const counts = useMemo(() => suggestions.reduce((acc, s) => ((acc[s.status] = (acc[s.status] || 0) + 1), acc), {}), [suggestions]);
  const filtered = suggestions.filter((s) => {
    if (statusFilter && s.status !== statusFilter) return false;
    if (typeFilter && s.type !== typeFilter) return false;
    if (clientFilter && s.client_name !== clientFilter) return false;
    if (search) {
      const hay = `#${s.number} ${s.title} ${s.description} ${s.project} ${s.client_name} ${s.created_by}`.toLowerCase();
      if (!hay.includes(search.toLowerCase())) return false;
    }
    return true;
  });

  const setSuggestion = (updated) =>
    qc.setQueryData(["suggestions"], (old) => old && { ...old, suggestions: old.suggestions.map((s) => (s.id === updated.id ? updated : s)) });

  // ---- client: add / edit form ----
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [images, setImages] = useState([]); // new File objects, uploaded on submit
  const [saving, setSaving] = useState(false);
  const editing = editingId ? suggestions.find((s) => s.id === editingId) : null;
  const existingImages = editing?.attachments || [];
  function openNew() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setImages([]);
    setFormOpen(true);
  }
  function openEdit(s) {
    setEditingId(s.id);
    setForm({ type: s.type, title: s.title, description: s.description, project: s.project, priority: s.priority });
    setImages([]);
    setFormOpen(true);
  }
  /** Adds picked or pasted files, skipping non-images / oversized ones and anything over the limit. */
  function addImages(fileList) {
    const files = [...fileList].map(nameFile);
    const bad = files.find((f) => !IMAGE_TYPES.includes(f.type));
    if (bad) toast.error(`"${bad.name}" isn't an image — attach JPG, PNG, GIF or WebP files.`);
    const big = files.find((f) => IMAGE_TYPES.includes(f.type) && f.size > MAX_IMAGE_BYTES);
    if (big) toast.error(`"${big.name}" is larger than 10 MB.`);
    const ok = files.filter((f) => IMAGE_TYPES.includes(f.type) && f.size <= MAX_IMAGE_BYTES);
    setImages((cur) => {
      const room = MAX_IMAGES - existingImages.length - cur.length;
      if (ok.length > room) toast.error(`At most ${MAX_IMAGES} images per suggestion.`);
      return [...cur, ...ok.slice(0, Math.max(0, room))];
    });
  }
  function onPasteImages(e) {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return; // plain text paste carries on as normal
    e.preventDefault();
    addImages(files);
  }
  async function submitForm() {
    if (!form.title.trim()) return toast.error("Title is required.");
    setSaving(true);
    try {
      const fd = new FormData();
      for (const [k, v] of Object.entries(form)) fd.append(k, v);
      for (const f of images) fd.append("images", f);
      const res = editingId ? await api.put(`/suggestions/${editingId}`, fd) : await api.post("/suggestions", fd);
      setFormOpen(false);
      qc.invalidateQueries({ queryKey: ["suggestions"] });
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }

  // ---- detail modal (both roles) ----
  const [openId, setOpenId] = useState(null);
  const open = suggestions.find((s) => s.id === openId) || null;
  const [noteText, setNoteText] = useState("");
  const [busy, setBusy] = useState(false);
  function openDetail(s) {
    setOpenId(s.id);
    setNoteText("");
    // Opening it reads the latest admin reply / status change (client only) — clear its highlight and the nav badge.
    if (s.unread_update) {
      setSuggestion({ ...s, unread_update: null });
      api.post(`/suggestions/${s.id}/seen`).then(() => qc.invalidateQueries({ queryKey: ["suggestions-unread"] })).catch(() => {});
    }
  }
  async function run(fn, fallback) {
    setBusy(true);
    try {
      const res = await fn();
      if (res.suggestion) setSuggestion(res.suggestion);
      toast.success(res.message);
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : fallback);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const changeStatus = (status) => run(() => api.patch(`/suggestions/${open.id}/status`, { status }), "Failed to change status.");
  async function addNote() {
    if (!noteText.trim()) return;
    if (await run(() => api.post(`/suggestions/${open.id}/notes`, { text: noteText }), "Failed to add note.")) setNoteText("");
  }
  const deleteNote = (noteId) => run(() => api.delete(`/suggestions/${open.id}/notes/${noteId}`), "Failed to delete note.");
  const removeImage = (sid, attId) => run(() => api.delete(`/suggestions/${sid}/attachments/${attId}`), "Failed to remove image.");
  const [preview, setPreview] = useState(null); // { src, title } for the lightbox

  const [deleteTarget, setDeleteTarget] = useState(null);
  async function confirmDelete() {
    try {
      const res = await api.delete(`/suggestions/${deleteTarget.id}`);
      if (openId === deleteTarget.id) setOpenId(null);
      setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ["suggestions"] });
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete.");
    }
  }

  const canClientChange = (s) => !isAdmin && s.status === "New";
  const colSpan = isAdmin ? 9 : 8;

  return (
    <AppLayout allow={["admin", "client"]}>
      <PageHero
        theme="navy"
        icon="bi-lightbulb-fill"
        title="Suggestions / Requirements"
        meta={isAdmin ? `${suggestions.length} from ${clients.length} client(s)` : `${suggestions.length} raised`}
        right={
          !isAdmin && (
            <button className="btn btn-sm btn-warning" onClick={openNew}>
              <i className="bi bi-plus-lg" /> New Suggestion / Requirement
            </button>
          )
        }
      />

      <div className="stats-bar">
        <StatPill num={suggestions.length} label="All" active={statusFilter === ""} onClick={() => setStatusFilter("")} />
        {statuses.map((st) => (
          <StatPill key={st} num={counts[st] || 0} label={st} active={statusFilter === st} onClick={() => setStatusFilter(st)} />
        ))}
      </div>

      <div className="filter-bar d-flex flex-wrap gap-2">
        <input className="form-control" style={{ maxWidth: 260 }} placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="form-select" style={{ maxWidth: 180 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">All types</option>
          {types.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        {isAdmin && (
          <select className="form-select" style={{ maxWidth: 220 }} value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <span className="ms-auto align-self-center text-muted small text-nowrap">{filtered.length} shown</span>
      </div>

      <div className="table-wrap">
        <table className="table table-sm table-hover mb-0 log-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Type</th>
              <th>Title</th>
              {isAdmin && <th>Client</th>}
              <th>Project</th>
              <th>Priority</th>
              <th>Status</th>
              <th>Raised</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.id} style={{ cursor: "pointer", ...(s.unread_update ? { background: "#eef4ff", fontWeight: 500 } : {}) }} onClick={() => openDetail(s)}>
                <td className="text-muted">#{s.number}</td>
                <td><TypePill type={s.type} /></td>
                <td className="fw-semibold">
                  {s.title}
                  {s.unread_update && (
                    <span className="badge bg-danger ms-2">
                      {s.unread_update === "status" ? (
                        <><i className="bi bi-arrow-repeat" /> Status updated</>
                      ) : (
                        <><i className="bi bi-reply-fill" /> New reply</>
                      )}
                    </span>
                  )}
                </td>
                {isAdmin && <td>{s.client_name}</td>}
                <td>{s.project || "—"}</td>
                <td className={PRIORITY_CLS[s.priority]}>{s.priority}</td>
                <td><StatusPill status={s.status} /></td>
                <td className="text-nowrap">
                  {fmtDate(s.created_at)}
                  <div className="small text-muted">{s.created_by}</div>
                </td>
                <td>{s.notes.length ? <span><i className="bi bi-chat-left-text" /> {s.notes.length}</span> : "—"}</td>
              </tr>
            ))}
            {!isLoading && filtered.length === 0 && (
              <tr>
                <td colSpan={colSpan} className="text-center text-muted py-4">
                  {suggestions.length
                    ? "Nothing matches these filters."
                    : isAdmin
                      ? "No suggestions or requirements from clients yet."
                      : "You haven't raised anything yet. Use \"New Suggestion / Requirement\" to share one with us."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Client: add / edit */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingId ? "Edit Suggestion / Requirement" : "New Suggestion / Requirement"}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setFormOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={submitForm} disabled={saving}>
              {saving && <span className="spinner-border spinner-border-sm me-1" />}
              {editingId ? "Save" : "Submit"}
            </button>
          </>
        }
      >
        {/* Pasting a screenshot anywhere in the form attaches it. */}
        <div onPaste={onPasteImages}>
        <div className="row g-2 mb-2">
          <div className="col-6">
            <label className="form-label">Type</label>
            <select className="form-select" value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}>
              {types.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="col-6">
            <label className="form-label">Priority</label>
            <select className="form-select" value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}>
              {priorities.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
        </div>
        <label className="form-label">Project (optional)</label>
        <select className="form-select mb-2" value={form.project} onChange={(e) => setForm((f) => ({ ...f, project: e.target.value }))}>
          <option value="">— General / not project-specific —</option>
          {(data?.projects || []).map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <label className="form-label">Title</label>
        <input className="form-control mb-2" maxLength={200} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
        <label className="form-label">Details</label>
        <textarea className="form-control" rows={6} maxLength={5000} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />

        <div className="d-flex align-items-center justify-content-between mt-3 mb-1">
          <label className="form-label mb-0">
            Images (optional) <span className="text-muted small">{existingImages.length + images.length} / {MAX_IMAGES}</span>
          </label>
          <label className={`btn btn-sm btn-outline-primary mb-0${existingImages.length + images.length >= MAX_IMAGES ? " disabled" : ""}`}>
            <i className="bi bi-image" /> Add images
            <input
              type="file"
              hidden
              multiple
              accept={IMAGE_TYPES.join(",")}
              onChange={(e) => {
                addImages(e.target.files || []);
                e.target.value = "";
              }}
            />
          </label>
        </div>
        <div className="small text-muted mb-2">JPG, PNG, GIF or WebP, up to 10 MB each. You can also paste a screenshot (Ctrl+V).</div>
        {(existingImages.length > 0 || images.length > 0) && (
          <div className="issue-att-grid">
            {existingImages.map((a) => (
              <AttachmentTile
                key={a.id}
                name={a.name}
                type="image"
                meta={fmtSize(a.size)}
                url={`${API_URL}${a.url}`}
                onPreview={setPreview}
                onRemove={() => removeImage(editing.id, a.id)}
              />
            ))}
            {images.map((f, i) => (
              <PendingTile key={`${f.name}-${i}`} file={f} onRemove={() => setImages((cur) => cur.filter((_, j) => j !== i))} />
            ))}
          </div>
        )}
        </div>
      </Modal>

      {/* Detail + notes thread */}
      <Modal open={!!open} onClose={() => setOpenId(null)} title={open ? `${open.type} #${open.number}` : ""} maxWidth={720}>
        {open && (
          <>
            <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
              <TypePill type={open.type} />
              <StatusPill status={open.status} />
              <span className={`small ${PRIORITY_CLS[open.priority]}`}>{open.priority} priority</span>
            </div>
            <h5 className="mb-1">{open.title}</h5>
            <div className="small text-muted mb-2">
              {isAdmin && <><strong>{open.client_name}</strong> · </>}
              {open.project ? <>Project: {open.project} · </> : null}
              Raised by {open.created_by} on {fmtDateTime(open.created_at)}
            </div>
            <div className="border rounded p-2 mb-3 bg-light" style={{ whiteSpace: "pre-wrap" }}>
              {open.description || <span className="text-muted">No details given.</span>}
            </div>
            {open.attachments.length > 0 && (
              <div className="mb-3">
                <div className="fw-semibold mb-2"><i className="bi bi-images" /> Images ({open.attachments.length})</div>
                <div className="issue-att-grid">
                  {open.attachments.map((a) => (
                    <AttachmentTile
                      key={a.id}
                      name={a.name}
                      type="image"
                      meta={fmtSize(a.size)}
                      url={`${API_URL}${a.url}`}
                      onPreview={setPreview}
                      onRemove={canWrite && (isAdmin || open.status === "New") ? () => removeImage(open.id, a.id) : null}
                    />
                  ))}
                </div>
              </div>
            )}

            {isAdmin ? (
              <div className="d-flex align-items-center gap-2 mb-3">
                <label className="form-label mb-0 fw-semibold">Status</label>
                <select className="form-select form-select-sm" style={{ maxWidth: 200 }} value={open.status} disabled={busy || !canWrite} onChange={(e) => changeStatus(e.target.value)}>
                  {statuses.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
                {open.status_updated_at && (
                  <span className="small text-muted">by {open.status_updated_by}, {fmtDateTime(open.status_updated_at)}</span>
                )}
              </div>
            ) : (
              canClientChange(open) && (
                <div className="d-flex gap-2 mb-3">
                  <button className="btn btn-sm btn-outline-primary" onClick={() => { setOpenId(null); openEdit(open); }}>
                    <i className="bi bi-pencil" /> Edit
                  </button>
                  <button className="btn btn-sm btn-outline-danger" onClick={() => setDeleteTarget(open)}>
                    <i className="bi bi-x-lg" /> Withdraw
                  </button>
                </div>
              )
            )}

            <div className="fw-semibold mb-2"><i className="bi bi-chat-left-text" /> Notes</div>
            <div className="d-flex flex-column gap-2 mb-2" style={{ maxHeight: 320, overflowY: "auto" }}>
              {open.notes.length === 0 && <div className="text-muted small">No notes yet.</div>}
              {open.notes.map((n) => {
                const ours = n.by_role === "admin";
                return (
                  <div
                    key={n.id}
                    className="rounded p-2"
                    style={{ background: ours ? "#eef4ff" : "#f6f6f6", borderLeft: `3px solid ${ours ? "#0d6efd" : "#adb5bd"}` }}
                  >
                    <div className="d-flex justify-content-between small text-muted mb-1">
                      <span>
                        <strong className="text-body">{n.by_user}</strong>
                        {isAdmin ? (ours ? " (admin)" : " (client)") : ""} · {fmtDateTime(n.at)}
                      </span>
                      {isAdmin && canWrite && (
                        <button className="btn btn-link btn-sm p-0 text-danger" title="Delete note" disabled={busy} onClick={() => deleteNote(n.id)}>
                          <i className="bi bi-trash" />
                        </button>
                      )}
                    </div>
                    <div style={{ whiteSpace: "pre-wrap" }}>{n.text}</div>
                  </div>
                );
              })}
            </div>
            {canWrite && <>
            <textarea
              className="form-control mb-2"
              rows={3}
              maxLength={5000}
              placeholder={isAdmin ? "Reply to the client…" : "Add a follow-up note…"}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
            />
            <div className="d-flex justify-content-between">
              {isAdmin ? (
                <button className="btn btn-sm btn-outline-danger" onClick={() => setDeleteTarget(open)}>
                  <i className="bi bi-trash" /> Delete
                </button>
              ) : <span />}
              <button className="btn btn-primary btn-sm" disabled={busy || !noteText.trim()} onClick={addNote}>
                <i className="bi bi-send" /> {isAdmin ? "Send Reply" : "Add Note"}
              </button>
            </div>
            </>}
          </>
        )}
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title={isAdmin ? "Delete" : "Withdraw"}
        theme="danger"
        aboveModals
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={confirmDelete}>{isAdmin ? "Delete" : "Withdraw"}</button>
          </>
        }
      >
        <p className="mb-0">
          {isAdmin ? "Delete" : "Withdraw"} {deleteTarget?.type.toLowerCase()} #{deleteTarget?.number} &quot;{deleteTarget?.title}&quot;? This cannot be undone.
        </p>
      </Modal>

      <ImageLightboxModal open={!!preview} src={preview?.src} title={preview?.title} onClose={() => setPreview(null)} />
    </AppLayout>
  );
}
