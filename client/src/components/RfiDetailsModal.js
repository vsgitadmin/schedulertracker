"use client";
import { useState } from "react";
import StatusBadge from "./StatusBadge";
import RfiMarkupWorkspace from "./RfiMarkupWorkspace";
import { api } from "../lib/api";
import { useToast } from "../lib/ToastContext";
import { downloadRfiMarkup } from "../lib/rfiMarkupExport";
import { rfiStatusKey, isAwaitingApproval } from "./RfiCard";

const STATUS_ICON = {
  "Awaiting Approval": "bi-shield-exclamation",
  Pending: "bi-hourglass-split",
  Overdue: "bi-exclamation-triangle-fill",
  Returned: "bi-check-circle-fill",
};

function fmtDateLong(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { day: "2-digit", month: "short", year: "numeric" });
}

/** Full RFI/Clarification detail — opened from RfiCard's compact row. Same
 * per-question breakdown (text, answer, its own reversible received toggle —
 * see rfis.js's POST /:id/questions/:qid/response) that used to live inline
 * in the row itself, now in a focused modal reachable from a click. */
export default function RfiDetailsModal({
  open,
  onClose,
  rfi,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
  onSetQuestionResponseReceived,
  canApprove = false,
  onApprove,
  onAnswerQuestion,
  canAnswerQuestion, // client login: which questions it may answer, instead of the staff rules below (and no received switch)
  submissionOptions = [],
}) {
  const toast = useToast();
  const [markupOpen, setMarkupOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [answering, setAnswering] = useState(null); // { qid, text } while someone who can respond is typing an answer
  const [savingAnswer, setSavingAnswer] = useState(false);
  if (!open || !rfi) return null;

  const awaitingApproval = isAwaitingApproval(rfi);
  // Internal RFIs are questions for the admins: only an admin answers them and ticks
  // each question Open/Closed (closed = response received).
  const internal = rfi.scope === "Internal";
  // Responses wait for approval (the RFI hasn't gone out yet) — admins can answer regardless.
  const canRespond = internal ? canApprove : canEdit && (!awaitingApproval || canApprove);

  async function saveAnswer() {
    if (!answering || !answering.text.trim()) return;
    setSavingAnswer(true);
    try {
      // Internal: saving a response keeps the question's Open/Closed state — closing is its own tick.
      const question = (rfi.questions || []).find((q) => q.id === answering.qid);
      await onAnswerQuestion(rfi, answering.qid, answering.text.trim(), internal ? !!question?.response_received_date : true);
      setAnswering(null);
    } finally {
      setSavingAnswer(false);
    }
  }

  /** Downloads every marked-up PDF of this RFI, with its marks drawn in, as one file. */
  async function handleDownloadMarkup() {
    setDownloading(true);
    try {
      const res = await api.get(`/rfis/${rfi.id}/markups`);
      await downloadRfiMarkup(rfi, res.docs || [], { clientName: res.client_name || "", linkedSubmissions: res.linked_submissions || [] });
    } catch (e) {
      toast.error(`Download failed: ${e.message}`);
    } finally {
      setDownloading(false);
    }
  }

  const questions = rfi.questions || [];
  // Questions sent on to the External RFI (q.sent_external) don't count as answered.
  const receivedCount = questions.filter((q) => q.response_received_date && !q.sent_external).length;
  const pct = questions.length ? Math.round((receivedCount / questions.length) * 100) : 0;
  const linkedSubmissions = (rfi.linked_submission_ids || []).map(
    (id) => submissionOptions.find((s) => String(s.id) === String(id)) || { id, submission_name: "" }
  );

  function handleEdit() {
    onEdit(rfi);
    onClose();
  }

  function handleDelete() {
    onDelete(rfi);
    onClose();
  }

  return (
    <div className="st-modal-backdrop co-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="st-modal co-modal" style={{ maxWidth: 900 }}>
        <div className="co-modal-header">
          <div className="co-modal-header-icon co-modal-header-icon-amber">
            <i className="bi bi-journal-bookmark-fill" />
          </div>
          <div>
            <div className="co-modal-title">{rfi.title}</div>
            <div className="co-modal-subtitle">
              {internal && <span className="rfi-scope-pill-internal">Internal</span>}
              <span className="rfi-type-pill">{rfi.type}</span> RFI / Clarification Request
            </div>
          </div>
          <button type="button" className="co-modal-close" onClick={onClose} aria-label="Close">
            <i className="bi bi-x-lg" />
          </button>
        </div>

        <div className="st-modal-body">
          {awaitingApproval ? (
            <div className="rfi-approval-banner">
              <i className="bi bi-shield-exclamation" />
              <span>
                <b>Awaiting admin approval.</b> This {rfi.type} stays off reminders and the weekly status report until an admin approves it.
              </span>
            </div>
          ) : rfi.approved_by ? (
            <div className="rfi-approval-note">
              <i className="bi bi-patch-check-fill" /> Approved by {rfi.approved_by}
              {rfi.approved_at ? ` on ${fmtDateLong(rfi.approved_at)}` : ""}
              {internal && rfi.external_rfi_id ? " — closed and sent as an External RFI" : ""}
              {canApprove && !rfi.external_rfi_id && (
                <button type="button" className="btn btn-sm btn-link p-0 ms-2" onClick={() => onApprove(rfi, false)}>
                  Undo approval
                </button>
              )}
            </div>
          ) : null}

          <div className="rfi-details-top">
            <span className={`co-status-pill rfi-status-${rfiStatusKey(rfi.status)}`}>
              <i className={`bi ${STATUS_ICON[rfi.status] || "bi-hourglass-split"}`} /> {rfi.status.toUpperCase()}
            </span>
            <div className="rfi-row-progress rfi-details-progress">
              <div className="rfi-row-progress-track">
                <div
                  className="rfi-row-progress-bar"
                  style={{ width: `${pct}%`, background: pct === 100 ? "#22c55e" : "#f0b429" }}
                />
              </div>
              <span className="rfi-row-progress-pct">{pct}%</span>
            </div>
            <span className="rfi-details-progress-label">
              {receivedCount}/{questions.length} questions answered
            </span>
          </div>

          {questions.length > 0 && (
            <div className="rfi-questions">
              <div className="rfi-questions-label">
                <i className="bi bi-list-check" /> Questions
              </div>
              {questions.map((q, idx) => {
                const qReceived = !!q.response_received_date;
                // Internal RFI already sent out: a question closed without a response went to the
                // External RFI (rfis.js createExternalFromInternal) — shown as "External", not green/Closed.
                const sentExternal = !!q.sent_external;
                const qDone = qReceived && !sentExternal;
                // Answered by an admin → only an admin can edit the answer or mark it unanswered (rfis.js canChangeAnswer).
                const adminLocked = !!q.answered_by_admin && !canApprove;
                const qCanRespond = canAnswerQuestion ? canAnswerQuestion(q) : canRespond && q.id !== "legacy" && !adminLocked && !sentExternal;
                return (
                  <div className={`rfi-question-item${qDone ? " rfi-question-item-received" : ""}`} key={q.id || idx}>
                    <div className="rfi-question-item-row">
                      <span className={`rfi-question-badge${qDone ? " rfi-question-badge-received" : ""}`}>
                        {qDone && <i className="bi bi-check-lg" />}
                        <span>Q{idx + 1}</span>
                      </span>
                      <div className="rfi-question-text">{q.text}</div>
                      <div className="rfi-question-response">
                        {sentExternal ? (
                          <span className="co-chip" title="No internal response — sent to the client on the External RFI">
                            <i className="bi bi-box-arrow-up-right" /> External
                          </span>
                        ) : internal ? (
                          <span
                            className={`co-chip ${qReceived ? "co-chip-green" : "co-chip-amber"}`}
                            title={qReceived ? `Closed on ${fmtDateLong(q.response_received_date)}` : "Open — awaiting an admin's response"}
                          >
                            <i className={`bi ${qReceived ? "bi-check-circle-fill" : "bi-circle"}`} /> {qReceived ? "Closed" : "Open"}
                          </span>
                        ) : qReceived ? (
                          <span className="co-chip co-chip-green">
                            <i className="bi bi-calendar-check" /> {fmtDateLong(q.response_received_date)}
                          </span>
                        ) : (
                          <span className="co-chip co-chip-amber">
                            <i className="bi bi-hourglass-split" /> No response yet
                          </span>
                        )}
                        {adminLocked && canRespond && (
                          <span className="rfi-admin-lock" title={`Answered by ${q.answered_by || "an admin"} — only an admin can change it`}>
                            <i className="bi bi-lock-fill" /> {q.answered_by || "Admin"}
                          </span>
                        )}
                        {qCanRespond && answering?.qid !== q.id ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary"
                            onClick={() => setAnswering({ qid: q.id, text: q.answer || "" })}
                            title={q.answer ? "Edit the answer" : "Answer this question"}
                          >
                            <i className="bi bi-reply" /> {q.answer ? "Edit answer" : "Answer"}
                          </button>
                        ) : null}
                        {qCanRespond && !canAnswerQuestion ? (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={qReceived}
                            className={`switch-toggle${qReceived ? " on" : ""}`}
                            onClick={() => {
                              // A question needs its answer before it can be marked received (Internal: closed).
                              if (!qReceived && !(q.answer || "").trim()) {
                                toast.error(
                                  internal
                                    ? "Enter a response before marking this question closed."
                                    : "Enter the answer before marking the response received."
                                );
                                setAnswering({ qid: q.id, text: "" });
                                return;
                              }
                              onSetQuestionResponseReceived(rfi, q.id, !qReceived);
                            }}
                            title={internal ? (qReceived ? "Reopen this question" : "Mark this question closed") : undefined}
                            aria-label={
                              internal
                                ? `${qReceived ? "Reopen" : "Close"} question ${idx + 1}`
                                : `Mark question ${idx + 1} response ${qReceived ? "not received" : "received"}`
                            }
                          >
                            <span className="switch-thumb" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {answering?.qid === q.id && (
                      <div className="rfi-question-answer-form">
                        <textarea
                          className="form-control form-control-sm"
                          rows={2}
                          autoFocus
                          placeholder="Type the answer…"
                          value={answering.text}
                          onChange={(e) => setAnswering({ qid: q.id, text: e.target.value })}
                        />
                        <div className="rfi-question-answer-form-actions">
                          <button type="button" className="btn btn-sm btn-secondary" onClick={() => setAnswering(null)} disabled={savingAnswer}>
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={saveAnswer}
                            disabled={savingAnswer || !answering.text.trim()}
                          >
                            {savingAnswer ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check2" />} Save answer
                          </button>
                        </div>
                      </div>
                    )}
                    {q.answer && answering?.qid !== q.id && (
                      <div className="rfi-question-answer">
                        <i className="bi bi-reply-fill" />
                        <span className="rfi-answer-tag">Answer:</span> {q.answer}
                        {q.answered_by && <span className="rfi-answered-by">— {q.answered_by}{q.answered_by_admin ? " (admin)" : q.answered_by_client ? " (client)" : ""}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {linkedSubmissions.length > 0 && (
            <div className="co-linked-section">
              <div className="co-linked-section-label">
                <i className="bi bi-link-45deg" /> Linked Submissions ({linkedSubmissions.length})
              </div>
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
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="co-chip-row">
            <span className="co-chip">
              <i className="bi bi-calendar3" /> <span className="co-chip-label">RFI Date</span> {fmtDateLong(rfi.date)}
            </span>
            <span className="co-chip co-chip-amber">
              <i className="bi bi-clock" /> <span className="co-chip-label">Expected</span>{" "}
              {fmtDateLong(rfi.expected_response_date)}
            </span>
            {rfi.actual_return_date && (
              <span className="co-chip co-chip-green">
                <i className="bi bi-calendar-check" /> <span className="co-chip-label">Returned</span>{" "}
                {fmtDateLong(rfi.actual_return_date)}
              </span>
            )}
          </div>

          {!canAnswerQuestion && (
            <div className="co-created-by rfi-details-created-by">
              <i className="bi bi-person" /> {rfi.created_by || "—"}
            </div>
          )}
        </div>

        <div className="st-modal-footer">
          <div className="rfi-details-footer-actions">
            {canDelete && (
              <button type="button" className="btn btn-sm btn-outline-danger" onClick={handleDelete}>
                <i className="bi bi-trash" /> Delete
              </button>
            )}
            {canEdit && (
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={handleEdit}>
                <i className="bi bi-pencil" /> Edit
              </button>
            )}
            {(canEdit || rfi.markup_doc_count > 0) && (
              <button type="button" className="btn btn-sm btn-outline-danger rfi-markup-btn" onClick={() => setMarkupOpen(true)}>
                <i className="bi bi-pencil-square" /> Mark Up
                {rfi.markup_doc_count > 0 && <span className="rfi-markup-btn-count">{rfi.markup_doc_count}</span>}
              </button>
            )}
            {rfi.markup_doc_count > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary"
                onClick={handleDownloadMarkup}
                disabled={downloading}
                title="Download the marked-up PDF"
              >
                {downloading ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-download" />} Download Markup
              </button>
            )}
          </div>
          {/* Approve sits beside Close, so it's the footer's main action while the RFI waits for an admin. */}
          <div className="d-flex gap-2">
            {awaitingApproval && canApprove && (
              <button type="button" className="btn btn-success" onClick={() => onApprove(rfi, true)}>
                <i className="bi bi-check2-circle" /> Approve
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>

      <RfiMarkupWorkspace open={markupOpen} onClose={() => setMarkupOpen(false)} rfi={rfi} canEdit={canEdit} submissionOptions={submissionOptions} />
    </div>
  );
}
