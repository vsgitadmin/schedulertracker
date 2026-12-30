"use client";
import { SkeletonTableRows } from "./Skeleton";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/AuthContext";
import { api, ApiError } from "../lib/api";
import { canEditRecord, percentageLockReason } from "../lib/recordEditAccess";
import {
  useRecordsQuery,
  useDashboardConfig,
  useAddRecord,
  useUpdateRecord,
  useDeleteRecord,
  useToggleField,
  useQaqcToggle,
} from "../hooks/useRecords";
import SearchableDropdown from "./SearchableDropdown";
import { JOB_HOLD_NOTICE, JOB_CANCELLED_NOTICE, PROJECT_COMPLETED_NOTICE } from "./ProjectStatusCard";
import MultiSelectDropdown from "./MultiSelectDropdown";
import OfaLinkPicker from "./OfaLinkPicker";
import DirectFabField from "./DirectFabField";
import { TentativeDateField, TentativeCell, rowClass } from "./TentativeDate";
import PercentageCell from "./PercentageCell";
import SwitchToggle from "./SwitchToggle";
import StatusBadge from "./StatusBadge";
import Modal from "./Modal";
import HoldAttachmentModal from "./HoldAttachmentModal";
import HoldViewModal from "./HoldViewModal";
import RecordInfoModal from "./RecordInfoModal";
import ClientProjectCards from "./ClientProjectCards";
import ClientHolidayMarquee from "./ClientHolidayMarquee";
import TeamHolidayWarning from "./TeamHolidayWarning";
import DailyPopup from "./DailyPopup";
import BirthdayPopup from "./BirthdayPopup";
import { useToast } from "../lib/ToastContext";
import { requiresBfa } from "../lib/bfa";
import { linkNeedsBfa, linkRequired } from "../lib/projectLifecycle";
import StickyTableWrap from "./StickyTableWrap";
import RfiMarkupWorkspace from "./RfiMarkupWorkspace";
import { useClientPortal } from "../hooks/useClientPortal";
import { CLIENT_RFI_MARKUP, rfiTypePrefix } from "../lib/markupKinds";
import { isAdminView, isReviewer } from "../lib/roles";

const SUBMISSION_TYPES = ["OFA", "FAB", "REAPPROVAL", "REVISION", "FOR REVIEW", "FIELD USE"];
const STEEL_TYPES = [
  "Main Steel",
  "Misc Steel",
  "Main & Misc Steel",
  "Main Steel - CO",
  "Misc. Steel - CO",
  "Main & Misc. Steel - CO",
];
// Billable/Invoice Released are intentionally not part of the Add form — a new
// record always starts as "No" for both (server-side default); they're only
// ever set afterward from the Edit form, which builds its own explicit object
// (see openEdit()) rather than spreading this base, so leaving them out here
// only affects the Add flow.
// Records table filter bar — keys map to the f_* query params GET /api/records
// reads. Each holds an array of selected values (empty = any), sent as JSON.
const EMPTY_FILTERS = { project: [], client: [], type: [], status: [], steel_type: [], qaqc: [], billable: [], invoice_released: [], tentative: [] };
// Status filter matches the row's tag prefix server-side ("completed" covers
// "completed_overdue"; "duesoon" covers DUE TODAY as well).
const STATUS_FILTERS = [
  ["overdue", "Overdue"],
  ["duesoon", "Due Today / Soon"],
  ["ontrack", "On Track"],
  ["hold", "On Hold"],
  ["completed", "Completed"],
  ["nodue", "No Due Date"],
];
// Every records-table column header that sorts on click — [sort key, label].
const SORT_COLUMNS = [
  ["project", "Project"],
  ["submission", "Submission"],
  ["client", "Client"],
  ["type", "Type"],
  ["team", "Team"],
  ["sub_date", "Sub Date"],
  ["due_date", "Due Date"],
  ["tentative", "Ten. Date"],
  ["remarks", "Remarks"],
  ["status", "Status"],
  ["steel_type", "Type of Submission"],
  ["percentage", "%"],
  ["qaqc", "QA Done"],
  ["billable", "Billable"],
  ["invoice_released", "Invoice"],
];
const EMPTY_FORM = { project: "", submission_name: "", client: "", team: "", submission_type: "", steel_type: "", sub_date: "", due_date: "", tentative_date: false, remarks: "", status_override: "", percentage: 0, billable: "No", invoice_released: "", linked_ofa_ids: [], direct_fab: false };

/** Form state → FormData; linked_ofa_ids (an array) goes over as JSON. */
function toFormData(form) {
  const fd = new FormData();
  Object.entries(form).forEach(([k, v]) => fd.append(k, Array.isArray(v) ? JSON.stringify(v) : v ?? ""));
  return fd;
}

/** Changing the project or switching the type to OFA invalidates any linked OFAs; Direct Fab is for type FAB only. */
function withProject(f, project) {
  return project === f.project ? f : { ...f, project, linked_ofa_ids: [] };
}
function withType(f, submission_type) {
  const next = { ...f, submission_type, direct_fab: submission_type === "FAB" && f.direct_fab };
  return submission_type === "OFA" ? { ...next, linked_ofa_ids: [] } : next;
}

/** yyyy-MM-dd in local time, matching what <input type="date"> expects. */
function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Internal columns and filters a client login doesn't get (the server leaves their values out too).
const STAFF_ONLY_COLUMNS = new Set(["team", "remarks", "percentage", "qaqc", "billable", "invoice_released"]);
// Table columns hidden from a client login: the internal ones, Client (every row is theirs),
// and Sub Date / Ten. Date / Type of Submission (a tentative date shows as "YTD" instead).
const CLIENT_HIDDEN_COLUMNS = new Set([...STAFF_ONLY_COLUMNS, "client", "sub_date", "tentative", "steel_type"]);

