"use client";

/**
 * "Direct Fab" — the FAB went straight to fabrication without an OFA, so linking
 * one is optional (linkRequired in lib/projectLifecycle.js). Shown for type FAB only.
 */
export default function DirectFabField({ checked, onChange, className = "col-md-2" }) {
  return (
    <div className={className}>
      <label className="form-label small mb-1">Direct Fab</label>
      <label className="form-control d-flex align-items-center gap-2 mb-0" style={{ cursor: "pointer" }} title="Fabrication without an OFA — linking an OFA is optional">
        <input type="checkbox" className="form-check-input m-0" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="small text-muted">No OFA needed</span>
      </label>
    </div>
  );
}
