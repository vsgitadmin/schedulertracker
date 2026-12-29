"use client";
import { useState } from "react";

/**
 * Donut of one billing stage's 100%: completed / yet to complete / yet to
 * schedule (GET /api/dashboard/summary's billing_progress). Colors are the
 * same green / amber / slate as the project page's Billing Progress card.
 * Green vs amber sit in the colorblind "secondary encoding required" band,
 * so slices are separated by a 2px gap and every value is listed in the
 * legend beside its label — identity is never color alone.
 *
 * Yet to Schedule can be negative when a stage's submissions add up to more
 * than 100%; a donut can't draw that, so the slice drops out and an
 * "over-scheduled" note says by how much.
 */
export const PIE_SLICES = [
  { key: "completed", label: "Completed", color: "#059669" },
  { key: "yet_to_complete", label: "Yet to Complete", color: "#d97706" },
  { key: "yet_to_schedule", label: "Yet to Schedule", color: "#94a3b8" },
];

const SIZE = 168;
const THICKNESS = 26;
const RM = (SIZE - THICKNESS) / 2; // radius to the middle of the ring
const CIRC = 2 * Math.PI * RM;
const GAP = 2;

const fmtPct = (v) => `${Math.round(v * 100) / 100}%`;

/**
 * `format` writes a slice value (percent by default); `bare` drops the card frame and heading, for use inside another panel.
 * `slices` swaps in other slices (same shape as PIE_SLICES) and `center` ({ label, value }) is what the
 * middle shows when nothing is hovered (the first slice otherwise); `totalRow` adds it as a legend row too.
 */
export default function ProgressPieChart({ title, subtitle, stage, format = fmtPct, bare = false, slices = PIE_SLICES, center, totalRow = false }) {
  const [hover, setHover] = useState(null);

  const values = slices.map((s) => ({ ...s, value: Math.max(0, Number(stage?.[s.key]) || 0) }));
  const total = values.reduce((sum, s) => sum + s.value, 0);
  const overBy = Math.max(0, -(Number(stage?.yet_to_schedule) || 0));
  const drawn = values.filter((s) => s.value > 0);

  let offset = 0;
  const arcs = drawn.map((s) => {
    const len = (s.value / total) * CIRC;
    const arc = { ...s, len, offset };
    offset += len;
    return arc;
  });

  const focus = values.find((s) => s.key === hover) || center || values[0];

  const body = (
      <div className="pd-donut-body">
        <div className="pd-donut-wrap">
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            width={SIZE}
            height={SIZE}
            role="img"
            aria-label={`${title}: ${values.map((s) => `${s.label} ${format(s.value)}`).join(", ")}`}
            onMouseLeave={() => setHover(null)}
          >
            <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
              <circle cx={SIZE / 2} cy={SIZE / 2} r={RM} fill="none" stroke="#f1f5f9" strokeWidth={THICKNESS} />
              {arcs.map((a) => {
                const gap = arcs.length > 1 ? GAP : 0;
                return (
                  <circle
                    key={a.key}
                    cx={SIZE / 2}
                    cy={SIZE / 2}
                    r={RM}
                    fill="none"
                    stroke={a.color}
                    strokeWidth={hover === a.key ? THICKNESS + 4 : THICKNESS}
                    strokeDasharray={`${Math.max(0, a.len - gap)} ${CIRC}`}
                    strokeDashoffset={-a.offset}
                    opacity={hover && hover !== a.key ? 0.4 : 1}
                    onMouseEnter={() => setHover(a.key)}
                    style={{ cursor: "pointer", transition: "opacity 120ms, stroke-width 120ms" }}
                  />
                );
              })}
            </g>
          </svg>
          <div className="pd-donut-center" aria-hidden="true">
            <div className="pd-donut-value">{format(focus.value)}</div>
            <div className="pd-donut-label">{focus.label}</div>
          </div>
        </div>

        <ul className="pd-legend">
          {values.map((s) => (
            <li
              key={s.key}
              className={hover && hover !== s.key ? "dim" : ""}
              onMouseEnter={() => setHover(s.value > 0 ? s.key : null)}
              onMouseLeave={() => setHover(null)}
            >
              <span className="pd-swatch" style={{ background: s.color }} />
              <span className="pd-legend-label">{s.label}</span>
              <span className="pd-legend-value">{format(s.value)}</span>
            </li>
          ))}
          {totalRow && center && (
            <li className="pd-legend-total">
              <span className="pd-swatch" style={{ background: "transparent", border: "1px solid #cbd5e1" }} />
              <span className="pd-legend-label">{center.label}</span>
              <span className="pd-legend-value">{format(center.value)}</span>
            </li>
          )}
          {overBy > 0 && (
            <li className="pd-legend-warn" title="Submissions in this stage add up to more than 100%">
              <i className="bi bi-exclamation-triangle-fill" /> Over-scheduled by {format(overBy)}
            </li>
          )}
        </ul>
      </div>
  );

  if (bare) return body;
  return (
    <div className="pd-card">
      <div className="pd-card-head">
        <div>
          <div className="pd-card-title">{title}</div>
          {subtitle && <div className="pd-card-sub">{subtitle}</div>}
        </div>
      </div>
      {body}
    </div>
  );
}
