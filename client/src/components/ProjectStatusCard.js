"use client";
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { useToast } from "../lib/ToastContext";
import Modal from "./Modal";

export const JOB_STATUS_OPTIONS = [
  { key: "active", label: "Active", icon: "bi-play-circle-fill", description: "Work is in progress — records can be added as usual." },
  { key: "hold", label: "Hold", icon: "bi-pause-circle-fill", description: "Job is paused — records can still be added, with a hold notice." },
  { key: "cancelled", label: "Cancelled", icon: "bi-x-circle-fill", description: "Job is cancelled — no new records can be added." },
  {
    key: "completed",
    label: "Completed",
    icon: "bi-check-circle-fill",
    description: "Every submission is done — same as Mark Project Completed. Only an admin can reopen it.",
  },
];

export const JOB_HOLD_NOTICE = "Please note - The Job is on Hold";
export const JOB_CANCELLED_NOTICE = "This job is Cancelled — no records can be added to it.";
export const PROJECT_COMPLETED_NOTICE = "This project is Completed — only an admin can reopen it to add records.";

// Not a pickable job status — shown instead of "Active" once the project has been
// signed off with "Mark Project Completed" (Project.completed). That signoff clears
// itself when an admin reopens the project (or adds a new submission — also
// admin-only once completed), which puts the card back to Active.
const optionFor = (key) => JOB_STATUS_OPTIONS.find((o) => o.key === key) || JOB_STATUS_OPTIONS[0];

/**
 * Project page hero card (before Billing Progress) showing the job status —
 * Active (green), Hold (orange) or Cancelled (red) — with the card tinted to
 * match and the Hold/Cancelled reason underneath. Admin/management get an
 * Edit button that opens a picker (each status with a one-line description,
 * plus an optional reason for Hold/Cancelled) and a confirmation step before
 * saving (POST /api/projects/:name/job-status).
 */
