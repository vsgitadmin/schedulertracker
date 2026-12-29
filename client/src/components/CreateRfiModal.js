"use client";
import { useEffect, useRef, useState } from "react";
import StatusBadge from "./StatusBadge";
import { fmtDateLong } from "../lib/projectLifecycle";

// "Connection Design Query" is internal (to the connection engineer): no
// addressee, and kept off the weekly status report (server-side).
export const CONNECTION_DESIGN_TYPE = "Connection Design Query";
export const RFI_TYPES = ["RFI", "Clarification", "BFA Clarification", "Technical Query", CONNECTION_DESIGN_TYPE, "Other"];
export const RFI_ADDRESSEES = ["Fabricator", "EOR / Architect", "GC", "Other Trades (Deck / Joist / Others)"];
// Quick picks for the free-text Status field — anything else can be typed.
export const RFI_STATUS_SUGGESTIONS = ["Open", "Awaiting Response", "Partially Answered", "Under Review", "On Hold", "Closed"];
// Internal = questions for the admins: an admin enters each response and marks the
// question Closed (stored as its response received date). Mirrors server/src/routes/rfis.js.
export const INTERNAL_SCOPE = "Internal";
export const RFI_SCOPES = ["External", INTERNAL_SCOPE];

// Stable React keys for question cards.
let questionKeySeq = 0;
const newQuestionKey = () => `q${++questionKeySeq}`;

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDaysISO(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function emptyQuestion() {
  return { key: newQuestionKey(), text: "", answer: "", response_received_date: "" };
}

function emptyForm() {
  const today = todayISO();
  return {
    scope: "External",
    type: "RFI",
    addressed_to: "",
    rfi_number: "",
    title: "",
    questions: [emptyQuestion()],
    date: today,
    expected_response_date: addDaysISO(today, 2), // a 2-day turnaround is just a starting default, freely editable
    linked_submission_ids: [],
    status_note: "",
  };
}

/** Matches the reference design: a plain white card (not the app's usual
 * navy-header Modal) with an icon+title+subtitle header — same pattern as
 * CreateChangeOrderModal.js. Doubles as the Edit modal via `initial`.
 * `approveOnSave` (admin editing an RFI that awaits approval): saving also approves it. */
/** `onCreateAndMarkup(form)` (create mode): the footer's Mark Up button creates the RFI, then the
 * parent opens its Mark Up workspace — same as CreateChangeOrderModal. */
export default function CreateRfiModal({ open, onClose, onSubmit, submitting, initial, submissionOptions = [], canAnswerInternal = false, approveOnSave = false, onCreateAndMarkup }) {
  const [form, setForm] = useState(emptyForm);
  const [markupBusy, setMarkupBusy] = useState(false);
  const formRef = useRef(null);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const linkWrapRef = useRef(null);
  const isEdit = !!initial;

  useEffect(() => {
    if (!open) return;
    setForm(
      initial
        ? {
            scope: initial.scope === INTERNAL_SCOPE ? INTERNAL_SCOPE : "External",
            type: initial.type || "RFI",
            addressed_to: initial.addressed_to || "",
            rfi_number: initial.rfi_number || "",
            title: initial.title || "",
            questions:
              initial.questions && initial.questions.length
                ? initial.questions.map((q) => ({ key: q.id || newQuestionKey(), id: q.id, text: q.text || "", answer: q.answer || "", response_received_date: q.response_received_date || "", answered_by: q.answered_by || "", answered_by_admin: !!q.answered_by_admin, sent_external: !!q.sent_external }))
                : [emptyQuestion()],
            date: initial.date || todayISO(),
            expected_response_date: initial.expected_response_date || todayISO(),
            linked_submission_ids: (initial.linked_submission_ids || []).map(String),
            status_note: initial.status_note || "",
          }
        : emptyForm()
    );
    setLinkQuery("");
    setLinkOpen(false);
  }, [open, initial]);

  useEffect(() => {
    function onDocClick(e) {
      if (linkWrapRef.current && !linkWrapRef.current.contains(e.target)) setLinkOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  if (!open) return null;

  function handleSubmit(e) {
    e.preventDefault();
    onSubmit(form);
  }

  /** Create the RFI (form must be valid), then the parent opens Mark Up on it. */
  async function createAndMarkup() {
    if (!formRef.current?.reportValidity()) return;
    setMarkupBusy(true);
    try {
      await onCreateAndMarkup(form);
    } finally {
      setMarkupBusy(false);
    }
  }

  const linkedIds = form.linked_submission_ids || [];
  const linkedSubmissions = linkedIds.map((id) => submissionOptions.find((s) => String(s.id) === String(id)) || { id, submission_name: "", percentage: null, status: "", tag: "" });
  const linkQueryLower = linkQuery.trim().toLowerCase();
  const linkMatches = submissionOptions
    .filter((s) => !linkedIds.includes(String(s.id)))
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

  const isInternal = form.scope === INTERNAL_SCOPE;
  // `canAnswerInternal` is true for admins. A question an admin answered is read-only to
  // everyone else (the server keeps its stored answer — rfis.js canChangeAnswer).
  const adminLocked = (q) => !!q.answered_by_admin && !canAnswerInternal;

  function updateQuestion(idx, patch) {
    setForm((f) => ({ ...f, questions: f.questions.map((q, i) => (i === idx ? { ...q, ...patch } : q)) }));
  }

  /** Internal RFIs: an admin's Open/Closed tick — closing needs a response. The question stays in place. */
  function setQuestionClosed(idx, closed) {
    setForm((f) => ({
      ...f,
      questions: f.questions.map((q, i) => (i === idx ? { ...q, response_received_date: closed ? q.response_received_date || todayISO() : "" } : q)),
    }));
  }

  /** Internal RFIs: clearing a closed question's response reopens it (a closed question needs one). */
  function updateInternalAnswer(idx, answer) {
    setForm((f) => {
      const questions = f.questions.map((q, i) =>
        i === idx ? { ...q, answer, ...(answer.trim() ? {} : { response_received_date: "" }) } : q
      );
      return { ...f, questions };
    });
  }

  function setScope(scope) {
    setForm((f) => ({ ...f, scope, addressed_to: scope === INTERNAL_SCOPE ? "" : f.addressed_to }));
  }

  function addQuestion() {
    setForm((f) => ({ ...f, questions: [...f.questions, emptyQuestion()] }));
  }

  function removeQuestion(idx) {
    setForm((f) => ({ ...f, questions: f.questions.filter((_, i) => i !== idx) }));
  }

  return (
    <div className="st-modal-backdrop co-modal-backdrop">
      <div className="st-modal co-modal" style={{ maxWidth: 1140 }}>
        <div className="co-modal-header">
          <div className="co-modal-header-icon co-modal-header-icon-amber">
            <i className="bi bi-journal-bookmark-fill" />
          </div>
          <div>
            <div className="co-modal-title">{isEdit ? "Edit RFI / Clarification" : "Create RFI / Clarification"}</div>
            <div className="co-modal-subtitle">{isEdit ? initial.title : "RFI / Clarification Request"}</div>
          </div>
          <button type="button" className="co-modal-close" onClick={onClose} aria-label="Close">
            <i className="bi bi-x-lg" />
          </button>
        </div>
        <form ref={formRef} onSubmit={handleSubmit}>
          <div className="st-modal-body">
            <div className="row g-3">
              <div className="col-6 col-md-4 col-xl-2">
                <label className="form-label small fw-bold">Internal / External</label>
                <select className="form-select" value={form.scope} onChange={(e) => setScope(e.target.value)}>
                  {RFI_SCOPES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-4 col-xl-2">
                <label className="form-label small fw-bold">Type</label>
                <select
                  className="form-select"
                  value={form.type}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      type: e.target.value,
                      addressed_to: e.target.value === CONNECTION_DESIGN_TYPE ? "" : f.addressed_to,
                    }))
                  }
                >
                  {/* An older RFI saved as a type no longer offered (Field Verification / GC to Verify) keeps it. */}
                  {(RFI_TYPES.includes(form.type) || !form.type ? RFI_TYPES : [...RFI_TYPES, form.type]).map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-4 col-xl-2">
                <label className="form-label small fw-bold">Addressed To</label>
                {isInternal ? (
                  <input className="form-control" value="Admin (internal)" disabled readOnly />
                ) : form.type === CONNECTION_DESIGN_TYPE ? (
                  <input className="form-control" value="Connection Engineer (internal)" disabled readOnly />
                ) : (
                  <select
                    className="form-select"
                    value={form.addressed_to}
                    onChange={(e) => setForm((f) => ({ ...f, addressed_to: e.target.value }))}
                  >
                    <option value="">Select…</option>
                    {RFI_ADDRESSEES.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="col-6 col-md-4 col-xl-2">
                <label className="form-label small fw-bold">RFI Number</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. RFI-001"
                  value={form.rfi_number}
                  onChange={(e) => setForm((f) => ({ ...f, rfi_number: e.target.value }))}
                />
              </div>
              <div className="col-12 col-md-8 col-xl-4">
                <label className="form-label small fw-bold">
                  Title <span className="text-danger">*</span>
                </label>
                <input
                  className="form-control"
                  placeholder="Brief subject"
                  required
                  value={form.title}
                  onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold rfi-questions-form-label">
                  Questions <span className="text-danger">*</span>
                  <span className="co-linked-count">{form.questions.length}</span>
                </label>
                <div className="rfi-questions-form-hint">
                  {isInternal
                    ? canAnswerInternal
                      ? "Internal questions for the admins — enter a response, then tick Closed."
                      : "Internal questions go to the admins — an admin responds and closes each one."
                    : "Add each item you need clarified — every question tracks its own response date."}
                </div>
                <div className="rfi-question-form-list">
                  {form.questions.map((q, idx) => {
                    // Closed without a response when the Internal RFI was approved — it went to the External RFI.
                    const qDone = !!q.response_received_date && !q.sent_external;
                    return (
                    <div className={`rfi-question-form-card${qDone ? " rfi-question-form-card-received" : ""}`} key={q.key || idx}>
                      <div className="rfi-question-form-head">
                        <span className={`rfi-question-badge${qDone ? " rfi-question-badge-received" : ""}`}>Q{idx + 1}</span>
                        {form.questions.length > 1 && (
                          <button
                            type="button"
                            className="rfi-question-remove"
                            onClick={() => removeQuestion(idx)}
                            aria-label={`Remove question ${idx + 1}`}
                          >
                            <i className="bi bi-x-lg" />
                          </button>
                        )}
                      </div>
                      <textarea
                        className="form-control" rows={2} required placeholder="Describe the information needed…"
                        value={q.text} onChange={(e) => updateQuestion(idx, { text: e.target.value })}
                      />
                      {isInternal ? (
                        <>
                          <div className="rfi-question-answer-field">
                            <label className="rfi-question-answer-label">Response</label>
                            {q.sent_external ? (
                              <div className="rfi-internal-answer-readonly text-muted">No internal response — sent to the client on the External RFI.</div>
                            ) : canAnswerInternal ? (
                              <textarea
                                className="form-control" rows={2} placeholder="Admin's response…" value={q.answer}
                                onChange={(e) => updateInternalAnswer(idx, e.target.value)}
                              />
                            ) : q.answer ? (
                              <div className="rfi-internal-answer-readonly">{q.answer}</div>
                            ) : (
                              <div className="rfi-internal-answer-readonly text-muted">Awaiting an admin&apos;s response.</div>
                            )}
                          </div>
                          <div className="rfi-question-form-footer">
                            {q.sent_external ? (
                              <span className="co-chip" title="Sent to the client on the External RFI">
                                <i className="bi bi-box-arrow-up-right" /> External
                              </span>
                            ) : canAnswerInternal ? (
                              <div className="form-check form-switch mb-0" title={!q.answer.trim() && !q.response_received_date ? "Enter a response first" : undefined}>
                                <input
                                  className="form-check-input"
                                  type="checkbox"
                                  role="switch"
                                  id={`rfi-q-closed-${q.key || idx}`}
                                  checked={!!q.response_received_date}
                                  disabled={!q.answer.trim() && !q.response_received_date}
                                  onChange={(e) => setQuestionClosed(idx, e.target.checked)}
                                />
                                <label className="form-check-label small fw-semibold" htmlFor={`rfi-q-closed-${q.key || idx}`}>
                                  {q.response_received_date ? "Closed" : "Open"}
                                </label>
                              </div>
                            ) : (
                              <span className={`co-chip ${q.response_received_date ? "co-chip-green" : "co-chip-amber"}`}>
                                {q.response_received_date ? "Closed" : "Open"}
                              </span>
                            )}
                            {q.response_received_date && (
                              <span className="small text-muted ms-auto">
                                {q.sent_external ? "Sent on" : "Closed on"} {fmtDateLong(q.response_received_date)}
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                      <>
                      <div className="rfi-question-answer-field">
                        <label className="rfi-question-answer-label">
                          Response
                        </label>
                        <textarea
                          className="form-control" rows={2} placeholder="Enter the answer, once received…" value={q.answer}
                          readOnly={adminLocked(q)}
                          title={adminLocked(q) ? `Answered by ${q.answered_by || "an admin"} — only an admin can change it` : undefined}
                          // No answer, no received date — clearing the answer clears the date too.
                          onChange={(e) =>
                            updateQuestion(idx, { answer: e.target.value, ...(e.target.value.trim() ? {} : { response_received_date: "" }) })
                          }
                        />
                      </div>
                      <div className="rfi-question-form-footer">
                        <label className={`rfi-question-date-label${q.response_received_date ? " rfi-question-date-label-received" : ""}`}>
                          <i className="bi bi-calendar-check" /> Response Received
                        </label>
                        {adminLocked(q) && (
                          <span className="rfi-admin-lock" title={`Answered by ${q.answered_by || "an admin"} — only an admin can change it`}>
                            <i className="bi bi-lock-fill" /> {q.answered_by || "Admin"}
                          </span>
                        )}
                        <input
                          type="date"
                          className="form-control form-control-sm rfi-question-date-input" value={q.response_received_date}
                          disabled={adminLocked(q) || (!q.answer.trim() && !q.response_received_date)}
                          title={
                            adminLocked(q)
                              ? "Answered by an admin — only an admin can change it"
                              : !q.answer.trim() && !q.response_received_date
                              ? "Enter the answer first"
                              : undefined
                          }
                          onChange={(e) => updateQuestion(idx, { response_received_date: e.target.value })}
                        />
                      </div>
                      </>
                      )}
                    </div>
                    );
                  })}
                </div>
                <button type="button" className="rfi-add-question-btn" onClick={addQuestion}>
                  <i className="bi bi-plus-lg" /> Add Question
                </button>
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold co-linked-label">
                  Linked Submissions <span className="co-optional-label">optional</span>
                  {linkedSubmissions.length > 0 && (
                    <span className="co-linked-count">{linkedSubmissions.length} linked</span>
                  )}
                </label>
                <div className="sd-wrap co-link-search" ref={linkWrapRef}>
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
                </div>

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
                          <span className="submission-row-pct">{s.percentage ?? 0}%</span>
                          <span className="submission-row-date">
                            <i className="bi bi-calendar-event" /> {fmtDateLong(s.due_date_raw) || "No due date"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="co-link-remove"
                          onClick={() => removeLink(s.id)}
                          aria-label={`Unlink submission #${s.id}`}
                        >
                          <i className="bi bi-x-lg" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="col-12 col-sm-6">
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
              <div className="col-12 col-sm-6">
                <label className="form-label small fw-bold">
                  Expected Response Date <span className="text-danger">*</span>
                </label>
                <input
                  type="date"
                  className="form-control"
                  required
                  value={form.expected_response_date}
                  onChange={(e) => setForm((f) => ({ ...f, expected_response_date: e.target.value }))}
                />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold">
                  Status <span className="co-optional-label">optional</span>
                </label>
                <input
                  type="text"
                  className="form-control"
                  list="rfi-status-suggestions"
                  placeholder="e.g. Awaiting response from architect"
                  value={form.status_note}
                  onChange={(e) => setForm((f) => ({ ...f, status_note: e.target.value }))}
                />
                <datalist id="rfi-status-suggestions">
                  {RFI_STATUS_SUGGESTIONS.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
            </div>
          </div>
          <div className="st-modal-footer">
            {!isEdit && onCreateAndMarkup && (
              <button
                type="button"
                className="btn btn-outline-danger rfi-markup-btn me-auto"
                onClick={createAndMarkup}
                disabled={submitting || markupBusy}
                title={`Create this ${form.type || "RFI"}, then connect its questions to the drawings`}
              >
                {markupBusy ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-pencil-square" />} Mark Up
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-rfi-orange" disabled={submitting || markupBusy}>
              {!isEdit ? "Create RFI" : approveOnSave ? "Save and Approve" : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
