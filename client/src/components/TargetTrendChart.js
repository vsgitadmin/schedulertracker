"use client";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * One person's Achieved value climbing against their Target and Bonus over a
 * Team Target period (dashboard/page.js TargetDetailModal):
 *  - a single month runs day by day as a running total, against that month's
 *    target and bonus;
 *  - a longer period shows each month on its own: that month's achieved
 *    against that month's target and bonus (not a running total).
 * Achieved stops at today (or the last day with completed work). Below the
 * chart a longer period gets a per-month table with whether each month's
 * target and bonus were reached — that's also the chart's table view.
 *
 * Colors (validated with the dataviz palette check): Achieved blue, solid;
 * Target teal and Bonus amber, both dashed — so the lines differ by dash as
 * well as hue, and each is labeled at its end and in the legend.
 */

const SERIES = [
  { key: "achieved", label: "Achieved", color: "#2563eb", dash: null },
  { key: "target", label: "Target", color: "#0d9488", dash: "6 4" },
  { key: "bonus", label: "Bonus", color: "#d97706", dash: "2 4" },
];

// Drawn at the width it is shown at (measured), so text and line weights stay the same size; DEFAULT_W until measured.
const DEFAULT_W = 640;
const MIN_W = 320;
const H = 240;
const PAD = { top: 14, right: 78, bottom: 28, left: 58 };
const PLOT_H = H - PAD.top - PAD.bottom;

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

const pad2 = (n) => String(n).padStart(2, "0");

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function monthShort(month, withYear) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", withYear ? { month: "short", year: "numeric" } : { month: "short" });
}

/** 0, then 4 or so round steps up to at least `max`. */
function niceTicks(max) {
  if (!(max > 0)) return [0, 1];
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= rough);
  const ticks = [];
  for (let v = 0; v < max + step * 0.999; v += step) ticks.push(v);
  return ticks;
}

/** Points along the period: { label, tip, achieved (null in the future), target, bonus }. */
function buildPoints(row, from, to) {
  const daily = row.daily || [];
  const today = todayIso();
  const lastWork = daily.filter((d) => d.completed > 0).map((d) => d.day).pop() || "";
  const cutoff = lastWork > today ? lastWork : today;

  if (from === to) {
    const [y, m] = from.split("-").map(Number);
    const days = new Date(y, m, 0).getDate();
    const month = row.monthly?.[0] || {};
    const byDay = new Map(daily.map((d) => [d.day, d.completed]));
    let run = 0;
    return Array.from({ length: days }, (_, i) => {
      const day = `${from}-${pad2(i + 1)}`;
      run += byDay.get(day) || 0;
      return {
        label: String(i + 1),
        tip: new Date(y, m - 1, i + 1).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        achieved: day <= cutoff ? run : null,
        target: month.target_amount ?? null,
        bonus: month.bonus_amount ?? null,
      };
    });
  }

  const byMonth = new Map();
  for (const d of daily) byMonth.set(d.day.slice(0, 7), (byMonth.get(d.day.slice(0, 7)) || 0) + d.completed);
  const multiYear = from.slice(0, 4) !== to.slice(0, 4);
  // Each month on its own (not a running total), so a month's Achieved sits against that month's Target and Bonus.
  return (row.monthly || []).map((mo) => ({
    label: monthShort(mo.month, multiYear),
    tip: monthShort(mo.month, true),
    achieved: mo.month <= cutoff.slice(0, 7) ? byMonth.get(mo.month) || 0 : null,
    target: mo.target_amount ?? null,
    bonus: mo.bonus_amount ?? null,
  }));
}

/** Percent-of-target value, or null when there's no target to measure against. */
const pctOf = (v, target) => (v === null || v === undefined || !(target > 0) ? null : (v / target) * 100);
const fmtPct0 = (v) => `${Math.round(v)}%`;

/**
 * The same points with every value as a % of that point's own target (so the
 * Target line sits at 100% and Bonus at bonus ÷ target) — for viewers who
 * mustn't see dollar amounts.
 */
