"use client";
import { isProfileShape, PROFILE_SHAPES, PROFILE_STYLE, profilePath } from "../lib/profileShapes";

// Sizes (borderWidth, cloudSize, fontSize, lineWidth) are in "page units":
// px at a 1000px-wide render, scaled with the page so a mark looks the same
// at every zoom level. Mirrored server-side in rfis.js's parseMarkStyle.
const CLASSIC_MARK_STYLE = {
  borderStyle: "cloud", // cloud | cloud-ellipse | rect | dashed | ellipse | ellipse-dashed | profile-* (lib/profileShapes.js)
  borderColor: "#ff0000",
  borderWidth: 2,
  cloudSize: 7,
  cloudArc: "out", // clouds only: scallops bulge out | in
  labelWidth: 22, // max width of a label carrying the question/point text, in em (× fontSize)
  labelAlign: "left", // text alignment inside the label: left | center | right
  fillColor: "#ffff00",
  fillOpacity: 0.3,
  fontSize: 12,
  textColor: "#b00000",
  labelBg: "#ffffff",
  lineColor: "#ff0000",
  lineWidth: 1.5,
  lineStyle: "solid", // solid | dashed | dotted | none
  lineEnd: "dot", // dot | arrow | none
  // Line runs center-of-label → center-of-box by default, stopping at the box border.
  labelSide: "center", // where the line leaves the label: center | auto (side facing box) | left | right | top | bottom
  boxAnchor: "edge-center", // where it meets the box: edge-center | nearest | top | right | bottom | left | center
};

/** Style for new marks: the page-details stamp's colors (see PAGE_STAMP in rfiMarkupExport.js). */
export const DEFAULT_MARK_STYLE = {
  ...CLASSIC_MARK_STYLE,
  borderColor: "#ff00ff",
  fillColor: "#a9cdf5",
  fillOpacity: 1, // exactly labelBg; the drawing still shows through (see fillMultiplies in rfiMarkupExport.js)
  textColor: "#0000cc",
  labelBg: "#a9cdf5",
  labelBorder: "#ff00ff",
  lineColor: "#213c61",
};

/** Fills in a saved style's missing keys — from the original red style, so marks made before
 * the current defaults keep their look (their label border followed the line color). */
export const resolveMarkStyle = (style) => {
  const s = { ...CLASSIC_MARK_STYLE, ...(style || {}) };
  return { ...s, labelBorder: s.labelBorder || (s.lineStyle === "none" ? s.borderColor : s.lineColor) };
};

/**
 * The style change for picking a box shape. A profile brings its own look (red, thin black outline);
 * going back to a box restores the standard box look, unless the colors were changed since.
 */
export function shapePatch(style, borderStyle) {
  const was = isProfileShape(style.borderStyle);
  const is = isProfileShape(borderStyle);
  if (is && !was) return { borderStyle, ...PROFILE_STYLE };
  const keys = Object.keys(PROFILE_STYLE);
  if (was && !is && keys.every((k) => style[k] === PROFILE_STYLE[k])) {
    return { borderStyle, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_MARK_STYLE[k]])) };
  }
  return { borderStyle };
}