/** A date cell: "YTD" (yet to be decided) when the record's dates are only tentative. */
function DateCell({ record, value }) {
  if (!record.tentative_date) return value;
  return <span className="fw-semibold" title={value ? `Tentative: ${value}` : "Tentative date"}>YTD</span>;
}

/**
 * A submission's pending RFIs / clarifications in the Weekly Status report's short form —
 * "RFI#12 & #13", "RFI#4, CLR#2 & #3": the prefix is written on the first number of each
 * run of the same type; one with no number is listed by title. Each label opens its markup.
 */
function PendingRfiCell({ rfis, onOpen }) {
  if (!rfis?.length) return <span className="text-muted">—</span>;
  let lastPrefix = null;
  return rfis.map((rfi, i) => {
    const num = String(rfi.rfi_number || "").trim();
    let label = rfi.title;
    if (num) {
      const prefix = rfiTypePrefix(rfi); // "RFI", "CLR", "OTH" (type Other)…
      // Only a number gets the prefix ("3", "3A" → "OTH#3A"); text typed in the number
      // field ("OTH-3", "Mail Clarification#1") is kept as-is.
      const ownPrefix = !/^#?\d/.test(num);
      label = ownPrefix ? num : `${prefix === lastPrefix ? "" : prefix}#${num.replace(/^#/, "")}`;
      lastPrefix = ownPrefix ? null : prefix;
    }
    const sep = i === 0 ? "" : i === rfis.length - 1 ? " & " : ", ";
    return (
      <span key={rfi.id} className="text-nowrap">
        {sep}
        <button type="button" className="pending-rfi-link" title={`${rfi.type}: ${rfi.title} — view markup`} onClick={() => onOpen(rfi.id)}>
          {label}
        </button>
      </span>
    );
  });
}

/**
 * The single records dashboard, shared by every role — it used to be duplicated
 * across `/` (admin) and `/management` (management/team_lead/qaqc/user), driven
 * by a `variant` prop that just mirrored the route. The two were ~95% identical
 * (team-pill client toggle vs server-driven checkboxes + a `badgeTeam` display
 * flag being the only real differences, and the backend already branches purely
 * on session role regardless of which route called it), so both pages — and the
 * prop — were merged into this one component keyed entirely off `user.role`.
 */
