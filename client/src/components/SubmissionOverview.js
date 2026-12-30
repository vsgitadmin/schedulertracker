"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../lib/AuthContext";
import { useToast } from "../lib/ToastContext";
import { api, ApiError, API_URL } from "../lib/api";
import { useDashboardConfig } from "../hooks/useRecords";
import {
  useChangeOrders,
  useCreateChangeOrder,
  useUpdateChangeOrder,
  useDeleteChangeOrder,
  useSetChangeOrderApproval,
  useRespondChangeOrder,
} from "../hooks/useChangeOrders";
import {
  useRfis,
  useCreateRfi,
  useUpdateRfi,
  useDeleteRfi,
  useApproveRfi,
} from "../hooks/useRfis";
import { useProjectActivity } from "../hooks/useActivityLog";
import useHolidayFlags, { holidayNotice } from "../hooks/useHolidayFlags";
import {
  computeProjectLifecycle,
  buildCombinedActivity,
  buildClientActivity,
  mostCommonValue,
  fmtDateLong,
  fmtDateTimeLong,
  parseDate,
  daysBetween,
  clusterByDate,
  OFA_TYPES,
  FAB_TYPES,
} from "../lib/projectLifecycle";
import { CHANGE_ORDER_STATUSES, getChangeOrderStatus } from "../lib/changeOrderStatus";
import StatusBadge from "./StatusBadge";
import Modal from "./Modal";
import CreateChangeOrderModal from "./CreateChangeOrderModal";
import ChangeOrderCard from "./ChangeOrderCard";
import ClientCoResponsePanel, { ClientResponseHistory } from "./ClientCoResponsePanel";
import { applicationValues, cleanApplication } from "./ChangeOrderApplicationFields";
import { buildChangeOrderPdf } from "../lib/changeOrderPdf";
import CreateRfiModal from "./CreateRfiModal";
import MultiSelectDropdown from "./MultiSelectDropdown";
import RfiCard, { copyText, isAwaitingApproval, unansweredRfisEmailText } from "./RfiCard";
import ApproveRfiModal from "./ApproveRfiModal";
import RfiEmailModal from "./RfiEmailModal";
import RfiMarkupWorkspace from "./RfiMarkupWorkspace";
import { CHANGE_ORDER_MARKUP } from "../lib/markupKinds";
import ImageLightboxModal from "./ImageLightboxModal";
import RecordLinks from "./RecordLinks";
import { requiresBfa } from "../lib/bfa";
import { isAdminView, isReviewer } from "../lib/roles";

// Same threshold as the Weekly Status report's BFA Tracking section
// (server/src/services/weeklyStatusExport.js BFA_WAIT_DAYS).
const BFA_WAIT_DAYS = 10;

/** Numeric comparison that always sorts null/missing values last, in either direction. */
function cmpNullable(a, b, desc = false) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return desc ? b - a : a - b;
}

/** A completed submission's BFA state — "Waiting for BFA" (red once past
 * BFA_WAIT_DAYS since it was completed) until a receipt date is set on
 * it from the Edit form, then "BFA received". Nothing for open submissions,
 * or for types other than OFA / Revision / Reapproval (lib/bfa.js). */
function BfaTag({ record }) {
  if (!record.tag.startsWith("completed") || !requiresBfa(record.submission_type)) return null;
  if (record.bfa_received_date) {
    return (
      <span className="bfa-tag bfa-tag-received" title={`BFA received ${fmtDateLong(record.bfa_received_date)}`}>
        <i className="bi bi-check2-circle" /> BFA {fmtDateLong(record.bfa_received_date)}
      </span>
    );
  }
  // Counted from the day it was marked completed (date part only, so a
  // same-day completion is 0d); older records without one fall back to the submission date.
  const completed = parseDate(record.completed_at);
  const sent = completed
    ? new Date(Date.UTC(completed.getUTCFullYear(), completed.getUTCMonth(), completed.getUTCDate()))
    : parseDate(record.sub_date_raw || record.due_date_raw);
  const now = new Date();
  const days = sent ? Math.max(0, daysBetween(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())), sent)) : null;
  const late = days !== null && days > BFA_WAIT_DAYS;
  return (
    <span
      className={`bfa-tag ${late ? "bfa-tag-late" : "bfa-tag-waiting"}`}
      title={late ? `No BFA for ${days} days — listed under BFA Tracking in the Weekly Status report` : "Set the BFA received date from Edit"}
    >
      <i className="bi bi-hourglass-split" /> Waiting for BFA{days !== null ? ` · ${days}d` : ""}
    </span>
  );
}

/** A color-coded icon + title(+count)/subtitle + optional action buttons —
 * every panel below uses this so each section reads as its own distinct
 * "card" at a glance instead of a wall of identical blue bars. */
function PanelHeader({ icon, color, title, subtitle, count, actions }) {
  return (
    <div className={`detail-panel-header dp-header-${color}`}>
      <div className="dp-header-row">
        <div className="dp-header-left">
          <span className={`dp-icon dp-icon-${color}`}>
            <i className={`bi ${icon}`} />
          </span>
          <div>
            <div className="dp-header-title">
              {title}
              {count != null && <span className="dp-count-badge">{count}</span>}
            </div>
            {subtitle && <div className="dp-header-subtitle">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="dp-header-actions">{actions}</div>}
      </div>
    </div>
  );
}

/**
 * The project's cover image — drag/drop, paste, or click to upload (canEdit
 * only), and click the thumbnail to open it full-size in ImageLightboxModal.
 * Uploads go straight to the server (POST /api/projects/:name/image) rather
 * than staging like the record-level hold attachment does, since there's no
 * surrounding form submit to piggyback on here.
 */
function ProjectImagePanel({ projectName, imageFilename, canEdit, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const inputId = "project-image-input";

  useEffect(() => {
    if (!canEdit) return;
    function onPaste(e) {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
      if (item) handleFile(item.getAsFile());
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, projectName]);

  async function handleFile(file) {
    if (!file || !projectName || busy) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      await api.post(`/projects/${encodeURIComponent(projectName)}/image`, fd);
      toast.success("Project image updated.");
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to upload image.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(e) {
    e.stopPropagation();
    if (!projectName || busy) return;
    setBusy(true);
    try {
      await api.post(`/projects/${encodeURIComponent(projectName)}/image/delete`, {});
      toast.success("Project image removed.");
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to remove image.");
    } finally {
      setBusy(false);
    }
  }

  const imageUrl = imageFilename ? `${API_URL}/projects/image/${imageFilename}` : "";

  return (
    <>
      <div className="detail-panel">
        <PanelHeader icon="bi-image-fill" color="rose" title="Project Image" subtitle="Cover photo or reference image for this project" />
        <div className="detail-panel-body">
          {imageUrl ? (
            <div className="project-image-preview" onClick={() => setLightboxOpen(true)} title="Click to view full size">
              <img src={imageUrl} alt="Project" />
              {canEdit && (
                <div className="project-image-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      document.getElementById(inputId)?.click();
                    }}
                  >
                    <i className="bi bi-arrow-repeat" /> Replace
                  </button>
                  <button type="button" className="btn btn-sm btn-outline-danger" disabled={busy} onClick={handleRemove}>
                    <i className="bi bi-trash" /> Remove
                  </button>
                </div>
              )}
            </div>
          ) : canEdit ? (
            <div
              className="project-image-dropzone"
              onClick={() => document.getElementById(inputId)?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFile(e.dataTransfer.files?.[0]);
              }}
            >
              <i className="bi bi-cloud-arrow-up fs-2" />
              <div>{busy ? "Uploading…" : "Drag & drop, paste (Ctrl+V), or click to choose an image"}</div>
            </div>
          ) : (
            <div className="empty-state">
              <i className="bi bi-image" />
              <div>No project image yet</div>
            </div>
          )}
          {canEdit && (
            <input id={inputId} type="file" accept="image/*" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
          )}
        </div>
      </div>
      <ImageLightboxModal open={lightboxOpen} onClose={() => setLightboxOpen(false)} src={imageUrl} title={projectName} />
    </>
  );
}

/**
 * Small badge under a submission's due date when that day is a holiday: the leave type, or
 * "Team on leave" when a Zonal Holiday names this submission's team. Hover for the full notice.
 */