function Segmented({ value, options, onChange }) {
  return (
    <div className="btn-group btn-group-sm rfi-mk-style-seg" role="group">
      {options.map(([v, label, icon]) => (
        <button
          key={v}
          type="button"
          className={`btn ${value === v ? "btn-danger" : "btn-outline-secondary"}`}
          onClick={() => onChange(v)}
          title={label}
          aria-pressed={value === v}
        >
          {icon ? <i className={`bi ${icon}`} /> : label}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }) {
  return (
    <label className="rfi-mk-style-row">
      <span className="rfi-mk-style-label">{label}</span>
      <span className="rfi-mk-style-control">{children}</span>
    </label>
  );
}

function ColorInput({ value, onChange }) {
  return (
    <span className="rfi-mk-style-color">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <code>{value.toUpperCase()}</code>
    </span>
  );
}

function Slider({ value, min, max, step, onChange, format = (v) => v }) {
  // +/- nudge by one step, clamped, and rounded so 0.05 steps don't drift (0.30000000000000004).
  const nudge = (dir) => {
    const next = Math.min(max, Math.max(min, value + dir * step));
    onChange(Number(next.toFixed(6)));
  };
  return (
    <span className="rfi-mk-style-slider">
      <button type="button" className="rfi-mk-style-step" onClick={() => nudge(-1)} disabled={value <= min} title="Decrease" aria-label="Decrease">
        <i className="bi bi-dash" />
      </button>
      <input type="range" className="form-range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <button type="button" className="rfi-mk-style-step" onClick={() => nudge(1)} disabled={value >= max} title="Increase" aria-label="Increase">
        <i className="bi bi-plus" />
      </button>
      <span className="rfi-mk-style-val">{format(value)}</span>
    </span>
  );
}

/**
 * Style editor for RFI / Change Order markups — either the selected mark's style or, with
 * nothing selected, the default applied to new marks. Every change goes
 * straight through onChange(patch), so the drawing updates live.
 */
export default function RfiMarkStylePanel({
  style,
  target,
  onChange,
  onReset,
  onApplyAll,
  onApplyQuestion,
  onMakeDefault,
  onClose,
  lineCustomEnd = false,
  onResetLine = null,
  onAddLine = null, // toggles "click where the new leader line should end"
  addingLine = false,
  labelSection = "Question label", // "Point label" in a Change Order markup
  editTips = true, // the drag/resize help; off for a client, who can restyle marks but not move them
}) {
  const s = resolveMarkStyle(style);
  const set = (key) => (v) => onChange({ [key]: v });

  return (
    <aside className="rfi-mk-stylepanel" aria-label="Markup style">
      <div className="rfi-mk-style-head">
        <div>
          <div className="rfi-mk-style-title">
            <i className="bi bi-palette" /> Style
          </div>
          <div className="rfi-mk-style-target">{target}</div>
        </div>
        <button type="button" className="co-modal-close" onClick={onClose} aria-label="Hide style panel">
          <i className="bi bi-chevron-right" />
        </button>
      </div>

      <div className="rfi-mk-style-section">Box</div>
      <Row label="Shape">
        <Segmented
          value={s.borderStyle}
          onChange={(v) => onChange(shapePatch(s, v))}
          options={[
            ["cloud", "Cloud (rectangular)", "bi-cloud"],
            ["cloud-ellipse", "Cloud (oval)", "bi-cloud-fill"],
            ["rect", "Rectangle", "bi-square"],
            ["dashed", "Dashed rectangle", "bi-bounding-box"],
            ["ellipse", "Ellipse", "bi-circle"],
            ["ellipse-dashed", "Dashed ellipse", "bi-record-circle"],
          ]}
        />
      </Row>
      <div className="rfi-mk-style-row">
        <span className="rfi-mk-style-label">Profile</span>
        <span className="rfi-mk-style-control">
          <span className="btn-group btn-group-sm rfi-mk-style-seg" role="group" aria-label="Profile shape">
            {PROFILE_SHAPES.map(([v, label]) => (
              <button
                key={v}
                type="button"
                className={`btn rfi-mk-profile-btn ${s.borderStyle === v ? "active" : ""}`}
                onClick={() => onChange(shapePatch(s, v))}
                title={label}
                aria-label={label}
                aria-pressed={s.borderStyle === v}
              >
                <svg width="20" height="24" viewBox="0 0 20 24" aria-hidden="true">
                  <path d={v === "profile-c" ? profilePath(v, 5, 2, 10, 20) : profilePath(v, 1, 2, 18, 20)} fill={PROFILE_STYLE.fillColor} stroke={PROFILE_STYLE.fillColor} strokeWidth="0.6" />
                </svg>
              </button>
            ))}
          </span>
        </span>
      </div>
      <Row label="Border color">
        <ColorInput value={s.borderColor} onChange={set("borderColor")} />
      </Row>
      <Row label="Thickness">
        <Slider value={s.borderWidth} min={0.5} max={10} step={0.5} onChange={set("borderWidth")} />
      </Row>
      {(s.borderStyle === "cloud" || s.borderStyle === "cloud-ellipse") && (
        <>
          <Row label="Cloud bumps">
            <Slider value={s.cloudSize} min={3} max={25} step={1} onChange={set("cloudSize")} />
          </Row>
          <Row label="Bumps face">
            <Segmented
              value={s.cloudArc}
              onChange={set("cloudArc")}
              options={[
                ["out", "Outward"],
                ["in", "Inward"],
              ]}
            />
          </Row>
        </>
      )}
      <Row label="Fill color">
        <ColorInput value={s.fillColor} onChange={set("fillColor")} />
      </Row>
      <Row label="Fill opacity">
        <Slider value={s.fillOpacity} min={0} max={1} step={0.05} onChange={set("fillOpacity")} format={(v) => `${Math.round(v * 100)}%`} />
      </Row>

      <div className="rfi-mk-style-section">{labelSection}</div>
      <Row label="Font size">
        <Slider value={s.fontSize} min={6} max={40} step={1} onChange={set("fontSize")} />
      </Row>
      <Row label="Text align">
        <Segmented
          value={s.labelAlign}
          onChange={set("labelAlign")}
          options={[
            ["left", "Align left", "bi-text-left"],
            ["center", "Center", "bi-text-center"],
            ["right", "Align right", "bi-text-right"],
          ]}
        />
      </Row>
      <Row label="Max text width">
        <Slider value={s.labelWidth} min={8} max={60} step={1} onChange={set("labelWidth")} format={(v) => `${v}em`} />
      </Row>
      <Row label="Text color">
        <ColorInput value={s.textColor} onChange={set("textColor")} />
      </Row>
      <Row label="Background">
        <ColorInput value={s.labelBg} onChange={set("labelBg")} />
      </Row>
      <Row label="Border color">
        <ColorInput value={s.labelBorder} onChange={set("labelBorder")} />
      </Row>

      <div className="rfi-mk-style-section">Connecting line</div>
      <Row label="Line">
        <Segmented
          value={s.lineStyle}
          onChange={set("lineStyle")}
          options={[
            ["solid", "Solid"],
            ["dashed", "Dashed"],
            ["dotted", "Dotted"],
            ["none", "None"],
          ]}
        />
      </Row>
      {s.lineStyle !== "none" && (
        <>
          <Row label="Line color">
            <ColorInput value={s.lineColor} onChange={set("lineColor")} />
          </Row>
          <Row label="Thickness">
            <Slider value={s.lineWidth} min={0.5} max={8} step={0.5} onChange={set("lineWidth")} />
          </Row>
          <Row label="End at box">
            <Segmented
              value={s.lineEnd}
              onChange={set("lineEnd")}
              options={[
                ["dot", "Dot"],
                ["arrow", "Arrow"],
                ["none", "None"],
              ]}
            />
          </Row>
          <Row label="Starts from label">
            <select className="form-select form-select-sm" value={s.labelSide} onChange={(e) => set("labelSide")(e.target.value)}>
              <option value="center">Center of label</option>
              <option value="auto">Side facing box</option>
              <option value="left">Left edge</option>
              <option value="right">Right edge</option>
              <option value="top">Top edge</option>
              <option value="bottom">Bottom edge</option>
            </select>
          </Row>
          <Row label="Meets box at">
            <select
              className="form-select form-select-sm"
              value={lineCustomEnd ? "custom" : s.boxAnchor}
              onChange={(e) => set("boxAnchor")(e.target.value)}
            >
              {lineCustomEnd && (
                <option value="custom" disabled>
                  Custom (dragged)
                </option>
              )}
              <option value="edge-center">Toward box center (stops at border)</option>
              <option value="nearest">Nearest point</option>
              <option value="top">Top middle</option>
              <option value="right">Right middle</option>
              <option value="bottom">Bottom middle</option>
              <option value="left">Left middle</option>
              <option value="center">Center</option>
            </select>
          </Row>
        </>
      )}
      {onAddLine && (
        <button type="button" className={`btn btn-sm w-100 mb-2 ${addingLine ? "btn-primary" : "btn-outline-primary"}`} onClick={onAddLine} title="Shortcut: Q" aria-keyshortcuts="Q">
          <i className="bi bi-node-plus" /> {addingLine ? "Click where the line should end… (Esc to cancel)" : "Add leader line (Q)"}
        </button>
      )}
      {onResetLine && (
        <button type="button" className="btn btn-sm btn-outline-secondary w-100 mb-2" onClick={onResetLine}>
          <i className="bi bi-slash-lg" /> Straighten &amp; reset line position
        </button>
      )}
      {editTips && <div className="rfi-mk-style-note">
        Drag a box or label to move it; drag its blue corner square to resize the box (double-click the square to fit it back to the
        text). With a mark selected, drag the blue handles (or the line itself) to move where the line meets the
        box or to bend it; double-click a handle to reset it. Use Add leader line to
        connect the same mark to more places. A line's end snaps onto any other line it comes close to;
        hold Alt to place it freely.
      </div>}

      <div className="rfi-mk-style-actions">
        {onMakeDefault && (
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onMakeDefault}>
            <i className="bi bi-bookmark-star" /> Use as default for new marks
          </button>
        )}
        {onApplyQuestion && (
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onApplyQuestion.fn}>
            <i className="bi bi-files" /> Apply to all {onApplyQuestion.label} marks
          </button>
        )}
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onApplyAll}>
          <i className="bi bi-collection" /> Apply to every mark in this PDF
        </button>
        <button type="button" className="btn btn-sm btn-link text-danger" onClick={onReset}>
          <i className="bi bi-arrow-counterclockwise" /> Reset to standard style
        </button>
      </div>
    </aside>
  );
}
