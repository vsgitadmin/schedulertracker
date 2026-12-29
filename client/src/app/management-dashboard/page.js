"use client";
import { PageSkeleton } from "../../components/Skeleton";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import StatPill from "../../components/StatPill";
import Modal from "../../components/Modal";
import SortableTh from "../../components/SortableTh";
import StatusBadge from "../../components/StatusBadge";
import Pager from "../../components/Pager";
import DashboardFilterBar, { EMPTY_MULTI_FILTERS, filtersToParams, SubmissionId, submissionLabel } from "../../components/DashboardFilterBar";
import { useAuth } from "../../lib/AuthContext";
import { useBillableSubmissions, useInvoiceRelease } from "../../hooks/useManagementDashboard";
import { ApiError } from "../../lib/api";
import { useToast } from "../../lib/ToastContext";
import AmountCell, { formatUsd } from "../../components/AmountCell";
import InvoiceReleasedCell from "../../components/InvoiceReleasedCell";
import UnbilledByPersonTable from "../../components/UnbilledByPersonTable";
import { isAdminView } from "../../lib/roles";

const STATUS_FILTERS = [
  { key: "all", label: "All Billable", color: undefined, count: (s) => s.total },
  { key: "pending", label: "Awaiting Invoice Release", color: "#fd7e14", count: (s) => s.pending },
  { key: "released", label: "Invoice Released", color: "#198754", count: (s) => s.released },
];

/**
 * Management Dashboard — every billable submission across every project.
 * Admins confirm a submission as Invoice Released, which hands it to the
 * Finance Dashboard for an invoice number. Admin only, plus reviewers view only (server enforces the same).
 */
