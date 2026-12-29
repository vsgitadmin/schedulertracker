"use client";
import { useEffect, useMemo, useState } from "react";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import { useReminders } from "../../hooks/useReminders";
import { useAuth } from "../../lib/AuthContext";
import { TentativeCell } from "../../components/TentativeDate";
import { isAdminView } from "../../lib/roles";
import RfiEmailModal from "../../components/RfiEmailModal";

/**
 * "Reminders" — from reminders.js's GET /api/reminders:
 *  - RFI Reminder: every submission with RFIs still awaiting a reply, its
 *    pending RFI numbers shown as chips colored by how long they've waited.
 *  - Pending Fab Submission: OFAs / Reapprovals with a BFA received date that no FAB /
 *    FIELD USE / REVISION submission is linked to yet, longest waiting first.
 * The RFI Reminder list shows planned dates of today or later; "Show previous"
 * switches it to yesterday and before. The navbar alarm icon (NotificationBell) links here. Scoped server-side to
 * submissions the user is the Team or Created By on, or can view through their
 * Allowed Teams or a "view each other's records" management user.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-09-01" → "01 Sep 2026" */
function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Age tone for a waiting count: "ok" within the reminder threshold, then "warn", "late" at 15+ days. */
function ageTone(days, threshold) {
  if (days >= 15) return "late";
  if (days > threshold) return "warn";
  return "ok";
}

/** Days until the planned date → "due in 2 days" / "due today" / "3 days overdue". */
function dueLabel(days) {
  if (days > 0) return `due in ${plural(days, "day")}`;
  if (days === 0) return "due today";
  return `${plural(-days, "day")} overdue`;
}

/** A project page link; `query` (e.g. { co: id } — the project page opens that change order) goes before the hash. */
const projectHref = (project, hash = "", query = null) =>
  `/projects/${encodeURIComponent(project)}${query ? `?${new URLSearchParams(query)}` : ""}${hash}`;

function RfiChip({ rfi, project, threshold }) {
  const label = rfi.rfi_number ? `#${rfi.rfi_number}` : rfi.title;
  const tip = [
    `${rfi.type}${rfi.rfi_number ? ` #${rfi.rfi_number}` : ""} — ${rfi.title}`,
    rfi.sent_date && `Sent ${fmtDate(rfi.sent_date)}`,
    rfi.expected_response_date && `Reply expected ${fmtDate(rfi.expected_response_date)}`,
    `Waiting ${plural(rfi.days_pending, "day")}`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <a href={projectHref(project, "#rfi-section", { rfi: rfi.id })} className={`rmd-rfi-chip rmd-tone-${ageTone(rfi.days_pending, threshold)}`} title={tip}>
      {rfi.status === "Overdue" && <i className="bi bi-exclamation-circle-fill" />}
      <span className="rmd-rfi-chip-num">{label}</span>
      <span className="rmd-rfi-chip-days">{rfi.days_pending}d</span>
    </a>
  );
}

