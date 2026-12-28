"use client";
import { useMemo, useState } from "react";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import { useReminders } from "../../hooks/useReminders";
import { useAuth } from "../../lib/AuthContext";
import { TentativeCell } from "../../components/TentativeDate";

/**
 * "Reminders" — from reminders.js's GET /api/reminders:
 *  - RFI Reminder: every submission with RFIs still awaiting a reply, its
 *    pending RFI numbers shown as chips colored by how long they've waited.
 *  - Pending Fab Submission: FAB / FIELD USE / REVISION submissions that still
 *    aren't completed (on hold included), with the linked OFA's BFA received
 *    date and the hold reason.
 * Both lists show planned dates of today or later; "Show previous" switches to
 * yesterday and before. The navbar alarm icon (NotificationBell) links here. Scoped server-side to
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

const projectHref =(project, hash = "") => `/projects/${encodeURIComponent(project)}${hash}`;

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
    <a href={projectHref(project, "#rfi-section")} className={`rmd-rfi-chip rmd-tone-${ageTone(rfi.days_pending, threshold)}`} title={tip}>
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
                <a href={`/records/${row.record_id}`} className="rmd-sub">
                  {row.submission_name}
                  {row.submission_type && <span className="rmd-sub-type">{row.submission_type}</span>}
                </a>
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

function FabTable({ rows }) {
  return (
    <div className="rmd-table-wrap">
      <table className="rmd-table">
        <thead>
          <tr>
            <th>Project Name</th>
            <th>Submission Name</th>
            <th className="text-center">Ten. Date</th>
            <th>BFA Received Date</th>
            <th>Hold Reason for FAB</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>
                <a href={projectHref(row.project)} className="rmd-project">{row.project}</a>
              </td>
              <td>
                <a href={`/records/${row.record_id}`} className="rmd-sub">
                  {row.submission_name}
                  {row.submission_type && <span className="rmd-sub-type">{row.submission_type}</span>}
                </a>
                <div className="rmd-sub-meta">
                  Planned {fmtDate(row.planned_date)}{" "}
                  <span className={`rmd-age rmd-tone-${row.days_overdue >= 15 ? "late" : row.days_overdue >= 0 ? "warn" : "ok"}`}>{dueLabel(-row.days_overdue)}</span>
                </div>
              </td>
              <td className="text-center"><TentativeCell tentative={row.tentative_date} /></td>
              <td className="rmd-nowrap">
                {row.ofas.length ? (
                  row.ofas.map((ofa) => (
                    <div key={ofa.id} title={`OFA: ${ofa.submission_name}`}>
                      {ofa.bfa_received_date ? fmtDate(ofa.bfa_received_date) : <span className="rmd-muted">Not received</span>}
                      {row.ofas.length > 1 && <span className="rmd-sub-type">{ofa.submission_name}</span>}
                    </div>
                  ))
                ) : (
                  <span className="rmd-muted">{row.no_ofa_reason ? `No OFA — ${row.no_ofa_reason}` : "No linked OFA"}</span>
                )}
              </td>
              <td>
                {row.on_hold ? (
                  <>
                    <span className="rmd-hold-badge">On hold</span>
                    <div className="rmd-hold-text">{row.hold_reason || <span className="rmd-muted">No reason given</span>}</div>
                  </>
                ) : (
                  <span className="rmd-muted">—</span>
                )}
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
                  <a href={projectHref(row.project, "#rfi-section")} className="rmd-sub" title={row.title}>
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
                <a href={projectHref(row.project, "#change-order-section")} className="rmd-sub" title={row.change_type || undefined}>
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

/** Planned date already behind us (yesterday or before)? Rows carry a different day count per list.
 * RFI Approval / CO Client Approval rows have neither count, so they're never "previous". */
const isPrevious = (row) => (row.days_overdue ?? -row.days_until_due) > 0;

export default function RemindersPage() {
  const { data, isLoading, isFetching, refetch } = useReminders();
  const { user } = useAuth();
  const isTeamLead = user?.role === "team_lead";
  const isAdmin = user?.role === "admin";
  const threshold = data?.threshold_days ?? 5;
  const rfiWindow = data?.rfi_window_days ?? 4;
  const rfiRows = data?.rfi || [];
  const fabRows = data?.fab || [];
  const approvalRows = data?.approval || []; // admins only (reminders.js)
  const coApprovalRows = data?.co_approval || []; // admins only (reminders.js)

  const [section, setSection] = useState("rfi"); // rfi | fab | approval | co_approval
  const [search, setSearch] = useState("");
  const [project, setProject] = useState("");
  const [showPrevious, setShowPrevious] = useState(false);

  const isApproval = section === "approval";
  const isCoApproval = section === "co_approval";
  const sectionRows = section === "fab" ? fabRows : isApproval ? approvalRows : isCoApproval ? coApprovalRows : rfiRows;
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
      : isCoApproval
      ? `${r.project} CO #${r.co_number} ${r.change_type} ${r.team} ${r.created_by}`
      : `${r.project} ${r.submission_name} ${
          section === "fab"
            ? `${r.submission_type} ${r.hold_reason} ${r.ofas.map((o) => o.submission_name).join(" ")}`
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
                      ["co_approval", "CO Client Approval", coApprovalRows],
                    ]
                  : []),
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
            {!isApproval && !isCoApproval && (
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
            ) : isCoApproval ? (
              <span>
                Every Change Order <b>not yet approved by the client</b> (voided and auto-created ones left out), across all projects, longest waiting since its CO date first —{" "}
                <span className="rmd-key rmd-tone-warn">amber</span> over {threshold} days, <span className="rmd-key rmd-tone-late">red</span> 15+ days.
                Click a CO to open it in the project.
              </span>
            ) : section === "fab" ? (
              <span>
                <b>FAB</b>, <b>Field Use</b> and <b>Revision</b> submissions planned for <b>{showPrevious ? "yesterday or earlier" : "today or later"}</b> that
                still aren&apos;t marked complete, including ones on hold. The BFA date comes from the OFA each submission is linked to.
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
                        : isCoApproval
                        ? "Search project, CO #, change, team or creator"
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
                    : isCoApproval
                    ? "Every Change Order has been approved by the client."
                    : section === "fab"
                    ? "No FAB, Field Use or Revision submission planned for today or later is pending."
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
        ) : isCoApproval ? (
          <CoApprovalTable rows={rows} threshold={threshold} />
        ) : section === "fab" ? (
          <FabTable rows={rows} />
        ) : (
          <RfiTable rows={rows} threshold={threshold} />
        )}

        {rows.length > 0 && rows.length !== allRows.length && (
          <div className="rmd-foot">Showing {rows.length} of {allRows.length}</div>
        )}
      </div>
    </AppLayout>
  );
}
