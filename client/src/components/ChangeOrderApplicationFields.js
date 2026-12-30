"use client";

/**
 * The Change Order application details the app doesn't otherwise have (CC,
 * areas revised, description of contract change, contract documents, updated
 * shop drawings, detailed account), shown inside CreateChangeOrderModal and printed on the PDF —
 * see lib/changeOrderPdf.js. Every field is optional.
 *
 * Pre-fill: the saved details first; any field left blank there falls back to
 * the project defaults (client / job # / client PM, the user) and the CO notes.
 * Only what the user has typed is kept in `edits`, so untouched fields keep
 * following those sources (e.g. the description tracks Notes as it's typed).
 */

const EMPTY_ROW = { text: "", date: "" };
const TEXT_KEYS = ["customer", "attention", "cc", "project", "job_number", "from", "areas_revised", "description", "detailed_account"];

const padRows = (rows, n = 2) => {
  const list = (rows || []).map((r) => ({ text: r?.text || "", date: r?.date || "" }));
  while (list.length < n) list.push({ ...EMPTY_ROW });
  return list;
};

/** The values to show: the user's `edits` over saved details over defaults. */
export function applicationValues({ saved, defaults, notes, edits = {} }) {
  const s = saved || {};
  const fallback = { ...defaults, description: notes || "" };
  const values = {};
  for (const k of TEXT_KEYS) values[k] = edits[k] ?? (s[k] || fallback[k] || "");
  // Attention is always the project's current Client Project Manager when one is
  // set — not a name saved on the CO earlier (the field isn't editable in the form).
  if (defaults?.attention) values.attention = defaults.attention;
  values.contract_docs = edits.contract_docs ?? padRows(s.contract_docs);
  values.shop_drawings = edits.shop_drawings ?? padRows(s.shop_drawings);
  return values;
}

/** The details to save: `values` without the blank table rows. */
export function cleanApplication(values) {
  const clean = (rows) => (rows || []).filter((r) => r.text.trim() || r.date);
  return { ...values, contract_docs: clean(values.contract_docs), shop_drawings: clean(values.shop_drawings) };
}

function RowsEditor({ label, rows, onChange, placeholder }) {
  const update = (i, patch) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <div className="col-12">
      <label className="form-label small fw-bold co-linked-label">
        {label} <span className="co-optional-label">optional</span>
      </label>
      <div className="co-items">
        {rows.map((r, i) => (
          <div className="co-item-row" key={i}>
            <input className="form-control co-item-desc" placeholder={placeholder} value={r.text} onChange={(e) => update(i, { text: e.target.value })} />
            <input type="date" className={`form-control co-app-date${r.date ? "" : " co-app-date-empty"}`} value={r.date} onChange={(e) => update(i, { date: e.target.value })} aria-label={`${label} date`} />
            <button type="button" className="co-link-remove" onClick={() => onChange(rows.filter((_, idx) => idx !== i))} aria-label="Remove row">
              <i className="bi bi-x-lg" />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="co-item-add" onClick={() => onChange([...rows, { ...EMPTY_ROW }])}>
        <i className="bi bi-plus-lg" /> Add row
      </button>
    </div>
  );
}

/** `compact`: for the Mark Up sidebar, which has its own heading — no title or footnote, small inputs. */
export default function ChangeOrderApplicationFields({ values, onChange, coNumber, creating = false, compact = false }) {
  const field = (k, label, placeholder, col = "col-4") => (
    <div className={col}>
      <label className="form-label small fw-bold">
        {label} <span className="co-optional-label">optional</span>
      </label>
      <input className="form-control" placeholder={placeholder} value={values[k]} onChange={(e) => onChange(k, e.target.value)} />
    </div>
  );

  return (
    <div className={compact ? "co-app-compact" : "col-12 co-app-section"}>
      {!compact && (
        <div className="co-app-section-title">
          <i className="bi bi-file-earmark-pdf" /> Application Details
        </div>
      )}
      <div className={compact ? "row g-2" : "row g-3"}>
        {/* Customer / Project / Attention / Job # / CC / From aren't shown — they still
            fill from saved details or project defaults (applicationValues) for the PDF. */}
        {field("areas_revised", "Area(s) Revised", "e.g. Area B, C, E & F.", "col-12")}
        <div className="col-12">
          <label className="form-label small fw-bold">
            Description of Contract Change <span className="co-optional-label">optional</span>
          </label>
          <textarea className="form-control" rows={2} placeholder="e.g. 2569 Secondary Support Steel - Just & Stewart" value={values.description} onChange={(e) => onChange("description", e.target.value)} />
        </div>
        <RowsEditor
          label="Contract Documents"
          placeholder="e.g. Per mail - Updated Support Steel Documents"
          rows={values.contract_docs}
          onChange={(rows) => onChange("contract_docs", rows)}
        />
        <RowsEditor
          label="Updated Shop Drawings"
          placeholder="e.g. Add Eight (8) Erection sheets. Approx."
          rows={values.shop_drawings}
          onChange={(rows) => onChange("shop_drawings", rows)}
        />
        <div className="col-12">
          <label className="form-label small fw-bold">
            Detailed Account <span className="co-optional-label">optional</span>
          </label>
          <textarea className="form-control" rows={4} maxLength={5000} placeholder={compact ? "Leave blank to use the Description of Changes" : "Leave blank to use the Description of Changes above"} value={values.detailed_account} onChange={(e) => onChange("detailed_account", e.target.value)} />
        </div>
        {!compact && <div className="col-12">
          <div className="small text-muted">
            <i className="bi bi-info-circle" /> CO #, date, hours, rate and total come from the fields above. If Detailed Account is blank, the Description of Changes is used.{creating && <strong> Download Application also creates Change Order{coNumber ? ` #${coNumber}` : ""}.</strong>}
          </div>
        </div>}
      </div>
    </div>
  );
}