function HolidayFlag({ flag }) {
  if (!flag) return null;
  const { cls, text } = holidayNotice(flag.type, flag.teamOnLeave);
  const label = flag.teamOnLeave ? "Team on leave" : flag.type;
  const teams = flag.teams.length ? ` (${flag.teams.join(", ")})` : "";
  const title = `${flag.type}${teams} — ${flag.name}: ${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  return (
    <span className={`holiday-flag holiday-flag-${cls}`} title={title}>
      <i className={`bi ${flag.teamOnLeave ? "bi-exclamation-triangle-fill" : "bi-calendar-x-fill"}`} /> {label}: {flag.name}
    </span>
  );
}

/**
 * A project's "lifecycle" header + summary panels, shown at the top of its
 * project page (`records` holds every submission for that project). It's
 * built on top of lib/projectLifecycle.js's generic (Project Received / OFA
 * – Issued for Approval / Fabrication / Completed) stage rules: the OFA and
 * Fabrication stages are each reached — and dated/badged — by that project's
 * most recent submission whose type falls in the matching group (see
 * OFA_TYPES/FAB_TYPES in projectLifecycle.js). Milestone stays a
 * placeholder — this app has no backing feature for it yet, so it explains
 * that up front instead of pretending to save something — but Change Orders
 * and RFI/Clarification are both real, backed by their own collections
 * (scoped by project — see server/src/models/ChangeOrder.js and Rfi.js).
 */
export default function SubmissionOverview({
  records,
  canEdit,
  canDelete = false,
  canDeleteChangeOrders = false,
  canDeleteRfis = false,
  projectCompleted = false,
  projectCompletedAt = "",
  onMarkProjectCompleted,
  ofaCompleted = false,
  ofaCompletedAt = "",
  onMarkOfaCompleted,
  fabCompleted = false,
  fabCompletedAt = "",
  onMarkFabCompleted,
  projectImageFilename = "",
  onProjectImageChanged,
  onEditRecord,
  onDeleteRecord,
  // The project page passes its name, since a project with no submissions
  // yet has no records[0] to read it from.
  projectName: projectNameProp = "",
  // Set on a single submission's detail page — adds a "Linked Submissions"
  // side panel for that record (see RecordLinks).
  linksRecordId,
}) {
  const toast = useToast();
  const { user } = useAuth();
  // Client login: view only apart from answering its RFIs. The server leaves internal details
  // (team, staff names, percentages, hours, CO finance status) out, so their fields are hidden.
  const isClient = user?.role === "client";
  // Submission id → the holiday its due date falls on (badge under the Due Date).
  const holidayFlags = useHolidayFlags(isClient, !!user);
  // CO amounts (line items, PE S&S Calc Fee, Total) are shown to admins (and reviewers) only.
  const showCoTotal = isAdminView(user);
  // A reviewer sees what an admin does, without the edit, email and export buttons.
  const viewOnly = isReviewer(user);
  // Normal ("user" role) accounts are view-only for Change Orders/RFIs — they
  // can see and filter/export the lists but never create or edit one,
  // regardless of the separate can_update_records setting (which only
  // governs editing Submission Details rows).
  const canEditCoRfi = canEdit && user?.role !== "user";
  // Team leads can raise COs (no approval needed) but only edit their own or ones a
  // coordinator raised for their team (is_own, set by the server), and only until approved or released — mirrors PUT /api/change-orders/:id.
  // Not gated by can_update_records, which only governs Submission Details rows.
  const isTeamLead = user?.role === "team_lead";
  // Coordinators are "user"-role accounts plus full CO/RFI CRUD on the detail page:
  // any CO in their linked teams (the server only lists those), until approved or
  // released — mirrors coordinatorCoError in server/src/routes/changeOrders.js.
  const isCoordinator = user?.role === "coordinator";
  const canCreateCo = canEditCoRfi || isTeamLead || isCoordinator;
  const coStillOpen = (co) => co.approval !== "Approved" && !co.released_to_finance && co.invoice_released !== "Yes";
  const canEditCo = (co) =>
    isTeamLead
      ? (co.created_by === user?.username || !!co.is_own) && coStillOpen(co)
      : isCoordinator
        ? coStillOpen(co)
        : canEditCoRfi;
  // Admin, management, team leads and coordinators can create/edit RFIs, toggle
  // responses and edit markups — mirrors RFI_EDIT_ROLES in server/src/routes/rfis.js.
  // Not gated by can_update_records, same as canCreateCo.
  const canEditRfi = ["admin", "management", "team_lead", "coordinator"].includes(user?.role);
  // Only admins approve RFIs (any type) and answer them directly — mirrors RFI_APPROVER_ROLES in rfis.js.
  const canApproveRfi = user?.role === "admin";
  // Change Order markups — same roles server-side (changeOrders.js CO_MARKUP_ROLES),
  // plus canEditCo's team-lead limits (own or their coordinator's CO, not yet approved/released).
  const canMarkupCo = (co) => canEditRfi && canEditCo(co);
  const [markupCoId, setMarkupCoId] = useState(null); // id of the CO opened in the Mark Up workspace, or null
  const [coSavedDetails, setCoSavedDetails] = useState(null); // fields last saved from the workspace's Details, for the edit modal under it
  const [coModalOpen, setCoModalOpen] = useState(false);
  const [editingCO, setEditingCO] = useState(null); // the CO row being edited, or null (create mode)
  const [deleteTargetCO, setDeleteTargetCO] = useState(null);
  const [rfiModalOpen, setRfiModalOpen] = useState(false);
  const [editingRfi, setEditingRfi] = useState(null); // the RFI row being edited, or null (create mode)
  const [deleteTargetRfi, setDeleteTargetRfi] = useState(null);
  const [approveTargetRfi, setApproveTargetRfi] = useState(null); // the RFI being approved from its row, or null
  const [emailRfiId, setEmailRfiId] = useState(null); // id of the RFI whose email preview is open, or null
  const [markupRfiId, setMarkupRfiId] = useState(null); // id of the RFI opened in RfiMarkupWorkspace (clicking its row), or null
  // Status + Internal/External, one multi-select: values are "status:<status>" / "scope:<Internal|External>".
  // Empty = all. Within a group any ticked value matches; across groups all must match.
  const [rfiFilter, setRfiFilter] = useState([]);
  const [rfiTypeFilter, setRfiTypeFilter] = useState(""); // "" (all) or an RFI type
  const [rfiAddresseeFilter, setRfiAddresseeFilter] = useState(""); // "" (all) or an "Addressed To" value
  const [rfiSort, setRfiSort] = useState("date_desc");
  const [coFilter, setCoFilter] = useState("All"); // "All", "awaiting_approval" or a CHANGE_ORDER_STATUSES key
  const [coTypeFilter, setCoTypeFilter] = useState(""); // "" (all) or a change type
  const [coSort, setCoSort] = useState("date_desc");
  const [subTypeFilter, setSubTypeFilter] = useState(""); // "" (all) or a submission_type
  const [subSearch, setSubSearch] = useState(""); // free-text search over the Submission Details rows
  const [pendingAction, setPendingAction] = useState(null); // { title, message, run } — confirm before Approve/Reject/Billed/Response toggles
  const [dotPopup, setDotPopup] = useState(null); // { date, records } — the timeline dot's details popup, or null
  const projectName = projectNameProp || records[0]?.project || "";
  const { data: coData, refetch: refetchCOs } = useChangeOrders(projectName);
  // Job # / client PM for the CO application PDF's header — same query key as
  // SubmissionsDrilldown's, so the project page shares that cached fetch.
  const { data: projectDetail } = useQuery({
    queryKey: ["project-detail", projectName],
    queryFn: () => api.get(`/projects/${encodeURIComponent(projectName)}`),
    enabled: !!projectName,
  });
  const createCO = useCreateChangeOrder();
  const updateCO = useUpdateChangeOrder();
  const deleteCO = useDeleteChangeOrder();
  const setCoApproval = useSetChangeOrderApproval();
  const { data: coDashboardConfig } = useDashboardConfig({});
  const { data: rfiData, refetch: refetchRfis } = useRfis(projectName);
  const createRfi = useCreateRfi();
  const respondCO = useRespondChangeOrder();
  const [coResponse, setCoResponse] = useState(null); // client login: { co, decision } open in the read-only CO view, or null
  const updateRfi = useUpdateRfi();
  const deleteRfi = useDeleteRfi();
  const approveRfiMutation = useApproveRfi();
  const { data: deletedActivityData } = useProjectActivity(isClient ? "" : projectName); // deleted items are staff-only

  // Pending-RFI reminders (notifications page / browser notification) link
  // here as /projects/<name>#rfi-section — the section only exists once the
  // data has loaded, so the browser's own anchor jump misses it; do it once here.
  // With ?rfi=<id> (the Reminders page's RFI links) that RFI is also opened — same as clicking
  // its card (the Mark Up workspace) — and its card scrolled to and highlighted, the RFI
  // filters cleared first so it's listed.
  const scrolledToRfis = useRef(false);
  useEffect(() => {
    if (!rfiData || scrolledToRfis.current) return;
    const rfiId = new URLSearchParams(window.location.search).get("rfi");
    if (!rfiId && window.location.hash !== "#rfi-section") return;
    scrolledToRfis.current = true;
    const rfi = rfiId ? (rfiData.rfis || []).find((r) => r.id === rfiId) : null;
    if (rfi) {
      setRfiFilter([]);
      setRfiTypeFilter("");
      setRfiAddresseeFilter("");
      setMarkupRfiId(rfi.id);
    }
    requestAnimationFrame(() => {
      const card = rfi && document.getElementById(`rfi-card-${rfi.id}`);
      (card || document.getElementById("rfi-section"))?.scrollIntoView({ behavior: "smooth", block: card ? "center" : "start" });
      if (card) {
        card.classList.add("co-card-flash");
        setTimeout(() => card.classList.remove("co-card-flash"), 2500);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rfiData]);

  // Same for CO reminders, which link as #change-order-section. With ?co=<id> (the Reminders
  // page's CO links) that CO is also opened — its edit form, read-only when this user can't
  // edit it (a client gets their read-only view with Approve / Reject / Revise) — and its
  // card scrolled to and highlighted. The CO filters are cleared first so the card is listed.
  const scrolledToCos = useRef(false);
  useEffect(() => {
    if (!coData || scrolledToCos.current) return;
    const coId = new URLSearchParams(window.location.search).get("co");
    if (!coId && window.location.hash !== "#change-order-section") return;
    scrolledToCos.current = true;
    const co = coId ? (coData.change_orders || []).find((c) => c.id === coId) : null;
    if (co) {
      setCoFilter("All");
      setCoTypeFilter("");
      if (isClient) setCoResponse({ co, decision: null });
      else {
        setEditingCO(co);
        setCoModalOpen(true);
      }
    }
    // After the filter reset has rendered, so the card is there to scroll to.
    requestAnimationFrame(() => {
      const card = co && document.getElementById(`co-card-${co.id}`);
      (card || document.getElementById("change-order-section"))?.scrollIntoView({ behavior: "smooth", block: card ? "center" : "start" });
      if (card) {
        card.classList.add("co-card-flash");
        setTimeout(() => card.classList.remove("co-card-flash"), 2500);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coData]);

  const lifecycle = computeProjectLifecycle(records);
  if (!lifecycle) return null;
  const { stages, currentIndex, avgPct } = lifecycle;
  // Stage anchors sit inset from the track's edges (not flush at 0%/100%) so
  // each circle+label column has room either side without spilling out of the card.
  const INSET = 10;
  const SPAN = 100 - INSET * 2;
  const posFor = (i) => (stages.length > 1 ? INSET + (i / (stages.length - 1)) * SPAN : 50);

  // Every individual submission is plotted as its own dot along the segment
  // for the type-group it belongs to — OFA/REAPPROVAL/FOR REVIEW between
  // Project Received and OFA, FAB/FIELD USE/REVISION between OFA and
  // Fabrication — rather than only the one latest record each segment's
  // stage circle already summarizes. Same-day submissions share a single dot
  // (its popup lists all of them); dots are then spaced evenly, in date
  // order, along their segment's width.
  const ofaDots = clusterByDate(records, OFA_TYPES);
  const fabDots = clusterByDate(records, FAB_TYPES);

  // Submissions in each group that aren't actually completed yet (their own
  // real status/tag, not the separate per-record "type complete" marker) —
  // surfaced as a warning in the Complete OFA/Fabrication confirm modal, but
  // never blocking it: both stay fully manual either way.
  const ofaIncomplete = ofaDots.flatMap((c) => c.records).filter((r) => !(r.tag || "").startsWith("completed"));
  const fabIncomplete = fabDots.flatMap((c) => c.records).filter((r) => !(r.tag || "").startsWith("completed"));

  function dotPositions(clusters, segStart, segEnd) {
    return clusters.map((cluster, i) => ({
      cluster,
      left: segStart + ((i + 1) / (clusters.length + 1)) * (segEnd - segStart),
    }));
  }

  // Small screens only (see .lifecycle-track in globals.css): the narrowest the
  // track may get before its dots would overlap (18px per dot plus the stage
  // circles) — past that it scrolls sideways inside the card.
  const maxDots = Math.max(ofaDots.length, fabDots.length);
  const trackMinWidth = Math.max(330, Math.round((((maxDots + 1) * 18 + 20) * (stages.length - 1) * 100) / SPAN));

  const changeOrders = coData?.change_orders || [];
  // Client login: the CO open in the read-only view, kept in step with the list (its answers refresh after sending).
  const coResponseLive = coResponse ? changeOrders.find((c) => c.id === coResponse.co.id) || coResponse.co : null;
  // Looked up by id so points added in the workspace show up as soon as the list refetches.
  // Falls back to editingCO for a CO just created from the modal's Mark Up, until the list has it.
  const markupCo = markupCoId
    ? changeOrders.find((c) => c.id === markupCoId) || (editingCO?.id === markupCoId ? editingCO : null)
    : null;
  // The CO open in the edit modal, as currently loaded (editingCO is a snapshot from when it opened).
  const editingCoLive = editingCO ? changeOrders.find((c) => c.id === editingCO.id) || editingCO : null;

  function openCreateCO() {
    setEditingCO(null);
    setCoModalOpen(true);
  }

  function openEditCO(co) {
    setEditingCO(co);
    setCoModalOpen(true);
  }

  /** Create/update a CO from the modal. `thenMarkup` (create only — the modal's Mark Up
   * on a new CO): keep the modal open, switched to editing the new CO, and open its
   * Mark Up workspace on top. */
  async function submitChangeOrder(form, { thenMarkup = false } = {}) {
    const payload = {
      project: projectName,
      co_number: form.co_number,
      team: form.team,
      date: form.date,
      change_type: form.change_type,
      notes: form.notes,
      hours: form.hours,
      linked_submission_ids: form.linked_submission_ids || [],
      approval: form.approval,
      billed: form.billed,
      client_approved: form.client_approved,
      client_approved_date: form.client_approved_date,
      currency: form.currency,
      amount: form.amount,
      change_items: form.change_items || [],
      pe_fee: form.pe_fee,
      // Points for Mark Up (the CO's markupPoints) — existing ones keep their id so their marks stay connected.
      points: (form.points || []).map((pt) => ({ id: pt.id, text: (pt.text || "").trim() })).filter((pt) => pt.text),
      // CO application PDF details — only sent once filled in (see ChangeOrderApplicationFields).
      ...(form.application ? { application: form.application } : {}),
    };
    try {
      const res = editingCO
        ? await updateCO.mutateAsync({ id: editingCO.id, data: payload })
        : await createCO.mutateAsync(payload);
      toast.success(res.message || `Change Order #${form.co_number} ${editingCO ? "updated" : "created"}.`);
      if (thenMarkup && !editingCO && res.change_order) {
        setEditingCO(res.change_order);
        await refetchCOs();
        setMarkupCoId(res.change_order.id);
        return true;
      }
      setCoModalOpen(false);
      setEditingCO(null);
      refetchCOs();
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save change order.");
      return false;
    }
  }

  async function confirmDeleteCO() {
    try {
      const res = await deleteCO.mutateAsync({ id: deleteTargetCO.id });
      toast.success(res.message || `Change Order #${deleteTargetCO.co_number} deleted.`);
      setDeleteTargetCO(null);
      refetchCOs();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete change order.");
    }
  }

  function confirmCoApproval(co, approval) {
    const verb = approval === "Approved" ? "Approve" : "Reject";
    requestConfirm(`${verb} Change Order`, `${verb} CO${co.co_number} (${co.change_type}) raised by ${co.created_by || "—"}?`, async () => {
      try {
        await setCoApproval.mutateAsync({ id: co.id, approval });
        toast.success(`Change Order #${co.co_number} ${approval.toLowerCase()}.`);
        refetchCOs();
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : "Failed to update approval.");
      }
    });
  }

  // Approve/Reject, Billed, and RFI Response Received all go through this one
  // confirm step before actually calling the API — see `pendingAction` state
  // and the shared confirm Modal near the end of this component. `warning`
  // is optional extra text (e.g. "N submissions aren't completed yet") shown
  // in its own highlighted paragraph — used by the OFA/Fabrication/Project
  // completion confirms, which are manual and never blocked by it.
  function requestConfirm(title, message, run, warning) {
    setPendingAction({ title, message, run, warning });
  }

  async function confirmPendingAction() {
    if (!pendingAction) return;
    await pendingAction.run();
    setPendingAction(null);
  }

  function exportChangeOrdersCSV() {
    const headers = ["CO #", "Team", "Change", "Notes", "Date", "Hours", "Approval", "Billed", "Created By"];
    const rows = changeOrders.map((co) => [
      co.co_number,
      co.team,
      co.change_type,
      co.notes,
      co.date,
      co.hours,
      co.approval,
      co.billed ? "Yes" : "No",
      co.created_by,
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `change-orders-${projectName || "project"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const rfis = rfiData?.rfis || [];
  // Looked up by id (not stored as a snapshot) so changes made inside the
  // Mark Up workspace reflect the refetch immediately.
  const markupRfi = markupRfiId ? rfis.find((r) => r.id === markupRfiId) || null : null;
  const deletedEvents = deletedActivityData?.entries || [];
  const rfiTypes = [...new Set(rfis.map((r) => r.type).filter(Boolean))].sort();
  // Connection Design Queries have no stored addressee — they always go to the connection engineer.
  // Internal RFIs go to the admins.
  const rfiAddressee = (r) =>
    r.scope === "Internal" ? "Admin (internal)" : r.type === "Connection Design Query" ? "Connection Engineer (internal)" : r.addressed_to || "";
  const rfiAddressees = [...new Set(rfis.map(rfiAddressee).filter(Boolean))].sort();
  const rfiTime = (v) => parseDate(v)?.getTime() ?? null;
  const RFI_SORTS = {
    date_desc: { label: "Newest", cmp: (a, b) => cmpNullable(rfiTime(a.date), rfiTime(b.date), true) },
    date_asc: { label: "Oldest", cmp: (a, b) => cmpNullable(rfiTime(a.date), rfiTime(b.date)) },
    expected_asc: {
      label: "Expected: soonest",
      cmp: (a, b) => cmpNullable(rfiTime(a.expected_response_date), rfiTime(b.expected_response_date)),
    },
    expected_desc: {
      label: "Expected: latest",
      cmp: (a, b) => cmpNullable(rfiTime(a.expected_response_date), rfiTime(b.expected_response_date), true),
    },
    number_asc: {
      label: "RFI no. ↑",
      cmp: (a, b) => String(a.rfi_number ?? "").localeCompare(String(b.rfi_number ?? ""), undefined, { numeric: true }),
    },
    number_desc: {
      label: "RFI no. ↓",
      cmp: (a, b) => String(b.rfi_number ?? "").localeCompare(String(a.rfi_number ?? ""), undefined, { numeric: true }),
    },
    type: {
      label: "Type A–Z",
      cmp: (a, b) => String(a.type ?? "").localeCompare(String(b.type ?? "")),
    },
  };
  const rfiStatusPicks = rfiFilter.filter((v) => v.startsWith("status:")).map((v) => v.slice(7));
  const rfiScopePicks = rfiFilter.filter((v) => v.startsWith("scope:")).map((v) => v.slice(6));
  const filteredRfis = rfis
    .filter(
      (r) =>
        (!rfiStatusPicks.length || rfiStatusPicks.includes(r.status)) &&
        (!rfiScopePicks.length || rfiScopePicks.includes(r.scope || "External")) &&
        (!rfiTypeFilter || r.type === rfiTypeFilter) &&
        (!rfiAddresseeFilter || rfiAddressee(r) === rfiAddresseeFilter)
    )
    .sort((RFI_SORTS[rfiSort] || RFI_SORTS.date_desc).cmp);
  // Answered (every question has a response) are listed separately; everything else
  // — pending, overdue, awaiting approval — is unanswered.
  const unansweredRfis = filteredRfis.filter((r) => r.status !== "Returned");
  const answeredRfis = filteredRfis.filter((r) => r.status === "Returned");
  const rfiFiltersActive = rfiFilter.length > 0 || !!rfiTypeFilter || !!rfiAddresseeFilter;
  const clearRfiFilters = () => {
    setRfiFilter([]);
    setRfiTypeFilter("");
    setRfiAddresseeFilter("");
  };
  const submissionTypes = [...new Set(records.map((r) => r.submission_type).filter(Boolean))].sort();
  const sortedSubmissions = [...records].sort((a, b) => {
    const da = parseDate(a.sub_date_raw);
    const db = parseDate(b.sub_date_raw);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db - da;
  });
  const subSearchTerm = subSearch.trim().toLowerCase();
  const filteredSubmissions = sortedSubmissions.filter((r) => {
    if (subSearchTerm) {
      const haystack = [
        r.submission_name,
        r.submission_type,
        r.status,
        r.remarks,
        r.team,
        r.transmittal_number,
        r.steel_type,
        r.created_by,
        r.sub_date,
        r.due_date,
        fmtDateLong(r.sub_date_raw),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(subSearchTerm)) return false;
    }
    if (subTypeFilter && r.submission_type !== subTypeFilter) return false;
    return true;
  });
  // Shown in three groups: still to come, tentative (no fixed date yet), and done.
  const isDone = (r) => (r.tag || "").startsWith("completed");
  const submissionGroups = [
    { key: "upcoming", title: "Upcoming Submissions", icon: "bi-calendar-event", rows: filteredSubmissions.filter((r) => !isDone(r) && !r.tentative_date) },
    { key: "ytd", title: "Yet To Determine (Tentative Date)", icon: "bi-hourglass-split", rows: filteredSubmissions.filter((r) => !isDone(r) && r.tentative_date) },
    { key: "completed", title: "Completed", icon: "bi-check-circle", rows: filteredSubmissions.filter(isDone) },
  ];
  // Change Order filter bar — same layout as the RFI one (status / type / sort).
  const isAwaitingCoApproval = (co) => co.requires_approval && co.approval !== "Approved";
  const awaitingApprovalCount = changeOrders.filter(isAwaitingCoApproval).length;
  const coTypes = [...new Set(changeOrders.map((co) => co.change_type).filter(Boolean))].sort();
  const coNumberCmp = (a, b) => String(a.co_number ?? "").localeCompare(String(b.co_number ?? ""), undefined, { numeric: true });
  const CO_SORTS = {
    date_desc: { label: "Newest", cmp: (a, b) => cmpNullable(rfiTime(a.date), rfiTime(b.date), true) },
    date_asc: { label: "Oldest", cmp: (a, b) => cmpNullable(rfiTime(a.date), rfiTime(b.date)) },
    number_asc: { label: "CO no. ↑", cmp: coNumberCmp },
    number_desc: { label: "CO no. ↓", cmp: (a, b) => coNumberCmp(b, a) },
    hours_desc: { label: "Hours: most", cmp: (a, b) => (Number(b.hours) || 0) - (Number(a.hours) || 0) },
    hours_asc: { label: "Hours: least", cmp: (a, b) => (Number(a.hours) || 0) - (Number(b.hours) || 0) },
    type: { label: "Change A–Z", cmp: (a, b) => String(a.change_type ?? "").localeCompare(String(b.change_type ?? "")) },
  };
  const filteredChangeOrders = changeOrders
    .filter(
      (co) =>
        (coFilter === "All" ||
          (coFilter === "awaiting_approval" ? isAwaitingCoApproval(co) : getChangeOrderStatus(co).key === coFilter)) &&
        (!coTypeFilter || co.change_type === coTypeFilter)
    )
    .sort((CO_SORTS[coSort] || CO_SORTS.date_desc).cmp);
  const coFiltersActive = coFilter !== "All" || !!coTypeFilter;
  const clearCoFilters = () => {
    setCoFilter("All");
    setCoTypeFilter("");
  };

  async function copyUnansweredRfisEmail() {
    const text = unansweredRfisEmailText(rfis);
    if (!text) {
      toast.success("No unanswered RFI questions — nothing to copy.");
      return;
    }
    if (await copyText(text)) toast.success("Email with all unanswered RFI questions copied.");
    else toast.error("Could not copy to clipboard.");
  }

  function exportRfisCSV() {
    const headers = ["Internal / External", "Type", "RFI Number", "Title", "Questions", "RFI Date", "Expected Response", "Actual Return", "Status", "Answered", "Approval", "Approved By", "Created By"];
    const rows = rfis.map((r) => [
      r.scope || "External",
      r.type,
      r.rfi_number,
      r.title,
      (r.questions || []).map((q) => q.text).join(" | "),
      r.date,
      r.expected_response_date,
      r.actual_return_date,
      r.status,
      r.status === "Returned" ? "Answered" : "Unanswered",
      r.approval_status === "Pending" ? "Awaiting Approval" : "Approved",
      r.approved_by,
      r.created_by,
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rfis-${projectName || "project"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function openCreateRfi() {
    setEditingRfi(null);
    setRfiModalOpen(true);
  }

  // An admin editing an RFI that still awaits approval saves and approves it in one step.
  const approveOnSave = canApproveRfi && !!editingRfi && isAwaitingApproval(editingRfi);

  function submitRfi(form) {
    if (!approveOnSave) return saveRfi(form);
    requestConfirm(`Save and Approve ${form.type}`, `Save your changes and approve? ${approveRfiEffect(form)}`, () => saveRfi(form, true));
  }

  /** `thenMarkup` (Create modal's Mark Up button): once created, opens the new RFI's Mark Up workspace. */
  async function saveRfi(form, approve = false, { thenMarkup = false } = {}) {
    const payload = {
      project: projectName,
      scope: form.scope || "External",
      type: form.type,
      addressed_to: form.addressed_to || "",
      rfi_number: form.rfi_number || "",
      title: form.title,
      questions: form.questions || [],
      date: form.date,
      expected_response_date: form.expected_response_date,
      status_note: form.status_note || "",
      linked_submission_ids: form.linked_submission_ids || [],
    };
    try {
      const res = editingRfi
        ? await updateRfi.mutateAsync({
            id: editingRfi.id,
            // Lets the server refuse the save if the client answered after this form was opened.
            data: { ...payload, loaded_updated_at: editingRfi.updated_at || "" },
          })
        : await createRfi.mutateAsync(payload);
      if (approve) {
        try {
          const approval = await approveRfiMutation.mutateAsync({ id: editingRfi.id, approved: true });
          toast.success(approval.message || "RFI saved and approved.");
        } catch (e) {
          toast.error(`Changes saved, but not approved: ${e instanceof ApiError ? e.message : "failed to update approval."}`);
        }
      } else {
        toast.success(res.message || `${form.type} ${editingRfi ? "updated" : "created"}.`);
      }
      setRfiModalOpen(false);
      setEditingRfi(null);
      if (thenMarkup && !editingRfi && res.rfi) {
        await refetchRfis(); // the workspace looks the RFI up in the refetched list
        setMarkupRfiId(res.rfi.id);
      } else {
        refetchRfis();
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save RFI.");
    }
  }

  async function confirmDeleteRfi() {
    try {
      const res = await deleteRfi.mutateAsync({ id: deleteTargetRfi.id });
      toast.success(res.message || `"${deleteTargetRfi.title}" deleted.`);
      setDeleteTargetRfi(null);
      refetchRfis();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to delete RFI.");
    }
  }

  /** What approving does, for the confirm step — an Internal RFI's open questions go out as a new External RFI. */
  function approveRfiEffect(rfi) {
    return rfi.scope === "Internal"
      ? "This closes the Internal RFI and creates a new External RFI (next number) with only the questions that have no response."
      : "It will then show on reminders and the weekly status report.";
  }

  /** Admin approval, confirmed in ApproveRfiModal. Resolves to the RFI that went out (for an Internal RFI, the
   * External one just created from it; true when none was), or false when it failed. */
  async function approveRfi(rfi) {
    try {
      const res = await approveRfiMutation.mutateAsync({ id: rfi.id, approved: true });
      toast.success(res.message || "RFI approved.");
      refetchRfis();
      return (rfi.scope === "Internal" ? res.external_rfi : res.rfi) || true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to update approval.");
      return false;
    }
  }

  // Requires every record already completed (button is disabled otherwise —
  // see submissionCompleted below); the server re-checks this too. One-way
  // once confirmed here, unless a fresh submission is later added to the
  // project, which auto-clears it server-side (POST /api/records).
  function confirmMarkProjectCompleted() {
    requestConfirm(
      "Mark Project Completed",
      `Mark "${projectName}" as completed? Every submission in this project is already completed.`,
      async () => {
        await onMarkProjectCompleted?.();
      }
    );
  }

  // OFA/Fabrication completion is fully manual (no "every submission in
  // that group completed" gate) — clicking these just sets the signoff,
  // same as Project Completed above but without the completeness check.
  // Any not-yet-completed submissions in that group are surfaced as a
  // warning in the confirm modal (see ofaIncomplete/fabIncomplete above)
  // rather than blocking the action.
  function incompleteWarning(incomplete) {
    if (!incomplete.length) return undefined;
    const names = incomplete.map((r) => r.submission_name).join(", ");
    return `${incomplete.length} submission${incomplete.length > 1 ? "s" : ""} in this stage ${
      incomplete.length > 1 ? "aren't" : "isn't"
    } completed yet: ${names}.`;
  }

  function confirmMarkOfaCompleted() {
    requestConfirm(
      "Complete OFA",
      `Mark OFA – Issued for Approval complete for "${projectName}"?`,
      async () => {
        await onMarkOfaCompleted?.();
      },
      incompleteWarning(ofaIncomplete)
    );
  }

  function confirmMarkFabCompleted() {
    requestConfirm(
      "Complete Fabrication",
      `Mark Fabrication complete for "${projectName}"?`,
      async () => {
        await onMarkFabCompleted?.();
      },
      incompleteWarning(fabIncomplete)
    );
  }

  // `typeStage` is whichever of the two middle stages the project is
  // furthest along in — Fabrication once it's been reached, else OFA — so
  // the Type/Type Date fields below always track the project's most
  // advanced submission, even after the project completes. Each individual
  // submission's own type-complete flag (set via the now-removed "Mark Stage
  // Complete" control on the "more info" popup) still feeds buildTypeStage
  // in lib/projectLifecycle.js for any submission marked complete previously.
  const typeStage = stages[2].reached ? stages[2] : stages[1];
  const submissionCompleted = stages[3].reached;

  const client = mostCommonValue(records.map((r) => r.client));
  const teams = [...new Set(records.map((r) => r.team).filter(Boolean))];
  const creators = [...new Set(records.map((r) => r.created_by).filter(Boolean))];
  const activity = isClient ? buildClientActivity(rfis) : buildCombinedActivity({ records, changeOrders, rfis, deletedEvents });
  const latestRemark = [...records].reverse().find((r) => r.remarks)?.remarks;

  const statusCounts = records.reduce((acc, r) => {
    acc[r.tag] = (acc[r.tag] || 0) + 1;
    return acc;
  }, {});

  const pctClass = avgPct >= 100 ? "lifecycle-pct-done" : avgPct === 0 ? "lifecycle-pct-zero" : "lifecycle-pct-mid";

  // Pre-fill for the Change Order application (the CO form's "Download application"
  // and the cover of the CO markup package).
  const coApplicationDefaults = {
    customer: projectDetail?.client || client || "",
    project: projectName,
    job_number: projectDetail?.job_number || "",
    attention: projectDetail?.client_project_manager || "",
    from: "Lee Luck",
  };

  /** Client login: opens the CO application PDF (the same document staff download) in a new tab. */
  async function openCoPdf(co) {
    const win = window.open("", "_blank"); // opened before the await, so it isn't blocked as a popup
    try {
      const app = cleanApplication(applicationValues({ saved: co.application, defaults: coApplicationDefaults, notes: co.notes }));
      const { pdfDoc } = await buildChangeOrderPdf(co, app);
      const url = URL.createObjectURL(new Blob([await pdfDoc.save()], { type: "application/pdf" }));
      if (win) win.location.href = url;
      else window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      win?.close();
      toast.error(`Couldn't open the change order: ${e.message}`);
    }
  }

  /** Client login: sends Approve / Reject / Revise & Resubmit from ClientCoResponseModal. */
  async function submitCoResponse({ decision, comment }) {
    if (!coResponse) return;
    try {
      const res = await respondCO.mutateAsync({ id: coResponse.co.id, decision, comment });
      toast.success(res.message || "Response sent.");
      setCoResponse((cur) => cur && { ...cur, decision: null }); // stays open, showing the answer just sent
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't send your response.");
    }
  }

  return (
    <>
      <div className="card-form lifecycle-card">
        <div className="lifecycle-head">
          <div className="dp-header-left">
            <span className="dp-icon dp-icon-indigo">
              <i className="bi bi-diagram-3-fill" />
            </span>
            <div>
              <div className="lifecycle-title">Project Lifecycle</div>
              <div className="lifecycle-subtitle">Timeline proportional to stage dates</div>
            </div>
          </div>
          <div className="lifecycle-actions">
            {canEditRfi && (
              <button type="button" className="btn btn-sm btn-outline-warning" onClick={openCreateRfi}>
                <i className="bi bi-file-earmark-text" /> RFI / Clarification
              </button>
            )}
            {(canEditCoRfi || isCoordinator) && (
              <button type="button" className="btn btn-sm btn-outline-success" onClick={openCreateCO}>
                <i className="bi bi-cash-coin" /> Change Order
              </button>
            )}
            {onMarkOfaCompleted && (
              ofaCompleted ? (
                <span className="badge lifecycle-badge-done">
                  <i className="bi bi-check-lg" /> OFA COMPLETED
                </span>
              ) : (
                canEdit && (
                  <button type="button" className="btn btn-sm btn-outline-primary" onClick={confirmMarkOfaCompleted}>
                    <i className="bi bi-flag-fill" /> Complete OFA
                  </button>
                )
              )
            )}
            {onMarkFabCompleted && (
              fabCompleted ? (
                <span className="badge lifecycle-badge-done">
                  <i className="bi bi-check-lg" /> FABRICATION COMPLETED
                </span>
              ) : (
                canEdit && (
                  <button type="button" className="btn btn-sm btn-outline-primary" onClick={confirmMarkFabCompleted}>
                    <i className="bi bi-flag-fill" /> Complete Fabrication
                  </button>
                )
              )
            )}
            {onMarkProjectCompleted && (
              projectCompleted ? (
                <span className="badge lifecycle-badge-done">
                  <i className="bi bi-check-lg" /> PROJECT COMPLETED
                </span>
              ) : (
                canEdit && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!submissionCompleted}
                    title={submissionCompleted ? "Mark this project completed" : "Every submission must be completed first"}
                    onClick={confirmMarkProjectCompleted}
                  >
                    <i className="bi bi-flag-fill" /> Mark Project Completed
                  </button>
                )
              )
            )}
          </div>
        </div>

        <div className="lifecycle-scroll">
        <div className="lifecycle-track" style={{ "--lc-min": `${trackMinWidth}px` }}>
          <div
            className="lifecycle-track-line"
            style={{ left: `${posFor(0)}%`, width: `${posFor(stages.length - 1) - posFor(0)}%` }}
          />
          <div
            className="lifecycle-track-fill"
            style={{ left: `${posFor(0)}%`, width: `${posFor(currentIndex - 1) - posFor(0)}%` }}
          />
          {stages.map((s, i) => {
            const positionState = i + 1 < currentIndex ? "done" : i + 1 === currentIndex ? "current" : "pending";
            // "Project Received" has no signoff of its own — position alone
            // decides it. The other three only ever render as "done" once
            // their own manual signoff is set (projectCompleted/ofaCompleted/
            // fabCompleted) — NOT merely because a later stage has since been
            // reached (e.g. a FAB submission showing up doesn't retroactively
            // finish OFA). Reached-but-not-yet-signed-off renders as "current"
            // (still open) even if a later stage is now the positional
            // currentIndex.
            const manualSignoff =
              s.key === "completed" ? projectCompleted : s.key === "ofa" ? ofaCompleted : s.key === "fabrication" ? fabCompleted : null;
            const state =
              manualSignoff === null ? positionState : positionState === "pending" ? "pending" : manualSignoff ? "done" : "current";
            return (
              <div key={s.key} className={`lifecycle-step lifecycle-step-${state}`} style={{ left: `${posFor(i)}%` }}>
                <div className="lifecycle-circle">{state === "done" ? <i className="bi bi-check-lg" /> : i + 1}</div>
                <div className="lifecycle-step-label">{s.label}</div>
                {state === "current" ? (
                  <span className="badge lifecycle-badge-active">ACTIVE</span>
                ) : state === "done" ? (
                  <span className="badge lifecycle-badge-done">DONE</span>
                ) : (
                  <span className="badge lifecycle-badge-pending">PENDING</span>
                )}
              </div>
            );
          })}
          {[
            ...dotPositions(ofaDots, posFor(0), posFor(1)),
            ...dotPositions(fabDots, posFor(1), posFor(2)),
          ].map(({ cluster, left }, i) => (
            <button
              key={i}
              type="button"
              className="lifecycle-type-dot"
              style={{ left: `${left}%` }}
              title={`${cluster.records.length} submission${cluster.records.length > 1 ? "s" : ""} — ${
                fmtDateLong(cluster.date) || "No date"
              }`}
              onClick={() => setDotPopup(cluster)}
            >
              {cluster.records.length > 1 && <span className="lifecycle-dot-count">{cluster.records.length}</span>}
            </button>
          ))}
        </div>
        </div>

        <div className="lifecycle-footer">
          <span>
            Stage {currentIndex} of {stages.length} — {stages[currentIndex - 1].label}
          </span>
          {/* A client sees no completion figure here. */}
          {!isClient && <span className={`lifecycle-pct ${pctClass}`}>{avgPct}%</span>}
        </div>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <div className="detail-panel">
            <PanelHeader
              icon="bi-list-check"
              color="blue"
              title="Submission Details"
              subtitle="Every submission in this project"
              count={records.length}
            />
            <div className="filter-bar d-flex flex-wrap gap-2">
              <div className="input-group" style={{ maxWidth: 260 }}>
                <span className="input-group-text"><i className="bi bi-search" /></span>
                <input
                  type="search"
                  className="form-control"
                  placeholder="Search submissions…"
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  aria-label="Search submissions"
                />
              </div>
              <select className="form-select" style={{ maxWidth: 180 }} value={subTypeFilter} onChange={(e) => setSubTypeFilter(e.target.value)}>
                <option value="">All types</option>
                {submissionTypes.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="detail-panel-body">
              {filteredSubmissions.length ? (
                <>
                {submissionGroups.filter((g) => g.rows.length).map((g) => {
                // Only completed submissions await a BFA, so only that group has the BFA column.
                const withBfa = g.key === "completed";
                const gridClass = `submission-grid${withBfa ? " with-bfa" : ""}${isClient ? " no-pct" : ""}`;
                // Due date, then Status. In the Completed group the status reads plain
                // "COMPLETED" for everyone, without the "(OVERDUE nd)".
                const statusBadge = (r) =>
                  withBfa ? <StatusBadge status="COMPLETED" tag="completed" /> : <StatusBadge status={r.status} tag={r.tag} />;
                const dateCell = (r) => (r.tentative_date && !isDone(r) ? "YTD" : fmtDateLong(r.due_date_raw) || "Not set");
                return (
                <div key={g.key} className="submission-group">
                  <div className={`submission-group-title submission-group-${g.key}`}>
                    <i className={`bi ${g.icon}`} /> {g.title} <span className="badge bg-secondary">{g.rows.length}</span>
                  </div>
                  {/* Column headings — every row of the group uses the same fixed grid. */}
                  <div className={`${gridClass} submission-grid-head`} aria-hidden="true">
                    <span>Submission</span>{withBfa && <span>BFA</span>}<span>Due Date</span><span>Status</span>{!isClient && <span>%</span>}<span className="text-end">Actions</span>
                  </div>
                <div className="submission-row-list">
                  {g.rows.map((r) => (
                    <div key={r.id} className={`submission-row ${gridClass}`}>
                      <div className="submission-row-main">
                        <span className="submission-row-name">{r.submission_name}</span>
                        <span className="submission-row-type">{r.submission_type}</span>
                      </div>
                        {/* Kept even when empty (e.g. a FAB, which needs no BFA), so every column lines up. */}
                        {withBfa && <span className="sg-cell"><BfaTag record={r} /></span>}
                        <span className="submission-row-date">
                          {dateCell(r)}
                          {!withBfa && !r.tentative_date && <HolidayFlag flag={holidayFlags.get(r.id)} />}
                        </span>
                        <span className="sg-cell">{statusBadge(r)}</span>
                        {!isClient && <span className="sg-cell"><span className="submission-row-pct">{r.percentage ?? 0}%</span></span>}
                        <div className="submission-row-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary"
                          title="View details"
                          onClick={() =>
                            setDotPopup({ date: parseDate(r.sub_date_raw) || parseDate(r.created_at_raw), records: [r] })
                          }
                        >
                          <i className="bi bi-info-circle" />
                        </button>
                        {/* Archived: only kept in the Completed Log (its live record is gone). The same
                            Edit modal saves it to that entry instead (SubmissionsDrilldown's confirmUpdate),
                            so it follows the Completed Log edit permission; there's nothing live to delete. */}
                        {(r.archived ? !!user?.can_edit_completed_log : canEdit) && onEditRecord && (
                          <button type="button" className="btn btn-sm btn-outline-primary" title="Edit" onClick={() => onEditRecord(r)}>
                            <i className="bi bi-pencil" />
                          </button>
                        )}
                        {!r.archived && canDelete && onDeleteRecord && (
                          <button type="button" className="btn btn-sm btn-outline-danger" title="Delete" onClick={() => onDeleteRecord(r)}>
                            <i className="bi bi-trash" />
                          </button>
                        )}
                        </div>
                    </div>
                  ))}
                </div>
                </div>
                );
                })}
                </>
              ) : (
                records.length ? (
                  <div className="empty-state">
                    <i className="bi bi-funnel" />
                    <div>No matching submissions</div>
                    <div className="text-muted small">Try a different filter</div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <i className="bi bi-inbox" />
                    <div>No submissions yet</div>
                    <div className="text-muted small">Submissions added to this project will appear here</div>
                  </div>
                )
              )}
            </div>
          </div>

          <div className="co-rfi-row">
            <div className="detail-panel" id="change-order-section">
              <PanelHeader
                icon="bi-cash-coin"
                color="green"
                title="Change Orders"
                subtitle="Approved and pending changes to scope, cost, or schedule"
                count={changeOrders.length}
                actions={!isClient &&
                  <>
                    {!viewOnly && (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary"
                        onClick={exportChangeOrdersCSV}
                        disabled={!changeOrders.length}
                      >
                        <i className="bi bi-download" /> Export
                      </button>
                    )}
                    {canCreateCo && (
                      <button type="button" className="btn btn-sm btn-success" onClick={openCreateCO}>
                        <i className="bi bi-plus-lg" /> Add CO
                      </button>
                    )}
                  </>
                }
              />
              {changeOrders.length > 0 && (
                <div className="rfi-filter-bar rfi-filter-row">
                  <span className="rfi-filter-label">Filter:</span>
                  {!isClient && <select
                    className="form-select form-select-sm rfi-filter-select"
                    value={coFilter}
                    onChange={(e) => setCoFilter(e.target.value)}
                    title="Filter by status"
                  >
                    <option value="All">All statuses</option>
                    {CHANGE_ORDER_STATUSES.map((st) => (
                      <option key={st.key} value={st.key}>
                        {st.label}
                      </option>
                    ))}
                    {(awaitingApprovalCount > 0 || coFilter === "awaiting_approval") && (
                      <option value="awaiting_approval">Awaiting Approval ({awaitingApprovalCount})</option>
                    )}
                  </select>}
                  <select
                    className="form-select form-select-sm rfi-filter-select"
                    value={coTypeFilter}
                    onChange={(e) => setCoTypeFilter(e.target.value)}
                    title="Filter by change type"
                  >
                    <option value="">All types</option>
                    {coTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <span className="rfi-filter-sort" title="Sort change orders">
                    <i className="bi bi-sort-down" />
                    <select
                      className="form-select form-select-sm rfi-filter-select"
                      value={coSort}
                      onChange={(e) => setCoSort(e.target.value)}
                    >
                      {Object.entries(CO_SORTS).filter(([key]) => !isClient || !key.startsWith("hours")).map(([key, srt]) => (
                        <option key={key} value={key}>
                          {srt.label}
                        </option>
                      ))}
                    </select>
                  </span>
                  {coFiltersActive && (
                    <button
                      type="button"
                      className="btn btn-sm btn-link rfi-filter-clear"
                      onClick={clearCoFilters}
                      title="Clear filters"
                    >
                      <i className="bi bi-x-circle" />
                    </button>
                  )}
                  <span className="rfi-filter-count">
                    {filteredChangeOrders.length} of {changeOrders.length}
                  </span>
                </div>
              )}
              <div className="detail-panel-body">
                {filteredChangeOrders.length ? (
                  <div className="co-list">
                    {filteredChangeOrders.map((co) => (
                      <ChangeOrderCard
                        key={co.id}
                        co={co}
                        canEdit={canEditCo(co)}
                        canDelete={canDeleteChangeOrders && (!isCoordinator || coStillOpen(co))}
                        onEdit={openEditCO}
                        onDelete={setDeleteTargetCO}
                        onApproval={confirmCoApproval}
                        onMarkup={() => setMarkupCoId(co.id)}
                        canMarkup={canMarkupCo(co)}
                        clientView={isClient}
                        submissionOptions={records}
                        onOpenPdf={isClient ? openCoPdf : undefined}
                        onRespond={isClient ? (c, decision) => setCoResponse({ co: c, decision }) : undefined}
                        // A reviewer has no Edit button, so the card itself opens the (read-only) details.
                        onOpen={isClient ? (c) => setCoResponse({ co: c, decision: null }) : viewOnly ? openEditCO : undefined}
                        showTotal={showCoTotal || isClient}
                      />
                    ))}
                  </div>
                ) : changeOrders.length ? (
                  <div className="empty-state">
                    <i className="bi bi-funnel" />
                    <div>
                      {coTypeFilter
                        ? "No change orders match these filters"
                        : coFilter === "awaiting_approval"
                          ? "No change orders awaiting approval"
                          : `No ${(CHANGE_ORDER_STATUSES.find((s) => s.key === coFilter)?.label || coFilter).toLowerCase()} change orders`}
                    </div>
                    <div className="text-muted small">Try a different filter</div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <i className="bi bi-cash-stack" />
                    <div>No change orders yet</div>
                    {canCreateCo && <div className="text-muted small">Click "+ Add CO" to create one</div>}
                  </div>
                )}
              </div>
            </div>

            <div className="detail-panel" id="rfi-section">
              <PanelHeader
                icon="bi-file-earmark-text-fill"
                color="amber"
                title="RFI / Clarification"
                subtitle="Questions and clarifications for this project"
                count={rfis.length}
                actions={!isClient && !viewOnly &&
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      onClick={copyUnansweredRfisEmail}
                      disabled={!rfis.length}
                      title="Copy one email listing every unanswered RFI question"
                    >
                      <i className="bi bi-envelope" /> Copy email
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      onClick={exportRfisCSV}
                      disabled={!rfis.length}
                    >
                      <i className="bi bi-download" /> Export
                    </button>
                    {canEditRfi && (
                      <button type="button" className="btn btn-sm btn-warning" onClick={openCreateRfi}>
                        <i className="bi bi-plus-lg" /> Add
                      </button>
                    )}
                  </>
                }
              />
              {rfis.length > 0 && (
                <div className="rfi-filter-bar rfi-filter-row">
                  <span className="rfi-filter-label">Filter:</span>
                  <MultiSelectDropdown
                    value={rfiFilter}
                    onChange={setRfiFilter}
                    placeholder="All statuses"
                    options={[
                      { header: "Status" },
                      ...(isClient ? [] : [["status:Awaiting Approval", "Awaiting Approval"]]),
                      ["status:Pending", "Pending"],
                      ["status:Overdue", "Overdue"],
                      ["status:Returned", "Returned"],
                      ...(isClient
                        ? []
                        : [{ header: "Internal / External" }, ["scope:Internal", "Internal"], ["scope:External", "External"]]),
                    ]}
                  />
                  <select
                    className="form-select form-select-sm rfi-filter-select"
                    value={rfiTypeFilter}
                    onChange={(e) => setRfiTypeFilter(e.target.value)}
                    title="Filter by RFI type"
                  >
                    <option value="">All types</option>
                    {rfiTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    className="form-select form-select-sm rfi-filter-select"
                    value={rfiAddresseeFilter}
                    onChange={(e) => setRfiAddresseeFilter(e.target.value)}
                    title="Filter by who the RFI is addressed to"
                  >
                    <option value="">All addressees</option>
                    {rfiAddressees.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                  <span className="rfi-filter-sort" title="Sort RFIs">
                    <i className="bi bi-sort-down" />
                    <select
                      className="form-select form-select-sm rfi-filter-select"
                      value={rfiSort}
                      onChange={(e) => setRfiSort(e.target.value)}
                    >
                      {Object.entries(RFI_SORTS).map(([key, s]) => (
                        <option key={key} value={key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </span>
                  {rfiFiltersActive && (
                    <button
                      type="button"
                      className="btn btn-sm btn-link rfi-filter-clear"
                      onClick={clearRfiFilters}
                      title="Clear filters"
                    >
                      <i className="bi bi-x-circle" />
                    </button>
                  )}
                  <span className="rfi-filter-count">
                    {filteredRfis.length} of {rfis.length}
                  </span>
                </div>
              )}
              <div className="detail-panel-body">
                {filteredRfis.length ? (
                  [
                    { key: "unanswered", label: "Unanswered", icon: "bi-hourglass-split", list: unansweredRfis },
                    { key: "answered", label: "Answered", icon: "bi-check-circle-fill", list: answeredRfis },
                  ]
                    .filter((g) => g.list.length)
                    .map((g) => (
                      <div className={`rfi-group rfi-group-${g.key}`} key={g.key}>
                        <div className="rfi-group-label">
                          <i className={`bi ${g.icon}`} /> {g.label} <span className="rfi-group-count">{g.list.length}</span>
                        </div>
                        <div className="co-list">
                          {g.list.map((rfi) => (
                            <RfiCard
                              key={rfi.id}
                              rfi={rfi}
                              canEdit={canEditRfi}
                              canDelete={canDeleteRfis}
                              canApprove={canApproveRfi}
                              onApprove={setApproveTargetRfi}
                              onDelete={setDeleteTargetRfi}
                              onView={() => setMarkupRfiId(rfi.id)}
                              onEmail={isClient || viewOnly ? undefined : () => setEmailRfiId(rfi.id)}
                              onMarkup={() => setMarkupRfiId(rfi.id)}
                            />
                          ))}
                        </div>
                      </div>
                    ))
                ) : rfis.length ? (
                  <div className="empty-state">
                    <i className="bi bi-funnel" />
                    <div>
                      {rfiFiltersActive ? "No RFIs match these filters" : "No RFIs"}
                    </div>
                    <div className="text-muted small">Try a different filter</div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <i className="bi bi-clipboard" />
                    <div>No RFIs yet</div>
                    {canEditRfi && <div className="text-muted small">Click "+ Add" to create one</div>}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="detail-side">
          {/* A client login gets neither the project image nor the Project Details panel. */}
          {!isClient && <ProjectImagePanel
            projectName={projectName}
            imageFilename={projectImageFilename}
            canEdit={canEdit}
            onChanged={onProjectImageChanged}
          />}

          {!isClient && <div className="detail-panel">
            <PanelHeader
              icon="bi-info-circle-fill"
              color="blue"
              title="Project Details"
              subtitle="Key info about this project"
            />
            <div className="detail-panel-body">
              <div className="dp-fields-grid">
                <div className="dp-field">
                  <div className="dp-field-label">Client</div>
                  <div className="dp-field-value">{client || "—"}</div>
                </div>
                {!isClient && (
                  <div className="dp-field">
                    <div className="dp-field-label">Team</div>
                    <div className="dp-field-value">{teams.join(", ") || "Unassigned"}</div>
                  </div>
                )}
                <div className="dp-field">
                  <div className="dp-field-label">Start Date</div>
                  <div className="dp-field-value">{fmtDateLong(stages[0].date) || "Not set"}</div>
                </div>
                <div className="dp-field">
                  <div className="dp-field-label">{typeStage.submissionType ? `${typeStage.submissionType} Date` : "Type Date"}</div>
                  <div className="dp-field-value">{fmtDateLong(typeStage.date) || "Not set"}</div>
                </div>
                <div className="dp-field">
                  <div className="dp-field-label">Type</div>
                  <div className="dp-field-value">{typeStage.submissionType || "—"}</div>
                </div>
                {!isClient && (
                  <div className="dp-field">
                    <div className="dp-field-label">Created By</div>
                    <div className="dp-field-value">{creators.join(", ") || "—"}</div>
                  </div>
                )}
                <div className="dp-field">
                  <div className="dp-field-label">OFA Completed</div>
                  <div className="dp-field-value">{ofaCompleted ? fmtDateTimeLong(ofaCompletedAt) || "Yes" : "Not yet"}</div>
                </div>
                <div className="dp-field">
                  <div className="dp-field-label">Fabrication Completed</div>
                  <div className="dp-field-value">{fabCompleted ? fmtDateTimeLong(fabCompletedAt) || "Yes" : "Not yet"}</div>
                </div>
                <div className="dp-field">
                  <div className="dp-field-label">Project Completed</div>
                  <div className="dp-field-value">
                    {projectCompleted ? fmtDateTimeLong(projectCompletedAt) || "Yes" : "Not yet"}
                  </div>
                </div>
              </div>
              {latestRemark && <div className="dp-note">"{latestRemark}"</div>}
              <div className="dp-tags">
                {Object.entries(statusCounts).map(([tag, count]) => (
                  <span key={tag} className={`badge badge-${tag}`}>
                    {count} {tag.replace(/_/g, " ")}
                  </span>
                ))}
              </div>
            </div>
          </div>}

          {linksRecordId && (
            <div className="detail-panel">
              <PanelHeader
                icon="bi-link-45deg"
                color="blue"
                title="Linked Submissions"
                subtitle="OFA(s) this follows up on, and follow-ups to it"
              />
              <div className="detail-panel-body">
                <RecordLinks recordId={linksRecordId} showEmpty />
              </div>
            </div>
          )}

          <div className="detail-panel">
            <PanelHeader
              icon="bi-clock-history"
              color="teal"
              title="Activity"
              subtitle={isClient ? "Your recent responses" : "Recent updates and changes"}
            />
            <div className="detail-panel-body">
              {activity.length ? (
                activity.map((ev, i) => (
                  <div key={i} className="activity-item">
                    <span className="activity-dot" />
                    <div>
                      <div className="activity-title">{ev.title}</div>
                      <div className="activity-meta">
                        {!isClient && `${ev.user} · `}{ev.dateStr}
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-muted small">No activity yet.</div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={!!pendingAction}
        onClose={() => setPendingAction(null)}
        title={pendingAction?.title || "Confirm"}
        aboveModals
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setPendingAction(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={confirmPendingAction} disabled={updateRfi.isPending || approveRfiMutation.isPending}>Confirm</button>
          </>
        }
      >
        <p className={pendingAction?.warning ? "" : "mb-0"}>{pendingAction?.message}</p>
        {pendingAction?.warning && <p className="mb-0 confirm-warning">⚠ {pendingAction.warning}</p>}
      </Modal>

      <Modal
        open={!!dotPopup}
        onClose={() => setDotPopup(null)}
        title={
          dotPopup
            ? `${fmtDateLong(dotPopup.date) || "No date"} — ${dotPopup.records.length} submission${
                dotPopup.records.length > 1 ? "s" : ""
              }`
            : ""
        }
      >
        {dotPopup?.records.map((r, i) => (
          <div key={r.id} className={i > 0 ? "dot-popup-record dot-popup-record-sep" : "dot-popup-record"}>
            <div className="dot-popup-title">
              <span className="dot-popup-type">{r.submission_type}</span> {r.submission_name}
            </div>
            <div className="dp-fields-grid">
              <div className="dp-field">
                <div className="dp-field-label">Submission #</div>
                <div className="dp-field-value">#{r.id}</div>
              </div>
              {!isClient && <div className="dp-field">
                <div className="dp-field-label">Sub Date</div>
                <div className="dp-field-value">{fmtDateLong(r.sub_date_raw) || "Not set"}</div>
              </div>}
              <div className="dp-field">
                <div className="dp-field-label">Due Date</div>
                <div className="dp-field-value">{fmtDateLong(r.due_date_raw) || "Not set"}</div>
              </div>
              {!isClient && <>
              <div className="dp-field">
                <div className="dp-field-label">Team</div>
                <div className="dp-field-value">{r.team || "—"}</div>
              </div>
              <div className="dp-field">
                <div className="dp-field-label">Created By</div>
                <div className="dp-field-value">{r.created_by || "—"}</div>
              </div>
              <div className="dp-field">
                <div className="dp-field-label">Percentage</div>
                <div className="dp-field-value">{r.percentage ?? 0}%</div>
              </div>
              </>}
            </div>
            <div className="dot-popup-status">
              <StatusBadge status={r.status} tag={r.tag} />
              <BfaTag record={r} />
            </div>
            {r.remarks && <div className="dp-note">"{r.remarks}"</div>}
            <RecordLinks recordId={r.id} />
          </div>
        ))}
      </Modal>

      <CreateChangeOrderModal
        open={coModalOpen}
        onClose={() => {
          setCoModalOpen(false);
          setEditingCO(null);
        }}
        onSubmit={submitChangeOrder}
        submitting={editingCO ? updateCO.isPending : createCO.isPending}
        initial={editingCO}
        needsApproval={isTeamLead && !!editingCO?.requires_approval}
        canEditPeFee={user?.role === "admin" || user?.role === "management"}
        submissionOptions={records}
        applicationDefaults={coApplicationDefaults}
        onApplicationError={(msg) => toast.error(msg)}
        onApplicationSuccess={(msg) => toast.success(msg)}
        // Opens the same workspace as the card's Mark Up button, above this modal.
        onMarkup={
          editingCO && (canMarkupCo(editingCO) || editingCoLive?.markup_doc_count > 0) ? () => setMarkupCoId(editingCO.id) : undefined
        }
        markupDocCount={editingCoLive?.markup_doc_count || 0}
        livePoints={editingCoLive?.points}
        savedDetails={coSavedDetails}
        // New CO: Mark Up creates it first (same roles as marking up, see canMarkupCo).
        onCreateAndMarkup={!editingCO && canEditRfi ? (form) => submitChangeOrder(form, { thenMarkup: true }) : undefined}
        // Opened from a Reminders link by someone who can't edit this CO: view only.
        readOnly={!!editingCO && !canEditCo(editingCO)}
        // The client's Approve / Reject / Revise & Resubmit answers, so their comments are in view while revising.
        readOnlyExtra={
          editingCoLive?.client_responses?.length ? (
            <div className="co-client-panel">
              <ClientResponseHistory responses={editingCoLive.client_responses} title="Client response" />
            </div>
          ) : null
        }
      />

      {deleteTargetCO && (
        <div className="st-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDeleteTargetCO(null)}>
          <div className="st-modal" style={{ maxWidth: 420 }}>
            <div className="st-modal-header header-danger">
              <h5 className="m-0">Delete Change Order</h5>
            </div>
            <div className="st-modal-body">
              <p className="m-0">
                Delete Change Order <strong>#{deleteTargetCO.co_number}</strong> ({deleteTargetCO.change_type})?
              </p>
            </div>
            <div className="st-modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteTargetCO(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={confirmDeleteCO} disabled={deleteCO.isPending}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {/* Client login: the CO's details, read-only, with their Approve / Reject / Revise & Resubmit below. */}
      {isClient && (
        <CreateChangeOrderModal
          open={!!coResponseLive}
          readOnly
          initial={coResponseLive}
          onClose={() => setCoResponse(null)}
          onSubmit={() => {}}
          submissionOptions={records}
          applicationDefaults={coApplicationDefaults}
          onOpenPdf={openCoPdf}
          readOnlyExtra={
            coResponseLive && (
              <ClientCoResponsePanel co={coResponseLive} decision={coResponse?.decision} onSubmit={submitCoResponse} submitting={respondCO.isPending} />
            )
          }
        />
      )}

      <CreateRfiModal
        open={rfiModalOpen}
        onClose={() => {
          setRfiModalOpen(false);
          setEditingRfi(null);
        }}
        onSubmit={submitRfi}
        submitting={editingRfi ? updateRfi.isPending : createRfi.isPending}
        initial={editingRfi}
        submissionOptions={records}
        canAnswerInternal={canApproveRfi}
        approveOnSave={approveOnSave}
        onCreateAndMarkup={!editingRfi && canEditRfi ? (form) => saveRfi(form, false, { thenMarkup: true }) : undefined}
      />

      {/* Rendered here, outside .detail-panel, deliberately — .detail-panel:hover
       * applies a `transform`, which turns it into the containing block for any
       * position:fixed descendant (see .settings-permission-card:hover's comment
       * in globals.css), clipping it to the panel instead of the viewport. */}
      <ApproveRfiModal rfi={approveTargetRfi} onClose={() => setApproveTargetRfi(null)} onApprove={() => approveRfi(approveTargetRfi)} />
      <RfiEmailModal rfiId={emailRfiId} onClose={() => setEmailRfiId(null)} />
      <RfiMarkupWorkspace open={!!markupRfi} onClose={() => setMarkupRfiId(null)} rfi={markupRfi} canEdit={canEditRfi} submissionOptions={records} />
      <RfiMarkupWorkspace
        open={!!markupCo}
        onClose={() => setMarkupCoId(null)}
        record={markupCo}
        kind={CHANGE_ORDER_MARKUP}
        canEdit={!!markupCo && canMarkupCo(markupCo)}
        applicationDefaults={coApplicationDefaults}
        submissionOptions={records}
        onDetailsSaved={setCoSavedDetails}
      />

      {deleteTargetRfi && (
        <div className="st-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDeleteTargetRfi(null)}>
          <div className="st-modal" style={{ maxWidth: 420 }}>
            <div className="st-modal-header header-danger">
              <h5 className="m-0">Delete RFI / Clarification</h5>
            </div>
            <div className="st-modal-body">
              <p className="m-0">
                Delete <strong>{deleteTargetRfi.type}</strong> "{deleteTargetRfi.title}"?
              </p>
            </div>
            <div className="st-modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteTargetRfi(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={confirmDeleteRfi} disabled={deleteRfi.isPending}>Delete</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
