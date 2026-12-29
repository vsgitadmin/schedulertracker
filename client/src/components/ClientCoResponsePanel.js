"use client";
import { useEffect, useState } from "react";

/** The client's three answers to a change order — same values the server takes
 * (routes/clientPortal.js POST /change-orders/:id/respond). */
export const CO_CLIENT_DECISIONS = {
  Approved: {
    label: "Approve",
    done: "Approved",
    icon: "bi-check-circle",
    btn: "btn-success",
    outline: "btn-outline-success",
    needsComment: false,
    placeholder: "Optional note…",
  },
  Rejected: {
    label: "Reject",
    done: "Rejected",
    icon: "bi-x-circle",
    btn: "btn-danger",
    outline: "btn-outline-danger",
    needsComment: true,
    commentLabel: "Reason for rejection",
    placeholder: "Why is this change order rejected?",
  },
  Revise: {
    label: "Revise & Resubmit",
    done: "Revise & resubmit requested",
    icon: "bi-arrow-repeat",
    btn: "btn-warning",
    outline: "btn-outline-warning",
    needsComment: true,
    commentLabel: "Instructions for the revision",
    placeholder: "What should we change — pricing, scope, notes…",
  },
};

function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** One client answer: "Rejected by jdoe · 23 Dec 2026, 3:10 PM" and its comment. */
export function ClientResponseLine({ r }) {
  const d = CO_CLIENT_DECISIONS[r.decision];
  return (
    <div className={`co-client-response co-client-response-${String(r.decision).toLowerCase()}`}>
      <div className="co-client-response-head">
        <i className={`bi ${d?.icon || "bi-chat-left-text"}`} /> <strong>{d?.done || r.decision}</strong>
        {r.by && <> by {r.by}</>}
        {r.at && <span className="co-client-response-at"> · {fmtDateTime(r.at)}</span>}
      </div>
      {r.comment && <div className="co-client-response-comment">{r.comment}</div>}
    </div>
  );
}

/** The latest answer, with earlier ones folded away. */
export function ClientResponseHistory({ responses = [], title }) {
  if (!responses.length) return null;
  const latest = responses[responses.length - 1];
  return (
    <div className="co-client-responses">
      {title && (
        <div className="co-linked-section-label">
          <i className="bi bi-chat-left-text" /> {title}
        </div>
      )}
      <ClientResponseLine r={latest} />
      {responses.length > 1 && (
        <details className="co-client-response-history">
          <summary>Earlier responses ({responses.length - 1})</summary>
          {responses
            .slice(0, -1)
            .reverse()
            .map((r, i) => (
              <ClientResponseLine key={i} r={r} />
            ))}
        </details>
      )}
    </div>
  );
}

/**
 * Client login, inside the read-only Change Order view: the earlier answers, and — while
 * `co.can_respond` — Approve, Reject (with the reason) or Revise & Resubmit (with instructions).
 * `decision` preselects one (the card's buttons); `onSubmit({ decision, comment })` sends it.
 */
export default function ClientCoResponsePanel({ co, decision: initialDecision, onSubmit, submitting }) {
  const [decision, setDecision] = useState(initialDecision || null);
  const [comment, setComment] = useState("");

  useEffect(() => {
    setDecision(initialDecision || null);
    setComment("");
  }, [co?.id, initialDecision]);

  const responses = co?.client_responses || [];
  const rule = decision ? CO_CLIENT_DECISIONS[decision] : null;
  const missingComment = !!rule?.needsComment && !comment.trim();

  function handleSubmit(e) {
    e.preventDefault();
    if (!rule || missingComment) return;
    onSubmit({ decision, comment: comment.trim() });
  }

  return (
    <div className="co-client-panel">
      <div className="co-client-panel-title">
        <i className="bi bi-clipboard-check" /> Your response
      </div>
      <ClientResponseHistory responses={responses} />
      {co?.can_respond ? (
        <form onSubmit={handleSubmit}>
          <div className="co-client-panel-choices" role="group" aria-label="Response">
            {Object.entries(CO_CLIENT_DECISIONS).map(([key, d]) => (
              <button
                key={key}
                type="button"
                className={`btn btn-sm ${decision === key ? d.btn : d.outline}`}
                onClick={() => setDecision(key)}
                aria-pressed={decision === key}
              >
                <i className={`bi ${d.icon}`} /> {d.label}
              </button>
            ))}
          </div>
          {rule && (
            <>
              <label className="form-label small fw-bold mt-3" htmlFor="co-client-comment">
                {rule.commentLabel || "Comment"}{" "}
                {rule.needsComment ? <span className="text-danger">*</span> : <span className="co-optional-label">optional</span>}
              </label>
              <textarea
                id="co-client-comment"
                className="form-control"
                rows={3}
                maxLength={4000}
                placeholder={rule.placeholder}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                required={rule.needsComment}
                autoFocus
              />
              {decision === "Approved" && (
                <div className="small text-muted mt-2">
                  <i className="bi bi-info-circle" /> Approving records your name and today&apos;s date, and the change order can&apos;t be answered again.
                </div>
              )}
              <div className="d-flex justify-content-end mt-2">
                <button type="submit" className={`btn btn-sm ${rule.btn}`} disabled={submitting || missingComment}>
                  {submitting ? <span className="spinner-border spinner-border-sm" /> : <i className={`bi ${rule.icon}`} />} Send: {rule.label}
                </button>
              </div>
            </>
          )}
        </form>
      ) : (
        !responses.length && <div className="small text-muted">This change order can&apos;t be answered right now.</div>
      )}
    </div>
  );
}
