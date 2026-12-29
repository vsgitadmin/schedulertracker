"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import ClientHolidayMarquee from "../../components/ClientHolidayMarquee";
import HolidayInfoModal from "../../components/HolidayInfoModal";
import Modal from "../../components/Modal";
import PageHero from "../../components/PageHero";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import { useToast } from "../../lib/ToastContext";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HOLIDAY_TYPES = ["General Holiday", "Flexible Holiday", "Zonal Holiday"];
const TYPE_BADGE = { "General Holiday": "bg-success", "Flexible Holiday": "bg-warning text-dark", "Zonal Holiday": "bg-info text-dark" };
const EMPTY_FORM = { date: "", day: "", name: "", type: "General Holiday", department_ids: [], zonal_team_ids: [] };
const NO_FILTERS = { search: "", type: "", department: "" };
// Filled in by the server (services/holidayMessages.js).
const PLACEHOLDERS = [
  ["{holiday}", "holiday name"],
  ["{date}", "date"],
  ["{day}", "weekday"],
  ["{next_day}", "next working day, e.g. 12-28-2026 (Monday); skips Saturdays, Sundays and holidays"],
  ["{teams}", "the zonal teams, e.g. Team A & Team B"],
  ["{jobs}", "the client's affected jobs, e.g. \"Job A & Job B jobs\""],
];
const CURRENT_YEAR = String(new Date().getFullYear());