export default function RecordsDashboard() {
  const { user } = useAuth();
  const toast = useToast();
  const canEdit = ["admin", "management", "team_lead"].includes(user.role);
  // Who can Edit/Delete a record is now the Settings page's per-user lists
  // (settingsService.canUpdateRecords/canDeleteRecords) instead of a shared
  // password — admins are always included server-side regardless of the list.
  const canEditRecords = !!user.can_update_records;
  const canDeleteRecords = !!user.can_delete_records;
  const canQaqc = ["admin", "qaqc"].includes(user.role);
  const canEditPercentage = ["admin", "management"].includes(user.role);
  const canEditBillable = ["admin", "management", "team_lead"].includes(user.role);
  const canEditInvoiceReleased = !!user.can_edit_invoice_released;
  const badgeTeam = !isAdminView(user);
  const isClient = user.role === "client"; // view only, without the internal columns
  const columns = isClient ? SORT_COLUMNS.filter(([key]) => !CLIENT_HIDDEN_COLUMNS.has(key)) : SORT_COLUMNS;

  const [meta, setMeta] = useState({ projects: [], clients: [] });
  const reloadMasterLists = () => api.get("/projects").then((d) => setMeta(d));
  useEffect(() => {
    reloadMasterLists();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Project → its client, from the Manage Projects & Clients page's
  // relationship (server/src/routes/projects.js's `projectDetails`) — lets
  // picking a project on the Add/Edit forms below auto-fill Client instead
  // of making the user pick it twice.
  const projectClientMap = useMemo(() => {
    const map = {};
    for (const p of meta.projectDetails || []) {
      if (p.client) map[p.name] = p.client;
    }
    return map;
  }, [meta.projectDetails]);

  // Project → job status (Active / Hold / Cancelled, set on the project page).
  const projectStatusMap = useMemo(() => {
    const map = {};
    for (const p of meta.projectDetails || []) map[p.name] = p.job_status || "active";
    return map;
  }, [meta.projectDetails]);

  const { data: config } = useDashboardConfig({});
  const [selectedTeams, setSelectedTeams] = useState(null);
  useEffect(() => {
    if (config && selectedTeams === null) setSelectedTeams(config.selectedTeams || []);
  }, [config, selectedTeams]);

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ col: "", dir: "asc" });
  const [dates, setDates] = useState([]);
  const [customRange, setCustomRange] = useState({ from: "", to: "" });
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const activeFilterCount = Object.values(filters).filter((v) => v.length).length;

  const queryParams = {
    ...Object.fromEntries(Object.entries(filters).map(([k, v]) => [`f_${k}`, v.length ? JSON.stringify(v) : ""])),
    page,
    search,
    teams: (selectedTeams || []).join(","),
    sort: sort.col,
    dir: sort.dir,
    dates: dates.join(","),
    date_from: customRange.from,
    date_to: customRange.to,
    badge_team: badgeTeam ? "1" : "0",
  };
  const { data, isFetching, refetch: refetchRecords } = useRecordsQuery(selectedTeams === null ? null : queryParams);
  const records = data?.records || [];

  // Client login: each submission's pending (unanswered) RFIs / clarifications, oldest
  // sent first like the Weekly Status report, from the portal data the project cards use.
  const { data: portal } = useClientPortal();
  const pendingRfisBySubmission = useMemo(() => {
    const map = new Map();
    const pending = (portal?.rfis || []).filter((r) => !r.answered).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    for (const rfi of pending) {
      for (const id of rfi.linked_submission_ids || []) {
        const key = String(id);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(rfi);
      }
    }
    return map;
  }, [portal]);
  const [markupRfiId, setMarkupRfiId] = useState(null);
  // Looked up by id, so an answer given inside the workspace shows once the data refetches.
  const markupRfi = (portal?.rfis || []).find((r) => r.id === markupRfiId) || null;

  // ── Add form ──────────────────────────────────────────
  const [addForm, setAddForm] = useState({ ...EMPTY_FORM, percentage: "", sub_date: todayISO(), due_date: todayISO(), team: user.role !== "admin" ? user.username : "" });
  const addMutation = useAddRecord();
  const addJobStatus = projectStatusMap[addForm.project] || "active";
  const pickableTeams = config?.recordTeams || config?.selectableTeams || [];
  const addProjectDetail = (meta.projectDetails || []).find((p) => p.name === addForm.project);
  const addJobReason = addProjectDetail?.job_status_reason || "";
  // A completed project only takes new records from an admin (adding one reopens it).
  const addProjectCompleted = !!addProjectDetail?.completed;
  const addBlockedCompleted = addProjectCompleted && user.role !== "admin";
  const [pendingHold, setPendingHold] = useState(null); // { mode: 'add'|'edit', note, file } queued from the hold modal
  const [holdModal, setHoldModal] = useState({ open: false, mode: null, recordId: null, initial: null });

  async function submitAdd(e) {
    e.preventDefault();
    if (addJobStatus === "cancelled") {
      toast.error(JOB_CANCELLED_NOTICE);
      return;
    }
    if (addBlockedCompleted) {
      toast.error(PROJECT_COMPLETED_NOTICE);
      return;
    }
    // Every non-OFA submission must follow up on at least one completed OFA
    // or Reapproval, unless its date is tentative or it's a Direct Fab (enforced server-side too — POST /api/records).
    if (linkRequired(addForm) && !addForm.linked_ofa_ids.length) {
      toast.error("Link at least one completed OFA or Reapproval of this project.");
      return;
    }
    if (addForm.status_override === "ON HOLD" && !pendingHold) {
      setHoldModal({ open: true, mode: "add", recordId: null, initial: null });
      return;
    }
    const fd = toFormData(addForm);
    if (pendingHold?.note) fd.append("onhold_note", pendingHold.note);
    if (pendingHold?.file) fd.append("onhold_file", pendingHold.file);
    try {
      const res = await addMutation.mutateAsync(fd);
      toast.success(res.message);
      setAddForm({ ...EMPTY_FORM, percentage: "", sub_date: todayISO(), due_date: todayISO(), team: addForm.team });
      setPendingHold(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to add record.");
    }
  }

  // ── Edit panel ────────────────────────────────────────
  const [editing, setEditing] = useState(null); // record being edited, or null
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  const updateMutation = useUpdateRecord();

  function openEdit(r) {
    setEditing(r);
    // The edit panel renders at the top of the page; bring it into view.
    window.scrollTo({ top: 0, behavior: "smooth" });
    // Must start locked to the record's current override (COMPLETED/ON HOLD),
    // matching the single option editStatusOptions offers for those cases
    // below — otherwise this stays "" (Auto) while the dropdown visually
    // shows "COMPLETED (locked)" (its only option), and submitting without
    // ever touching the field sends status_override="" to the server, which
    // recomputes the status live from the due date and silently un-completes
    // the record (e.g. just bumping its percentage).
    const upper = (r.status || "").toUpperCase();
    setEditForm({
      project: r.project,
      submission_name: r.submission_name,
      client: r.client,
      team: r.team,
      submission_type: r.submission_type,
      steel_type: r.steel_type,
      sub_date: r.sub_date_raw,
      due_date: r.due_date_raw,
      tentative_date: !!r.tentative_date,
      remarks: r.remarks,
      transmittal_number: r.transmittal_number || "",
      status_override: upper.startsWith("COMPLETED") ? "COMPLETED" : upper === "ON HOLD" ? "ON HOLD" : "",
      percentage: r.percentage ?? 0,
      billable: r.billable || "",
      invoice_released: r.invoice_released || "",
      bfa_received_date: r.bfa_received_date || "",
      linked_ofa_ids: r.linked_ofa_ids || [],
      direct_fab: !!r.direct_fab,
    });
    setPendingHold(null);
  }

  // Status-override option set depends on current status — ported from index.html's openEdit() JS.
  const editStatusOptions = useMemo(() => {
    if (!editing) return [];
    const upper = (editing.status || "").toUpperCase();
    if (upper.startsWith("COMPLETED")) {
      // Only an admin may reopen a completed record (server enforces it too):
      // "" goes back to the status auto-calculated from the due date.
      return user.role === "admin"
        ? [
            { value: "COMPLETED", label: "COMPLETED" },
            { value: "", label: "Reopen (Auto — recompute from due date)" },
          ]
        : [{ value: "COMPLETED", label: "COMPLETED (locked)" }];
    }
    if (upper === "ON HOLD") {
      return [
        { value: "ON HOLD", label: "ON HOLD" },
        { value: "__RELEASE__", label: "Release Hold (recompute status)" },
        { value: "COMPLETED", label: "Mark COMPLETED" },
      ];
    }
    return [
      { value: "", label: `Auto (${editing.status})` },
      { value: "COMPLETED", label: "Mark COMPLETED" },
      { value: "ON HOLD", label: "Put ON HOLD" },
    ];
  }, [editing, user.role]);

  function submitEditRequest(e) {
    e.preventDefault();
    if (editForm.status_override === "ON HOLD" && !pendingHold) {
      setHoldModal({ open: true, mode: "edit", recordId: editing.id, initial: { text: editing.hold_text, image_filename: editing.hold_image } });
      return;
    }
    confirmUpdate();
  }

  async function confirmUpdate() {
    const fd = toFormData(editForm);
    if (pendingHold?.note) fd.append("onhold_note", pendingHold.note);
    if (pendingHold?.file) fd.append("onhold_file", pendingHold.file);
    try {
      const res = await updateMutation.mutateAsync({ id: editing.id, formData: fd });
      toast.success(res.message);
      setEditing(null);
      setPendingHold(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update record.");
    }
  }

  // ── Delete ────────────────────────────────────────────
  const [deleteTarget, setDeleteTarget] = useState(null);
  const deleteMutation = useDeleteRecord();
  async function confirmDelete() {
    try {
      const res = await deleteMutation.mutateAsync({ id: deleteTarget.id });
      toast.success(res.message);
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete record.");
    }
  }

  // ── QC toggles ────────────────────────────────────────
  const toggleField = useToggleField();
  const toggleQaqc = useQaqcToggle();

  // Custom centered confirmation for QA Done / Billable / Invoice Released
  // (replaces the native confirm() popup) — { label, next, run } or null.
  const [pendingToggle, setPendingToggle] = useState(null);
  function requestToggleConfirm(label, next, run) {
    setPendingToggle({ label, next, run });
  }

  // ── Hold view / info modals ───────────────────────────
  const [holdView, setHoldView] = useState(null);
  const [infoView, setInfoView] = useState(null);

  function toggleTeam(t) {
    setSelectedTeams((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
    setPage(1);
  }

  function toggleSort(col) {
    setSort((prev) => (prev.col === col ? { col, dir: prev.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" }));
    setPage(1);
  }

  function toggleDate(d) {
    setDates((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
    if (customRange.from || customRange.to) setCustomRange({ from: "", to: "" });
    setPage(1);
  }

  function setCustomRangeValue(next) {
    setCustomRange(next);
    if (next.from || next.to) setDates([]);
    setPage(1);
  }

  function clearCustomRange() {
    setCustomRange({ from: "", to: "" });
    setPage(1);
  }

  function setFilter(key, value) {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  function clearFilters() {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  }

  // Why the Edit form's Percentage field is read-only (admin-set, or locked on the Percentage & Amount page), or null.
  const editPctLock = percentageLockReason(user, editing);

  return (
    <div>
      {user.birthday && <BirthdayPopup username={user.username} birthday={user.birthday} />}
      {!isClient && <DailyPopup username={user.username} role={user.role} />}

      {canEdit && (
        <div className="card-form">
          <div className="section-title"><i className="bi bi-plus-circle" /> Add New Record</div>
          <form onSubmit={submitAdd} className="row g-2 record-form">
            <div className="col-md-2">
              <label className="form-label small mb-1">Project <span className="text-danger">*</span></label>
              <SearchableDropdown
                value={addForm.project}
                onChange={(v) => setAddForm((f) => withProject(f, v))}
                onSelect={(v) => {
                  const client = projectClientMap[v];
                  if (client) setAddForm((f) => ({ ...f, client }));
                  if (projectStatusMap[v] === "hold") toast.info(JOB_HOLD_NOTICE, 6000);
                  else if (projectStatusMap[v] === "cancelled") toast.error(JOB_CANCELLED_NOTICE);
                }}
                options={meta.projects}
                placeholder="Project"
                required
              />
            </div>
            <div className="col-md-4">
              <label className="form-label small mb-1 d-block text-truncate">Submission Name <span className="text-danger">*</span> <span className="text-muted" style={{ fontSize: "0.7rem" }}>(Item#- Building Name- Seq/Phase- Main/Misc/Any other desc- CO#)</span></label>
              <input className="form-control" required value={addForm.submission_name} onChange={(e) => setAddForm((f) => ({ ...f, submission_name: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Client <span className="text-danger">*</span></label>
              <SearchableDropdown value={addForm.client} onChange={(v) => setAddForm((f) => ({ ...f, client: v }))} options={meta.clients} placeholder="Client" required />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Team <span className="text-danger">*</span></label>
              <SearchableDropdown value={addForm.team} onChange={(v) => setAddForm((f) => ({ ...f, team: v }))} options={config?.recordTeams || config?.selectableTeams || []} placeholder="Team" required />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Type <span className="text-danger">*</span></label>
              <select className="form-select" required value={addForm.submission_type} onChange={(e) => setAddForm((f) => withType(f, e.target.value))}>
                <option value="">Type…</option>
                {SUBMISSION_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Type of Submission</label>
              <select className="form-select" value={addForm.steel_type} onChange={(e) => setAddForm((f) => ({ ...f, steel_type: e.target.value }))}>
                <option value="">Type of Submission…</option>
                {STEEL_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Submission Date</label>
              <input type="date" className="form-control" value={addForm.sub_date} disabled={addForm.tentative_date} onChange={(e) => setAddForm((f) => ({ ...f, sub_date: e.target.value, due_date: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Due Date</label>
              <input type="date" className="form-control" placeholder="Due date (auto)" value={addForm.due_date} disabled={addForm.tentative_date} onChange={(e) => setAddForm((f) => ({ ...f, due_date: e.target.value }))} />
            </div>
            <TentativeDateField checked={addForm.tentative_date} onChange={(v) => setAddForm((f) => ({ ...f, tentative_date: v, ...(v ? { sub_date: "", due_date: "" } : {}) }))} />
            <div className="col-md-2">
              <label className="form-label small mb-1">Status</label>
              <select className="form-select" value={addForm.status_override} onChange={(e) => setAddForm((f) => ({ ...f, status_override: e.target.value }))}>
                <option value="">Auto</option>
                <option value="ON HOLD">ON HOLD</option>
                <option value="COMPLETED">COMPLETED</option>
              </select>
            </div>
            {addForm.submission_type === "FAB" && (
              <DirectFabField checked={addForm.direct_fab} onChange={(v) => setAddForm((f) => ({ ...f, direct_fab: v }))} />
            )}
            <div className="col-md-3">
              <label className="form-label small mb-1">Remarks</label>
              <input className="form-control" placeholder="Remarks" value={addForm.remarks} onChange={(e) => setAddForm((f) => ({ ...f, remarks: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Percentage % <span className="text-danger">*</span></label>
              <input
                type="number"
                min={0}
                max={100}
                step="any"
                required
                className="form-control"
                placeholder="Percentage %"
                value={addForm.percentage}
                onChange={(e) => setAddForm((f) => ({ ...f, percentage: e.target.value }))}
              />
            </div>
            {canEditBillable && (
              <div className="col-md-2">
                <label className="form-label small mb-1">Billable</label>
                <select className="form-select" value={addForm.billable} onChange={(e) => setAddForm((f) => ({ ...f, billable: e.target.value }))}>
                  <option value="Yes">Yes</option>
                  <option value="No">No</option>
                </select>
              </div>
            )}
            {addForm.submission_type && addForm.submission_type !== "OFA" && (
              <div className="col-md-4">
                <OfaLinkPicker
                  required={linkRequired(addForm)}
                  needsBfa={linkNeedsBfa(addForm)}
                  project={addForm.project}
                  value={addForm.linked_ofa_ids}
                  onChange={(ids) => setAddForm((f) => ({ ...f, linked_ofa_ids: ids }))}
                />
              </div>
            )}
            {/* Label-height spacer keeps the button level with the inputs even
                when the OFA picker grows taller with linked rows. */}
            <div className="col-md-2 d-flex flex-column record-form-submit">
              <label className="form-label small mb-1 invisible">Add</label>
              <button type="submit" className="btn btn-dark w-100" disabled={addMutation.isPending || addJobStatus === "cancelled" || addBlockedCompleted}>
                <i className="bi bi-plus-lg" /> Add Record
              </button>
            </div>
            <TeamHolidayWarning team={addForm.team} teams={[user.username, ...pickableTeams]} subDate={addForm.sub_date} dueDate={addForm.due_date} />
            {addJobStatus === "hold" && (
              <div className="col-12">
                <div className="alert alert-warning py-2 mb-0 small">
                  <i className="bi bi-pause-circle-fill me-1" /> {JOB_HOLD_NOTICE}.{addJobReason && <> Reason: {addJobReason}</>}
                </div>
              </div>
            )}
            {addProjectCompleted && addJobStatus !== "cancelled" && (
              <div className="col-12">
                <div className={`alert ${addBlockedCompleted ? "alert-primary" : "alert-info"} py-2 mb-0 small`}>
                  <i className="bi bi-check-circle-fill me-1" />{" "}
                  {addBlockedCompleted ? PROJECT_COMPLETED_NOTICE : "This project is Completed — adding a record will reopen it."}
                </div>
              </div>
            )}
            {addJobStatus === "cancelled" && (
              <div className="col-12">
                <div className="alert alert-danger py-2 mb-0 small">
                  <i className="bi bi-x-octagon-fill me-1" /> {JOB_CANCELLED_NOTICE}{addJobReason && <> Reason: {addJobReason}</>}
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {editing && (
        <div id="editPanel" className="visible">
          <div className="section-title">Edit Record #{editing.id}</div>
          <form onSubmit={submitEditRequest} className="row g-2 record-form">
            <div className="col-md-3">
              <label className="form-label small mb-1">Project <span className="text-danger">*</span></label>
              <SearchableDropdown
                value={editForm.project}
                onChange={(v) => setEditForm((f) => withProject(f, v))}
                onSelect={(v) => {
                  const client = projectClientMap[v];
                  if (client) setEditForm((f) => ({ ...f, client }));
                }}
                options={meta.projects}
                required
              />
            </div>
            <div className="col-md-3">
              <label className="form-label small mb-1">Submission Name <span className="text-danger">*</span></label>
              <input className="form-control" required value={editForm.submission_name} onChange={(e) => setEditForm((f) => ({ ...f, submission_name: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Client <span className="text-danger">*</span></label>
              <SearchableDropdown value={editForm.client} onChange={(v) => setEditForm((f) => ({ ...f, client: v }))} options={meta.clients} required />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Team <span className="text-danger">*</span></label>
              <SearchableDropdown value={editForm.team} onChange={(v) => setEditForm((f) => ({ ...f, team: v }))} options={config?.recordTeams || config?.selectableTeams || []} required />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Type <span className="text-danger">*</span></label>
              <select className="form-select" required value={editForm.submission_type} onChange={(e) => setEditForm((f) => withType(f, e.target.value))}>
                {SUBMISSION_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Type of Submission</label>
              <select className="form-select" value={editForm.steel_type} onChange={(e) => setEditForm((f) => ({ ...f, steel_type: e.target.value }))}>
                <option value="">Type of Submission…</option>
                {STEEL_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Submission Date</label>
              <input type="date" className="form-control" value={editForm.sub_date} disabled={editForm.tentative_date} onChange={(e) => setEditForm((f) => ({ ...f, sub_date: e.target.value, due_date: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Due Date</label>
              <input type="date" className="form-control" value={editForm.due_date} disabled={editForm.tentative_date} onChange={(e) => setEditForm((f) => ({ ...f, due_date: e.target.value }))} />
            </div>
            <TentativeDateField checked={editForm.tentative_date} onChange={(v) => setEditForm((f) => ({ ...f, tentative_date: v, ...(v ? { sub_date: "", due_date: "" } : {}) }))} />
            <div className="col-md-2">
              <label className="form-label small mb-1">Status</label>
              <select className="form-select" value={editForm.status_override} onChange={(e) => setEditForm((f) => ({ ...f, status_override: e.target.value }))}>
                {editStatusOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Transmittal Number</label>
              <input className="form-control" placeholder="Transmittal Number" value={editForm.transmittal_number} onChange={(e) => setEditForm((f) => ({ ...f, transmittal_number: e.target.value }))} />
            </div>
            <div className="col-md-2">
              <label className="form-label small mb-1">Remarks</label>
              <input className="form-control" placeholder="Remarks" value={editForm.remarks} onChange={(e) => setEditForm((f) => ({ ...f, remarks: e.target.value }))} />
            </div>
            {canEditPercentage && (
              <div className="col-md-2">
                <label className="form-label small mb-1">
                  Percentage % {editPctLock && <i className="bi bi-lock-fill text-muted" title={editPctLock} />}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  className="form-control"
                  placeholder="Percentage %"
                  disabled={!!editPctLock}
                  title={editPctLock || undefined}
                  value={editForm.percentage}
                  onChange={(e) => setEditForm((f) => ({ ...f, percentage: e.target.value }))}
                />
              </div>
            )}
            {canEditBillable && (
              <div className="col-md-2">
                <label className="form-label small mb-1">Billable</label>
                <select className="form-select" value={editForm.billable} onChange={(e) => setEditForm((f) => ({ ...f, billable: e.target.value }))}>
                  <option value="">—</option>
                  <option value="Yes">Yes</option>
                  <option value="No">No</option>
                </select>
              </div>
            )}
            {canEditInvoiceReleased && (
              <div className="col-md-2">
                <label className="form-label small mb-1">Invoice Released</label>
                <select className="form-select" value={editForm.invoice_released} onChange={(e) => setEditForm((f) => ({ ...f, invoice_released: e.target.value }))}>
                  <option value="">—</option>
                  {/* On hold: can't be invoiced. */}
                  <option value="Yes" disabled={editForm.status_override === "ON HOLD" && editForm.invoice_released !== "Yes"}>Yes</option>
                  <option value="No">No</option>
                </select>
              </div>
            )}
            {/* Only a completed OFA / Revision / Reapproval awaits a BFA — until this is set
                it shows "Waiting for BFA", and after 10 days goes on the Weekly Status report. */}
            {editForm.status_override === "COMPLETED" && requiresBfa(editForm.submission_type) && (
              <div className="col-md-2">
                <label className="form-label small mb-1">BFA Received Date</label>
                <input
                  type="date"
                  className="form-control"
                  value={editForm.bfa_received_date || ""}
                  onChange={(e) => setEditForm((f) => ({ ...f, bfa_received_date: e.target.value }))}
                />
              </div>
            )}
            {editForm.submission_type === "FAB" && (
              <DirectFabField checked={editForm.direct_fab} onChange={(v) => setEditForm((f) => ({ ...f, direct_fab: v }))} />
            )}
            {editForm.submission_type && editForm.submission_type !== "OFA" && (
              <>
                {/* Row break — keeps the picker on its own row when role-gated fields above are hidden. */}
                <div className="w-100 mt-0" />
                <div className="col-md-6">
                  <OfaLinkPicker
                    required={linkRequired(editForm, editing)}
                    needsBfa={linkNeedsBfa(editForm)}
                    project={editForm.project}
                    excludeId={editing.id}
                    value={editForm.linked_ofa_ids}
                    onChange={(ids) => setEditForm((f) => ({ ...f, linked_ofa_ids: ids }))}
                  />
                </div>
              </>
            )}
            {/* Label-height spacer keeps the buttons level with the picker's search
                input even when the picker grows taller with linked rows. */}
            <div className="col-md-6 ms-auto d-flex flex-column">
              <label className="form-label small mb-1 invisible d-none d-md-block">Actions</label>
              <div className="d-flex justify-content-end gap-2">
                <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary px-5">Save</button>
              </div>
            </div>
            {/* A completed submission is already done, so leave on its dates no longer matters. */}
            {editForm.status_override !== "COMPLETED" && (
              <TeamHolidayWarning team={editForm.team} teams={[editing.team, ...pickableTeams]} subDate={editForm.sub_date} dueDate={editForm.due_date} />
            )}
          </form>
        </div>
      )}

      {config?.showTeamSelector !== false && (config?.selectableTeams || []).length > 0 && (
        <div className="card-form">
          <div className="section-title"><i className="bi bi-people" /> Select Teams</div>
          <div className="d-flex flex-wrap gap-2 align-items-center">
            {(config?.selectableTeams || []).map((t) => (
              <button
                key={t}
                type="button"
                className={`team-btn${(selectedTeams || []).includes(t) ? " selected" : ""}`}
                onClick={() => toggleTeam(t)}
              >
                <i className="bi bi-person-fill" />
                {t}
                {t === user.username ? " (you)" : ""}
              </button>
            ))}
          </div>
          <div className="d-flex gap-2 align-items-center mt-2">
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setSelectedTeams(config.selectableTeams)}>
              <i className="bi bi-check2-all" /> Select All
            </button>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setSelectedTeams([])}>
              <i className="bi bi-x-circle" /> Clear
            </button>
            <span className="text-muted small ms-2">{(selectedTeams || []).length} selected</span>
          </div>
        </div>
      )}

      {isClient && <ClientHolidayMarquee />}

      <div className="d-flex flex-wrap gap-2 align-items-center mb-2">
        <div className="section-title mb-0"><i className="bi bi-table" /> {isClient ? "Submissions" : "Records"} ({data?.total ?? 0} {isClient ? "submission" : "record"}{data?.total === 1 ? "" : "s"})</div>
        <div className="ms-auto d-flex flex-wrap gap-2 align-items-center">
          <div className={`date-range-inline${customRange.from || customRange.to ? " active" : ""}`}>
            <i className="bi bi-calendar3 date-range-icon" />
            <input
              type="date"
              className="date-range-input"
              value={customRange.from}
              onChange={(e) => setCustomRangeValue({ from: e.target.value, to: customRange.to })}
              aria-label="From date"
            />
            <i className="bi bi-arrow-right date-range-sep" />
            <i className="bi bi-calendar3 date-range-icon" />
            <input
              type="date"
              className="date-range-input"
              value={customRange.to}
              onChange={(e) => setCustomRangeValue({ from: customRange.from, to: e.target.value })}
              aria-label="To date"
            />
            {(customRange.from || customRange.to) && (
              <button type="button" className="date-range-clear" onClick={clearCustomRange} aria-label="Clear date range">
                <i className="bi bi-x-lg" />
              </button>
            )}
          </div>
          <div className="date-btn-group">
            {["yesterday", "today", "tomorrow"].map((d) => (
              <button key={d} className={`date-btn${dates.includes(d) ? ` active ${d}` : ""}`} onClick={() => toggleDate(d)}>
                {d[0].toUpperCase() + d.slice(1)}
              </button>
            ))}
          </div>
          <div className="position-relative">
            <i className="bi bi-search position-absolute text-muted" style={{ left: 10, top: 8, fontSize: "0.8rem" }} />
            <input
              className="form-control"
              style={{ maxWidth: 220, paddingLeft: 28 }}
              placeholder="Search…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            disabled={isFetching}
            onClick={() =>
              Promise.all([reloadMasterLists(), refetchRecords()])
                .then(() => toast.success("Lists reloaded"))
                .catch((e) => toast.error(e.message || "Reload failed"))
            }
          >
            <i className="bi bi-arrow-clockwise" /> Reload Lists
          </button>
        </div>
      </div>

      <div className="records-filter-bar d-flex flex-wrap gap-2 align-items-center mb-2">
        <span className="small text-muted fw-semibold"><i className="bi bi-funnel" /> Filters</span>
        <MultiSelectDropdown searchable width={200} value={filters.project} onChange={(v) => setFilter("project", v)} options={meta.projects} placeholder="All projects" />
        {!isClient && <MultiSelectDropdown searchable width={180} value={filters.client} onChange={(v) => setFilter("client", v)} options={meta.clients} placeholder="All clients" />}
        <MultiSelectDropdown value={filters.type} onChange={(v) => setFilter("type", v)} options={SUBMISSION_TYPES} placeholder="All types" />
        {/* A client's listing has no overdue submissions (routes/clientPortal.js), so no Overdue filter either. */}
        <MultiSelectDropdown value={filters.status} onChange={(v) => setFilter("status", v)} options={isClient ? STATUS_FILTERS.filter(([key]) => key !== "overdue") : STATUS_FILTERS} placeholder="All statuses" />
        {!isClient && <MultiSelectDropdown value={filters.steel_type} onChange={(v) => setFilter("steel_type", v)} options={[...STEEL_TYPES, ["__none__", "N/A"]]} placeholder="All submission types" />}
        {[
          ["qaqc", "QA Done"],
          ["billable", "Billable"],
          ["invoice_released", "Invoice Released"],
          ["tentative", "Tentative Date"],
        ].filter(([key]) => !isClient || !CLIENT_HIDDEN_COLUMNS.has(key)).map(([key, label]) => (
          <MultiSelectDropdown key={key} value={filters[key]} onChange={(v) => setFilter(key, v)} options={[["Yes", `${label}: Yes`], ["No", `${label}: No`]]} placeholder={`${label}: Any`} />
        ))}
        {activeFilterCount > 0 && (
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={clearFilters}>
            <i className="bi bi-x-circle" /> Clear filters ({activeFilterCount})
          </button>
        )}
      </div>

      <StickyTableWrap>
        <table className={`table table-sm mb-0 records-table${isClient ? " client-listing" : ""}`}>
          <thead>
            <tr>
              <th>#</th>
              {columns.map(([key, label]) => (
                <th key={key} onClick={() => toggleSort(key)} style={{ cursor: "pointer" }}>
                  {label} {sort.col === key ? (sort.dir === "asc" ? "▲" : "▼") : "⇅"}
                </th>
              ))}
              {isClient && <th>Pending RFI</th>}
              {!isClient && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.id} className={rowClass(r)}>
                <td>{r.row_number}</td>
                <td><a className="proj-link" href={`/projects/${encodeURIComponent(r.project)}`}>{r.project}</a></td>
                <td><a href={`/projects/${encodeURIComponent(r.project)}`}>{r.submission_name}</a></td>
                {!isClient && <td><a className="client-link" href={`/clients/${encodeURIComponent(r.client)}`}>{r.client}</a></td>}
                <td>{r.submission_type}</td>
                {!isClient && <td>{badgeTeam ? <span className="badge bg-dark">{r.team}</span> : r.team}</td>}
                {!isClient && <td><DateCell record={r} value={r.sub_date} /></td>}
                <td><DateCell record={r} value={r.due_date} /></td>
                {!isClient && <td className="text-center"><TentativeCell tentative={r.tentative_date} /></td>}
                {!isClient && <td>
                  {r.tag === "hold" && (r.hold_text || r.hold_image) ? (
                    <a href="#" className="text-decoration-underline" style={{ color: "#7c3aed" }} onClick={(e) => { e.preventDefault(); setHoldView(r); }}>
                      📎 {r.remarks || "note"}
                    </a>
                  ) : (
                    r.remarks
                  )}
                </td>}
                <td><StatusBadge status={r.status} tag={r.tag} /></td>
                {!isClient && <td>{r.steel_type || "N/A"}</td>}
                {isClient && <td><PendingRfiCell rfis={pendingRfisBySubmission.get(String(r.id))} onOpen={setMarkupRfiId} /></td>}
                {!isClient && <>
                <td>
                  <PercentageCell value={r.percentage} />
                </td>
                <td>
                  <SwitchToggle label="QA Done" value={r.qaqc} disabled={!canQaqc} requestConfirm={requestToggleConfirm} onChange={(v) => toggleQaqc.mutate({ id: r.id, value: v })} />
                </td>
                <td>
                  <SwitchToggle label="Billable" value={r.billable} disabled={!canEditBillable || !canEditRecord(user, r)} requestConfirm={requestToggleConfirm} onChange={(v) => toggleField.mutate({ id: r.id, field: "billable", value: v })} />
                </td>
                <td>
                  {/* On hold: can't be invoiced (it can still be switched off if it already is). */}
                  <SwitchToggle
                    label="Invoice Released"
                    value={r.invoice_released}
                    disabled={!canEditInvoiceReleased || (r.tag === "hold" && r.invoice_released !== "Yes")}
                    title={r.tag === "hold" && r.invoice_released !== "Yes" ? "On hold — can't be invoiced" : undefined}
                    requestConfirm={requestToggleConfirm} onChange={(v) => toggleField.mutate({ id: r.id, field: "invoice_released", value: v })} />
                </td>
                <td className="text-nowrap">
                  <button className="btn btn-sm btn-outline-secondary" title="Info" onClick={() => setInfoView(r)}>
                    <i className="bi bi-info-circle" />
                  </button>
                  {canEditRecord(user, r) && (
                    <button className="btn btn-sm btn-outline-primary ms-1" onClick={() => openEdit(r)}>
                      <i className="bi bi-pencil" />
                    </button>
                  )}
                  {canDeleteRecords && (
                    <button className="btn btn-sm btn-outline-danger ms-1" onClick={() => setDeleteTarget(r)}>
                      <i className="bi bi-trash" />
                    </button>
                  )}
                  {!canEditRecord(user, r) && !canDeleteRecords && (
                    <button className="btn btn-sm btn-outline-secondary ms-1" disabled title="View only">
                      <i className="bi bi-eye-slash" />
                    </button>
                  )}
                  {r.tag === "hold" && !isReviewer(user) && (
                    <button
                      className="btn btn-sm btn-outline-secondary ms-1"
                      title="Edit hold attachment"
                      onClick={() => setHoldModal({ open: true, mode: "standalone", recordId: r.id, initial: { text: r.hold_text, image_filename: r.hold_image } })}
                    >
                      <i className="bi bi-paperclip" />
                    </button>
                  )}
                </td>
                </>}
              </tr>
            ))}
            {!data && (isFetching || selectedTeams === null) && <SkeletonTableRows cols={columns.length + 2} />}
            {!records.length && !isFetching && (
              <tr>
                <td colSpan={columns.length + 2} className="text-center text-muted py-4">
                  No {isClient ? "submissions" : "records"} to show.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </StickyTableWrap>

      {data && data.pages > 1 && (
        <nav className="mt-2">
          <ul className="pagination pagination-sm">
            <li className={`page-item${page <= 1 ? " disabled" : ""}`}>
              <button className="page-link" onClick={() => setPage((p) => Math.max(1, p - 1))}>Prev</button>
            </li>
            {Array.from({ length: data.pages }, (_, i) => i + 1)
              .filter((p) => p === 1 || p === data.pages || Math.abs(p - page) <= 2)
              .map((p, idx, arr) => (
                <span key={p} style={{ display: "contents" }}>
                  {idx > 0 && arr[idx - 1] !== p - 1 && <li className="page-item disabled"><span className="page-link">…</span></li>}
                  <li className={`page-item${p === page ? " active" : ""}`}>
                    <button className="page-link" onClick={() => setPage(p)}>{p}</button>
                  </li>
                </span>
              ))}
            <li className={`page-item${page >= data.pages ? " disabled" : ""}`}>
              <button className="page-link" onClick={() => setPage((p) => Math.min(data.pages, p + 1))}>Next</button>
            </li>
          </ul>
        </nav>
      )}

      {isClient && <ClientProjectCards />}

      <HoldAttachmentModal
        open={holdModal.open}
        onClose={() => setHoldModal({ open: false, mode: null, recordId: null, initial: null })}
        mode={holdModal.mode}
        recordId={holdModal.recordId}
        initial={holdModal.initial}
        onAttach={(note, file) => setPendingHold({ note, file })}
        onSaved={refetchRecords}
      />
      <HoldViewModal open={!!holdView} onClose={() => setHoldView(null)} record={holdView} />
      {isClient && <RfiMarkupWorkspace open={!!markupRfi} onClose={() => setMarkupRfiId(null)} rfi={markupRfi} kind={CLIENT_RFI_MARKUP} canEdit={false} />}
      <RecordInfoModal noun={isClient ? "Submission" : "Record"} open={!!infoView} onClose={() => setInfoView(null)} record={infoView} />

      <Modal
        open={!!pendingToggle}
        onClose={() => setPendingToggle(null)}
        title="Confirm Change"
        maxWidth={380}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setPendingToggle(null)}>Cancel</button>
            <button
              className="btn btn-primary"
              onClick={() => {
                pendingToggle?.run();
                setPendingToggle(null);
              }}
            >
              Confirm
            </button>
          </>
        }
      >
        <p className="mb-0">
          Set <strong>{pendingToggle?.label}</strong> to <strong>{pendingToggle?.next || "—"}</strong>?
        </p>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete Record"
        theme="danger"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={confirmDelete} disabled={deleteMutation.isPending}>Delete</button>
          </>
        }
      >
        <p className="mb-0">Delete record #{deleteTarget?.id} ({deleteTarget?.project})? This cannot be undone.</p>
      </Modal>
    </div>
  );
}
