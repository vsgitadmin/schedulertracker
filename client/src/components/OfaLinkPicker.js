"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import StatusBadge from "./StatusBadge";
import { fmtDateLong } from "../lib/projectLifecycle";

/**
 * "Linked OFA(s)" multi-picker for the record Add/Edit forms — lists the
 * selected project's OFA submissions (GET /api/records/ofa-options) and lets
 * one or more be linked to a non-OFA submission. Same search + linked-row
 * layout as CreateChangeOrderModal's "Linked Submissions" field.
 *
 * `value` is an array of record ids (strings); `excludeId` hides the record
 * being edited. `required` only changes the label — the caller enforces it.
 */
export default function OfaLinkPicker({ project, value = [], onChange, excludeId, required = false }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const { data, isLoading } = useQuery({
    // Under "records" so adding/editing a record (which invalidates
    // ["records"]) refreshes the option list too.
    queryKey: ["records", "ofa-options", project],
    queryFn: () => api.get("/records/ofa-options", { project }),
    enabled: !!project,
  });
  const options = (data?.options || []).filter((s) => String(s.id) !== String(excludeId ?? ""));

  useEffect(() => {
    function onDocClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const linkedIds = value.map(String);
  const linked = linkedIds.map((id) => options.find((s) => String(s.id) === id) || { id, submission_name: "" });
  const q = query.trim().toLowerCase();
  const matches = options
    .filter((s) => !linkedIds.includes(String(s.id)))
    .filter((s) => !q || String(s.id).includes(q) || (s.submission_name || "").toLowerCase().includes(q));

  function add(id) {
    onChange([...linkedIds, String(id)]);
    setQuery("");
    setOpen(false);
  }

  function remove(id) {
    onChange(linkedIds.filter((x) => x !== String(id)));
  }

  return (
    <div>
      <label className="form-label small mb-1 co-linked-label">
        Linked OFA(s){" "}
        {required ? <span className="text-danger">*</span> : <span className="co-optional-label">optional</span>}
        {linked.length > 0 && <span className="co-linked-count">{linked.length} linked</span>}
      </label>
      {!project ? (
        <div className="text-muted small">Select a project first.</div>
      ) : !isLoading && !options.length ? (
        <div className="text-muted small">No completed OFA submissions for this project yet.</div>
      ) : (
        <div className="sd-wrap co-link-search" ref={wrapRef}>
          <i className="bi bi-search co-link-search-icon" />
          <input
            type="text"
            className="form-control"
            placeholder={isLoading ? "Loading OFAs…" : "Search this project's completed OFAs by # or name…"}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            // The input keeps focus after picking one, so onFocus won't fire
            // again — reopen the list on any click as well.
            onClick={() => setOpen(true)}
          />
          {open && matches.length > 0 && (
            <div className="sd-list">
              {matches.map((s) => (
                <div
                  key={s.id}
                  className="sd-item co-link-sd-item"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    add(s.id);
                  }}
                >
                  <span className="co-link-sd-main">
                    <span className="co-link-sd-id">#{s.id}</span>
                    <span>{s.submission_name || "Untitled"}</span>
                    <span className="text-muted">{fmtDateLong(s.sub_date_raw)}</span>
                  </span>
                  {s.status ? <StatusBadge status={s.status} tag={s.tag} /> : null}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {linked.length > 0 && (
        <div className="co-linked-submissions">
          {linked.map((s) => (
            <div className="co-linked-row" key={s.id}>
              <div className="co-linked-row-icon">
                <i className="bi bi-link-45deg" />
              </div>
              <span className="co-linked-row-name" title={s.submission_name || "Unknown submission"}>
                <span className="co-linked-row-id">#{s.id}</span> {s.submission_name || "Unknown submission"}
              </span>
              <div className="co-linked-row-meta">
                {s.status ? <StatusBadge status={s.status} tag={s.tag} /> : null}
                <span className="submission-row-date">
                  <i className="bi bi-calendar-event" /> {fmtDateLong(s.sub_date_raw) || "No sub date"}
                </span>
              </div>
              <button type="button" className="co-link-remove" onClick={() => remove(s.id)} aria-label={`Unlink OFA #${s.id}`}>
                <i className="bi bi-x-lg" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
