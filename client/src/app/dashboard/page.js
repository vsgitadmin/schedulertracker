"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import AppLayout from "../../components/AppLayout";
import SearchableDropdown from "../../components/SearchableDropdown";
import ProgressPieChart from "../../components/ProgressPieChart";
import Modal from "../../components/Modal";
import TargetTrendChart, { targetStatus } from "../../components/TargetTrendChart";
import { useDashboardProjects, useDashboardSummary, useTeamTargets } from "../../hooks/useDashboard";
import { useAuth } from "../../lib/AuthContext";
import { isAdminView, isReviewer } from "../../lib/roles";

const STAGES = [
  { key: "ifa", label: "IFA Progress", name: "Issued for Approval" },
  { key: "ifc", label: "IFC Progress", name: "Issued for Construction" },
];

const COMPLETED_COLOR = "#059669";
const OPEN_COLOR = "#d97706";

const pctOf = (n, total) => (total ? Math.round((n / total) * 100) : 0);

/**
 * Dashboard — opens on the total summary across every project the user can
 * see; picking a project drills into that one project. Both views show
 * submission status KPIs, IFA/IFC progress donuts, completed vs open per
 * submission type, what's due next, RFIs and change orders; the total view
 * adds a per-project overview table (click a row to drill in). All of it
 * comes pre-aggregated from GET /api/dashboard/summary. Team leads only get
 * their own projects; admins and management see every project (management
 * limited to their allowed teams, if set).
 */
export default function DashboardPage() {
  return (
    <AppLayout allow={["admin", "management", "team_lead"]}>
      {/* useSearchParams needs a Suspense boundary for the page to build. */}
      <Suspense fallback={<div className="pd"><DashboardSkeleton /></div>}>
        <DashboardContent />
      </Suspense>
    </AppLayout>
  );
}

/** Picker entry that returns to the total summary. */
const ALL_PROJECTS = "All Projects";

