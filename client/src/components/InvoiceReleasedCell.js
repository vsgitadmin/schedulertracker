"use client";
import { fmtDateTime } from "./DashboardFilterBar";

/** Invoice Released state for a submission row — shared by the Management and
 * Finance dashboards. Shows who released it and when; `showInvoiceNumber`
 * adds Finance's invoice # badge (the Finance table has its own column for it). */
export default function InvoiceReleasedCell({ row, showInvoiceNumber = false }) {
  if (!row.invoice_released) return <span className="badge bg-warning text-dark">Awaiting Release</span>;
  return (
    <div>
      <span className="badge bg-success"><i className="bi bi-check-lg" /> Released</span>
      {showInvoiceNumber && row.invoice_number && (
        <span className="badge bg-primary ms-1" title="Invoice number entered by Finance">Inv # {row.invoice_number}</span>
      )}
      {(row.invoice_released_by || row.invoice_released_at) && (
        <div className="small text-muted text-nowrap mt-1">
          {row.invoice_released_by || "—"} · {fmtDateTime(row.invoice_released_at)}
        </div>
      )}
    </div>
  );
}
