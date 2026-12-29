"use client";
import { useState } from "react";
import { api } from "../lib/api";
import { useToast } from "../lib/ToastContext";
import { useRespondToRfi } from "../hooks/useClientPortal";
import { CLIENT_RFI_MARKUP, fmtMarkupDate, rfiNumberText } from "../lib/markupKinds";
import { downloadMarkup } from "../lib/rfiMarkupExport";

const STATUS = {
  Pending: { label: "Awaiting your response", icon: "bi-hourglass-split", cls: "pending" },
  Overdue: { label: "Overdue", icon: "bi-exclamation-triangle-fill", cls: "overdue" },
  Returned: { label: "Answered", icon: "bi-check-circle-fill", cls: "returned" },
};

/** One RFI in the client portal: expands to its questions, each with a response box while the
 * client can answer it. Several answers are submitted together; unanswered ones can wait. */
export default function ClientRfiCard({ rfi, clientName, onViewMarkup }) {
  const toast = useToast();
  const respond = useRespondToRfi();
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState({}); // question id → text being typed (absent = not editing)
  const [downloading, setDownloading] = useState(false);
  const status = STATUS[rfi.status] || STATUS.Pending;
  const answeredCount = rfi.questions.filter((q) => q.response_received_date).length;
  const hasMarkup = rfi.markup_doc_count > 0;

  const setDraft = (id, text) => setDrafts((d) => ({ ...d, [id]: text }));
  const dropDraft = (id) => setDrafts(({ [id]: _, ...rest }) => rest);
  const ready = rfi.questions
    .filter((q) => q.can_answer && (drafts[q.id] || "").trim() && drafts[q.id].trim() !== q.answer)
    .map((q) => ({ question_id: q.id, answer: drafts[q.id].trim() }));

  async function submit() {
    try {
      const res = await respond.mutateAsync({ id: rfi.id, responses: ready });
      setDrafts({});
      if (res.refused) toast.error(res.message);
      else toast.success(res.message);
    } catch (e) {
      toast.error(e.message || "Couldn't submit your response.");
    }
  }

  async function download() {
    setDownloading(true);
    try {
      const res = await api.get(`${CLIENT_RFI_MARKUP.apiPath(rfi)}/markups`);
      await downloadMarkup(CLIENT_RFI_MARKUP, rfi, res.docs || [], { clientName, linkedSubmissions: res.linked_submissions || [] });
    } catch (e) {
      toast.error(`Download failed: ${e.message}`);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className={`cp-rfi cp-rfi-${status.cls}`}>
      {/* The row opens the RFI's markup (questions are answered there too); the arrow expands the
          card in place. With no drawings there's nothing to mark up, so the row expands instead. */}
      <div className="cp-rfi-head">
        <button
          type="button"
          className="cp-rfi-toggle"
          aria-expanded={open}
          aria-label={open ? "Collapse details" : "Expand details"}
          title={open ? "Collapse details" : "Expand details"}
          onClick={() => setOpen((o) => !o)}
        >
          <i className={`bi ${open ? "bi-chevron-down" : "bi-chevron-right"}`} />
        </button>
        <button
          type="button"
          className="cp-rfi-open"
          title={hasMarkup ? "Open markup" : undefined}
          aria-expanded={hasMarkup ? undefined : open}
          onClick={() => (hasMarkup ? onViewMarkup(rfi) : setOpen((o) => !o))}
        >
          <span className="cp-rfi-main">
            <span className="cp-rfi-title">
              <span className="rfi-type-pill">{rfi.type}</span>
              {rfiNumberText(rfi) && <span className="text-muted">#{rfiNumberText(rfi)}</span>}
              <span>{rfi.title}</span>
            </span>
            <span className="cp-rfi-meta">
              {rfi.project} · Sent {fmtMarkupDate(rfi.date) || "—"}
              {rfi.expected_response_date && ` · Response due ${fmtMarkupDate(rfi.expected_response_date)}`} · {answeredCount}/{rfi.questions.length} answered
              {hasMarkup && (
                <span className="cp-rfi-markup-hint">
                  {" · "}<i className="bi bi-vector-pen" /> {rfi.markup_doc_count} drawing{rfi.markup_doc_count === 1 ? "" : "s"}
                </span>
              )}
            </span>
          </span>
          <span className={`co-status-pill rfi-status-${status.cls}`}>
            <i className={`bi ${status.icon}`} /> {status.label}
          </span>
        </button>
      </div>

      {open && (
        <div className="cp-rfi-body">
          {(rfi.addressed_to || rfi.status_note || rfi.submissions.length > 0) && (
            <div className="cp-rfi-details">
              {rfi.addressed_to && <div><b>Addressed to:</b> {rfi.addressed_to}</div>}
              {rfi.submissions.length > 0 && <div><b>Impacted submissions:</b> {rfi.submissions.join(", ")}</div>}
              {rfi.status_note && <div><b>Note:</b> {rfi.status_note}</div>}
            </div>
          )}

          {rfi.questions.map((q, i) => {
            const received = !!q.response_received_date;
            const editing = q.can_answer && (!received || drafts[q.id] !== undefined);
            return (
              <div className={`rfi-question-item${received ? " rfi-question-item-received" : ""}`} key={q.id}>
                <div className="rfi-question-item-row">
                  <span className={`rfi-question-badge${received ? " rfi-question-badge-received" : ""}`}>Q{i + 1}</span>
                  <div className="rfi-question-text cp-prewrap">{q.text}</div>
                  <div className="rfi-question-response">
                    {received && (
                      <span className="co-chip co-chip-green">
                        <i className="bi bi-calendar-check" /> {fmtMarkupDate(q.response_received_date)}
                      </span>
                    )}
                    {received && q.can_answer && !editing && (
                      <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => setDraft(q.id, q.answer)}>
                        <i className="bi bi-pencil" /> Edit response
                      </button>
                    )}
                  </div>
                </div>
                {received && !editing && q.answer && (
                  <div className="rfi-question-answer">
                    <i className="bi bi-reply-fill" />
                    <span className="rfi-answer-tag">{q.answered_by_you ? "Your response:" : "Response:"}</span>
                    <span className="cp-prewrap">{q.answer}</span>
                  </div>
                )}
                {editing && (
                  <div className="cp-answer">
                    <textarea
                      className="form-control form-control-sm"
                      rows={3}
                      maxLength={5000}
                      placeholder="Type your response…"
                      aria-label={`Response to question ${i + 1}`}
                      value={drafts[q.id] ?? ""}
                      onChange={(e) => setDraft(q.id, e.target.value)}
                      disabled={respond.isPending}
                    />
                    {received && (
                      <button type="button" className="btn btn-sm btn-link px-0" onClick={() => dropDraft(q.id)} disabled={respond.isPending}>
                        Cancel edit
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          <div className="cp-rfi-actions">
            {rfi.markup_doc_count > 0 && (
              <>
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onViewMarkup(rfi)}>
                  <i className="bi bi-eye" /> View drawings
                </button>
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={download} disabled={downloading}>
                  {downloading ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-download" />} Download PDF
                </button>
              </>
            )}
            {rfi.questions.some((q) => q.can_answer) && (
              <button type="button" className="btn btn-sm btn-primary ms-auto" onClick={submit} disabled={!ready.length || respond.isPending}>
                {respond.isPending ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-send" />} Submit response
                {ready.length > 1 ? `s (${ready.length})` : ""}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
