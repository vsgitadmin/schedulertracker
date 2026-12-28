"use client";
import { Fragment } from "react";

const STAGES = [
  { key: "ifa", label: "IFA", name: "Issued for Approval" },
  { key: "ifc", label: "IFC", name: "Issued for Construction" },
];

const COLUMNS = [
  { key: "completed", label: "Completed", title: "Completed submissions" },
  { key: "yet_to_complete", label: "Yet to Complete", title: "Submissions not completed yet" },
  { key: "yet_to_schedule", label: "Yet to Schedule", title: "Remaining percentage not yet added as a submission" },
];

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/**
 * Project detail hero card: each billing stage's 100% split into completed /
 * yet to complete / yet to schedule — `progress` is GET /api/projects/:name's
 * billing_progress (see loadBillingProgress there). The dollar value (stage
 * amount × percentage, same formula as the Percentage & Amount page) shows
 * only when the server sent the stage's `amount`, i.e. for admins.
 */
export default function BillingProgressCard({ progress }) {
  const withAmounts = STAGES.some((s) => progress?.[s.key]?.amount !== undefined);
  return (
    <div className="hero-stat-card billing-progress-card">
      <div className="hero-stat-card-label">
        <span className="hero-stat-icon hero-stat-icon-blue"><i className="bi bi-receipt" /></span>
        Billing Progress
      </div>
      <div className={`billing-progress-grid${withAmounts ? "" : " no-amounts"}`}>
        <span />
        {COLUMNS.map((c) => (
          <span key={c.key} className={`co-earnings-col-title billing-progress-${c.key}`} title={c.title}>{c.label}</span>
        ))}
        {STAGES.map((s) => {
          const stage = progress?.[s.key];
          return (
            <div key={s.key} className="billing-progress-row">
              <span className={`stage-tag stage-${s.key}`} title={s.name}>{s.label}</span>
              {COLUMNS.map((c) => {
                const pct = stage?.[c.key] ?? 0;
                // Yet to Schedule is signed against the stage's 100%: "+15%" when
                // the submissions add up to 115% (over), "−20%" when they add up to 80% (short).
                if (c.key === "yet_to_schedule") {
                  const diff = -pct;
                  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
                  const tone = diff > 0 ? " over" : diff < 0 ? " under" : "";
                  const tip = diff > 0 ? `Scheduled ${diff}% over 100%` : diff < 0 ? `${-diff}% short of 100% — not yet added as a submission` : "Exactly 100% scheduled";
                  return (
                    <Fragment key={c.key}>
                      <span className={`billing-progress-pct${tone}`} title={tip}>{sign}{Math.abs(diff)}%</span>
                      {withAmounts && <span className={`billing-progress-amt${tone}`}>{sign}{usd.format(((stage?.amount || 0) * Math.abs(diff)) / 100)}</span>}
                    </Fragment>
                  );
                }
                return (
                  <Fragment key={c.key}>
                    <span className="billing-progress-pct">{pct}%</span>
                    {withAmounts && <span className="billing-progress-amt">{usd.format(((stage?.amount || 0) * pct) / 100)}</span>}
                  </Fragment>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
