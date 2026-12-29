"use client";
import { SkeletonBlock } from "../../components/Skeleton";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import Modal from "../../components/Modal";
import PageHero from "../../components/PageHero";
import SearchableDropdown from "../../components/SearchableDropdown";
import StatPill from "../../components/StatPill";
import StatusBadge from "../../components/StatusBadge";
import TypePill from "../../components/TypePill";
import { getChangeOrderStatus } from "../../lib/changeOrderStatus";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import { isReviewer } from "../../lib/roles";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const money = (v) => (v === null || v === undefined ? "—" : usd.format(v));

const STAGE_LABELS = { ifa: "IFA", ifc: "IFC", co: "CO" };

const SOURCE_LABELS = { set: "Set", auto: "Auto", mixed: "Set + Auto" };

const ROLE_LABELS = { team_lead: "Team Lead", management: "Management", admin: "Admin" };

const pad2 = (n) => String(n).padStart(2, "0");

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

/** The "YYYY-MM" `delta` months away from `month`. */
function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** The first and last day of a "YYYY-MM" month, as "YYYY-MM-DD". */
function monthRange(month) {
  const [y, m] = month.split("-").map(Number);
  return { from: `${month}-01`, to: `${month}-${pad2(new Date(y, m, 0).getDate())}` };
}

/** The "YYYY-MM" a range covers exactly, or "" when it isn't one whole month. */
function wholeMonthOf({ from, to }) {
  if (!from) return "";
  const month = from.slice(0, 7);
  const whole = monthRange(month);
  return whole.from === from && whole.to === to ? month : "";
}

/** "2026-11-30" → "Nov 2026". */
function monthLabel(day) {
  const [y, m] = day.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "numeric" });
}

/** Completed value as a share of the target, or "—" with no target to measure against. */
function targetShare(completed, target) {
  return target > 0 ? `${Math.round((completed / target) * 100)}%` : "—";
}

/** "Target", with where a management or admin user's figure came from. */
function targetLabelOf({ role, overall }) {
  return role !== "team_lead" && overall.target_source ? `Target (${SOURCE_LABELS[overall.target_source]})` : "Target";
}

function moneyFor(value, currency) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value) || 0);
  } catch {
    return `${currency} ${(Number(value) || 0).toFixed(2)}`;
  }
}

const isRejected = (co) => co.requires_approval && co.approval === "Rejected";

const TINTS = { yellow: "#fff8d6", green: "#dff5e6", red: "#fde4e4", blue: "#e3f0fd" };

/** Light red below the target, light green once it's reached; no tint with no target to compare to. */
function targetTint(value, target) {
  if (!(target > 0)) return undefined;
  return value < target ? TINTS.red : TINTS.green;
}

/** Light red at 0% of the target, shading through to light green at 100%. */
function progressTint(completed, target) {
  if (!(target > 0)) return undefined;
  const share = Math.min(Math.max(completed / target, 0), 1);
  return `hsl(${Math.round(share * 130)}, 75%, 90%)`;
}

function Stats({ target, targetLabel, bonus, added, completed, count }) {
  const over = target !== null && completed > target;
  return (
    <div className="stats-bar target-stats">
      <StatPill num={money(target)} label={targetLabel} background={TINTS.yellow} />
      <StatPill num={money(bonus)} label="Bonus" background={TINTS.green} />
      <StatPill num={money(added)} label="Added Value" color="#0f3460" background={targetTint(added, target)} />
      <StatPill num={money(completed)} label="Completed Value" background={targetTint(completed, target)} />
      <StatPill num={targetShare(completed, target)} label="Completed % of Target" background={targetTint(completed, target)} />
      <StatPill
        num={target === null ? "—" : usd.format(Math.abs(target - completed))}
        label={over ? "Over Target" : "Balance to Target"}
        color={over ? "#1a6e4a" : undefined}
        background={progressTint(completed, target)}
      />
      <StatPill num={count} label={count === 1 ? "Submission" : "Submissions"} background={TINTS.blue} />
    </div>
  );
}

