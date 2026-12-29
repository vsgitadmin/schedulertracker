"use client";
import { PageSkeleton } from "../../components/Skeleton";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AppLayout from "../../components/AppLayout";
import { HomeWelcome } from "../../components/WelcomeScreen";
import PageHero from "../../components/PageHero";
import StatPill from "../../components/StatPill";
import Modal from "../../components/Modal";
import SortableTh from "../../components/SortableTh";
import StatusBadge from "../../components/StatusBadge";
import Pager from "../../components/Pager";
import AmountCell from "../../components/AmountCell";
import InvoiceReleasedCell from "../../components/InvoiceReleasedCell";
import DashboardFilterBar, { EMPTY_FILTERS, filtersToParams, SubmissionId, submissionLabel } from "../../components/DashboardFilterBar";
import { useAuth } from "../../lib/AuthContext";
import { useFinanceSubmissions, useSetInvoiceNumber } from "../../hooks/useFinanceDashboard";
import { ApiError } from "../../lib/api";
import { useToast } from "../../lib/ToastContext";
import { isAdminView, isReviewer } from "../../lib/roles";

const STATUS_FILTERS = [
  { key: "all", label: "All Released", color: undefined, count: (s) => s.total },
  { key: "pending", label: "Awaiting Invoice #", color: "#fd7e14", count: (s) => s.pending },
  { key: "invoiced", label: "Invoiced", color: "#198754", count: (s) => s.invoiced },
];

const KIND_OPTIONS = [
  { key: "", label: "Submissions & Change Orders" },
  { key: "submission", label: "Submissions only" },
  { key: "change_order", label: "Change Orders only" },
];

/**
 * Finance Dashboard (admin/finance) — one list, laid out like the Management
 * Dashboard: every submission the Management Dashboard has confirmed as
 * Invoice Released, plus every Change Order released to finance. Finance
 * enters the invoice number for each (routes/financeDashboard.js).
 */