export default function ManagementDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const toast = useToast();

  const canSeeDashboard = isAdminView(user);
  const canRelease = user?.role === "admin";

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!canSeeDashboard) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  const [statusFilter, setStatusFilter] = useState("pending");
  const [filters, setFilters] = useState(EMPTY_MULTI_FILTERS);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [selected, setSelected] = useState(() => new Set()); // legacyIds ticked for bulk release
  const [confirm, setConfirm] = useState(null); // { mode: "release" | "revert", rows: [...] }
  const [working, setWorking] = useState(false);
  const [includeCompletedLog, setIncludeCompletedLog] = useState(false); // also list Completed Log entries not in the records collection

  const { data, isFetching } = useBillableSubmissions(
    canSeeDashboard
      ? {
          page,
          status: statusFilter === "all" ? undefined : statusFilter,
          include_completed_log: includeCompletedLog ? "1" : undefined,
          ...filtersToParams(filters),
          sort_by: sortBy || undefined,
          sort_dir: sortDir,
        }
      : undefined
  );
  const invoiceRelease = useInvoiceRelease();

  const rows = data?.submissions || [];
  const summary = data?.summary || { total: 0, pending: 0, released: 0 };
  const releasableOnPage = rows.filter((r) => !r.invoice_released);
  const selectedRows = rows.filter((r) => selected.has(r.id) && !r.invoice_released);
  const allOnPageSelected = releasableOnPage.length > 0 && releasableOnPage.every((r) => selected.has(r.id));

  // Selection only spans the visible page — drop it whenever the page contents change.
  useEffect(() => setSelected(new Set()), [page, statusFilter, filters, sortBy, sortDir, includeCompletedLog]);

  function updateFilters(patch) {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  }
  function selectStatus(key) {
    setStatusFilter(key);
    setPage(1);
  }
  function handleSort(field) {
    if (sortBy === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(field);
      setSortDir("asc");
    }
    setPage(1);
  }
  function toggleRow(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAllOnPage() {
    setSelected(allOnPageSelected ? new Set() : new Set(releasableOnPage.map((r) => r.id)));
  }

  async function runConfirm() {
    if (!confirm) return;
    const released = confirm.mode === "release";
    setWorking(true);
    let ok = 0;
    const failures = [];
    for (const r of confirm.rows) {
      try {
        await invoiceRelease.mutateAsync({ id: r.id, released });
        ok++;
      } catch (e) {
        failures.push(`${submissionLabel(r)}: ${e instanceof ApiError ? e.message : "failed"}`);
      }
    }
    setWorking(false);
    setConfirm(null);
    setSelected(new Set());
    if (ok) {
      toast.success(
        released
          ? `${ok} submission${ok === 1 ? "" : "s"} invoice released — now on the Finance Dashboard.`
          : `Invoice release reverted for ${ok} submission${ok === 1 ? "" : "s"}.`
      );
    }
    if (failures.length) toast.error(failures.join("\n"));
  }

  if (loading || !user || !canSeeDashboard) {
    return (
      <PageSkeleton />
    );
  }

  const colCount = canRelease ? 14 : 12;

  return (
    <AppLayout>
      <PageHero
        theme="navy"
        icon="bi-graph-up-arrow"
        title="Management Dashboard"
        meta="Completed billable submissions across all projects — confirm Invoice Released to send them to Finance"
      />

      <div className="stats-bar">
        {STATUS_FILTERS.map((f) => (
          <StatPill
            key={f.key}
            num={f.count(summary)}
            label={f.label}
            color={f.color}
            active={statusFilter === f.key}
            onClick={() => selectStatus(f.key)}
          />
        ))}
      </div>

      <DashboardFilterBar
        multi
        filters={filters}
        onChange={updateFilters}
        options={data || {}}
        dateLabel="Due Date"
        searchPlaceholder="ID, project, submission, type, TR #, invoice #"
      >
        <div className="form-check form-switch mb-1">
          <input
            id="include-completed"
            type="checkbox"
            className="form-check-input"
            checked={includeCompletedLog}
            onChange={(e) => {
              setIncludeCompletedLog(e.target.checked);
              setPage(1);
            }}
          />
          <label className="form-check-label" htmlFor="include-completed">
            <i className="bi bi-check2-circle me-1" />
            Include Completed Log
          </label>
        </div>
      </DashboardFilterBar>

      <UnbilledByPersonTable data={data?.unbilled} />

      {canRelease && selectedRows.length > 0 && (
        <div className="alert alert-primary d-flex flex-wrap gap-2 align-items-center justify-content-between py-2 mb-2">
          <span>
            <strong>{selectedRows.length}</strong> submission{selectedRows.length === 1 ? "" : "s"} selected
          </span>
          <button className="btn btn-sm btn-success" onClick={() => setConfirm({ mode: "release", rows: selectedRows })}>
            <i className="bi bi-send-check" /> Sent to Finance for Selected
          </button>
        </div>
      )}

      <div className="table-wrap theme-navyblue">
        <table className="table table-hover align-middle mb-0 dash-table">
          <thead>
            <tr>
              {canRelease && (
                <th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    className="form-check-input"
                    checked={allOnPageSelected}
                    disabled={!releasableOnPage.length}
                    onChange={toggleAllOnPage}
                    aria-label="Select all awaiting release on this page"
                  />
                </th>
              )}
              <th style={{ width: 56 }}>Sl No</th>
              <SortableTh field="id" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>ID</SortableTh>
              <SortableTh field="project" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Project</SortableTh>
              <SortableTh field="submission_name" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Submission</SortableTh>
              <SortableTh field="client" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Client</SortableTh>
              <SortableTh field="submission_type" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Type</SortableTh>
              <SortableTh field="team" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Team</SortableTh>
              <SortableTh field="due_date" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Due Date</SortableTh>
              <SortableTh field="status" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Status</SortableTh>
              <SortableTh field="percentage" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>%</SortableTh>
              <SortableTh field="amount" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Amount</SortableTh>
              <SortableTh field="invoice_released" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Invoice Released</SortableTh>
              {canRelease && <th></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              // Alternating white / light gray, same as UnbilledByPersonTable.
              <tr key={r.id} style={{ "--bs-table-bg": i % 2 ? "#f1f3f5" : "#ffffff" }}>
                {canRelease && (
                  <td>
                    {!r.invoice_released && (
                      <input
                        type="checkbox"
                        className="form-check-input"
                        checked={selected.has(r.id)}
                        onChange={() => toggleRow(r.id)}
                        aria-label={`Select ${submissionLabel(r)}`}
                      />
                    )}
                  </td>
                )}
                <td className="text-muted">{((data?.page || page) - 1) * (data?.page_size || 20) + i + 1}</td>
                <td><SubmissionId row={r} link /></td>
                <td className="dash-col-text"><a href={`/projects/${encodeURIComponent(r.project)}`}>{r.project}</a></td>
                <td className="fw-semibold dash-col-text">{r.submission_name}</td>
                <td className="dash-col-text">{r.client || "—"}</td>
                <td>{r.submission_type || "—"}</td>
                <td>{r.team || "—"}</td>
                <td className="text-nowrap">{r.due_date || "—"}</td>
                <td><StatusBadge status={r.status} tag={r.status_tag} /></td>
                <td>{Number(r.percentage ?? 0)}%</td>
                <AmountCell value={r.amount} stage={r.billing_stage} currency={r.currency} />
                <td><InvoiceReleasedCell row={r} showInvoiceNumber /></td>
                {canRelease && (
                  <td className="text-nowrap">
                    {!r.invoice_released ? (
                      <button className="btn btn-sm btn-success" onClick={() => setConfirm({ mode: "release", rows: [r] })}>
                        <i className="bi bi-send-check" /> Sent to Finance
                      </button>
                    ) : !r.invoice_number ? (
                      <button className="btn btn-sm btn-outline-secondary" onClick={() => setConfirm({ mode: "revert", rows: [r] })} title="Revert invoice release">
                        <i className="bi bi-arrow-counterclockwise" /> Undo
                      </button>
                    ) : null}
                  </td>
                )}
              </tr>
            ))}
            {!rows.length && !isFetching && (
              <tr>
                <td colSpan={colCount} className="text-center text-muted py-4">No completed billable submissions match this filter.</td>
              </tr>
            )}
          </tbody>
          {!!rows.length && (
            <tfoot>
              {data?.pages > 1 && (
                <tr className="fw-semibold">
                  <td colSpan={canRelease ? 11 : 10} className="text-end">
                    Page Total ({rows.length} rows)
                  </td>
                  <td className="text-nowrap">
                    <AmountTotals totals={pageTotals(rows)} />
                  </td>
                  <td colSpan={canRelease ? 2 : 1}></td>
                </tr>
              )}
              <tr className="fw-semibold">
                <td colSpan={canRelease ? 11 : 10} className="text-end">
                  Total Amount{data?.pages > 1 ? ` (all ${data.total} rows)` : ""}
                </td>
                <td className="text-nowrap">
                  <AmountTotals totals={data?.amount_totals} />
                </td>
                <td colSpan={canRelease ? 2 : 1}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <Pager page={data?.page || page} pages={data?.pages} total={data?.total} pageSize={data?.page_size} onChange={setPage} />

      <ConfirmReleaseModal confirm={confirm} working={working} onCancel={() => !working && setConfirm(null)} onConfirm={runConfirm} />
    </AppLayout>
  );
}

