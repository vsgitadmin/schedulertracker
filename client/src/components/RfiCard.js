"use client";

import { rfiNumberText } from "../lib/markupKinds";

/** The email button by where the RFI's email to the client stands (rfi.client_email, see rfis.js "Email to client"). */
function emailButton(rfi, isAdmin) {
  const mail = rfi.client_email;
  switch (mail?.status) {
    case "Pending":
      return isAdmin
        ? { label: "Approve email", icon: "bi-envelope-exclamation", cls: "btn-success", title: `${mail.requested_by} asked to send this email to the client` }
        : { label: "Email pending", icon: "bi-hourglass-split", cls: "btn-outline-secondary", title: "Waiting for an admin to approve the email" };
    case "Sending":
      return { label: "Sending…", icon: "bi-envelope", cls: "btn-outline-secondary", title: "The email is being sent" };
    case "Sent":
      return { label: "Email sent", icon: "bi-envelope-check", cls: "btn-outline-success", title: `Sent to ${mail.to} — click to send again` };
    case "Rejected":
      return { label: "Email rejected", icon: "bi-envelope-x", cls: "btn-outline-danger", title: `Rejected by ${mail.reviewed_by}${mail.reject_reason ? `: ${mail.reject_reason}` : ""} — click to edit and send again` };
    default:
      return { label: "Send email", icon: "bi-envelope", cls: "btn-outline-secondary", title: isAdmin ? "Preview the email and send it to the client" : "Preview the email and send it for admin approval" };
  }
}

const STATUS_ICON = {
  "Awaiting Approval": "bi-shield-exclamation",
  Pending: "bi-hourglass-split",
  Overdue: "bi-exclamation-triangle-fill",
  Returned: "bi-check-circle-fill",
};

/** "Awaiting Approval" → "awaiting-approval", for the rfi-status-* / rfi-row-* CSS classes. */
export const rfiStatusKey = (status) => String(status || "").toLowerCase().replace(/\s+/g, "-");

/** Not yet approved by an admin — see rfis.js isRfiApproved. */
export const isAwaitingApproval = (rfi) => rfi.approval_status === "Pending";

function rfiProgressPct(rfi) {
  const questions = rfi.questions || [];
  if (!questions.length) return 0;
  const received = questions.filter((q) => q.response_received_date && !q.sent_external).length; // sent_external: went to the External RFI, not answered
  return Math.round((received / questions.length) * 100);
}

/** Greeting + intro line naming the type, e.g. "Please see the below Technical
 * Query questions...". Mixed types (multi-RFI email) or "Other" fall back to
 * the generic "clarification". */
const emailIntro = (rfis) => {
  const distinct = [...new Set(rfis.map((r) => r.type || "RFI"))];
  const label = distinct.length === 1 && distinct[0] !== "Other" ? distinct[0] : "clarification";
  const note = addresseeNote(rfis);
  return ["Hi,", `Please see the below ${label} questions and respond asap.`, ...(note ? [note] : []), ""];
};

/** What the questions relate to, from each RFI's "Addressed To" (see CreateRfiModal),
 * e.g. "Note: Questions related to EOR / Architect." Null when none is set. */
const ADDRESSEE_NOTE_LABEL = {
  Fabricator: "Fabrication",
  "Other Trades (Deck / Joist / Others)": "Deck / Joist / Other Trades",
};
function addresseeNote(rfis) {
  const labels = [
    ...new Set(
      rfis
        .map((r) => (r.type === "Connection Design Query" ? "Connection Design" : r.addressed_to))
        .filter(Boolean)
        .map((a) => ADDRESSEE_NOTE_LABEL[a] || a)
    ),
  ];
  return labels.length ? `Note: Questions related to ${labels.join(" / ")}.` : null;
}

const numbered = (questions) =>
  questions
    .map((q) => (q.text || "").trim())
    .filter(Boolean)
    .map((t, i) => `${i + 1}. ${t}`);

/** One email covering every unanswered question across `rfis`, grouped under
 * an "RFI #123 - Title" heading per RFI. Returns null when nothing is open. */