export default function ProjectStatusCard({ projectName, status, reason, updatedBy, updatedAt, completed = false, completedAt = "", canEdit, canReopen = false, onChanged }) {
  const toast = useToast();
  const current = optionFor(status);
  // Hold/Cancelled set explicitly still win; an Active project that's been signed off shows Completed.
  const isCompleted = completed && current.key === "active";
  const shown = isCompleted ? optionFor("completed") : current;
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState("pick"); // "pick" | "confirm"
  const [selected, setSelected] = useState(current.key);
  const [reasonText, setReasonText] = useState("");
  const [saving, setSaving] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);

  const needsReason = selected === "hold" || selected === "cancelled";
  const unchanged = selected === current.key && (!needsReason || reasonText.trim() === (reason || "").trim());

  function openEditor() {
    setSelected(current.key);
    setReasonText(reason || "");
    setStep("pick");
    setOpen(true);
  }

  function close() {
    if (!saving) setOpen(false);
  }

  function goToConfirm() {
    setStep("confirm");
  }

  async function save() {
    setSaving(true);
    try {
      await api.post(`/projects/${encodeURIComponent(projectName)}/job-status`, {
        job_status: selected,
        reason: needsReason ? reasonText.trim() : "",
      });
      toast.success(`Project status set to ${optionFor(selected).label}.`);
      setOpen(false);
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to update project status.");
    } finally {
      setSaving(false);
    }
  }

  /** Admin-only: clears the "Mark Project Completed" signoff (POST /api/projects action=reopen_project). */
  async function reopen() {
    setSaving(true);
    try {
      const res = await api.post("/projects", { action: "reopen_project", project_name: projectName });
      toast.success(res.message || "Project reopened.");
      setReopenOpen(false);
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to reopen project.");
    } finally {
      setSaving(false);
    }
  }

  const updatedTitle = isCompleted
    ? `Project completed${completedAt ? ` on ${new Date(completedAt).toLocaleString()}` : ""} — only an admin can reopen it`
    : updatedBy
    ? `Last changed by ${updatedBy}${updatedAt ? ` on ${new Date(updatedAt).toLocaleString()}` : ""}`
    : undefined;
  const target = optionFor(selected);

  return (
    <>
      <div className={`hero-stat-card job-status-card job-status-${shown.key}`} title={updatedTitle}>
        <div className="hero-stat-card-label">
          <span className="hero-stat-icon job-status-icon"><i className="bi bi-flag-fill" /></span>
          Status
          {canEdit && !isCompleted && (
            <button type="button" className="job-status-edit" title="Change project status" onClick={openEditor}>
              <i className="bi bi-pencil-fill" />
            </button>
          )}
          {isCompleted && canReopen && (
            <button type="button" className="job-status-edit" title="Reopen this project" onClick={() => setReopenOpen(true)}>
              <i className="bi bi-arrow-counterclockwise" />
            </button>
          )}
        </div>
        <div className="job-status-body">
          <span className="job-status-badge">
            <span className="job-status-signal" />
            {shown.label}
          </span>
          {(shown.key === "hold" || shown.key === "cancelled") && reason && (
            <div className="job-status-reason" title={reason}>{reason}</div>
          )}
        </div>
      </div>

      <Modal
        open={reopenOpen}
        onClose={() => !saving && setReopenOpen(false)}
        title="Reopen Project"
        maxWidth={460}
        footer={
          <>
            <button type="button" className="btn btn-outline-secondary" onClick={() => setReopenOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={reopen} disabled={saving}>
              {saving ? "Reopening…" : "Yes, reopen"}
            </button>
          </>
        }
      >
        <p className="mb-2">
          Reopen <strong>{projectName}</strong>? Its status goes back to{" "}
          <span className="job-status-chip job-status-active">Active</span> and the Project Completed signoff is cleared.
        </p>
        <p className="mb-0 small text-muted">It can be marked completed again once every submission is completed.</p>
      </Modal>

      <Modal
        open={open}
        onClose={close}
        title={step === "pick" ? "Update Project Status" : "Confirm Status Change"}
        maxWidth={460}
        footer={
          step === "pick" ? (
            <>
              <button type="button" className="btn btn-outline-secondary" onClick={close}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={goToConfirm} disabled={unchanged}>
                Continue
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-outline-secondary" onClick={() => setStep("pick")} disabled={saving}>
                Back
              </button>
              <button type="button" className={`btn ${selected === "cancelled" ? "btn-danger" : "btn-primary"}`} onClick={save} disabled={saving}>
                {saving ? "Saving…" : "Yes, update status"}
              </button>
            </>
          )
        }
      >
        {step === "pick" ? (
          <div className="job-status-picker" role="radiogroup" aria-label="Project status">
            {JOB_STATUS_OPTIONS.map((o) => (
              <div key={o.key} className={`job-status-option job-status-${o.key}${selected === o.key ? " is-selected" : ""}`}>
                <label className="job-status-option-head">
                  <input
                    type="radio"
                    name="job-status"
                    className="form-check-input mt-0"
                    checked={selected === o.key}
                    onChange={() => setSelected(o.key)}
                  />
                  <i className={`bi ${o.icon} job-status-option-icon`} />
                  <span>
                    <span className="job-status-option-title">
                      {o.label}
                      {o.key === current.key && <span className="job-status-option-current">Current</span>}
                    </span>
                    <span className="job-status-option-desc">{o.description}</span>
                  </span>
                </label>
                {selected === o.key && (o.key === "hold" || o.key === "cancelled") && (
                  <div className="job-status-option-reason">
                    <label className="form-label small mb-1">
                      Reason <span className="text-muted">(optional)</span>
                    </label>
                    <textarea
                      className="form-control form-control-sm"
                      rows={2}
                      maxLength={300}
                      placeholder={`Why is this job ${o.key === "hold" ? "on hold" : "cancelled"}?`}
                      value={reasonText}
                      onChange={(e) => setReasonText(e.target.value)}
                      autoFocus
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div>
            <p className="mb-2">
              Change <strong>{projectName}</strong> from{" "}
              <span className={`job-status-chip job-status-${current.key}`}>{current.label}</span> to{" "}
              <span className={`job-status-chip job-status-${target.key}`}>{target.label}</span>?
            </p>
            {needsReason && reasonText.trim() && (
              <p className="mb-2 small">
                <strong>Reason:</strong> {reasonText.trim()}
              </p>
            )}
            <p className="mb-0 small text-muted">{target.description}</p>
          </div>
        )}
      </Modal>
    </>
  );
}