function RfiTable({ rows, threshold }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>Submission Name</th>
            <th>Planned Submission Date</th>
            <th className="text-center">Ten. Date</th>
            <th>RFI# Pending</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>
                <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
              </td>
              <td>
                <span className="rmd-sub-name">
                  {row.submission_name}
                  {row.submission_type && <span className="rmd-sub-type">{row.submission_type}</span>}
                </span>
              </td>
              <td className="rmd-nowrap">
                <div>{fmtDate(row.planned_date)}</div>
                <span className={`rmd-age rmd-tone-${row.days_until_due < 0 ? "late" : row.days_until_due === 0 ? "warn" : "ok"}`}>
                  {dueLabel(row.days_until_due)}
                </span>
              </td>
              <td className="text-center"><TentativeCell tentative={row.tentative_date} /></td>
              <td>
                <div className="rmd-chip-row">
                  {row.rfis.map((rfi) => (
                    <RfiChip key={rfi.id} rfi={rfi} project={row.project} threshold={threshold} />
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FabTable({ rows, threshold }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>Approval Submission</th>
            <th>BFA Received Date</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>
                <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
              </td>
              <td>
                <span className="rmd-sub-name">
                  {row.submission_name}
                  {row.submission_type && <span className="rmd-sub-type">{row.submission_type}</span>}
                </span>
              </td>
              <td className="rmd-nowrap">
                <div>{fmtDate(row.bfa_received_date)}</div>
                <span className={`rmd-age rmd-tone-${ageTone(row.days_since_bfa, threshold)}`}>waiting {plural(row.days_since_bfa, "working day")}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ApprovalTable({ rows, threshold }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>RFI</th>
            <th>Open Questions</th>
            <th>RFI Date</th>
            <th>Created By</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            return (
              <tr key={row.key}>
                <td>
                  <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
                </td>
                <td>
                  <a href={projectHref(row.project, "#rfi-section", { rfi: row.id })} className="rmd-sub" title={row.title}>
                    {row.scope === "Internal" && <span className="rfi-scope-pill-internal">Internal</span>}
                    {row.type}
                    {row.rfi_number && ` #${row.rfi_number}`} — {row.title}
                  </a>
                </td>
                <td className="rmd-nowrap">
                  {row.question_count ? (
                    `${row.open_question_count} of ${row.question_count}`
                  ) : (
                    <span className="rmd-muted">{row.answered ? "Answered" : "No response yet"}</span>
                  )}
                </td>
                <td className="rmd-nowrap">
                  <div>{fmtDate(row.sent_date)}</div>
                  <span className={`rmd-age rmd-tone-${ageTone(row.days_pending, threshold)}`}>waiting {plural(row.days_pending, "day")}</span>
                </td>
                <td>{row.created_by || <span className="rmd-muted">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** RFI emails staff asked to send to the client. `onReview` (admins; not reviewers) opens one to edit, approve or reject. */
function EmailApprovalTable({ rows, threshold, onReview }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>RFI</th>
            <th>To</th>
            <th>Requested By</th>
            <th>Requested</th>
            {onReview && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>
                <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
              </td>
              <td>
                <a href={projectHref(row.project, "#rfi-section", { rfi: row.id })} className="rmd-sub" title={row.title}>
                  {row.type}
                  {row.rfi_number && ` #${row.rfi_number}`} — {row.title}
                </a>
              </td>
              <td>{row.to || <span className="rmd-muted">Not entered</span>}</td>
              <td>{row.requested_by}</td>
              <td className="rmd-nowrap">
                <div>{fmtDate(row.requested_at)}</div>
                <span className={`rmd-age rmd-tone-${ageTone(row.days_pending, threshold)}`}>waiting {plural(row.days_pending, "day")}</span>
              </td>
              {onReview && (
                <td className="text-end">
                  <button type="button" className="btn btn-sm btn-success" onClick={() => onReview(row.id)}>
                    <i className="bi bi-envelope-exclamation" /> Review
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "1234.5", "USD" → "$1,234.50" (blank for no amount). */
function fmtMoney(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n) || !n) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD", maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${currency || ""} ${n.toFixed(2)}`.trim();
  }
}

function CoApprovalTable({ rows, threshold }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>Change Order</th>
            <th>Team</th>
            <th className="text-end">Hours</th>
            <th className="text-end">Total</th>
            <th>CO Date</th>
            <th>Created By</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>
                <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
              </td>
              <td>
                <a href={projectHref(row.project, "#change-order-section", { co: row.id })} className="rmd-sub" title={row.change_type || undefined}>
                  CO #{row.co_number}
                  {row.change_type && ` — ${row.change_type}`}
                </a>
                {row.linked_count > 0 && <div className="rmd-sub-meta">{plural(row.linked_count, "linked submission")}</div>}
              </td>
              <td>{row.team || <span className="rmd-muted">—</span>}</td>
              <td className="text-end rmd-nowrap">{row.hours || <span className="rmd-muted">—</span>}</td>
              <td className="text-end rmd-nowrap">{fmtMoney(row.total, row.currency) || <span className="rmd-muted">—</span>}</td>
              <td className="rmd-nowrap">
                <div>{row.date ? fmtDate(row.date) : <span className="rmd-muted">No date</span>}</div>
                <span className={`rmd-age rmd-tone-${ageTone(row.days_pending, threshold)}`}>waiting {plural(row.days_pending, "day")}</span>
              </td>
              <td>{row.created_by || <span className="rmd-muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "2026-12-23T10:15:00Z" → "23 Dec 2026" */
const fmtWhen = (iso) => (iso ? fmtDate(new Date(iso).toISOString()) : "");

const CO_DECISION_LABEL = {
  Rejected: { label: "Rejected", icon: "bi-x-circle", cls: "rmd-co-rejected" },
  Revise: { label: "Revise & Resubmit", icon: "bi-arrow-repeat", cls: "rmd-co-revise" },
};

/** CO Client Response: COs the client rejected or asked to revise (their latest answer). */
function CoResponseTable({ rows, threshold }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>Change Order</th>
            <th>Client Response</th>
            <th>Comment</th>
            <th>Responded</th>
            <th>Revised Since</th>
            <th>Team</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const d = CO_DECISION_LABEL[row.decision] || { label: row.decision, icon: "bi-chat-left-text", cls: "" };
            return (
              <tr key={row.key}>
                <td>
                  <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
                </td>
                <td>
                  <a href={projectHref(row.project, "#change-order-section", { co: row.id })} className="rmd-sub" title={row.change_type || undefined}>
                    CO #{row.co_number}
                    {row.change_type && ` — ${row.change_type}`}
                  </a>
                  {fmtMoney(row.total, row.currency) && <div className="rmd-sub-meta">{fmtMoney(row.total, row.currency)}</div>}
                </td>
                <td className="rmd-nowrap">
                  <span className={`rmd-co-decision ${d.cls}`}>
                    <i className={`bi ${d.icon}`} /> {d.label}
                  </span>
                </td>
                <td className="rmd-co-comment">{row.comment || <span className="rmd-muted">—</span>}</td>
                <td className="rmd-nowrap">
                  <div>{row.responded_by || <span className="rmd-muted">—</span>}</div>
                  {row.responded_at && <div className="rmd-sub-meta">{fmtWhen(row.responded_at)}</div>}
                  <span className={`rmd-age rmd-tone-${ageTone(row.days_pending, threshold)}`}>waiting {plural(row.days_pending, "day")}</span>
                </td>
                <td className="rmd-nowrap">
                  {row.revised_at ? (
                    <>
                      <div><i className="bi bi-pencil-square" /> {row.revised_by || "Updated"}</div>
                      <div className="rmd-sub-meta">{fmtWhen(row.revised_at)} · awaiting client</div>
                    </>
                  ) : (
                    <span className="rmd-muted">Not yet</span>
                  )}
                </td>
                <td>{row.team || <span className="rmd-muted">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** RFI Reminder row whose planned date is already behind us (yesterday or before)?
 * Pending Fab / RFI Approval / CO Client Approval rows have no planned date, so they're never "previous". */
const isPrevious = (row) => row.days_until_due < 0;

export default function RemindersPage() {
  const { data, isLoading, isFetching, refetch } = useReminders();
  const { user } = useAuth();
  const isTeamLead = user?.role === "team_lead";
  const isAdmin = isAdminView(user);
  const threshold = data?.threshold_days ?? 5;
  const rfiWindow = data?.rfi_window_days ?? 4;
  const rfiRows = data?.rfi || [];
  const fabRows = data?.fab || [];
  const approvalRows = data?.approval || []; // admins only (reminders.js)
  const emailApprovalRows = data?.email_approval || []; // admins only (reminders.js)
  const coApprovalRows = data?.co_approval || []; // admins only (reminders.js)
  const coResponseRows = data?.co_response || []; // rejected / revise & resubmit by the client (reminders.js)

  const [section, setSection] = useState("rfi"); // rfi | fab | approval | email_approval | co_approval | co_response
  const [emailRfiId, setEmailRfiId] = useState(null); // RFI whose email is being reviewed, or null
  const [search, setSearch] = useState("");
  const [project, setProject] = useState("");
  const [showPrevious, setShowPrevious] = useState(false);

  // The "email awaiting approval" notification links here as ?list=email_approval.
  useEffect(() => {
    if (isAdmin && new URLSearchParams(window.location.search).get("list") === "email_approval") setSection("email_approval");
  }, [isAdmin]);

  const isApproval = section === "approval";
  const isEmailApproval = section === "email_approval";
  const isCoApproval = section === "co_approval";
  const isCoResponse = section === "co_response";
  const sectionRows =
    section === "fab" ? fabRows : isApproval ? approvalRows : isEmailApproval ? emailApprovalRows : isCoApproval ? coApprovalRows : isCoResponse ? coResponseRows : rfiRows;
  const previousCount = sectionRows.filter(isPrevious).length;
  const allRows = useMemo(() => sectionRows.filter((r) => isPrevious(r) === showPrevious), [sectionRows, showPrevious]);
  const projects = useMemo(() => [...new Set(allRows.map((r) => r.project))].sort(), [allRows]);

  const currentCount = (list) => list.filter((r) => !isPrevious(r)).length;

  const q = search.trim().toLowerCase();
  const rows = allRows.filter((r) => {
    if (project && r.project !== project) return false;
    if (!q) return true;
    const text = isApproval
      ? `${r.project} ${r.type} #${r.rfi_number} ${r.title} ${r.created_by}`
      : isEmailApproval
      ? `${r.project} ${r.type} #${r.rfi_number} ${r.title} ${r.to} ${r.requested_by}`
      : isCoApproval
      ? `${r.project} CO #${r.co_number} ${r.change_type} ${r.team} ${r.created_by}`
      : isCoResponse
      ? `${r.project} CO #${r.co_number} ${r.change_type} ${r.team} ${r.comment} ${r.responded_by} ${r.decision === "Revise" ? "revise resubmit" : r.decision}`
      : `${r.project} ${r.submission_name} ${
          section === "fab"
            ? r.submission_type
            : r.rfis.map((rfi) => `#${rfi.rfi_number} ${rfi.title}`).join(" ")
        }`;
    return text.toLowerCase().includes(q);
  });

  function switchSection(next) {
    setSection(next);
    setShowPrevious(false);
    setProject(""); // the project list differs per list
  }

  function togglePrevious() {
    setShowPrevious((v) => !v);
    setProject(""); // the project list differs between current and previous
  }

  const hasFilters = search || project;
  function clearFilters() {
    setSearch("");
    setProject("");
  }

  return (
    <AppLayout allow={["admin", "management", "team_lead"]}>
      <PageHero
        theme="navy"
        icon="bi-alarm-fill"
        title="Reminders"
        meta={isTeamLead ? "Your submissions waiting on an RFI reply or still pending FAB" : "Submissions waiting on an RFI reply or still pending FAB"}
        right={
          <div className="rmd-hero-actions">
            <div className="rmd-section-tabs" role="tablist" aria-label="Reminder list">
              {[
                ["rfi", "RFI Reminder", rfiRows],
                ["fab", "Pending Fab Submission", fabRows],
                ...(isAdmin
                  ? [
                      ["approval", "RFI Approval", approvalRows],
                      ["email_approval", "RFI Email Approval", emailApprovalRows],
                      ["co_approval", "CO Client Approval", coApprovalRows],
                    ]
                  : []),
                ["co_response", "CO Rejected / Resubmit", coResponseRows],
              ].map(([key, label, list]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={section === key}
                  className={`btn btn-sm rmd-section-tab rmd-section-tab-${key}${section === key ? " active" : ""}`}
                  onClick={() => section !== key && switchSection(key)}
                >
                  {label} ({currentCount(list)})
                </button>
              ))}
            </div>
            {section === "rfi" && (
              <button
                className={`btn btn-sm ${showPrevious ? "btn-secondary" : "btn-outline-secondary"}`}
                onClick={togglePrevious}
                disabled={!showPrevious && previousCount === 0}
              >
                <i className={`bi ${showPrevious ? "bi-arrow-right" : "bi-clock-history"}`} />{" "}
                {showPrevious ? "Back to today onward" : `Show previous (${previousCount})`}
              </button>
            )}
            <button className="btn btn-sm btn-outline-secondary" onClick={() => refetch()} disabled={isFetching}>
              <i className={`bi bi-arrow-clockwise${isFetching ? " rem-spin" : ""}`} /> Refresh
            </button>
          </div>
        }
      />

      <div className="rmd-panel">
        <div className="rmd-panel-head">
          <div className="rmd-panel-desc">
            <i className="bi bi-info-circle" />
            {isApproval ? (
              <span>
                Every RFI still <b>awaiting admin approval</b>, across all projects, longest waiting first — <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days,{" "}
                <span className="rmd-key rmd-tone-late">red</span> 15+ days. Click an RFI to open it in the project and approve it.
              </span>
            ) : isEmailApproval ? (
              <span>
                RFI emails to a client <b>waiting for an admin to approve them</b>, longest waiting first. Click <b>Review</b> to check and edit the email, then approve it to send it.
              </span>
            ) : isCoApproval ? (
              <span>
                Every Change Order <b>not yet approved by the client</b> (voided and auto-created ones left out), across all projects, longest waiting since its CO date first —{" "}
                <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days, <span className="rmd-key rmd-tone-late">red</span> 15+ days.
                Click a CO to open it in the project.
              </span>
            ) : isCoResponse ? (
              <span>
                Change Orders the client <b>rejected</b> or asked to <b>revise and resubmit</b> (their latest response), longest waiting since the response first —{" "}
                <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days, <span className="rmd-key rmd-tone-late">red</span> 15+ days.
                A CO leaves this list once the client answers it again. Click a CO to open it in the project.
              </span>
            ) : section === "fab" ? (
              <span>
                <b>OFA</b> and <b>Reapproval</b> submissions whose <b>BFA has been received</b> but that no <b>FAB</b>, <b>Field Use</b> or <b>Revision</b> submission is linked to yet,
                longest waiting first — <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days, <span className="rmd-key rmd-tone-late">red</span> 15+ days.
                A reminder clears as soon as a FAB submission is linked to it.
              </span>
            ) : (
              <span>
                {showPrevious ? (
                  <>Submissions planned for <b>yesterday or earlier</b></>
                ) : (
                  <>Submissions planned for <b>today or within the next {rfiWindow} working days</b>, not counting Saturday or Sunday,</>
                )}{" "}
                that still have an RFI waiting for a client reply. Each chip is a pending RFI with the days it has waited —{" "}
                <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days, <span className="rmd-key rmd-tone-late">red</span> 15+ days.
                Click a chip to open it in the project.
              </span>
            )}
          </div>

          {allRows.length > 0 && (
            <div className="rmd-filters">
              <div className="rem-search">
                <i className="bi bi-search" />
                <input
                  className="form-control form-control-sm"
                  placeholder={
                    section === "fab"
                      ? "Search project, submission or hold reason"
                      : isApproval
                        ? "Search project, RFI #, title or creator"
                        : isEmailApproval
                        ? "Search project, RFI #, title or requester"
                        : isCoApproval
                        ? "Search project, CO #, change, team or creator"
                        : isCoResponse
                        ? "Search project, CO #, comment or client"
                        : "Search project, submission or RFI #"
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <select className="form-select form-select-sm" value={project} onChange={(e) => setProject(e.target.value)}>
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
              {hasFilters && (
                <button className="btn btn-sm btn-link text-decoration-none" onClick={clearFilters}>
                  <i className="bi bi-x-circle" /> Clear
                </button>
              )}
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="rmd-empty">
            <div className="spinner-border spinner-border-sm text-secondary" /> Loading reminders…
          </div>
        ) : !allRows.length ? (
          <div className="rmd-empty rmd-empty-good">
            <i className="bi bi-check-circle-fill" />
            <div>
              <div className="rmd-empty-title">All caught up!</div>
              <div>
                {showPrevious
                  ? "Nothing from yesterday or earlier is left in this list."
                  : isApproval
                    ? "No RFI is awaiting admin approval."
                    : isEmailApproval
                    ? "No RFI email is waiting for approval."
                    : isCoApproval
                    ? "Every Change Order has been approved by the client."
                    : isCoResponse
                    ? "No Change Order is waiting on a rejection or revision request from the client."
                    : section === "fab"
                    ? "Every OFA and Reapproval with a BFA received date has a FAB submission linked to it."
                    : `No submission due today or in the next ${rfiWindow} working days has an RFI waiting for a reply.`}
              </div>
            </div>
          </div>
        ) : !rows.length ? (
          <div className="rmd-empty">
            <i className="bi bi-funnel" /> Nothing matches these filters.{" "}
            <button className="btn btn-sm btn-link p-0 align-baseline" onClick={clearFilters}>Clear filters</button>
          </div>
        ) : isApproval ? (
          <ApprovalTable rows={rows} threshold={threshold} />
        ) : isEmailApproval ? (
          <EmailApprovalTable rows={rows} threshold={threshold} onReview={user?.role === "admin" ? setEmailRfiId : undefined} />
        ) : isCoApproval ? (
          <CoApprovalTable rows={rows} threshold={threshold} />
        ) : isCoResponse ? (
          <CoResponseTable rows={rows} threshold={threshold} />
        ) : section === "fab" ? (
          <FabTable rows={rows} threshold={threshold} />
        ) : (
          <RfiTable rows={rows} threshold={threshold} />
        )}

        {rows.length > 0 && rows.length !== allRows.length && (
          <div className="rmd-foot">Showing {rows.length} of {allRows.length}</div>
        )}
      </div>
      <RfiEmailModal rfiId={emailRfiId} onClose={() => setEmailRfiId(null)} />
    </AppLayout>
  );
}
