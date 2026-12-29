"use client";
import { useEffect, useRef, useState } from "react";

const MENU_HEIGHT = 300;
const MIN_MENU_HEIGHT = 150;
const EDGE_GAP = 8;

/** Which way a menu opening from `button` should go, and how tall it can be. */
function measurePlacement(button) {
  const { top, bottom } = button.getBoundingClientRect();
  const footerTop = document.querySelector(".st-footer")?.getBoundingClientRect().top ?? Infinity;
  const navBottom = document.querySelector(".st-navbar")?.getBoundingClientRect().bottom ?? 0;
  const below = Math.min(window.innerHeight, footerTop) - bottom - EDGE_GAP;
  const above = top - Math.max(0, navBottom) - EDGE_GAP;
  const up = below < MENU_HEIGHT && above > below;
  return { up, maxHeight: Math.max(MIN_MENU_HEIGHT, Math.min(MENU_HEIGHT, up ? above : below)) };
}

/**
 * Checkbox dropdown for the records filter bar — `value` is an array of the
 * selected option values (empty = "any"). `options` are plain strings or
 * [value, label] pairs; a `{ header: "…" }` entry is a non-selectable group heading. `searchable` adds a type-to-narrow box for long lists
 * (projects/clients). `flip` opens the menu upward when there's more room above
 * than below, counting the page footer as the bottom edge, for pickers low on a page.
 */
export default function MultiSelectDropdown({ value = [], onChange, options, placeholder, searchable = false, width, flip = false, small = true }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [placement, setPlacement] = useState({ up: false, maxHeight: MENU_HEIGHT });
  const wrapRef = useRef(null);

  const entries = (options || []).map((o) =>
    o && typeof o === "object" && !Array.isArray(o) && o.header ? o : Array.isArray(o) ? { value: o[0], label: o[1] } : { value: o, label: o }
  );
  const items = entries.filter((it) => !it.header);
  // Headings are dropped while searching — only matching options show.
  const shown = query ? items.filter((it) => it.label.toLowerCase().includes(query.toLowerCase())) : entries;

  useEffect(() => {
    function onDocClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  function toggle(v) {
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  }

  const labelOf = (v) => items.find((it) => it.value === v)?.label ?? v;
  const summary = value.length === 0 ? placeholder : value.length === 1 ? labelOf(value[0]) : `${labelOf(value[0])} +${value.length - 1}`;

  return (
    <div className="sd-wrap" ref={wrapRef} style={{ width }}>
      <button
        type="button"
        className={`form-select${small ? " form-select-sm" : ""} text-start text-truncate${value.length ? " fw-semibold" : ""}`}
        style={{ width: width ? "100%" : "auto", minWidth: 140 }}
        title={value.map(labelOf).join(", ")}
        onClick={(e) => {
          if (flip && !open) setPlacement(measurePlacement(e.currentTarget));
          setOpen((o) => !o);
        }}
      >
        {summary}
      </button>
      {open && (
        <div
          className="sd-list"
          style={{
            minWidth: 220,
            maxHeight: placement.maxHeight,
            border: "1px solid #ced4da",
            borderRadius: 6,
            ...(placement.up && { top: "auto", bottom: "100%", marginTop: 0, marginBottom: 2 }),
          }}
        >
          {searchable && (
            <div className="p-1 border-bottom bg-white" style={{ position: "sticky", top: 0 }}>
              <input autoFocus type="text" className="form-control form-control-sm" placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          )}
          {value.length > 0 && (
            <div className="sd-item text-primary" onMouseDown={(e) => { e.preventDefault(); onChange([]); }}>
              <i className="bi bi-x-circle" /> Clear selection
            </div>
          )}
          {shown.map((it) =>
            it.header ? (
              <div key={`h:${it.header}`} className="sd-item text-muted small fw-bold text-uppercase" style={{ cursor: "default", fontSize: "0.65rem", letterSpacing: "0.04em" }}>
                {it.header}
              </div>
            ) : (
            <label key={it.value} className="sd-item d-flex align-items-center gap-2 mb-0">
              <input type="checkbox" className="form-check-input mt-0" checked={value.includes(it.value)} onChange={() => toggle(it.value)} />
              {it.label}
            </label>
            )
          )}
          {shown.length === 0 && <div className="sd-item text-muted">No matches</div>}
        </div>
      )}
    </div>
  );
}