/** The info button's list of one person's submissions. */
function SubmissionInfoModal({ section, onClose }) {
  if (!section) return null;
  return (
    <Modal open onClose={onClose} title={`${section.team}: Submissions (${section.submissions.length})`} maxWidth={980}>
      <table className="table table-sm table-hover align-middle mb-0">
        <thead>
          <tr>
            <th>Sl No</th><th>Project</th><th>Submission</th><th>Sub Date</th><th>Status</th><th className="text-end">Percentage</th>
          </tr>
        </thead>
        <tbody>
          {section.submissions.map((r, i) => (
            <tr key={r.id}>
              <td className="cl-muted">{i + 1}</td>
              <td>{r.project}</td>
              <td className="cl-primary">{r.submission_name}</td>
              <td className="cl-muted text-nowrap">{r.sub_date || "—"}</td>
              <td><StatusBadge status={r.status} tag={r.status_tag} /></td>
              <td className="text-end">{r.percentage === null ? "—" : `${r.percentage}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

/** Management and admin view: one row per person, each linking down to their section. */
function SummaryTable({ sections, overall }) {
  const [infoSection, setInfoSection] = useState(null);
  return (
    <>
    <SubmissionInfoModal section={infoSection} onClose={() => setInfoSection(null)} />
    <div className="table-wrap theme-emerald mb-3">
      <table className="table table-sm table-hover align-middle mb-0 billing-table target-table">
        <colgroup>
          <col style={{ width: 80 }} />
          <col />
          <col style={{ width: 150 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 150 }} />
          <col style={{ width: 170 }} />
          <col style={{ width: 190 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Sl No</th><th>Name</th>
            <th className="text-end">Submissions</th><th className="text-end">Target</th><th className="text-end">Bonus</th>
            <th className="text-end">Added Value</th><th className="text-end">Completed Value</th><th className="text-end">Completed % of Target</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s, i) => {
            const source = s.is_own ? overall.target_source : s.target_source;
            const target = s.is_own ? overall.target_amount : s.target_amount;
            return (
            <tr key={s.team}>
              <td className="cl-muted">{i + 1}</td>
              <td className="cl-primary">
                <a href={`#target-section-${i}`}>{s.team}</a>
                {s.is_own && <span className="cl-muted small"> (own)</span>}
              </td>
              <td className="text-end text-nowrap">
                {s.submissions.length}
                <button
                  type="button"
                  className="btn btn-link btn-sm p-0 ms-2 align-baseline"
                  title="View submissions"
                  aria-label={`View submissions for ${s.team}`}
                  disabled={!s.submissions.length}
                  onClick={() => setInfoSection(s)}
                >
                  <i className="bi bi-info-circle" />
                </button>
              </td>
              <td className="text-end">
                {source && <span className="cl-muted small">({SOURCE_LABELS[source]}) </span>}
                {money(target)}
              </td>
              <td className="text-end">{money(s.is_own ? overall.bonus_amount : s.bonus_amount)}</td>
              <td className="text-end billing-amount">{usd.format(s.added_value)}</td>
              <td className="text-end">{usd.format(s.completed_value)}</td>
              {/* A management user's target covers the whole team, so their share counts the whole team's work. */}
              <td className="text-end" title={s.role === "management" ? `Whole team's completed value: ${usd.format(s.team_completed_value)}` : undefined}>
                {targetShare(s.team_completed_value, target)}
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}

function SubmissionTable({ rows, total, completed }) {
  return (
    <div className="table-wrap theme-emerald">
      <table className="table table-sm table-hover align-middle mb-0 billing-table target-table">
        <colgroup>
          <col style={{ width: 80 }} />
          <col />
          <col style={{ width: "18%" }} />
          <col style={{ width: 210 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 170 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 150 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Sl No</th><th>Submission</th><th>Project</th><th>Type</th><th>Sub Date</th><th>Status</th>
            <th className="text-end">Percentage</th><th className="text-end">Dollar Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id}>
              <td className="cl-muted">{i + 1}</td>
              <td className="cl-primary text-truncate" title={r.submission_name}>{r.submission_name}</td>
              <td className="text-truncate" title={r.project}>{r.project}</td>
              <td className="text-truncate" title={r.steel_type || undefined}>
                <TypePill type={r.submission_type} />{" "}
                {r.stage && <span className={`stage-tag stage-${r.stage}`}>{STAGE_LABELS[r.stage]}</span>}
              </td>
              <td className="cl-muted">{r.sub_date || "—"}</td>
              <td><StatusBadge status={r.status} tag={r.status_tag} /></td>
              <td className="text-end">{r.percentage === null ? "—" : `${r.percentage}%`}</td>
              <td className="text-end billing-amount" title={r.value === null ? "Not priced from the project's IFA/IFC amount" : undefined}>
                {money(r.value)}
              </td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={8} className="text-center text-muted py-3">No submissions in this date range.</td>
            </tr>
          )}
        </tbody>
        {!!rows.length && (
          <tfoot>
            <tr className="billing-total">
              <td colSpan={7} className="text-end">Total</td>
              <td className="text-end">{usd.format(total)}</td>
            </tr>
            <tr className="billing-total">
              <td colSpan={7} className="text-end">Completed</td>
              <td className="text-end">{usd.format(completed)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** Change Orders are billed on their own, so they're listed but not counted toward the target. */
function ChangeOrderList({ rows }) {
  if (!rows.length) return null;
  const totals = {};
  for (const co of rows) {
    if (!isRejected(co) && !co.voided) totals[co.currency] = (totals[co.currency] || 0) + (Number(co.total) || 0);
  }
  return (
    <>
      <div className="billing-co-subtitle px-2">
        <i className="bi bi-arrow-left-right" /> Change Orders
        <span className="badge rounded-pill text-bg-light border">{rows.length}</span>
        <span className="small fw-normal text-muted">not counted toward the target</span>
      </div>
      <div className="table-wrap theme-emerald">
        <table className="table table-sm table-hover align-middle mb-0 billing-table target-table">
          <colgroup>
            <col style={{ width: 80 }} />
            <col style={{ width: 110 }} />
            <col style={{ width: "22%" }} />
            <col />
            <col style={{ width: 130 }} />
            <col style={{ width: 200 }} />
            <col style={{ width: 150 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Sl No</th><th>CO No</th><th>Project</th><th>Change</th><th>Date</th><th>Status</th><th className="text-end">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((co, i) => {
              const status = getChangeOrderStatus(co);
              return (
                <tr key={co.id}>
                  <td className="cl-muted">{i + 1}</td>
                  <td><span className="co-number-pill">CO{co.co_number}</span></td>
                  <td className="text-truncate" title={co.project}>{co.project}</td>
                  <td className="text-truncate" title={co.change_type}>{co.change_type || <span className="cl-muted">—</span>}</td>
                  <td className="cl-muted">{co.date}</td>
                  <td>
                    {isRejected(co) ? (
                      <span className="co-status-pill co-approval-rejected">REJECTED</span>
                    ) : (
                      <span className={`co-status-pill co-status-${status.key}`}>
                        <i className={`bi ${status.icon}`} /> {status.label.toUpperCase()}
                      </span>
                    )}
                  </td>
                  <td className="text-end billing-amount">{moneyFor(co.total, co.currency)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            {Object.entries(totals).map(([currency, total]) => (
              <tr key={currency} className="billing-total">
                <td colSpan={6} className="text-end">{`Total excl. rejected & void (${currency})`}</td>
                <td className="text-end">{moneyFor(total, currency)}</td>
              </tr>
            ))}
          </tfoot>
        </table>
      </div>
    </>
  );
}

function TeamSection({ section, index }) {
  const count = section.submissions.length;
  return (
    <div id={`target-section-${index}`} className="billing-stage billing-stage-other target-section">
      <div className="billing-stage-head">
        <span className="stage-tag stage-other">{section.is_own ? "OWN" : section.role === "management" ? "MANAGEMENT" : "TEAM LEAD"}</span>
        <span className="billing-stage-name">{section.team}</span>
        <span className="billing-stage-types">{count} submission{count === 1 ? "" : "s"}</span>
        <span className="billing-stage-amount">
          {usd.format(section.completed_value)} completed
          {section.is_own ? "" : section.target_amount === null ? " · no target set" : ` of ${usd.format(section.target_amount)} target`}
        </span>
      </div>
      <SubmissionTable rows={section.submissions} total={section.added_value} completed={section.completed_value} />
      <ChangeOrderList rows={section.change_orders} />
    </div>
  );
}

function Report({ data }) {
  const { sections, overall, totals, role, from, to } = data;
  const months = monthLabel(from) === monthLabel(to) ? monthLabel(from) : `${monthLabel(from)} – ${monthLabel(to)}`;
  const isManagement = role === "management";
  const isAdmin = role === "admin";
  const targetLabel = targetLabelOf(data);
  return (
    <>
      <Stats
        target={overall.target_amount}
        targetLabel={targetLabel}
        bonus={overall.bonus_amount}
        added={totals.added_value}
        completed={totals.completed_value}
        count={totals.submissions}
      />
      <div className="small text-muted mb-3">
        Target and bonus are the full monthly figures for {months}. Submissions are listed by their sub date, or the date they were added if they have none.
        {isManagement && " A management user's target and bonus are the ones set for them; any month with none set uses the sum of their linked team leads' (Auto). They're measured against the whole team's submissions, including the management user's own."}
        {isAdmin && " An admin's target and bonus are the ones set for them; any month with none set uses the sum of their linked users (Auto), counting a linked management user's own figure in place of their team leads'. They're measured against the submissions of everyone they're linked to, so a linked management user's row includes their team leads' work."}
      </div>
      {isAdmin && !sections.length && (
        <div className="text-center text-muted py-4">This admin has no linked management users or team leads yet. Choose them on the Set Targets &amp; Bonus page.</div>
      )}
      {(isManagement || (isAdmin && !!sections.length)) && <SummaryTable sections={sections} overall={overall} />}
      {sections.map((s, i) => <TeamSection key={s.team} section={s} index={i} />)}
    </>
  );
}

export default function TargetsPage() {
  const [user, setUser] = useState("");
  const [range, setRange] = useState(() => monthRange(currentMonth()));
  const [urlRead, setUrlRead] = useState(false);

  // The picks live in the URL (?user=…&from=…&to=…) so a refresh reopens them.
  // Read from window.location rather than useSearchParams, which would need a
  // Suspense boundary for this page to build.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const from = params.get("from");
    const to = params.get("to");
    if (params.get("user")) setUser(params.get("user"));
    if (DAY_RE.test(from) && DAY_RE.test(to)) setRange({ from, to });
    setUrlRead(true);
  }, []);
  useEffect(() => {
    if (!urlRead) return;
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({ user, from: range.from, to: range.to })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  }, [urlRead, user, range]);

  const rangeValid = !!range.from && !!range.to && range.from <= range.to;
  const pickedMonth = wholeMonthOf(range);
  // The arrows step from the month the range starts in, even when it isn't a whole month.
  const baseMonth = (range.from || range.to || currentMonth()).slice(0, 7);

  const { user: me } = useAuth();
  const { data: usersData } = useQuery({ queryKey: ["users"], queryFn: () => api.get("/users") });
  const people = (usersData?.users || []).filter((u) => u.role in ROLE_LABELS);
  const roleOf = Object.fromEntries(people.map((u) => [u.username, u.role]));

  const { data, isError, error } = useQuery({
    queryKey: ["target-report", user, range.from, range.to],
    queryFn: () => api.get(`/targets/report?user=${encodeURIComponent(user)}&from=${range.from}&to=${range.to}`),
    enabled: !!user && rangeValid,
  });

  return (
    <AppLayout allow={["admin"]}>
      <PageHero
        theme="emerald"
        icon="bi-bullseye"
        title="Target"
        meta="See what a team lead, management or admin user's submissions add up to against their target"
        right={
          <a href="/targets/manage" className="btn btn-light btn-sm">
            <i className={`bi ${isReviewer(me) ? "bi-eye" : "bi-pencil-square"} me-1`} /> {isReviewer(me) ? "Targets & Bonus" : "Set Targets & Bonus"}
          </a>
        }
      />

      <div className="filter-bar">
        <div className="row g-3 align-items-end">
          <div className="col-md-5 col-xl-4">
            <div className="billing-field-box billing-project-box">
              <label className="billing-field-label" htmlFor="target-user">
                <i className="bi bi-person-fill" /> Team Lead / Management / Admin
              </label>
              <SearchableDropdown
                strict
                id="target-user"
                value={user}
                onChange={setUser}
                options={people.map((u) => u.username)}
                placeholder="Select a user…"
                renderOption={(name) => (
                  <>
                    {name} <span className="small text-muted">{ROLE_LABELS[roleOf[name]]}</span>
                  </>
                )}
              />
            </div>
          </div>
          <div className="col-auto">
            <label className="form-label small mb-1 d-block">Date Range</label>
            <div className="date-range-inline active">
              <i className="bi bi-calendar3 date-range-icon" />
              <input
                type="date"
                className="date-range-input"
                value={range.from}
                max={range.to || undefined}
                onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
                aria-label="From date"
              />
              <i className="bi bi-arrow-right date-range-sep" />
              <i className="bi bi-calendar3 date-range-icon" />
              <input
                type="date"
                className="date-range-input"
                value={range.to}
                min={range.from || undefined}
                onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
                aria-label="To date"
              />
            </div>
          </div>
          <div className="col-auto">
            <label className="form-label small mb-1 d-block" htmlFor="target-month">Month</label>
            <div className="input-group input-group-sm" style={{ width: 240 }}>
              <button className="btn btn-outline-secondary" aria-label="Previous month" onClick={() => setRange(monthRange(shiftMonth(baseMonth, -1)))}>
                <i className="bi bi-chevron-left" />
              </button>
              <input
                id="target-month"
                type="month"
                className="form-control"
                value={pickedMonth}
                onChange={(e) => e.target.value && setRange(monthRange(e.target.value))}
              />
              <button className="btn btn-outline-secondary" aria-label="Next month" onClick={() => setRange(monthRange(shiftMonth(baseMonth, 1)))}>
                <i className="bi bi-chevron-right" />
              </button>
            </div>
          </div>
          {data && (
            <>
              <div className="col-auto">
                <div className="form-label small mb-1">{targetLabelOf(data)}</div>
                <div className="fw-semibold">{money(data.overall.target_amount)}</div>
              </div>
              <div className="col-auto">
                <div className="form-label small mb-1">Bonus</div>
                <div className="fw-semibold">{money(data.overall.bonus_amount)}</div>
              </div>
            </>
          )}
        </div>
      </div>

      {!user ? (
        <div className="text-center text-muted py-5">
          <i className="bi bi-person-check" style={{ fontSize: "1.4rem", display: "block", marginBottom: 6 }} />
          Select a team lead, management or admin user to see their submissions.
        </div>
      ) : !rangeValid ? (
        <div className="text-center text-danger py-4">Pick a date range with the From date on or before the To date.</div>
      ) : isError ? (
        <div className="text-center text-danger py-4">{error instanceof ApiError ? error.message : "Failed to load the report."}</div>
      ) : data ? (
        <Report data={data} />
      ) : (
        <SkeletonBlock rows={5} />
      )}
    </AppLayout>
  );
}
