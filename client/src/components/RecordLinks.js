"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { fmtDateLong } from "../lib/projectLifecycle";
import StatusBadge from "./StatusBadge";

/** One "Linked OFA(s)" / "Follow-up Submissions" list. Completed Log-only
 * entries (`archived`) have no detail page, so they render unlinked. */
function LinkedList({ icon, label, items }) {
  if (!items.length) return null;
  return (
    <div className="co-linked-section">
      <div className="co-linked-section-label">
        <i className={`bi ${icon}`} /> {label} ({items.length})
      </div>
      <div className="co-linked-submissions">
        {items.map((s) => (
          <div className="co-linked-row" key={s.id}>
            <div className="co-linked-row-icon">
              <i className="bi bi-link-45deg" />
            </div>
            <span className="co-linked-row-name" title={s.submission_name || "Unknown submission"}>
              <span className="co-linked-row-id">#{s.id}</span>{" "}
              {s.archived ? s.submission_name || "Unknown submission" : <a href={`/records/${s.id}`}>{s.submission_name || "Unknown submission"}</a>}
            </span>
            <div className="co-linked-row-meta">
              <span className="text-muted small">{s.submission_type}</span>
              {s.status ? <StatusBadge status={s.status} tag={s.tag} /> : null}
              <span className="submission-row-date">
                <i className="bi bi-calendar-event" /> {fmtDateLong(s.sub_date_raw) || "No sub date"}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A submission's OFA links (GET /api/records/:id/linked): the completed
 * OFA(s) it follows up on, and — for an OFA — the submissions linking back
 * to it. Used by the submission info popup and the submission detail page.
 * `showEmpty` renders a placeholder instead of nothing when there are none.
 */
export default function RecordLinks({ recordId, showEmpty = false }) {
  const { data, isLoading } = useQuery({
    // Under "records" so any record add/edit (which invalidates ["records"]) refreshes it.
    queryKey: ["records", "linked", String(recordId)],
    queryFn: () => api.get(`/records/${recordId}/linked`),
    enabled: !!recordId,
    retry: false, // a Completed Log-only row 404s here — nothing to retry
  });
  const linkedOfas = data?.linked_ofas || [];
  const followUps = data?.follow_ups || [];

  if (!linkedOfas.length && !followUps.length) {
    if (!showEmpty || isLoading) return null;
    return <div className="text-muted small">{data?.direct_fab ? "Direct Fab — no OFA linked." : "No linked submissions."}</div>;
  }
  return (
    <div>
      <LinkedList icon="bi-diagram-2" label="Linked OFA(s)" items={linkedOfas} />
      <LinkedList icon="bi-arrow-return-right" label="Follow-up Submissions" items={followUps} />
    </div>
  );
}