export function unansweredRfisEmailText(rfis) {
  const blocks = rfis
    // Unapproved RFIs haven't gone out yet — they wait for an admin.
    .filter((r) => r.status !== "Returned" && !isAwaitingApproval(r))
    .map((r) => ({ r, open: (r.questions || []).filter((q) => !q.response_received_date && (q.text || "").trim()) }))
    .filter((b) => b.open.length);
  if (!blocks.length) return null;
  const body = blocks
    .map(({ r, open }) => [`${r.type}${rfiNumberText(r) ? ` #${rfiNumberText(r)}` : ""} - ${r.title}`, ...numbered(open)].join("\n"))
    .join("\n\n");
  return [...emailIntro(blocks.map(({ r }) => r)), body].join("\n");
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // navigator.clipboard needs a secure context (https/localhost) — fall back for plain http.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/** One RFI/Clarification row — compact and scannable (Type, Title, Status,
 * Progress %) so a whole project's RFI list reads at a glance. Click
 * anywhere on the row (outside the action buttons) to call `onView`; the
 * parent (SubmissionOverview) opens the Mark Up workspace for it. `onMarkup`
 * opens it too. The workspace is rendered by the parent, not here, so it sits
 * outside .detail-panel and clicks inside it don't bubble up to this row.
 * `onEmail` opens the email preview (RfiEmailModal). The Edit button shows only when `onEdit` is given. */
export default function RfiCard({ rfi, canEdit, canDelete, canApprove, onApprove, onEdit, onDelete, onView, onMarkup, onEmail }) {
  const pct = rfiProgressPct(rfi);
  const statusKey = rfiStatusKey(rfi.status);
  const awaitingApproval = isAwaitingApproval(rfi);
  const email = emailButton(rfi, canApprove);
  // Only RFIs that go to the client; an answered one has nothing left to ask, but its sent email still shows.
  const showEmail = onEmail && rfi.scope !== "Internal" && rfi.type !== "Connection Design Query" && (rfi.status !== "Returned" || rfi.client_email);

  function handleRowKeyDown(e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onView(rfi);
    }
  }

  return (
    <div
      id={`rfi-card-${rfi.id}`}
      className={`rfi-row rfi-row-${statusKey}`}
      role="button"
      tabIndex={0}
      onClick={() => onView(rfi)}
      onKeyDown={handleRowKeyDown}
    >
      <div className="rfi-row-content">
        <div className="rfi-row-top">
          <div className="rfi-row-heading" title={rfi.title}>
            {rfi.scope === "Internal" && <span className="rfi-scope-pill-internal">Internal</span>}
            <span className="rfi-type-pill">{rfi.type}</span>
            {rfiNumberText(rfi) && <span className="rfi-row-title text-muted">#{rfiNumberText(rfi)}</span>}
            <span className="rfi-row-title rfi-title-cap">{rfi.title}</span>
          </div>

          <div className="rfi-row-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            {awaitingApproval && canApprove && (
              <button type="button" className="btn btn-sm btn-success" onClick={() => onApprove(rfi)} title="Approve this RFI">
                <i className="bi bi-check2-circle" /> Approve
              </button>
            )}
            {(canEdit || rfi.markup_doc_count > 0) && (
              <button type="button" className="btn btn-sm btn-outline-danger rfi-markup-btn" onClick={() => onMarkup(rfi)}>
                <i className="bi bi-pencil-square" /> Mark Up
                {rfi.markup_doc_count > 0 && <span className="rfi-markup-btn-count">{rfi.markup_doc_count}</span>}
              </button>
            )}
          </div>
        </div>

        <div className="rfi-row-bottom">
          <span className={`co-status-pill rfi-status-${statusKey}`}>
            <i className={`bi ${STATUS_ICON[rfi.status] || "bi-hourglass-split"}`} /> {rfi.status.toUpperCase()}
          </span>

          <div className="rfi-row-progress">
            <div className="rfi-row-progress-track">
              <div
                className="rfi-row-progress-bar"
                style={{ width: `${pct}%`, background: pct === 100 ? "#22c55e" : "#f0b429" }}
              />
            </div>
            <span className="rfi-row-progress-pct">{pct}%</span>
          </div>

          <div className="rfi-row-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            {showEmail && (
              <button
                type="button"
                className={`btn btn-sm ${email.cls}`}
                onClick={() => onEmail(rfi)}
                disabled={awaitingApproval}
                title={awaitingApproval ? "Awaiting admin approval — can't be emailed yet" : email.title}
              >
                <i className={`bi ${email.icon}`} /> {email.label}
              </button>
            )}
            {canEdit && onEdit && (
              <button type="button" className="btn btn-sm btn-warning" onClick={() => onEdit(rfi)} title="Edit" aria-label="Edit">
                <i className="bi bi-pencil" />
              </button>
            )}
            {canDelete && (
              <button type="button" className="btn btn-sm btn-danger" onClick={() => onDelete(rfi)} title="Delete" aria-label="Delete">
                <i className="bi bi-trash" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