/** "YYYY-MM-DD" → "MM-DD-YYYY" (American order). */
function fmtUsDate(date) {
  const m = String(date || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}-${m[3]}-${m[1]}` : date;
}

/** Weekday name for a "YYYY-MM-DD" string (UTC, so the day never shifts by time zone). */
function weekdayOf(date) {
  const m = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] : "";
}

/** Holiday calendar — every signed-in user can view; only admins add, edit and delete. */
export default function HolidaysPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  // Clients see #, Date, Day, Holiday and the zonal team names — no leave type or departments.
  const isStaff = user?.role !== "client";

  const [year, setYear] = useState(CURRENT_YEAR);
  const { data, isLoading } = useQuery({ queryKey: ["holidays", year], queryFn: () => api.get("/holidays", { year }) });
  const holidays = data?.holidays || [];
  const years = [...new Set([...(data?.years || []), CURRENT_YEAR, year])].sort();

  const today = new Date().toISOString().slice(0, 10);
  const nextHoliday = holidays.find((h) => h.date >= today);

  // Staff-only filters. The departments offered are those on the year's holidays (GET /departments is admin-only).
  const [filters, setFilters] = useState(NO_FILTERS);
  const setFilter = (key, value) => setFilters((f) => ({ ...f, [key]: value }));
  const filtering = isStaff && Object.values(filters).some((v) => v.trim());
  const departmentOptions = [...new Set([...holidays.flatMap((h) => (h.teams || []).map((t) => t.department || t.name)), filters.department])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const search = filters.search.trim().toLowerCase();
  const shown = !filtering ? holidays : holidays.filter((h) =>
    (!search || h.name.toLowerCase().includes(search)) &&
    (!filters.type || h.type === filters.type) &&
    (!filters.department || h.teams?.some((t) => (t.department || t.name) === filters.department))
  );

  // Departments and zonal teams for the admin form (GET /departments is admin-only).
  const { data: deptData } = useQuery({ queryKey: ["departments"], queryFn: () => api.get("/departments"), enabled: isAdmin });
  // One row per department, together with the zonal team linked to it (one-to-one, set on the
  // Departments page); zonal teams without a department get a row of their own.
  const allLinks = deptData?.departments || [];
  const linkRows = allLinks
    .filter((d) => d.kind !== "zonal" || !d.linked_id)
    .map((d) => {
      if (d.kind === "zonal") return { id: d._id, name: d.name, team: "", departmentId: null, zonalId: d._id };
      const team = allLinks.find((z) => z._id === d.linked_id);
      return { id: d._id, name: d.name, team: team?.name || "", departmentId: d._id, zonalId: team?._id || null };
    });
  const isRowChecked = (r) => form.department_ids.includes(r.departmentId) || form.zonal_team_ids.includes(r.zonalId);
  // Ticking a row links both its department and its zonal team.
  function toggleRow(row) {
    const on = !isRowChecked(row);
    const apply = (ids, id) => (id ? [...ids.filter((x) => x !== id), ...(on ? [id] : [])] : ids);
    setForm((f) => ({ ...f, department_ids: apply(f.department_ids, row.departmentId), zonal_team_ids: apply(f.zonal_team_ids, row.zonalId) }));
  }

  // editingId: null = modal closed, "" = adding, otherwise the holiday's _id.
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  function openAdd() {
    setForm(EMPTY_FORM);
    setEditingId("");
  }
  function openEdit(h) {
    setForm({ date: h.date, day: h.day, name: h.name, type: h.type || "General Holiday", department_ids: h.department_ids || [], zonal_team_ids: h.zonal_team_ids || [] });
    setEditingId(h._id);
  }
  // Picking a date fills in its weekday; the admin can still overwrite it.
  function setDate(date) {
    setForm((f) => ({ ...f, date, day: weekdayOf(date) || f.day }));
  }

  async function submit() {
    if (!form.date || !form.name.trim()) {
      toast.error("Date and holiday name are required.");
      return;
    }
    setSaving(true);
    try {
      const res = editingId ? await api.put(`/holidays/${editingId}`, form) : await api.post("/holidays", form);
      setEditingId(null);
      qc.invalidateQueries({ queryKey: ["holidays"] });
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save holiday.");
    } finally {
      setSaving(false);
    }
  }

  const [infoTarget, setInfoTarget] = useState(null); // the holiday whose teams / projects are shown, or null

  const [deleteTarget, setDeleteTarget] = useState(null);
  async function confirmDelete() {
    try {
      const res = await api.delete(`/holidays/${deleteTarget._id}`);
      setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ["holidays"] });
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete holiday.");
    }
  }

  // Client Holiday Notice wording per leave type. messages: null = modal closed.
  const [messages, setMessages] = useState(null);
  const [defaultMessages, setDefaultMessages] = useState({});
  async function openMessages() {
    try {
      const res = await api.get("/holidays/messages");
      setDefaultMessages(res.defaults);
      setMessages(res.messages);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to load notice messages.");
    }
  }
  async function saveMessages() {
    setSaving(true);
    try {
      const res = await api.put("/holidays/messages", { messages });
      setMessages(null);
      toast.success(res.message);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save notice messages.");
    } finally {
      setSaving(false);
    }
  }

  const colCount = 6 + (isStaff ? 1 : 0) + (isAdmin ? 1 : 0);

  return (
    <AppLayout clientAllowed>
      <PageHero
        theme="emerald"
        icon="bi-calendar-heart-fill"
        title="Holiday Calendar"
        meta={`${filtering ? `${shown.length} of ` : ""}${holidays.length} holiday${holidays.length === 1 ? "" : "s"} in ${year}`}
        right={
          isAdmin && (
            <div className="d-flex gap-2">
              <button className="btn btn-sm btn-outline-secondary" onClick={openMessages}>
                <i className="bi bi-megaphone-fill" /> Notice Messages
              </button>
              <button className="btn btn-sm btn-warning" onClick={openAdd}>
                <i className="bi bi-plus-lg" /> Add Holiday
              </button>
            </div>
          )
        }
      />

      {user?.role === "client" && <ClientHolidayMarquee />}

      <div className="filter-bar d-flex flex-wrap gap-3 align-items-center">
        <label className="form-label mb-0 small text-muted">Year</label>
        <select className="form-select" style={{ maxWidth: 140 }} value={year} onChange={(e) => setYear(e.target.value)}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        {isStaff && (
          <>
            <select className="form-select" style={{ maxWidth: 190 }} aria-label="Leave type" value={filters.type} onChange={(e) => setFilter("type", e.target.value)}>
              <option value="">All leave types</option>
              {HOLIDAY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="form-select" style={{ maxWidth: 240 }} aria-label="Department / Zonal Team" value={filters.department} onChange={(e) => setFilter("department", e.target.value)}>
              <option value="">All departments</option>
              {departmentOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <input type="search" className="form-control" style={{ maxWidth: 220 }} aria-label="Search holiday name" placeholder="Search holiday…" value={filters.search} onChange={(e) => setFilter("search", e.target.value)} />
            {filtering && (
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setFilters(NO_FILTERS)}>
                <i className="bi bi-x-lg" /> Clear
              </button>
            )}
          </>
        )}
        {nextHoliday && (
          <span className="ms-auto small text-nowrap">
            <i className="bi bi-calendar-event" /> Next: <strong>{nextHoliday.name}</strong> — {fmtUsDate(nextHoliday.date)} ({nextHoliday.day})
          </span>
        )}
      </div>

      <div className="table-wrap theme-emerald">
        <table className="table table-sm mb-0 log-table">
          <thead>
            <tr>
              <th style={{ width: 60 }}>#</th>
              <th>Date</th>
              <th>Day</th>
              <th>Holiday</th>
              {isStaff && <th>Leave Type</th>}
              <th>Teams on Holiday</th>
              <th className="text-center" style={{ width: 70 }} title="Teams and projects">#</th>
              {isAdmin && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((h, i) => {
              const past = h.date < today;
              return (
                <tr key={h._id} className={past ? "text-muted" : undefined} style={h === nextHoliday ? { fontWeight: 600 } : undefined}>
                  <td>{i + 1}</td>
                  <td className="text-nowrap">{fmtUsDate(h.date)}</td>
                  <td>{h.day}</td>
                  <td className="fw-semibold">{h.name}</td>
                  {isStaff && (
                    <td>
                      <span className={`badge ${TYPE_BADGE[h.type] || "bg-secondary"}`}>{h.type}</span>
                    </td>
                  )}
                  <td>
                    {!h.teams?.length && <span className="text-muted">—</span>}
                    {isStaff
                      ? h.teams?.map((t) => <div key={t.id}><span className="fw-semibold">{t.name}</span>{t.department && ` – ${t.department}`}</div>)
                      : h.teams?.join(", ")}
                  </td>
                  <td className="text-center">
                    <button type="button" className="btn btn-sm btn-outline-secondary" title="Teams and projects on this day" aria-label={`Teams and projects on ${h.name}`} onClick={() => setInfoTarget(h)}>
                      <i className="bi bi-eye" />
                    </button>
                  </td>
                  {isAdmin && (
                    <td>
                      <button className="btn btn-sm btn-outline-primary" title="Edit" onClick={() => openEdit(h)}><i className="bi bi-pencil" /></button>
                      <button className="btn btn-sm btn-outline-danger ms-1" title="Delete" onClick={() => setDeleteTarget(h)}><i className="bi bi-trash" /></button>
                    </td>
                  )}
                </tr>
              );
            })}
            {!isLoading && shown.length === 0 && (
              <tr>
                <td colSpan={colCount} className="text-center text-muted py-3">
                  {holidays.length > 0 ? "No holidays match these filters." : <>No holidays listed for {year}.{isAdmin && " Add one to get started."}</>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <HolidayInfoModal holiday={infoTarget} dateText={fmtUsDate(infoTarget?.date)} isAdmin={isAdmin} onClose={() => setInfoTarget(null)} />

      {isAdmin && (
        <>
          <Modal
            open={editingId !== null}
            onClose={() => setEditingId(null)}
            title={editingId ? "Edit Holiday" : "Add Holiday"}
            footer={
              <>
                <button className="btn btn-secondary" onClick={() => setEditingId(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={submit} disabled={saving}>{editingId ? "Save" : "Add"}</button>
              </>
            }
          >
            <label className="form-label">Date</label>
            <input type="date" className="form-control mb-2" autoFocus value={form.date} onChange={(e) => setDate(e.target.value)} />
            <label className="form-label">Day</label>
            <select className="form-select mb-2" value={form.day} onChange={(e) => setForm((f) => ({ ...f, day: e.target.value }))}>
              <option value="">— Select —</option>
              {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <label className="form-label">Holiday Name</label>
            <input className="form-control" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Christmas Day" />
            <label className="form-label mt-2">Leave Type</label>
            <select className="form-select" value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}>
              {HOLIDAY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            {form.type === "General Holiday" ? (
              <div className="small text-muted mt-2">Applies to all departments.</div>
            ) : (
              <div className="mt-2 border rounded p-2">
                <div className="fw-semibold mb-1">Department (Zonal Team)</div>
                {linkRows.length ? (
                  <div style={{ maxHeight: 200, overflowY: "auto" }}>
                    {linkRows.map((r) => (
                      <div className="form-check" key={r.id}>
                        <input className="form-check-input" type="checkbox" id={`hl-${r.id}`} checked={isRowChecked(r)} onChange={() => toggleRow(r)} />
                        <label className="form-check-label" htmlFor={`hl-${r.id}`}>{r.name}{r.team && <span className="text-muted"> ({r.team})</span>}</label>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="small text-muted">No departments yet — <a href="/departments">create one</a>.</div>
                )}
                <div className="small text-muted mt-1">
                  Clients see the zonal team name (in brackets), not the department.
                  {form.type === "Zonal Holiday" && <> Submissions led or created by the selected departments&apos; users are shown as &quot;team on leave&quot;.</>}
                </div>
              </div>
            )}
          </Modal>

          <Modal
            open={!!messages}
            onClose={() => setMessages(null)}
            title="Client Notice Messages"
            maxWidth={680}
            footer={
              <>
                <button className="btn btn-secondary" onClick={() => setMessages(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveMessages} disabled={saving}>Save</button>
              </>
            }
          >
            <p className="small text-muted">
              Shown to clients in the Holiday Notice, after the holiday&apos;s date and name. These are filled in for each holiday and client:
              {PLACEHOLDERS.map(([key, hint]) => <span key={key} className="d-block"><code>{key}</code> – {hint}</span>)}
            </p>
            {HOLIDAY_TYPES.map((t, i) => (
              <div key={t} className="mb-3">
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <label className="form-label mb-0" htmlFor={`hm-${i}`}><span className={`badge ${TYPE_BADGE[t]}`}>{t}</span></label>
                  {messages?.[t] !== defaultMessages[t] && (
                    <button type="button" className="btn btn-sm btn-link p-0" onClick={() => setMessages((m) => ({ ...m, [t]: defaultMessages[t] }))}>Use default</button>
                  )}
                </div>
                <textarea id={`hm-${i}`} className="form-control" rows={3} maxLength={500} value={messages?.[t] || ""} onChange={(e) => setMessages((m) => ({ ...m, [t]: e.target.value }))} />
              </div>
            ))}
          </Modal>

          <Modal
            open={!!deleteTarget}
            onClose={() => setDeleteTarget(null)}
            title="Delete Holiday"
            theme="danger"
            footer={
              <>
                <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button className="btn btn-danger" onClick={confirmDelete}>Delete</button>
              </>
            }
          >
            <p className="mb-0">Delete &quot;{deleteTarget?.name}&quot; ({fmtUsDate(deleteTarget?.date)})? This cannot be undone.</p>
          </Modal>
        </>
      )}
    </AppLayout>
  );
}