function toPercentPoints(points) {
  return points.map((p) => ({
    ...p,
    achieved: pctOf(p.achieved, p.target),
    bonus: pctOf(p.bonus, p.target),
    target: p.target > 0 ? 100 : null,
  }));
}

/** Spread the end labels so none sit closer than `gap` px, keeping their order. */
function spreadLabels(items, gap) {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) sorted[i].y = Math.max(sorted[i].y, sorted[i - 1].y + gap);
  const overflow = sorted.length ? sorted[sorted.length - 1].y - (PAD.top + PLOT_H) : 0;
  if (overflow > 0) for (const s of sorted) s.y -= overflow;
  return sorted;
}

export function targetStatus(achieved, target, bonus) {
  if (bonus > 0 && achieved >= bonus) return { key: "bonus", label: "Bonus achieved", icon: "bi-trophy-fill" };
  if (target > 0 && achieved >= target) return { key: "target", label: "Target achieved", icon: "bi-check-circle-fill" };
  return { key: "below", label: "Below target", icon: "bi-x-circle-fill" };
}

/** `percent` shows every value as a % of the target instead of dollars. */
export default function TargetTrendChart({ row, from, to, percent = false }) {
  const fmtValue = percent ? fmtPct0 : (v) => usd0.format(v);
  const fmtTick = percent ? fmtPct0 : (v) => compact.format(v);
  const [hover, setHover] = useState(null);
  const plotRef = useRef(null);
  const [W, setW] = useState(DEFAULT_W);
  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setW(Math.max(MIN_W, Math.round(el.clientWidth) || DEFAULT_W));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const PLOT_W = W - PAD.left - PAD.right;
  const points = useMemo(() => {
    const pts = buildPoints(row, from, to);
    return percent ? toPercentPoints(pts) : pts;
  }, [row, from, to, percent]);
  const daily = from === to;

  const shown = SERIES.filter((s) => points.some((p) => p[s.key] !== null && (s.key === "achieved" || p[s.key] > 0)));
  const max = Math.max(1, ...points.flatMap((p) => shown.map((s) => p[s.key] || 0)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];

  const x = (i) => PAD.left + (points.length === 1 ? PLOT_W / 2 : (i / (points.length - 1)) * PLOT_W);
  const y = (v) => PAD.top + PLOT_H - (v / top) * PLOT_H;

  const pathOf = (key) => {
    let d = "";
    points.forEach((p, i) => {
      if (p[key] === null) return;
      d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`;
    });
    return d;
  };

  const lastIndex = (key) => points.reduce((last, p, i) => (p[key] !== null ? i : last), -1);
  const endLabels = spreadLabels(
    shown
      .map((s) => {
        const i = lastIndex(s.key);
        return i < 0 ? null : { ...s, i, value: points[i][s.key], y: y(points[i][s.key]) + 4 };
      })
      .filter(Boolean),
    13
  );

  // Day charts label about every 5th day; month charts every month (or every other past 12).
  const xLabelEvery = daily ? 5 : points.length > 12 ? 2 : 1;
  const showX = (i) => (daily ? i === 0 || (i + 1) % xLabelEvery === 0 || i === points.length - 1 : i % xLabelEvery === 0);

  function onMove(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const vx = ((e.clientX - rect.left) / rect.width) * W;
    const i = points.length === 1 ? 0 : Math.round(((vx - PAD.left) / PLOT_W) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  }

  const hp = hover !== null ? points[hover] : null;
  const tipLeftPct = hover !== null ? (x(hover) / W) * 100 : 0;

  return (
    <div className="ttc">
      <ul className="ttc-legend" aria-label="Lines">
        {shown.map((s) => (
          <li key={s.key}>
            <svg width="22" height="8" aria-hidden="true">
              <line x1="1" y1="4" x2="21" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash || undefined} strokeLinecap="round" />
            </svg>
            {s.label}
          </li>
        ))}
        <li className="ttc-legend-note">{daily ? "Running total by day" : "Per month"}</li>
      </ul>

      <div className="ttc-plot" ref={plotRef}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          role="img"
          aria-label={`${row.team}: ${shown.map((s) => `${s.label} ${fmtValue(endLabels.find((l) => l.key === s.key)?.value || 0)}`).join(", ")}`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(t)} y2={y(t)} className={t === 0 ? "ttc-axis" : "ttc-grid"} />
              <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="ttc-tick">{fmtTick(t)}</text>
            </g>
          ))}
          {points.map((p, i) =>
            showX(i) ? (
              <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="ttc-tick">{p.label}</text>
            ) : null
          )}

          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + PLOT_H} className="ttc-cross" />}

          {[...shown].reverse().map((s) => (
            <path
              key={s.key}
              d={pathOf(s.key)}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeDasharray={s.dash || undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Month charts mark each month's Achieved point; day charts only the latest. */}
          {points.map((p, i) =>
            p.achieved !== null && (!daily || i === lastIndex("achieved")) ? (
              <circle key={i} cx={x(i)} cy={y(p.achieved)} r={hover === i ? 5.5 : 4} fill="#2563eb" stroke="#fff" strokeWidth="2" />
            ) : null
          )}
          {hover !== null &&
            shown
              .filter((s) => s.key !== "achieved" && hp[s.key] !== null)
              .map((s) => <circle key={s.key} cx={x(hover)} cy={y(hp[s.key])} r="4" fill={s.color} stroke="#fff" strokeWidth="2" />)}

          {endLabels.map((l) => (
            <text key={l.key} x={x(l.i) + 8} y={l.y} className="ttc-end">{l.label}</text>
          ))}
        </svg>

        {hp && (
          <div className={`ttc-tip${tipLeftPct > 60 ? " flip" : ""}`} style={{ left: `${tipLeftPct}%` }} role="status">
            <div className="ttc-tip-head">{hp.tip}</div>
            {shown.map((s) => (
              <div key={s.key} className="ttc-tip-row">
                <svg width="14" height="6" aria-hidden="true">
                  <line x1="1" y1="3" x2="13" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash ? "3 2" : undefined} />
                </svg>
                <strong>{hp[s.key] === null ? "—" : fmtValue(hp[s.key])}</strong>
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {!daily && <MonthTable row={row} percent={percent} />}
    </div>
  );
}

/** Each month on its own: target, bonus, achieved and which of them was reached. */
function MonthTable({ row, percent }) {
  // percent: Target is 100%, Bonus and Achieved are % of that month's target.
  const cell = (v, target) => {
    if (v === null || v === undefined) return "—";
    if (!percent) return usd0.format(v);
    const p = pctOf(v, target);
    return p === null ? "—" : fmtPct0(p);
  };
  const byMonth = new Map();
  for (const d of row.daily || []) byMonth.set(d.day.slice(0, 7), (byMonth.get(d.day.slice(0, 7)) || 0) + d.completed);
  const thisMonth = todayIso().slice(0, 7);
  return (
    <div className="ttc-table-wrap">
      <table className="ttc-table">
        <thead>
          <tr>
            <th>Month</th>
            <th className="text-end">Target</th>
            <th className="text-end">Bonus</th>
            <th className="text-end">Achieved</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {(row.monthly || []).map((mo) => {
            const achieved = byMonth.get(mo.month) || 0;
            const status = mo.target_amount === null ? null : targetStatus(achieved, mo.target_amount, mo.bonus_amount);
            const upcoming = mo.month > thisMonth;
            return (
              <tr key={mo.month}>
                <td>{monthShort(mo.month, true)}</td>
                <td className="text-end">{cell(mo.target_amount, mo.target_amount)}</td>
                <td className="text-end">{cell(mo.bonus_amount, mo.target_amount)}</td>
                <td className="text-end">{cell(achieved, mo.target_amount)}</td>
                <td>
                  {!status ? (
                    <span className="ttc-muted">No target</span>
                  ) : upcoming && status.key === "below" ? (
                    <span className="ttc-muted">Upcoming</span>
                  ) : (
                    <span className={`ttc-status is-${status.key}`}><i className={`bi ${status.icon}`} /> {status.label}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
