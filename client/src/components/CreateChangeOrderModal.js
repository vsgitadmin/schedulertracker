"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import SearchableDropdown from "./SearchableDropdown";
import StatusBadge from "./StatusBadge";
import { api, ApiError } from "../lib/api";
import { downloadChangeOrderPdf } from "../lib/changeOrderPdf";
import { fmtDateLong } from "../lib/projectLifecycle";
import ChangeOrderApplicationFields, { applicationValues, cleanApplication } from "./ChangeOrderApplicationFields";

export const CHANGE_TYPES = ["Revision", "Re-approval", "Scope Addition", "Scope Reduction", "Design Change", "Material Substitution", "Timeline Extension", "Budget Adjustment", "Client Request", "RFI Response", "Drawing Update", "Specification Change", "Site Condition"];
export const CURRENCIES = ["USD", "EUR", "GBP", "INR", "CAD", "AUD"];

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const EMPTY_FORM = { co_number: "", team: "", date: todayISO(), change_type: "", notes: "", hours: "", linked_submission_ids: [], approval: "Pending", billed: false, client_approved: "No", client_approved_date: "", currency: "USD", amount: "", change_items: [], pe_fee: "", application: null, points: [] };

/** Matches the reference design: a plain white card (not the app's usual
 * navy-header Modal) with an icon+title+subtitle header. Self-contained
 * (same backdrop/overlay classes as Modal.js) rather than extending the
 * shared component, since its header shape is a one-off.
 *
 * Doubles as the Edit modal — pass `initial` (a change_orders row) to
 * pre-fill the form and switch the header/submit copy; omit it to create.
 *
 * "Download Application" builds the client-facing CO PDF from the current
 * (possibly unsaved) form values plus the Application Details section
 * (ChangeOrderApplicationFields). It saves those details first: on the CO via
 * POST /change-orders/:id/application when editing (leaving the CO's other
 * fields unsaved), or by creating the CO with them. Create CO / Save Changes
 * also save them, once they've been changed. `applicationDefaults` fills any
 * field not saved yet: { customer, project, job_number, attention, from }.
 *
 * "Mark Up" in the footer (edit mode only, when `onMarkup` is given) opens the CO's Mark Up
 * workspace on top of this modal — the parent renders it (RfiMarkupWorkspace
 * with CHANGE_ORDER_MARKUP) so it shows the live CO. `markupDocCount` is the
 * CO's current number of marked-up PDFs.
 *
 * "Points" (under Notes) is the CO's markupPoints — the same list the Mark Up
 * workspace connects to the drawings (P1, P2…). Saved with the CO. While
 * editing, `livePoints` (the CO's points as currently loaded) refreshes the
 * list whenever it hasn't been edited here, so points added in the workspace
 * show up; unsaved edits here are saved (PUT …/points) before Mark Up opens.
 *
 * `savedDetails`: the fields last saved from the workspace's Details sections (form-shaped,
 * changed ones only) — copied into this form so Save Changes doesn't put the old values back.
 * For Application Details: { application, applicationKeys } (all of it + which fields changed).
 *
 * When creating, Mark Up (given `onCreateAndMarkup`) first creates the CO from
 * the form — like Download Application does — then the parent switches this
 * modal to editing the new CO and opens its workspace.
 *
 * `readOnly` (client login): the same view, every field locked and nothing saved from it;
 * `readOnlyExtra` goes below the details in either mode (the client's Approve / Reject / Revise
 * panel for a client; their earlier answers for staff),
 * and the footer offers `onOpenPdf` (the CO application PDF) instead of saving. */
