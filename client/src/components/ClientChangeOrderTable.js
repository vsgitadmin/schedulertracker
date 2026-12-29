"use client";
import { fmtClientDate, projectHref } from "../lib/clientPortal";

/** A client's change orders across its projects, view only. */
export default function ClientChangeOrderTable({ rows }) {
  return (
    <div className="cp-list cp-list-co">
      <div className="cp-row cp-head" aria-hidden="true">
        <span>CO #</span><span>Project</span><span>Date</span><span>Description</span><span>Your Approval</span>
      </div>
      {rows.map((c) => (
        <div key={c.id} className="cp-row">
          <span className="cp-co-no"><span className="co-number-pill">{c.co_number}</span></span>
          <span className="cp-co-project"><a className="proj-link" href={projectHref(c.project)}>{c.project}</a></span>
          <span className="cp-co-date">{fmtClientDate(c.date)}</span>
          <span className="cp-co-desc">
            {c.change_type && <b>{c.change_type}</b>}
            {c.change_type && c.notes && " – "}
            {c.notes || (!c.change_type && "—")}
          </span>
          <span className="cp-co-status">
            {c.client_approved ? (
              <span className="cp-pill cp-pill-green">
                <i className="bi bi-check-circle-fill" /> Approved{c.client_approved_date ? ` ${fmtClientDate(c.client_approved_date)}` : ""}
              </span>
            ) : (
              <span className="cp-pill cp-pill-amber"><i className="bi bi-hourglass-split" /> Awaiting approval</span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
