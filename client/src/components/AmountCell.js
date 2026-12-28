"use client";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatUsd(value, currency = "USD") {
  if (value == null) return "—";
  if (!currency || currency === "USD") return usd.format(Number(value) || 0);
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value) || 0);
  } catch {
    return `${currency} ${(Number(value) || 0).toFixed(2)}`;
  }
}

// Same tags/colours as the Percentage & Amount page (.stage-tag in globals.css).
const STAGE_TAGS = {
  ifa: { label: "IFA", title: "Issued for Approval" },
  ifc: { label: "IFC", title: "Issued for Construction" },
  co: { label: "CO", title: "Billed as a Change Order" },
};

const NO_AMOUNT_TIP = {
  co: "Billed as a Change Order — not part of the IFA/IFC amounts",
  ifa: "Project IFA amount not set",
  ifc: "Project IFC amount not set",
  "": "Type is in neither IFA nor IFC",
};

/** Stored billing amount for a submission row (stage amount × percentage, saved
 * by the server — services/billingAmounts.js), with its IFA/IFC/CO stage tag. */
export default function AmountCell({ value, stage = "", currency }) {
  const tag = STAGE_TAGS[stage];
  return (
    <td className="text-nowrap" title={value == null ? NO_AMOUNT_TIP[stage] ?? NO_AMOUNT_TIP[""] : tag?.title}>
      {tag && <span className={`stage-tag stage-${stage} me-1`}>{tag.label}</span>}
      {value == null ? <span className="text-muted">—</span> : <span className="fw-semibold">{formatUsd(value, currency)}</span>}
    </td>
  );
}