function DashboardContent() {
  // The selected project lives in the URL (?project=NAME), so it survives a
  // refresh, Back/Forward move between views, and the link can be shared.
  // No param = all projects.
  const router = useRouter();
  const pathname = usePathname();
  const project = useSearchParams().get("project") || "";
  const { data: projectsData, isLoading: projectsLoading } = useDashboardProjects();
  const projects = projectsData?.projects || [];
  const { data, isFetching, error } = useDashboardSummary(project);
  const { user } = useAuth();

  function selectProject(name) {
    const next = name !== ALL_PROJECTS && projects.includes(name) ? name : "";
    if (next === project) return;
    router.push(next ? `${pathname}?project=${encodeURIComponent(next)}` : pathname, { scroll: false });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // A project in the URL the user can't open (renamed, removed, or a link
  // from someone with wider access) falls back to the all-projects view.
  const redirecting = !!project && !!projectsData && !projects.includes(project);
  useEffect(() => {
    if (redirecting) router.replace(pathname, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redirecting]);

  // keepPreviousData holds the last view while the next loads — only render
  // data that belongs to the current selection.
  const summary = !data ? null : project ? (data.scope === "project" && data.project?.name === project ? data : null) : data.scope === "all" ? data : null;
  const isAll = !project;
  const noProjects = isAll && summary && summary.overview.projects === 0;

  return (
    <div className="pd">
      <header className="pd-header">
        <div className="pd-header-left">
          <div className="pd-header-icon"><i className={`bi ${isAll ? "bi-grid-1x2-fill" : "bi-folder2-open"}`} /></div>
          <div>
            {!isAll && (
              <button type="button" className="pd-crumb" onClick={() => selectProject("")}>
                <i className="bi bi-arrow-left" /> All Projects
              </button>
            )}
            <h1 className="pd-title">{isAll ? "Dashboard" : project}</h1>
            <div className="pd-subtitle">
              {!summary ? (
                <span>Loading…</span>
              ) : isAll ? (
                <>
                  <span><i className="bi bi-folder2" /> {summary.overview.projects} projects</span>
                  <span><i className="bi bi-files" /> {summary.submissions.counts.total} submissions</span>
                  {summary.overview.completed_projects > 0 && (
                    <span><i className="bi bi-check2-circle" /> {summary.overview.completed_projects} completed projects</span>
                  )}
                </>
              ) : (
                <>
                  {summary.project.client && <span><i className="bi bi-building" /> {summary.project.client}</span>}
                  <span><i className="bi bi-files" /> {summary.submissions.counts.total} submissions</span>
                  <LifecycleChips project={summary.project} />
                </>
              )}
            </div>
          </div>
        </div>
        <div className="pd-picker">
          <label className="pd-picker-label">Project</label>
          <SearchableDropdown
            strict
            value={project || ALL_PROJECTS}
            onChange={selectProject}
            options={[ALL_PROJECTS, ...projects]}
            placeholder={projectsLoading ? "Loading projects…" : "Search projects…"}
          />
        </div>
      </header>

      {error && !redirecting && <div className="alert alert-danger">{error.message || "Failed to load the dashboard."}</div>}

      {(redirecting || (!error && !summary)) && <DashboardSkeleton />}

      {!error && noProjects && (
        <div className="pd-empty">
          <div className="pd-empty-icon"><i className="bi bi-bar-chart-line" /></div>
          <div className="pd-empty-title">No projects yet</div>
          <div className="pd-empty-text">Projects you work on will appear here.</div>
        </div>
      )}

      {!error && summary && !noProjects && (
        <div className={`pd-body${isFetching ? " is-fetching" : ""}`}>
          {isAll && (isAdminView(user) || ["management", "team_lead"].includes(user?.role)) && (
            <TeamTargets canOpenReport={isAdminView(user) && !isReviewer(user)} showAmounts={isAdminView(user)} />
          )}

          <KpiRow counts={summary.submissions.counts} />

          <div className="pd-grid pd-grid-3">
            {STAGES.map((s) => (
              <ProgressPieChart
                key={s.key}
                title={s.label}
                subtitle={isAll ? `${s.name} · average of ${summary.overview.projects} projects` : s.name}
                stage={summary.billing_progress?.[s.key]}
              />
            ))}
            <TypeBreakdown rows={summary.submissions.by_type} />
          </div>

          {isAll && <ProjectsTable rows={summary.projects} onSelect={selectProject} />}
        </div>
      )}
    </div>
  );
}

/** Placeholder with the same grid as the loaded dashboard, so nothing jumps when data arrives. */
function DashboardSkeleton() {
  const Bone = ({ w = "100%", h = 12, r = 6, style }) => (
    <span className="pd-sk" style={{ width: w, height: h, borderRadius: r, ...style }} />
  );
  const CardHead = () => (
    <div className="pd-card-head">
      <div style={{ flex: 1 }}>
        <Bone w="45%" h={14} />
        <Bone w="30%" h={10} style={{ marginTop: 8 }} />
      </div>
    </div>
  );
  return (
    <div className="pd-body" role="status" aria-busy="true" aria-label="Loading dashboard">
      <div className="pd-kpis">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="pd-kpi pd-kpi-sk">
            <div className="pd-kpi-top">
              <Bone w="55%" h={11} />
              <Bone w={34} h={34} r={10} />
            </div>
            <Bone w="35%" h={28} style={{ marginTop: 8 }} />
            <Bone w="60%" h={10} style={{ marginTop: 8 }} />
          </div>
        ))}
      </div>

      <div className="pd-grid pd-grid-3">
        {[0, 1].map((i) => (
          <div key={i} className="pd-card">
            <CardHead />
            <div className="pd-donut-body">
              <span className="pd-sk pd-sk-donut" />
              <div className="pd-legend">
                {[0, 1, 2].map((j) => (
                  <div key={j} className="d-flex align-items-center gap-2">
                    <Bone w={10} h={10} r={3} />
                    <Bone w={90} h={11} />
                    <Bone w={32} h={11} style={{ marginLeft: "auto" }} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
        <div className="pd-card">
          <CardHead />
          <div className="pd-bars">
            {["90%", "70%", "55%", "40%", "30%"].map((w, i) => (
              <div key={i} className="pd-bar-row">
                <Bone w="70%" h={11} />
                <Bone w={w} h={14} r={4} />
                <Bone w="100%" h={11} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const PROJECT_COLUMNS = [
  { key: "name", label: "Project", align: "start" },
  { key: "client", label: "Client", align: "start" },
  { key: "total", label: "Submissions" },
  { key: "progress", label: "Completion", align: "start" },
  { key: "open", label: "Open" },
  { key: "overdue", label: "Overdue" },
  { key: "open_rfis", label: "Open RFIs" },
  { key: "ifa_completed", label: "IFA" },
  { key: "ifc_completed", label: "IFC" },
];

const projectSortValue = (p, key) => (key === "progress" ? (p.total ? p.completed / p.total : 0) : p[key]);

/**
 * All-projects view: one row per project, clickable to drill in. Default
 * order puts what needs attention first (overdue, then open submissions);
 * clicking a header sorts by that column instead.
 */
function ProjectsTable({ rows, onSelect }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "", dir: "desc" });

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? rows.filter((p) => `${p.name} ${p.client}`.toLowerCase().includes(q)) : rows;
    const byName = (a, b) => a.name.localeCompare(b.name);
    if (!sort.key) return [...list].sort((a, b) => b.overdue - a.overdue || b.open - a.open || byName(a, b));
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      const va = projectSortValue(a, sort.key);
      const vb = projectSortValue(b, sort.key);
      const cmp = typeof va === "number" ? va - vb : String(va || "").localeCompare(String(vb || ""));
      return cmp * dir || byName(a, b);
    });
  }, [rows, search, sort]);

  function toggleSort(key) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" || key === "client" ? "asc" : "desc" }));
  }

  return (
    <div className="pd-card pd-card-flush">
      <div className="pd-card-head pd-card-head-pad">
        <div>
          <div className="pd-card-title">Projects Overview</div>
          <div className="pd-card-sub">
            {search ? `${shown.length} of ${rows.length} projects` : `${rows.length} projects`} · click a project to open its dashboard
          </div>
        </div>
        <div className="pd-search">
          <i className="bi bi-search" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search project or client…" aria-label="Search projects" />
        </div>
      </div>
      <div className="pd-table-scroll">
        <table className="pd-table pd-table-projects">
          <thead>
            <tr>
              {PROJECT_COLUMNS.map((c) => (
                <th
                  key={c.key}
                  className={`pd-sortable${c.align === "start" ? "" : " text-end"}`}
                  onClick={() => toggleSort(c.key)}
                  aria-sort={sort.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                >
                  {c.label}
                  <i className={`bi ${sort.key === c.key ? (sort.dir === "asc" ? "bi-caret-up-fill" : "bi-caret-down-fill") : "bi-chevron-expand"} pd-sort-icon`} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => {
              const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
              return (
                <tr key={p.name} className="pd-row-link" onClick={() => onSelect(p.name)} title={`Open ${p.name}`}>
                  <td className="pd-table-name">
                    {p.name}
                    {p.completed_project && <span className="pd-done-tag"><i className="bi bi-check-circle-fill" /> Completed</span>}
                  </td>
                  <td>{p.client || "—"}</td>
                  <td className="text-end pd-num">{p.total}</td>
                  <td>
                    <div className="pd-mini-progress" title={`${p.completed} of ${p.total} completed`}>
                      <span className="pd-mini-progress-track"><span style={{ width: `${pct}%` }} /></span>
                      <span className="pd-num">{pct}%</span>
                    </div>
                  </td>
                  <td className="text-end pd-num">{p.open || <span className="pd-zero">0</span>}</td>
                  <td className="text-end pd-num">
                    {p.overdue ? <span className="pd-overdue"><i className="bi bi-exclamation-octagon" /> {p.overdue}</span> : <span className="pd-zero">0</span>}
                  </td>
                  <td className="text-end pd-num">{p.open_rfis || <span className="pd-zero">0</span>}</td>
                  <td className="text-end pd-num">{p.ifa_completed}%</td>
                  <td className="text-end pd-num">{p.ifc_completed}%</td>
                </tr>
              );
            })}
            {!shown.length && (
              <tr>
                <td colSpan={PROJECT_COLUMNS.length} className="text-center pd-zero py-4">No projects match &ldquo;{search}&rdquo;.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LifecycleChips({ project }) {
  const steps = [
    { key: "ofa_completed", label: "OFA" },
    { key: "fab_completed", label: "Fabrication" },
    { key: "completed", label: "Project" },
  ];
  return (
    <span className="pd-lifecycle">
      {steps.map((s) => {
        const done = !!project[s.key];
        return (
          <span key={s.key} className={`pd-chip${done ? " done" : ""}`} title={`${s.label} ${done ? "completed" : "not completed yet"}`}>
            <i className={`bi ${done ? "bi-check-circle-fill" : "bi-circle"}`} /> {s.label}
          </span>
        );
      })}
    </span>
  );
}

function KpiRow({ counts }) {
  const tiles = [
    { label: "Total Submissions", value: counts.total, icon: "bi-collection", tone: "slate", sub: "All submissions" },
    { label: "Completed", value: counts.completed, icon: "bi-check2-circle", tone: "green", sub: `${pctOf(counts.completed, counts.total)}% of total` },
    { label: "In Progress", value: counts.open, icon: "bi-arrow-repeat", tone: "blue", sub: `${counts.ontrack} on track` },
    { label: "Overdue", value: counts.overdue, icon: "bi-exclamation-octagon", tone: "red", sub: counts.overdue ? "Needs attention" : "Nothing overdue" },
    { label: "Due Soon", value: counts.duesoon, icon: "bi-alarm", tone: "orange", sub: "Due in the next few days" },
    { label: "On Hold", value: counts.hold, icon: "bi-pause-circle", tone: "violet", sub: counts.nodue ? `${counts.nodue} without due date` : "Paused submissions" },
  ];
  return (
    <div className="pd-kpis">
      {tiles.map((t) => (
        <div key={t.label} className={`pd-kpi tone-${t.tone}`}>
          <div className="pd-kpi-top">
            <span className="pd-kpi-label">{t.label}</span>
            <span className="pd-kpi-icon"><i className={`bi ${t.icon}`} /></span>
          </div>
          <div className="pd-kpi-value">{t.value}</div>
          <div className="pd-kpi-sub">{t.sub}</div>
        </div>
      ))}
    </div>
  );
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const ROLE_LABELS = { admin: "Admin", management: "Management", team_lead: "Team Lead" };
const SOURCE_LABELS = { set: "Set", auto: "Auto", mixed: "Set + Auto" };

function thisMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** The "YYYY-MM" `delta` months away from `month`. */
function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthName(month, style = "long") {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: style, year: "numeric" });
}

/** Months from `from` to `to` inclusive ("YYYY-MM"). */
function monthSpan(from, to) {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/** Same cap as the server (routes/targets.js MAX_SUMMARY_MONTHS). */
const MAX_TARGET_MONTHS = 36;

/** Team Target periods. The fixed ones step by `size` months from a calendar-aligned start. */
const TARGET_PERIODS = [
  { key: "month", label: "Month", size: 1 },
  { key: "quarter", label: "Quarter", size: 3 },
  { key: "half", label: "Half", size: 6 },
  { key: "year", label: "Year", size: 12 },
  { key: "custom", label: "Custom" },
];
const periodOf = (mode) => TARGET_PERIODS.find((p) => p.key === mode);

/** The first month of the `size`-month calendar block (quarter, half, year) holding `month`. */
function alignMonth(month, size) {
  const [y, m] = month.split("-").map(Number);
  return `${y}-${String(Math.floor((m - 1) / size) * size + 1).padStart(2, "0")}`;
}

/** The selected period's first and last month. */
function periodRange(p) {
  if (p.mode === "custom") return { from: p.from, to: p.to };
  return { from: p.start, to: shiftMonth(p.start, periodOf(p.mode).size - 1) };
}

/** "November 2026", "Q4 2026", "H2 2026", "2026", or "Jan 2026 – Mar 2026". */
function periodLabel(p) {
  const { from, to } = periodRange(p);
  const [y, m] = from.split("-").map(Number);
  if (p.mode === "month") return monthName(from);
  if (p.mode === "quarter") return `Q${Math.ceil(m / 3)} ${y}`;
  if (p.mode === "half") return `H${m <= 6 ? 1 : 2} ${y}`;
  if (p.mode === "year") return String(y);
  return from === to ? monthName(from) : `${monthName(from, "short")} – ${monthName(to, "short")}`;
}

/**
 * Picking Month, Quarter, Half or Year always opens the current one (this
 * month, this quarter, …). Custom starts from whatever range was showing.
 */
function switchPeriod(p, mode) {
  const { from, to } = periodRange(p);
  if (mode === "custom") return { mode, start: p.start, from, to };
  return { mode, start: alignMonth(thisMonth(), periodOf(mode).size), from: p.from, to: p.to };
}

/** Red under half the target, amber under the target, green once it's reached. */
const targetTone = (share) => (share >= 1 ? "green" : share >= 0.5 ? "orange" : "red");

const ROLE_ORDER = ["admin", "management", "team_lead"];

/**
 * The summary rows as a tree: each admin with their linked management users
 * and team leads under them, each management user with their team leads. A
 * person only hangs under someone who is listed; anyone with no listed parent
 * is a top-level row. A team lead linked to two managers appears under both.
 */
function buildTargetTree(rows) {
  const byName = new Map(rows.map((r) => [r.team, r]));
  const childrenOf = (r) =>
    (r.role === "admin" ? [...(r.management || []), ...(r.team_leads || [])] : r.role === "management" ? r.team_leads || [] : [])
      .filter((name) => byName.has(name) && name !== r.team)
      .map((name) => byName.get(name))
      .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.team.localeCompare(b.team));
  const hasParent = new Set(rows.flatMap((r) => childrenOf(r).map((c) => c.team)));
  const node = (row, key) => ({ row, key, children: childrenOf(row).map((c) => node(c, `${key}/${c.team}`)) });
  return rows.filter((r) => !hasParent.has(r.team)).map((r) => node(r, r.team));
}

const initials = (name) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

/** One person's row, with the people under them nested below as the next step down.
 * Scheduled is the value of their submissions in the period (`added_value` —
 * the detail modal's Completed + Yet to Complete). Without `showAmounts`
 * (management / team lead viewers) no dollars are shown: no Target column, and
 * Scheduled / Achieved as a percentage of the target; admins get the amount
 * with that percentage beneath it. Both are red below the
 * target and green at or above it. */
function TargetNode({ node, collapsed, onToggle, onSelect, showAmounts }) {
  const { row: r, children } = node;
  const open = !collapsed.has(node.key);
  const share = r.target_amount > 0 ? r.completed_value / r.target_amount : 0;
  const pct = Math.round(share * 100);
  // Scheduled / Achieved: red while below the target, green once it's met or passed.
  const vsTarget = (v) => (v >= r.target_amount ? "is-met" : "is-below");
  // Non-admins (no `showAmounts`) see Scheduled / Achieved as a % of the target instead of dollars.
  // Up to 2 decimals, trailing zeros dropped: 12.5%, 7.34%, 0%.
  const ofTarget = (v) =>
    `${(r.target_amount > 0 ? (v / r.target_amount) * 100 : 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  return (
    <li className="pd-tt-item">
      <div
        className={`pd-tt-row tone-${targetTone(share)} role-${r.role}`}
        role="button"
        tabIndex={0}
        title={`View ${r.team}'s target`}
        onClick={() => onSelect(r)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          onSelect(r);
        }}
      >
        <div className="pd-tt-who">
          {children.length ? (
            <button
              type="button"
              className="pd-tt-toggle"
              onClick={(e) => {
                e.stopPropagation();
                onToggle(node.key);
              }}
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${r.team}`}
            >
              <i className={`bi ${open ? "bi-chevron-down" : "bi-chevron-right"}`} />
            </button>
          ) : (
            <span className="pd-tt-toggle-spacer" />
          )}
          <span className={`pd-tt-avatar role-${r.role}`}>{initials(r.team)}</span>
          <div className="pd-tt-name-wrap">
            <span className="pd-tt-name">{r.team}</span>
            <span className="pd-tt-meta">
              <span className={`pd-role-tag role-${r.role}`}>{ROLE_LABELS[r.role]}</span>
              {children.length > 0 && <span>{children.length} under</span>}
              <span>{r.submissions} sub{r.submissions === 1 ? "" : "s"}</span>
            </span>
          </div>
        </div>
        {showAmounts && (
          <div className="pd-tt-num pd-tt-target" data-label="Target">
            {usd.format(r.target_amount)}
            {r.role !== "team_lead" && r.target_source && <small> {SOURCE_LABELS[r.target_source]}</small>}
          </div>
        )}
        {/* Admins: the amount with its % of target beneath it; everyone else: just the %. */}
        <div className={`pd-tt-num pd-tt-scheduled ${vsTarget(r.added_value)}${showAmounts ? "" : " is-first"}`} data-label="Scheduled">
          {showAmounts ? (
            <>
              {usd.format(r.added_value)}
              <span className="pd-tt-pct">{ofTarget(r.added_value)}</span>
            </>
          ) : (
            ofTarget(r.added_value)
          )}
        </div>
        <div className={`pd-tt-num pd-tt-done ${vsTarget(r.completed_value)}`} data-label="Achieved">
          {showAmounts ? (
            <>
              {usd.format(r.completed_value)}
              <span className="pd-tt-pct">{ofTarget(r.completed_value)}</span>
            </>
          ) : (
            ofTarget(r.completed_value)
          )}
        </div>
        {/* No % label here — it's always the same as the Achieved column's %. */}
        <div className="pd-tt-progress" title={`${ofTarget(r.completed_value)} of target achieved`}>
          <span className="pd-tt-track"><span style={{ width: `${Math.min(pct, 100)}%` }} /></span>
        </div>
      </div>
      {children.length > 0 && open && (
        <ul className="pd-tt-children">
          {children.map((c) => (
            <TargetNode key={c.key} node={c} collapsed={collapsed} onToggle={onToggle} onSelect={onSelect} showAmounts={showAmounts} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** All Schedules vs Tentative donut: submissions with a fixed date vs those marked "Tentative Date" (the records table's yellow tint). */
const SCHEDULE_SLICES = [
  { key: "fixed", label: "Fixed Date", color: "#2563eb" },
  { key: "tentative", label: "Tentative", color: "#eab308" },
];

/**
 * One person's period against their target. The donut splits the target in
 * dollars: Completed is the achieved value, Yet to Complete the value of their
 * period's submissions not completed yet, and Yet to Schedule what's left of
 * the target with no submission against it (nothing once their work covers it).
 * Without `showAmounts` (non-admin viewers) no dollar figure appears: the
 * stats show only Progress and Balance (as %), and the donut and trend chart show
 * every value as a % of the target.
 */
function TargetDetailModal({ row: r, label, from, to, onClose, showAmounts }) {
  if (!r) return null;
  const share = r.target_amount > 0 ? r.completed_value / r.target_amount : 0;
  const pct = Math.round(share * 100);
  const yetToComplete = Math.max(0, r.added_value - r.completed_value);
  const yetToSchedule = Math.max(0, r.target_amount - r.added_value);
  const left = r.target_amount - r.completed_value;
  const status = targetStatus(r.completed_value, r.target_amount, r.bonus_amount);
  const toBonus = (r.bonus_amount || 0) - r.completed_value;
  // Non-admins: every pie figure as a share of the target instead of dollars.
  const pctOfTarget = (v) => (r.target_amount > 0 ? `${Math.round((v / r.target_amount) * 100)}%` : "0%");
  // All Schedules vs Tentative: the period's submissions by count, split by the "Tentative Date" flag.
  const tentativeCount = r.tentative_submissions || 0;
  const fixedCount = Math.max(0, r.submissions - tentativeCount);
  const statusBadge = (
    <span className={`ttc-status is-${status.key}`}><i className={`bi ${status.icon}`} /> {status.label}</span>
  );
  return (
    <Modal open onClose={onClose} title={`${r.team} · ${label}`} maxWidth={1180}>
      <div className={`pd pd-td tone-${targetTone(share)}`}>
        {/* Row 1: who they are, the four figures (2 × 2) and progress; then the breakdown and tentative donuts. */}
        <div className="pd-td-panels">
          <div className="pd-td-summary">
            <div className="pd-td-who">
              <span className={`pd-tt-avatar role-${r.role}`}>{initials(r.team)}</span>
              <div>
                <div className="pd-td-name">{r.team}</div>
                <span className={`pd-role-tag role-${r.role}`}>{ROLE_LABELS[r.role]}</span>
              </div>
            </div>

            {showAmounts ? (
              <div className="pd-td-stats">
                <div>
                  <span>Target{r.role !== "team_lead" && r.target_source ? ` (${SOURCE_LABELS[r.target_source]})` : ""}</span>
                  <strong>{usd.format(r.target_amount)}</strong>
                </div>
                <div>
                  <span>Achieved</span>
                  <strong>{usd.format(r.completed_value)}</strong>
                </div>
                <div>
                  <span>Progress</span>
                  <strong className="pd-td-pct">{pct}%</strong>
                </div>
                <div>
                  <span>{left > 0 ? "Balance" : "Over Target"}</span>
                  <strong>{usd.format(Math.abs(left))}</strong>
                </div>
              </div>
            ) : (
              <div className="pd-td-stats is-compact">
                <div>
                  <span>Progress</span>
                  <strong className="pd-td-pct">{pct}%</strong>
                </div>
                <div>
                  <span>{left > 0 ? "Balance" : "Over Target"}</span>
                  <strong>{pctOfTarget(Math.abs(left))}</strong>
                </div>
              </div>
            )}
            <div className="pd-tt-track pd-td-track"><span style={{ width: `${Math.min(pct, 100)}%` }} /></div>
          </div>

          <div className="pd-td-panel">
            <div className="pd-card-title">Target Breakdown</div>
            <div className="pd-card-sub mb-3">
              {r.submissions} submission{r.submissions === 1 ? "" : "s"} in {label}
              {showAmounts ? ` · added value ${usd.format(r.added_value)}` : " · share of target"}
            </div>
            <ProgressPieChart
              bare
              title={`${r.team} target breakdown`}
              format={showAmounts ? (v) => usd.format(v) : pctOfTarget}
              stage={{ completed: r.completed_value, yet_to_complete: yetToComplete, yet_to_schedule: yetToSchedule }}
            />
          </div>

          <div className="pd-td-panel">
            <div className="pd-card-title">All Schedules vs Tentative</div>
            <div className="pd-card-sub mb-3">
              {tentativeCount} of {r.submissions} schedule{r.submissions === 1 ? "" : "s"} tentative
              {showAmounts && r.tentative_value > 0 ? ` · ${usd.format(r.tentative_value)}` : ""}
            </div>
            <ProgressPieChart
              bare
              title={`${r.team} all schedules vs tentative`}
              format={(v) => String(v)}
              slices={SCHEDULE_SLICES}
              center={{ label: "All Schedules", value: r.submissions }}
              totalRow
              stage={{ fixed: fixedCount, tentative: tentativeCount }}
            />
          </div>
        </div>

        {/* Row 2: the trend across the full width (in % of target for non-admins). */}
        <div className="pd-td-panel pd-td-trend">
          <div className="pd-td-trend-head">
            <div>
              <div className="pd-card-title">Target &amp; Bonus Trend</div>
              <div className="pd-card-sub">
                Bonus {showAmounts ? usd.format(r.bonus_amount || 0) : pctOfTarget(r.bonus_amount || 0)}
                {toBonus > 0 ? ` · ${showAmounts ? usd.format(toBonus) : pctOfTarget(toBonus)} more to reach it` : " · reached"}
              </div>
            </div>
            {statusBadge}
          </div>
          <TargetTrendChart row={r} from={from} to={to} percent={!showAmounts} />
        </div>
      </div>
    </Modal>
  );
}

/**
 * Everyone the viewer may see (an admin everyone, a management user themself and their team leads, a team lead themself) with a target in the picked period (a month, quarter,
 * half, year or custom from–to months) as a tree — admins, the management
 * users linked to them a step in, and their team leads a step further — each
 * with their completed value against the target summed over the period (the
 * same figures as the Target report). From GET /api/targets/summary.
 */
function TeamTargets({ canOpenReport, showAmounts }) {
  const [period, setPeriod] = useState(() => {
    const now = thisMonth();
    return { mode: "month", start: now, from: now, to: now };
  });
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [selected, setSelected] = useState(null);
  const { from, to } = periodRange(period);
  const label = periodLabel(period);
  const { data, isFetching, error } = useTeamTargets(from, to, true);
  const rows = data?.from_month === from && data?.to_month === to ? data.rows : null;
  const tree = useMemo(() => (rows ? buildTargetTree(rows) : []), [rows]);

  const step = (dir) => setPeriod((p) => ({ ...p, start: shiftMonth(p.start, dir * periodOf(p.mode).size) }));

  /** Custom range edits: keep from ≤ to and the span within MAX_TARGET_MONTHS by moving the other end. */
  function setCustom(which, value) {
    if (!/^\d{4}-\d{2}$/.test(value)) return;
    setPeriod((p) => {
      let { from: f, to: t } = p;
      if (which === "from") {
        f = value;
        if (t < f) t = f;
        if (monthSpan(f, t) > MAX_TARGET_MONTHS) t = shiftMonth(f, MAX_TARGET_MONTHS - 1);
      } else {
        t = value;
        if (f > t) f = t;
        if (monthSpan(f, t) > MAX_TARGET_MONTHS) f = shiftMonth(t, -(MAX_TARGET_MONTHS - 1));
      }
      return { ...p, from: f, to: t };
    });
  }

  function toggle(key) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <div className={`pd-card${isFetching ? " is-fetching" : ""}`}>
      <TargetDetailModal row={selected} label={label} from={from} to={to} onClose={() => setSelected(null)} showAmounts={showAmounts} />
      <div className="pd-card-head">
        <div>
          <div className="pd-card-title">Team Target · {label}</div>
          <div className="pd-card-sub">
            {rows
              ? `${rows.length} ${rows.length === 1 ? "person" : "people"} with a target · ${showAmounts ? "scheduled and completed value vs target" : "scheduled and achieved as % of target"}`
              : showAmounts ? "Scheduled and completed value vs target" : "Scheduled and achieved as % of target"}
          </div>
        </div>
        <div className="pd-tt-controls">
          <div className="pd-seg" role="tablist" aria-label="Target period">
            {TARGET_PERIODS.map((p) => (
              <button
                key={p.key}
                type="button"
                role="tab"
                aria-selected={period.mode === p.key}
                className={period.mode === p.key ? "active" : ""}
                onClick={() => period.mode !== p.key && setPeriod((cur) => switchPeriod(cur, p.key))}
              >
                {p.label}
              </button>
            ))}
          </div>
          {period.mode === "custom" ? (
            <div className="pd-range">
              <label>
                <span>From</span>
                <input type="month" className="form-control form-control-sm" value={period.from} max={period.to} onChange={(e) => setCustom("from", e.target.value)} />
              </label>
              <label>
                <span>To</span>
                <input type="month" className="form-control form-control-sm" value={period.to} min={period.from} onChange={(e) => setCustom("to", e.target.value)} />
              </label>
            </div>
          ) : (
            <div className="pd-month-nav">
              <button type="button" onClick={() => step(-1)} aria-label={`Previous ${period.mode}`}><i className="bi bi-chevron-left" /></button>
              <span>{label}</span>
              <button type="button" onClick={() => step(1)} aria-label={`Next ${period.mode}`}><i className="bi bi-chevron-right" /></button>
              {(() => {
                const current = alignMonth(thisMonth(), periodOf(period.mode).size);
                return period.start !== current ? (
                  <button type="button" className="pd-today" onClick={() => setPeriod((p) => ({ ...p, start: current }))}>
                    This {periodOf(period.mode).label}
                  </button>
                ) : null;
              })()}
            </div>
          )}
          {canOpenReport && (
            <a href="/targets" className="pd-link pd-tt-report" title="Open the Target report" aria-label="Open the Target report"><i className="bi bi-box-arrow-up-right" /></a>
          )}
        </div>
      </div>

      {error ? (
        <div className="pd-card-empty">{error.message || "Failed to load targets."}</div>
      ) : !rows ? (
        <div className="pd-tt-skeleton">
          {[0, 1, 2, 3].map((i) => <span key={i} className="pd-sk" style={{ height: 44, borderRadius: 8, marginLeft: Math.min(i, 2) * 40 }} />)}
        </div>
      ) : rows.length === 0 ? (
        <div className="pd-card-empty">No targets set for {label}.</div>
      ) : (
        <div className="pd-tt">
          <div className="pd-tt-head" aria-hidden="true">
            <span className="pd-tt-who">Name</span>
            {showAmounts && <span className="pd-tt-num">Target</span>}
            <span className="pd-tt-num">Scheduled</span>
            <span className="pd-tt-num">Achieved</span>
            <span className="pd-tt-progress">Progress</span>
          </div>
          <ul className="pd-tt-list">
            {tree.map((n) => (
              <TargetNode key={n.key} node={n} collapsed={collapsed} onToggle={toggle} onSelect={setSelected} showAmounts={showAmounts} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Completed vs open submissions per type — one stacked horizontal bar each. */
function TypeBreakdown({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <div className="pd-card">
      <div className="pd-card-head">
        <div>
          <div className="pd-card-title">Submissions by Type</div>
          <div className="pd-card-sub">Completed vs open</div>
        </div>
        <div className="pd-inline-legend">
          <span><span className="pd-swatch" style={{ background: COMPLETED_COLOR }} /> Completed</span>
          <span><span className="pd-swatch" style={{ background: OPEN_COLOR }} /> Open</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="pd-card-empty">No submissions yet.</div>
      ) : (
        <div className="pd-bars">
          {rows.map((r) => {
            const open = r.total - r.completed;
            return (
              <div key={r.type} className="pd-bar-row" title={`${r.type}: ${r.completed} completed, ${open} open`}>
                <span className="pd-bar-label">{r.type}</span>
                <div className="pd-bar-track">
                  <div className="pd-bar-fill" style={{ width: `${(r.total / max) * 100}%` }}>
                    {r.completed > 0 && <span className="pd-bar-seg" style={{ flex: r.completed, background: COMPLETED_COLOR }} />}
                    {open > 0 && <span className="pd-bar-seg" style={{ flex: open, background: OPEN_COLOR }} />}
                  </div>
                </div>
                <span className="pd-bar-value">{r.completed}/{r.total}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