export default function CreateChangeOrderModal({
  open,
  onClose,
  onSubmit,
  submitting,
  initial,
  submissionOptions = [],
  needsApproval = false,
  canEditPeFee = false,
  applicationDefaults,
  onApplicationError,
  onApplicationSuccess,
  onMarkup,
  markupDocCount = 0,
  livePoints,
  savedDetails = null,
  onCreateAndMarkup,
  readOnly = false,
  readOnlyExtra = null,
  onOpenPdf,
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState(EMPTY_FORM);
  const [appEdits, setAppEdits] = useState({}); // Application Details the user has changed
  const [appBusy, setAppBusy] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const linkWrapRef = useRef(null);
  const formRef = useRef(null);
  const isEdit = !!initial;
  const [pointsDirty, setPointsDirty] = useState(false); // points edited here and not yet saved
  const [markupBusy, setMarkupBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      initial
        ? {
            co_number: initial.co_number || "",
            team: initial.team || "",
            date: initial.date || todayISO(),
            change_type: initial.change_type || "",
            notes: initial.notes || "",
            hours: initial.hours || initial.hours === 0 ? String(initial.hours) : "",
            linked_submission_ids: (initial.linked_submission_ids || []).map(String),
            approval: initial.approval || "Pending",
            billed: !!initial.billed,
            client_approved: initial.voided ? "Void" : initial.client_approved ? "Yes" : "No",
            client_approved_date: initial.client_approved_date || "",
            currency: initial.currency || "USD",
            amount: initial.amount || initial.amount === 0 ? String(initial.amount) : "",
            change_items: (initial.change_items || []).map((it) => ({ description: it.description || "", amount: String(it.amount ?? "") })),
            pe_fee: initial.pe_fee ? String(initial.pe_fee) : "",
            application: initial.application || null,
            points: (initial.points || []).map((pt) => ({ id: pt.id, text: pt.text })),
          }
        : { ...EMPTY_FORM }
    );
    setLinkQuery("");
    setLinkOpen(false);
    setAppEdits({});
    setAppBusy(false);
    setPointsDirty(false);
    setMarkupBusy(false);
  }, [open, initial]);

  // Pick up points added/edited/removed in the Mark Up workspace, unless there are unsaved edits here.
  const livePointsKey = JSON.stringify((livePoints || []).map((pt) => [pt.id, pt.text]));
  useEffect(() => {
    if (!open || !isEdit || !livePoints || pointsDirty) return;
    setForm((f) => ({ ...f, points: livePoints.map((pt) => ({ id: pt.id, text: pt.text })) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEdit, livePointsKey, pointsDirty]);

  // Details saved in the Mark Up workspace while this form is open underneath it.
  useEffect(() => {
    if (!open || !isEdit || !savedDetails) return;
    const { applicationKeys = [], ...fields } = savedDetails;
    setForm((f) => ({ ...f, ...fields }));
    // Unsaved edits here to the same application fields give way to what was just saved.
    setAppEdits((edits) => Object.fromEntries(Object.entries(edits).filter(([k]) => !applicationKeys.includes(k))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedDetails]);

  useEffect(() => {
    function onDocClick(e) {
      if (linkWrapRef.current && !linkWrapRef.current.contains(e.target)) setLinkOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  if (!open) return null;

  const appValues = applicationValues({ saved: form.application, defaults: applicationDefaults, notes: form.notes, edits: appEdits });

  function handleSubmit(e) {
    e.preventDefault();
    // Untouched details aren't sent, so a CO stays without an application until one is filled in.
    onSubmit(Object.keys(appEdits).length > 0 ? { ...form, application: cleanApplication(appValues) } : form);
  }

  async function handleDownloadApplication() {
    // A new CO is created by this download, so the form must be complete first.
    if (!isEdit && !formRef.current?.reportValidity()) return;
    const application = cleanApplication(appValues);
    setAppBusy(true);
    try {
      if (isEdit) {
        await api.post(`/change-orders/${initial.id}/application`, { application });
        qc.invalidateQueries({ queryKey: ["change-orders"] });
        // Kept in the form too, so Save Changes re-sends these rather than stale values.
        setForm((f) => ({ ...f, application }));
      } else if ((await onSubmit({ ...form, application })) === false) {
        // Creating failed; the parent has already shown why.
        setAppBusy(false);
        return;
      }
    } catch (err) {
      onApplicationError?.(err instanceof ApiError ? err.message : "Couldn't save the application details.");
      setAppBusy(false);
      return;
    }
    try {
      await downloadChangeOrderPdf(form, application);
      // A new CO already got its own "created" toast.
      if (isEdit) onApplicationSuccess?.("Application details saved.");
    } catch (err) {
      console.error("[CO application]", err);
      onApplicationError?.(err?.message || "Details saved, but the Change Order PDF couldn't be generated.");
    } finally {
      setAppBusy(false);
    }
  }

  const linkedIds = form.linked_submission_ids || [];
  const linkedSubmissions = linkedIds.map((id) => submissionOptions.find((s) => String(s.id) === String(id)) || { id, submission_name: "", percentage: null, status: "", tag: "" });
  const linkQueryLower = linkQuery.trim().toLowerCase();
  const linkMatches = submissionOptions
    .filter((s) => !linkedIds.includes(String(s.id)))
    .filter((s) => !String(s.tag || "").startsWith("completed")) // completed / completed_overdue
    .filter((s) => !linkQueryLower || String(s.id).toLowerCase().includes(linkQueryLower) || (s.submission_name || "").toLowerCase().includes(linkQueryLower))
    .slice(0, 8);

  function addLink(id) {
    setForm((f) => ({ ...f, linked_submission_ids: [...(f.linked_submission_ids || []), String(id)] }));
    setLinkQuery("");
    setLinkOpen(false);
  }

  function removeLink(id) {
    setForm((f) => ({ ...f, linked_submission_ids: (f.linked_submission_ids || []).filter((x) => String(x) !== String(id)) }));
  }

  const changeItems = form.change_items || [];
  const itemsTotal = changeItems.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const peFee = Number(form.pe_fee) || 0;
  // Total = hours × rate + PE S&S Calc Fee.
  const grandTotal = (Number(form.hours) || 0) * (Number(form.amount) || 0) + peFee;
  // The itemised amounts may not add up to more than hours × rate (checked on the server too).
  const itemsOverTotal = itemsTotal > grandTotal + 1e-9;
  // Less is allowed, but flagged so the gap isn't missed.
  const itemsUnderTotal = itemsTotal > 0 && itemsTotal < grandTotal - 1e-9;
  const submitLabel = needsApproval ? "Submit for Approval" : isEdit ? "Save Changes" : "Create CO";

  const points = form.points || [];
  const cleanPoints = () => points.map((pt) => ({ id: pt.id, text: pt.text.trim() })).filter((pt) => pt.text);

  function addPoint() {
    setPointsDirty(true);
    setForm((f) => ({ ...f, points: [...(f.points || []), { text: "" }] }));
  }

  function updatePoint(idx, text) {
    setPointsDirty(true);
    setForm((f) => ({ ...f, points: f.points.map((pt, i) => (i === idx ? { ...pt, text } : pt)) }));
  }

  function removePoint(idx) {
    setPointsDirty(true);
    setForm((f) => ({ ...f, points: f.points.filter((_, i) => i !== idx) }));
  }

  /** Opens Mark Up — saving any point edits made here first, so the workspace has them. */
  async function openMarkup() {
    if (pointsDirty) {
      setMarkupBusy(true);
      try {
        await api.put(`/change-orders/${initial.id}/points`, { points: cleanPoints() });
        await qc.invalidateQueries({ queryKey: ["change-orders"] });
        setPointsDirty(false);
      } catch (err) {
        onApplicationError?.(err instanceof ApiError ? err.message : "Couldn't save the points.");
        return;
      } finally {
        setMarkupBusy(false);
      }
    }
    onMarkup();
  }

  /** Create mode: save the CO (form must be valid), then the parent opens Mark Up on it. */
  async function createAndMarkup() {
    if (!formRef.current?.reportValidity()) return;
    setMarkupBusy(true);
    try {
      // Same rule as Create CO: application details only once they've been changed.
      await onCreateAndMarkup(Object.keys(appEdits).length > 0 ? { ...form, application: cleanApplication(appValues) } : form);
    } finally {
      setMarkupBusy(false);
    }
  }

  function addItem() {
    setForm((f) => ({ ...f, change_items: [...(f.change_items || []), { description: "", amount: "" }] }));
  }

  function updateItem(idx, patch) {
    setForm((f) => ({ ...f, change_items: f.change_items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) }));
  }

  function removeItem(idx) {
    setForm((f) => ({ ...f, change_items: f.change_items.filter((_, i) => i !== idx) }));
  }

  // Read-only (client) view: nothing to submit, and the client's own answer has its own <form> inside.
  const FormOrDiv = readOnly ? "div" : "form";

  return (
    <div className="st-modal-backdrop co-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !appBusy && onClose()}>
      <div className="st-modal co-modal" style={{ maxWidth: 1280 }}>
        <div className="co-modal-header">
          <div className="co-modal-header-icon">
            <i className="bi bi-currency-dollar" />
          </div>
          <div>
            <div className="co-modal-title">{readOnly ? `Change Order CO${initial?.co_number || ""}` : isEdit ? "Edit Change Order" : "Create Change Order"}</div>
            <div className="co-modal-subtitle">
              {readOnly
                ? onOpenPdf
                  ? "Review the details, then approve, reject or ask for a revision below"
                  : "View only — you can't edit this change order"
                : isEdit ? `Update CO${initial.co_number}` : "Add a new CO to this project"}
              {needsApproval && !readOnly && " — it will be sent to management for approval"}
            </div>
          </div>
          {/* Outside the <form>, so it's tied to it by id. */}
          {!readOnly && (
            <button type="submit" form="co-modal-form" className="btn btn-success btn-sm ms-auto" disabled={submitting || appBusy || itemsOverTotal}>
              {submitLabel}
            </button>
          )}
          <button type="button" className={`co-modal-close${readOnly ? "" : " ms-0"}`} onClick={onClose} aria-label="Close" disabled={appBusy}>
            <i className="bi bi-x-lg" />
          </button>
        </div>
        <FormOrDiv {...(readOnly ? {} : { id: "co-modal-form", onSubmit: handleSubmit, ref: formRef })}>
          <div className="st-modal-body">
            <fieldset disabled={readOnly} className={readOnly ? "co-readonly" : undefined}>
            <div className="row g-3">
              <div className="col-6 col-md-4">
                <label className="form-label small fw-bold">
                  CO # <span className="text-danger">*</span>
                </label>
                <input
                  className="form-control"
                  placeholder="e.g. 001"
                  required
                  value={form.co_number}
                  onChange={(e) => setForm((f) => ({ ...f, co_number: e.target.value }))}
                />
              </div>
              <div className="col-6 col-md-4">
                <label className="form-label small fw-bold">
                  Date <span className="text-danger">*</span>
                </label>
                <input
                  type="date"
                  className="form-control"
                  required
                  value={form.date}
                  onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                />
              </div>
              <div className="col-12 col-md-4">
                <label className="form-label small fw-bold">
                  Change <span className="text-danger">*</span>
                </label>
                <SearchableDropdown
                  value={form.change_type}
                  onChange={(v) => setForm((f) => ({ ...f, change_type: v }))}
                  options={CHANGE_TYPES}
                  placeholder="Select or type a change type"
                  required
                />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold">Notes</label>
                <textarea
                  className="form-control"
                  rows={3}
                  placeholder="Additional details…"
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold co-linked-label">
                  Points <span className="co-optional-label">optional — connected to the drawings in Mark Up</span>
                  {points.length > 0 && <span className="co-linked-count">{points.length} added</span>}
                </label>
                {points.length > 0 && (
                  <div className="co-items">
                    {points.map((pt, idx) => (
                      <div className="co-item-row" key={pt.id || `new-${idx}`}>
                        <span className="rfi-question-badge">
                          <span>P{idx + 1}</span>
                        </span>
                        <input
                          className="form-control co-item-desc"
                          placeholder="Describe the point…"
                          value={pt.text}
                          onChange={(e) => updatePoint(idx, e.target.value)}
                        />
                        <button
                          type="button"
                          className="co-link-remove"
                          onClick={() => removePoint(idx)}
                          aria-label={`Remove point P${idx + 1}`}
                          title={pt.id ? "Remove — its marks on the drawings are removed when you save" : "Remove"}
                        >
                          <i className="bi bi-x-lg" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {!readOnly && <button type="button" className="co-item-add" onClick={addPoint}>
                  <i className="bi bi-plus-lg" /> Click + to Add
                </button>}
                {readOnly && !points.length && <div className="small text-muted">None</div>}
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold co-linked-label">
                  Linked Submissions <span className="co-optional-label">optional</span>
                  {linkedSubmissions.length > 0 && (
                    <span className="co-linked-count">{linkedSubmissions.length} linked</span>
                  )}
                </label>
                {readOnly ? (!linkedSubmissions.length && <div className="small text-muted">None</div>) : <div className="sd-wrap co-link-search" ref={linkWrapRef}>
                  <i className="bi bi-search co-link-search-icon" />
                  <input
                    type="text"
                    className="form-control"
                    placeholder="Search by submission # or name…"
                    value={linkQuery}
                    onChange={(e) => {
                      setLinkQuery(e.target.value);
                      setLinkOpen(true);
                    }}
                    onFocus={() => setLinkOpen(true)}
                    // The input keeps focus after picking a submission, so onFocus
                    // won't fire again — reopen the list on any click as well.
                    onClick={() => setLinkOpen(true)}
                  />
                  {linkOpen && linkMatches.length > 0 && (
                    <div className="sd-list">
                      {linkMatches.map((s) => (
                        <div
                          key={s.id}
                          className="sd-item co-link-sd-item"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            addLink(s.id);
                          }}
                        >
                          <span className="co-link-sd-main">
                            <span className="co-link-sd-id">#{s.id}</span>
                            <span>{s.submission_name || "Untitled"}</span>
                          </span>
                          {s.status ? <StatusBadge status={s.status} tag={s.tag} /> : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>}

                {linkedSubmissions.length > 0 && (
                  <div className="co-linked-submissions">
                    {linkedSubmissions.map((s) => (
                      <div className="co-linked-row" key={s.id}>
                        <div className="co-linked-row-icon">
                          <i className="bi bi-link-45deg" />
                        </div>
                        <span className="co-linked-row-name" title={s.submission_name || "Unknown submission"}>
                          <span className="co-linked-row-id">#{s.id}</span> {s.submission_name || "Unknown submission"}
                        </span>
                        <div className="co-linked-row-meta">
                          {s.status ? <StatusBadge status={s.status} tag={s.tag} /> : null}
                          {s.percentage != null && <span className="submission-row-pct">{s.percentage}%</span>}
                          <span className="submission-row-date">
                            <i className="bi bi-calendar-event" /> {fmtDateLong(s.due_date_raw) || "No due date"}
                          </span>
                        </div>
                        {!readOnly && (
                          <button
                            type="button"
                            className="co-link-remove"
                            onClick={() => removeLink(s.id)}
                            aria-label={`Unlink submission #${s.id}`}
                          >
                            <i className="bi bi-x-lg" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold co-linked-label">
                  Description of Changes <span className="co-optional-label">optional</span>
                  {changeItems.length > 0 && <span className="co-linked-count">{changeItems.length} added</span>}
                </label>
                {changeItems.length > 0 && (
                  <div className="co-items">
                    {changeItems.map((it, idx) => (
                      <div className="co-item-row" key={idx}>
                        <input
                          className="form-control co-item-desc"
                          placeholder="Describe the change…"
                          required={it.amount !== ""}
                          value={it.description}
                          onChange={(e) => updateItem(idx, { description: e.target.value })}
                        />
                        <div className="input-group co-item-amount">
                          <span className="input-group-text">{form.currency}</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            className="form-control"
                            placeholder="0.00"
                            value={it.amount}
                            onChange={(e) => updateItem(idx, { amount: e.target.value })}
                          />
                        </div>
                        <button type="button" className="co-link-remove" onClick={() => removeItem(idx)} aria-label="Remove change">
                          <i className="bi bi-x-lg" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {!readOnly && (
                  <button type="button" className="co-item-add" onClick={addItem}>
                    <i className="bi bi-plus-lg" /> Click + to Add
                  </button>
                )}
                {readOnly && !changeItems.length && <div className="small text-muted">None</div>}
              </div>
              <div className="col-6">
                <label className="form-label small fw-bold">Approved by Client</label>
                <select
                  className="form-select"
                  value={form.client_approved}
                  onChange={(e) => {
                    const v = e.target.value;
                    // Default the date to today on Yes; clear it on No/Void.
                    setForm((f) => ({ ...f, client_approved: v, client_approved_date: v === "Yes" ? f.client_approved_date || todayISO() : "" }));
                  }}
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                  <option value="Void">Void</option>
                </select>
                {form.client_approved === "Void" && (
                  <div className="small mt-1" style={{ color: "#b91c1c" }}>
                    <i className="bi bi-slash-circle" /> Void — this CO won&apos;t be sent to finance for invoicing and is left out of all CO totals.
                  </div>
                )}
              </div>
              <div className="col-6">
                <label className="form-label small fw-bold">
                  Client Approved Date {form.client_approved === "Yes" && <span className="text-danger">*</span>}
                </label>
                <input
                  type="date"
                  className="form-control"
                  required={form.client_approved === "Yes"}
                  disabled={form.client_approved !== "Yes"}
                  value={form.client_approved_date}
                  onChange={(e) => setForm((f) => ({ ...f, client_approved_date: e.target.value }))}
                />
              </div>
              {/* Equal-width columns (two per line on phones), so the line still fills when the PE fee is hidden. */}
              <div className="col-12">
                <div className="row g-3">
                  <div className="col-6 col-md flex-grow-1">
                    <label className="form-label small fw-bold">Hours</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      className="form-control"
                      placeholder="0.0"
                      value={form.hours}
                      onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))}
                    />
                  </div>
                  <div className="col-6 col-md flex-grow-1">
                    <label className="form-label small fw-bold">Currency</label>
                    <select
                      className="form-select"
                      value={form.currency}
                      onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))}
                    >
                      {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div className="col-6 col-md flex-grow-1">
                    <label className="form-label small fw-bold">Amount (per hour)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className="form-control"
                      placeholder="0.00"
                      value={form.amount}
                      onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                    />
                  </div>
                  {/* Admin-only on the server too (routes/changeOrders.js); others just see the saved value. */}
                  {(canEditPeFee || peFee > 0) && (
                    <div className="col-6 col-md flex-grow-1">
                      <label className="form-label small fw-bold">
                        PE S&amp;S Calc Fee {!canEditPeFee && !readOnly && <span className="co-optional-label">admin/management only</span>}
                      </label>
                      <div className="input-group">
                        <span className="input-group-text">{form.currency}</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          className="form-control"
                          placeholder="0.00"
                          disabled={!canEditPeFee}
                          value={form.pe_fee}
                          onChange={(e) => setForm((f) => ({ ...f, pe_fee: e.target.value }))}
                        />
                      </div>
                    </div>
                  )}
                  <div className="col-6 col-md flex-grow-1">
                    <label className="form-label small fw-bold d-block">Total</label>
                    <input
                      type="text"
                      className={`form-control${itemsOverTotal ? " is-invalid" : ""}`}
                      disabled
                      value={`${form.currency} ${grandTotal.toFixed(2)}`}
                      title="Hours × rate + PE S&S Calc Fee"
                    />
                  </div>
                </div>
              </div>
              {itemsOverTotal && (
                <div className="col-12">
                  <div className="text-danger small">
                    <i className="bi bi-exclamation-circle" /> Description of Changes amount ({form.currency} {itemsTotal.toFixed(2)}) can&apos;t be more than the Total ({form.currency} {grandTotal.toFixed(2)}).
                  </div>
                </div>
              )}
              {itemsUnderTotal && (
                <div className="col-12">
                  <div className="small" style={{ color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 6, padding: "6px 10px" }}>
                    <i className="bi bi-exclamation-triangle" /> Description of Changes amount ({form.currency} {itemsTotal.toFixed(2)}) is {form.currency} {(grandTotal - itemsTotal).toFixed(2)} less than the Total ({form.currency} {grandTotal.toFixed(2)}).
                  </div>
                </div>
              )}
              <ChangeOrderApplicationFields
                values={appValues}
                onChange={(key, value) => setAppEdits((edits) => ({ ...edits, [key]: value }))}
                coNumber={String(form.co_number).trim()}
                creating={!isEdit}
              />
            </div>
            </fieldset>
            {readOnlyExtra}
          </div>
          {readOnly ? (
            <div className="st-modal-footer">
              {onOpenPdf && (
                <button type="button" className="btn btn-outline-primary me-auto" onClick={() => onOpenPdf(initial)}>
                  <i className="bi bi-file-earmark-pdf" /> Open Change Order (PDF)
                </button>
              )}
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Close
              </button>
            </div>
          ) : (
          <div className="st-modal-footer">
              <button
                type="button"
                className={`btn btn-outline-primary${(isEdit ? onMarkup : onCreateAndMarkup) ? "" : " me-auto"}`}
                onClick={handleDownloadApplication}
                disabled={!String(form.co_number).trim() || submitting || appBusy || itemsOverTotal}
                title={String(form.co_number).trim() ? "Save the application details and download the Change Order PDF" : "Enter a CO # first"}
              >
                <i className="bi bi-file-earmark-pdf" /> {appBusy ? "Saving…" : "Download Application"}
              </button>
              {(isEdit ? onMarkup : onCreateAndMarkup) && (
                <button
                  type="button"
                  className="btn btn-outline-danger rfi-markup-btn me-auto"
                  onClick={isEdit ? openMarkup : createAndMarkup}
                  disabled={appBusy || markupBusy || (!isEdit && (submitting || itemsOverTotal))}
                  title={
                    isEdit
                      ? "Connect this change order's points to the drawings"
                      : "Create this change order, then connect its points to the drawings"
                  }
                >
                  {markupBusy ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-pencil-square" />} Mark Up
                  {markupDocCount > 0 && <span className="rfi-markup-btn-count">{markupDocCount}</span>}
                </button>
              )}
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={appBusy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-success" disabled={submitting || appBusy || itemsOverTotal}>
                {submitLabel}
              </button>
            </div>
          )}
        </FormOrDiv>
      </div>
    </div>
  );
}
