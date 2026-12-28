"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import StatPill from "../../components/StatPill";
import SortableTh from "../../components/SortableTh";
import { formatUsd } from "../../components/AmountCell";
import { useAuth } from "../../lib/AuthContext";
import { useProjectDashboard } from "../../hooks/useProjectDashboard";

const STATUS_STYLES = {
  active: { label: "Active", bg: "#198754" },
  hold: { label: "Hold", bg: "#fd7e14" },
  cancelled: { label: "Cancelled", bg: "#dc3545" },
  completed: { label: "Completed", bg: "#0d6efd" },
};
const STATUS_ORDER = ["active", "hold", "cancelled", "completed"];

const MONEY_FIELDS = ["ofa", "fab", "invoiced_ofa", "invoiced_fab", "ofa_backlog", "fab_backlog"];

/**
 * Project Dashboard (admin/finance) — one row per project: status, OFA and FAB
 * values (the IFA/IFC amounts from the Percentage & Amount page), how much of
 * each has been invoiced (submissions with an invoice number on the Finance
 * Dashboard; OFA = OFA, Reapproval, Revision, For Review — FAB = FAB, Field
 * Use) and the remaining backlog. See routes/projectDashboard.js.
 */
export default function ProjectDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const canSee = !!user && ["admin", "finance"].includes(user.role);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!canSee) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const { data, isLoading } = useProjectDashboard({ enabled: canSee, hideEmpty });
  const [sortBy, setSortBy] = useState("project");
  const [sortDir, setSortDir] = useState("asc");

  const all = useMemo(() => data?.projects || [], [data]);
  // Status counts come from the backend, after the hideEmpty filter.
  const counts = data?.counts || {};

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = all.filter(
      (p) =>
        (statusFilter === "all" || p.status === statusFilter) &&
        (!q || p.project.toLowerCase().includes(q) || p.client.toLowerCase().includes(q))
    );
    const dir = sortDir === "desc" ? -1 : 1;
    const key = (p) => (sortBy === "status" ? STATUS_ORDER.indexOf(p.status) : p[sortBy]);
    list = [...list].sort((a, b) => {
      const av = key(a);
      const bv = key(b);
      const cmp = typeof av === "number" ? av - bv : String(av).localeCompare(String(bv), undefined, { sensitivity: "base" });
      return cmp * dir;
    });
    return list;
  }, [all, statusFilter, search, sortBy, sortDir]);

  const totals = useMemo(() => {
    const t = Object.fromEntries(MONEY_FIELDS.map((f) => [f, 0]));
    for (const p of rows) for (const f of MONEY_FIELDS) t[f] += Number(p[f]) || 0;
    return t;
  }, [rows]);

  function handleSort(field) {
    if (sortBy === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(field);
      setSortDir(MONEY_FIELDS.includes(field) ? "desc" : "asc");
    }
  }

  if (loading || !user || !canSee) {
    return (
      <div className="d-flex justify-content-center align-items-center" style={{ height: "100vh" }}>
        <div className="spinner-border text-secondary" role="status" />
      </div>
    );
  }

  const th = (field, label, className) => (
    <SortableTh field={field} sortBy={sortBy} sortDir={sortDir} onSort={handleSort} className={className}>
      {label}
    </SortableTh>
  );

  return (
    <AppLayout>
      <PageHero
        theme="navy"
        icon="bi-building"
        title="Project Dashboard"
        meta="OFA and FAB value, invoiced amount and backlog for every project"
      />

      <div className="d-flex flex-wrap gap-3 mb-3">
        <StatPill num={counts.all || 0} label="All Projects" active={statusFilter === "all"} onClick={() => setStatusFilter("all")} />
        {STATUS_ORDER.map((s) => (
          <StatPill
            key={s}
            num={counts[s] || 0}
            label={STATUS_STYLES[s].label}
            color={STATUS_STYLES[s].bg}
            active={statusFilter === s}
            onClick={() => setStatusFilter(s)}
          />
        ))}
      </div>

      <div className="d-flex flex-wrap align-items-center gap-3 mb-3">
        <input
          className="form-control form-control-sm"
          style={{ maxWidth: 320 }}
          placeholder="Search project or client"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="form-check mb-0">
          <input className="form-check-input" type="checkbox" id="pd-hide-empty" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} />
          <label className="form-check-label small" htmlFor="pd-hide-empty">Hide projects with no amounts</label>
        </div>
        <span className="small text-muted ms-auto">
          OFA = OFA, Reapproval, Revision, For Review · FAB = FAB, Field Use · Invoiced = submissions with an invoice number
        </span>
      </div>

      <div className="table-wrap theme-navyblue">
        <table className="table table-hover align-middle mb-0">
          <thead>
            <tr>
              <th style={{ width: 56 }}>Sl No</th>
              {th("project", "Project")}
              {th("status", "Status")}
              {th("ofa", "OFA", "text-end")}
              {th("fab", "FAB", "text-end")}
              {th("invoiced_ofa", "Invoiced OFA", "text-end")}
              {th("invoiced_fab", "Invoiced FAB", "text-end")}
              {th("ofa_backlog", "OFA Backlog", "text-end")}
              {th("fab_backlog", "FAB Backlog", "text-end")}
            </tr>
          </thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={p.project} style={{ "--bs-table-bg": i % 2 ? "#f1f3f5" : "#ffffff" }}>
                <td className="text-muted">{i + 1}</td>
                <td>
                  <a href={`/projects/${encodeURIComponent(p.project)}`} className="fw-semibold">{p.project}</a>
                  {p.client && <div className="small text-muted">{p.client}</div>}
                </td>
                <td><ProjectStatusBadge status={p.status} /></td>
                <Money value={p.ofa} />
                <Money value={p.fab} />
                <Money value={p.invoiced_ofa} title={`${p.invoiced_ofa_count} invoiced submission(s)`} />
                <Money value={p.invoiced_fab} title={`${p.invoiced_fab_count} invoiced submission(s)`} />
                <Money value={p.ofa_backlog} backlog />
                <Money value={p.fab_backlog} backlog />
              </tr>
            ))}
            {!rows.length && !isLoading && (
              <tr>
                <td colSpan={9} className="text-center text-muted py-4">No projects match this filter.</td>
              </tr>
            )}
            {isLoading && <SkeletonRows />}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="fw-bold table-light">
                <td colSpan={3}>Total ({rows.length} project{rows.length === 1 ? "" : "s"})</td>
                {MONEY_FIELDS.map((f) => (
                  <Money key={f} value={totals[f]} backlog={f.endsWith("backlog")} />
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </AppLayout>
  );
}

// Placeholder rows shown while the project list loads — same shimmer
// (.pd-sk) as the main dashboard skeleton.
function SkeletonRows({ count = 8 }) {
  const Bone = ({ w, h = 12, className = "" }) => (
    <span className={`pd-sk ${className}`} style={{ width: w, height: h, borderRadius: 6 }} />
  );
  return Array.from({ length: count }, (_, i) => (
    <tr key={`sk-${i}`} aria-hidden="true" style={{ "--bs-table-bg": i % 2 ? "#f1f3f5" : "#ffffff" }}>
      <td><Bone w={18} /></td>
      <td>
        <Bone w={`${55 + ((i * 17) % 35)}%`} h={13} />
        <Bone w="35%" h={10} className="mt-2" />
      </td>
      <td><Bone w={64} h={18} /></td>
      {MONEY_FIELDS.map((f) => (
        <td key={f}><Bone w={80} className="ms-auto" /></td>
      ))}
    </tr>
  ));
}

function Money({ value, backlog = false, title }) {
  const n = Number(value) || 0;
  // A negative backlog means more was invoiced than the project's value.
  const className = backlog && n < 0 ? "text-danger" : !n ? "text-muted" : "";
  return (
    <td className={`text-end text-nowrap ${className}`} title={title}>
      {formatUsd(n)}
    </td>
  );
}

function ProjectStatusBadge({ status }) {
  const s = STATUS_STYLES[status] || STATUS_STYLES.active;
  return <span className="badge" style={{ background: s.bg }}>{s.label}</span>;
}