export default function FinanceDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const canSeeDashboard = isAdminView(user) || user?.role === "finance";
  const canEditInvoice = canSeeDashboard && !isReviewer(user);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!canSeeDashboard) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  const [statusFilter, setStatusFilter] = useState("pending");
  const [kind, setKind] = useState("");
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [editTarget, setEditTarget] = useState(null);

  const { data, isFetching } = useFinanceSubmissions(
    {
      page,
      status: statusFilter === "all" ? undefined : statusFilter,
      kind: kind || undefined,
      ...filtersToParams(filters),
      sort_by: sortBy || undefined,
      sort_dir: sortDir,
    },
    { enabled: canSeeDashboard }
  );
  const setInvoiceNumber = useSetInvoiceNumber();

  const rows = data?.submissions || [];
  const summary = data?.summary || { total: 0, pending: 0, invoiced: 0 };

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

  async function saveInvoiceNumber(row, invoiceNumber) {
    try {
      await setInvoiceNumber.mutateAsync({ id: row.id, invoiceNumber });
      setEditTarget(null);
      toast.success(invoiceNumber ? `Invoice # saved for ${submissionLabel(row)}.` : `Invoice # cleared for ${submissionLabel(row)}.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save invoice number.");
    }
  }

  // Finance users land here instead of the home page, so the welcome screen shows here too.
  // It stays the first child in both returns, so it keeps its state while the page loads.
  const welcome = <HomeWelcome user={user} authLoading={loading} />;

  if (loading || !user || !canSeeDashboard) {
    return (
      <>
        {welcome}
        <PageSkeleton />
      </>
    );
  }

  return (
    <>
    {welcome}
    <AppLayout>
      <PageHero
        theme="navy"
        icon="bi-cash-coin"
        title="Finance Dashboard"
        meta="Invoice released submissions and change orders across all projects — enter invoice numbers"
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
        filters={filters}
        onChange={updateFilters}
        options={data || {}}
        dateLabel="Due Date"
        searchPlaceholder="ID, project, submission, type, CO #, invoice #"
      >
        <div>
          <label className="form-label small mb-1">Show</label>
          <select
            className="form-select form-select-sm"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setPage(1);
            }}
          >
            {KIND_OPTIONS.map((o) => (
              <option key={o.key || "all"} value={o.key}>{o.label}</option>
            ))}
          </select>
        </div>
      </DashboardFilterBar>

      <div className="table-wrap theme-navyblue">
        <table className="table table-hover align-middle mb-0 dash-table">
          <thead>
            <tr>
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
              <SortableTh field="invoice_number" sortBy={sortBy} sortDir={sortDir} onSort={handleSort}>Invoice Released</SortableTh>
              {canEditInvoice && <th></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id} style={{ "--bs-table-bg": i % 2 ? "#f1f3f5" : "#ffffff" }}>
                <td className="text-muted">{((data?.page || page) - 1) * (data?.page_size || 20) + i + 1}</td>
                <td><SubmissionId row={r} /></td>
                <td className="dash-col-text"><a href={`/projects/${encodeURIComponent(r.project)}`}>{r.project}</a></td>
                <td className="fw-semibold dash-col-text">{r.submission_name}</td>
                <td className="dash-col-text">{r.client || "—"}</td>
                <td>{r.submission_type || "—"}</td>
                <td>{r.team || "—"}</td>
                <td className="text-nowrap">{r.due_date || "—"}</td>
                <td><StatusBadge status={r.status} tag={r.status_tag} /></td>
                <td>{r.percentage == null ? "—" : `${Number(r.percentage)}%`}</td>
                <AmountCell value={r.amount} stage={r.billing_stage} currency={r.currency} />
                <td><InvoiceReleasedCell row={r} showInvoiceNumber /></td>
                {canEditInvoice && <td className="text-nowrap">
                  {r.invoice_number ? (
                    <button className="btn btn-sm btn-outline-secondary" onClick={() => setEditTarget(r)} title="Edit invoice number">
                      <i className="bi bi-pencil" /> Edit Invoice #
                    </button>
                  ) : (
                    <button className="btn btn-sm btn-success" onClick={() => setEditTarget(r)}>
                      <i className="bi bi-receipt" /> Enter Invoice #
                    </button>
                  )}
                </td>}
              </tr>
            ))}
            {!rows.length && !isFetching && (
              <tr>
                <td colSpan={canEditInvoice ? 13 : 12} className="text-center text-muted py-4">Nothing released to finance matches this filter.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pager page={data?.page || page} pages={data?.pages} total={data?.total} pageSize={data?.page_size} onChange={setPage} />

      <InvoiceNumberModal row={editTarget} saving={setInvoiceNumber.isPending} onClose={() => setEditTarget(null)} onSave={saveInvoiceNumber} />
    </AppLayout>
    </>
  );
}

function InvoiceNumberModal({ row, saving, onClose, onSave }) {
  const [value, setValue] = useState("");
  useEffect(() => {
    if (row) setValue(row.invoice_number || "");
  }, [row]);
  const trimmed = value.trim();
  const unchanged = trimmed === (row?.invoice_number || "");
  const canSave = !saving && !unchanged;

  return (
    <Modal
      open={!!row}
      onClose={onClose}
      title={`Invoice Number — ${submissionLabel(row)}`}
      maxWidth={460}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!canSave} onClick={() => onSave(row, trimmed)}>
            {trimmed || !row?.invoice_number ? "Save" : "Clear Invoice #"}
          </button>
        </>
      }
    >
      <p className="small text-muted mb-2">
        {row?.project} / {row?.submission_name}
      </p>
      {row?.source === "change_order" && !row?.invoice_number && (
        <p className="small text-muted mb-2">Saving an invoice number also marks this Change Order as Finance Approved.</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) onSave(row, trimmed);
        }}
      >
        <label className="form-label">Invoice Number</label>
        <input className="form-control" autoFocus maxLength={100} value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. INV-2026-0142" />
      </form>
    </Modal>
  );
}
