"use client";

const TYPE_PILL_CLASS = {
  FAB: "type-pill-fab",
  OFA: "type-pill-ofa",
  REAPPROVAL: "type-pill-reapproval",
  REVISION: "type-pill-revision",
  "FOR REVIEW": "type-pill-review",
  "FIELD USE": "type-pill-field",
};

/** Colored chip for a submission type (OFA, FAB, ...) — shared by the Completed Log and Percentage & Amount pages. */
export default function TypePill({ type }) {
  return <span className={`type-pill ${TYPE_PILL_CLASS[type] || "type-pill-default"}`}>{type}</span>;
}