function ConfirmReleaseModal({ confirm, working, onCancel, onConfirm }) {
  const release = confirm?.mode === "release";
  const rows = confirm?.rows || [];
  const incomplete = rows.filter((r) => !String(r.status || "").toUpperCase().startsWith("COMPLETED"));
  return (
    <Modal
      open={!!confirm}
      onClose={onCancel}
      title={release ? "Confirm Invoice Released" : "Revert Invoice Release"}
      theme={release ? "navy" : "danger"}
      maxWidth={560}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onCancel} disabled={working}>Cancel</button>
          <button className={`btn ${release ? "btn-success" : "btn-danger"}`} onClick={onConfirm} disabled={working}>
            {working && <span className="spinner-border spinner-border-sm me-1" />}
            {release ? `Confirm Release (${rows.length})` : "Revert"}
          </button>
        </>
      }
    >
      <p className="mb-2">
        {release
          ? "The following submission(s) will be marked Invoice Released and sent to the Finance Dashboard:"
          : "The following submission will be removed from the Finance Dashboard:"}
      </p>
      <ul className="small mb-2" style={{ maxHeight: 240, overflowY: "auto" }}>
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{submissionLabel(r)}</strong> — {r.project} / {r.submission_name} <span className="text-muted">({r.percentage}%{r.amount != null ? ` · ${formatUsd(r.amount, r.currency)}` : ""})</span>
          </li>
        ))}
      </ul>
      {release && incomplete.length > 0 && (
        <div className="alert alert-warning small py-2 mb-0">
          <i className="bi bi-exclamation-triangle-fill me-1" />
          {incomplete.length} of these {incomplete.length === 1 ? "is" : "are"} not completed yet.
        </div>
      )}
    </Modal>
  );
}

/** Amount summed per currency over `rows` (rows with no amount skipped) — same shape as the API's amount_totals. */
function pageTotals(rows) {
  const sums = new Map();
  for (const r of rows) {
    if (r.amount == null) continue;
    const cur = r.currency || "USD";
    sums.set(cur, (sums.get(cur) || 0) + (Number(r.amount) || 0));
  }
  return [...sums].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
}

function AmountTotals({ totals }) {
  if (!totals?.length) return "—";
  return totals.map((t) => <div key={t.currency}>{formatUsd(t.amount, t.currency)}</div>);
}
