"use client";
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import AppLayout from "../../components/AppLayout";
import PageHero from "../../components/PageHero";
import SearchableDropdown from "../../components/SearchableDropdown";
import StatusBadge from "../../components/StatusBadge";
import TypePill from "../../components/TypePill";
import { getChangeOrderStatus } from "../../lib/changeOrderStatus";
import { useToast } from "../../lib/ToastContext";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import { isReviewer } from "../../lib/roles";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Submission amount = its stage's amount × percentage / 100 — the same
 * formula the totals use, so the per-row amounts always add up to them. */
function amountFor(stageAmount, pct) {
  return ((Number(stageAmount) || 0) * (Number(pct) || 0)) / 100;
}

// The project amount is split into two billing stages; each stage's amount is
// 100% for the submissions whose type falls under it.
const STAGES = [
  { key: "ifa", label: "IFA", name: "Issued for Approval", types: ["OFA", "REAPPROVAL", "FOR REVIEW"], typeLabel: "OFA, Reapproval, For Review" },
  { key: "ifc", label: "IFC", name: "Issued for Construction", types: ["FAB", "FIELD USE", "REVISION"], typeLabel: "FAB, Field Use, Revision" },
];
// Submissions whose type is in neither stage — only shown when a project has any.
const OTHER_STAGE = { key: null, label: "Other", name: "Not in IFA or IFC", typeLabel: "Types outside both stages" };
const AMOUNT_KEYS = ["total", "ifa", "ifc"];

const round2 = (n) => String(Math.round(n * 100) / 100);

/** Percentages are kept precise (so an amount typed in gives itself back to the
 * cent) and shown to 2 decimals: 33.333333 → "33.33". */
const fmtPct = (n) => round2(Number(n) || 0);

/** The percentage `amount` is of `stageAmount`, at the server's stored precision (6 decimals). */
function pctFromAmount(amount, stageAmount) {
  return String(Math.round((Number(amount) / Number(stageAmount)) * 100 * 1e6) / 1e6);
}

/** A percentage input shows at most 2 decimals — a precise value derived from an amount is rounded for display only. */
function pctInputValue(v) {
  return /\.\d{3,}$/.test(v) ? fmtPct(v) : v;
}

/** Amount input text for a row with no typed amount pending: its stage amount × percentage, to the cent. */
function amountInputValue(stageAmount, pct) {
  return amountFor(stageAmount, pct).toFixed(2);
}

/** IFA + IFC must add up to the total (to the cent). */
function isBalanced({ total, ifa, ifc }) {
  return Math.abs(Number(total) - Number(ifa) - Number(ifc)) < 0.005;
}

/**
 * Applies one amount edit and keeps the other two in step: editing IFA or IFC
 * fills in the other as total minus it; editing the total keeps IFA and
 * recalculates IFC. Only fills in when the inputs involved are valid numbers.
 */
function balanceAmounts(amounts, key, v) {
  const next = { ...amounts, [key]: v };
  const filled = (a, b) => isValidAmount(a) && isValidAmount(b);
  if (key === "ifa" && filled(next.total, v)) next.ifc = round2(Number(next.total) - Number(v));
  if (key === "ifc" && filled(next.total, v)) next.ifa = round2(Number(next.total) - Number(v));
  if (key === "total" && filled(v, next.ifa)) next.ifc = round2(Number(v) - Number(next.ifa));
  return next;
}

/** "ifa" / "ifc" for a submission type, or null for a type in neither stage. */
function stageOf(type) {
  const t = String(type || "").trim().toUpperCase();
  return STAGES.find((s) => s.types.includes(t))?.key ?? null;
}

function StageTag({ stage }) {
  const s = STAGES.find((x) => x.key === stage);
  return s ? <span className={`stage-tag stage-${s.key}`} title={s.name}>{s.label}</span> : null;
}

/** 0–100 — the server clamps anything else, which would leave the page
 * showing a value different from what got saved. Decimals are allowed. */
function isValidPct(v) {
  const n = Number(v);
  return String(v).trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 100;
}

/** A row's typed amount: a valid amount no larger than its stage's (that would be over 100%). */
function amountError(v, stageAmount) {
  if (!isValidAmount(v)) return "Enter a valid amount";
  if (Number(v) > Number(stageAmount) + 0.005) return `Exceeds the stage amount (${usd.format(Number(stageAmount) || 0)})`;
  return null;
}

function isValidAmount(v) {
  const n = Number(v);
  return String(v).trim() !== "" && Number.isFinite(n) && n >= 0;
}

// Percentages for both lists live in one map, keyed "c:<completedLogId>" or
// "u:<legacyId>", so dirty-tracking and saving treat them uniformly.
const keyOf = (kind, id) => `${kind}:${id}`;

function seedPcts(data) {
  return {
    ...Object.fromEntries(data.entries.map((e) => [keyOf("c", e.id), String(e.percentage ?? 0)])),
    ...Object.fromEntries(data.upcoming.map((r) => [keyOf("u", r.id), String(r.percentage ?? 0)])),
  };
}

/** Splits a key→value map back into the PUT body's two percentage maps. */
function toPayload(pctMap) {
  const percentages = {};
  const upcoming_percentages = {};
  for (const [key, v] of Object.entries(pctMap)) {
    const [kind, id] = key.split(":");
    (kind === "c" ? percentages : upcoming_percentages)[id] = Number(v);
  }
  return { percentages, upcoming_percentages };
}

/** key → "ifa" / "ifc" / null for every submission on the page. */
function seedStages(data) {
  return {
    ...Object.fromEntries(data.entries.map((e) => [keyOf("c", e.id), stageOf(e.submission_type)])),
    ...Object.fromEntries(data.upcoming.map((r) => [keyOf("u", r.id), stageOf(r.submission_type)])),
  };
}

/** Sum of the percentages in one list (`kind` "c"/"u") belonging to one stage. */
function sumPct(pctMap, stageByKey, kind, stage) {
  return Object.entries(pctMap)
    .filter(([k]) => k.startsWith(`${kind}:`) && stageByKey[k] === stage)
    .reduce((s, [, v]) => s + (Number(v) || 0), 0);
}

/**
 * One stacked bar per stage — how its amount splits into completed /
 * upcoming / unallocated — plus one for the Change Orders, side by side.
 */
function AllocationCard({ amounts, pcts, stageByKey, changeOrders }) {
  return (
    <div className="filter-bar">
      <div className="section-title mb-2">Allocation</div>
      <div className="row g-3">
        {STAGES.map((s) => (
          <div key={s.key} className="col-lg-4 alloc-col">
            <StageAllocation
              stage={s}
              amount={amounts[s.key]}
              completedPct={sumPct(pcts, stageByKey, "c", s.key)}
              upcomingPct={sumPct(pcts, stageByKey, "u", s.key)}
            />
          </div>
        ))}
        <div className="col-lg-4 alloc-col">
          <ChangeOrderAllocation rows={changeOrders} />
        </div>
      </div>
    </div>
  );
}

/**
 * Change Orders split by finance status. Rejected COs aren't billable, so
 * they're left out. Shown in the COs' own currency; if a project mixes
 * currencies the dollar figures can't be added up, so that's flagged.
 */
function ChangeOrderAllocation({ rows }) {
  const billable = rows.filter((co) => !co.voided && !(co.requires_approval && co.approval === "Rejected"));
  const currencies = [...new Set(billable.map((co) => co.currency))];
  const currency = currencies[0] || "USD";
  const sum = (key) =>
    billable.filter((co) => getChangeOrderStatus(co).key === key).reduce((s, co) => s + (Number(co.total) || 0), 0);
  const total = billable.reduce((s, co) => s + (Number(co.total) || 0), 0);
  const items = [
    { label: "Finance Approved", value: sum("finance"), color: "#1a6e4a" },
    { label: "Sent", value: sum("sent"), color: "#2563eb" },
    { label: "Pending", value: sum("pending"), color: "#f59e0b" },
  ];
  const pctOf = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);

  return (
    <div className="alloc-stage">
      <div className="alloc-stage-head">
        <div className="alloc-stage-title">
          <span className="stage-tag stage-co">CO</span> Change Orders
        </div>
        <div className={`small fw-semibold ${currencies.length > 1 ? "text-danger" : "text-muted"}`}>
          {currencies.length > 1 ? (
            <span title={`Currencies: ${currencies.join(", ")}`}>
              <i className="bi bi-exclamation-triangle-fill me-1" />Mixed currencies
            </span>
          ) : (
            <>{fmtMoney(total, currency)} · {billable.length} CO{billable.length === 1 ? "" : "s"}</>
          )}
        </div>
      </div>
      <div className="alloc-bar">
        {items.map((it) => (
          <div key={it.label} style={{ width: `${pctOf(it.value)}%`, background: it.color }} />
        ))}
      </div>
      <div className="alloc-legend">
        {items.map((it) => (
          <div key={it.label} className="alloc-legend-item">
            <span className="alloc-dot" style={{ background: it.color }} />
            <span className="alloc-label">{it.label}</span>
            <span className="alloc-value">{fmtMoney(it.value, currency)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StageAllocation({ stage, amount, completedPct: rawCompleted, upcomingPct: rawUpcoming }) {
  // Rounded so e.g. 3 × 33.333333% reads as exactly 100%, not over/under by float noise.
  const completedPct = Number(fmtPct(rawCompleted));
  const upcomingPct = Number(fmtPct(rawUpcoming));
  const totalPct = Number(fmtPct(completedPct + upcomingPct));
  const over = totalPct > 100;
  // Over 100% the segments are scaled to fit the bar; the legend keeps the real numbers.
  const scale = over ? 100 / totalPct : 1;
  // Exactly 0 when the stage reads as 100%, so float noise can't price as a stray cent.
  const rawUnallocated = totalPct === 100 ? 0 : 100 - rawCompleted - rawUpcoming;
  const items = [
    // `exact` prices the amount from the precise sum, so the three amounts add up to the stage amount to the cent.
    { label: "Completed", pct: completedPct, exact: rawCompleted, color: "#1a6e4a" },
    { label: "Upcoming", pct: upcomingPct, exact: rawUpcoming, color: "#2563eb" },
    { label: "Unallocated", pct: Number(fmtPct(100 - totalPct)), exact: rawUnallocated, color: over ? "#dc2626" : "#cbd5e1" },
  ];

  return (
    <div className="alloc-stage">
      <div className="alloc-stage-head">
        <div className="alloc-stage-title" title={stage.typeLabel}>
          <StageTag stage={stage.key} /> {stage.name}
        </div>
        <div className={`small fw-semibold ${over ? "text-danger" : "text-muted"}`} title={over ? "Over 100%" : undefined}>
          {over && <i className="bi bi-exclamation-triangle-fill me-1" />}
          {totalPct}% of {usd.format(Number(amount) || 0)}
        </div>
      </div>
      <div className="alloc-bar">
        <div style={{ width: `${completedPct * scale}%`, background: items[0].color }} />
        <div style={{ width: `${upcomingPct * scale}%`, background: items[1].color }} />
      </div>
      <div className="alloc-legend">
        {items.map((it) => (
          <div key={it.label} className="alloc-legend-item">
            <span className="alloc-dot" style={{ background: it.color }} />
            <span className="alloc-label">{it.label}</span>
            <span className="alloc-value" style={it.pct < 0 ? { color: "#dc2626" } : undefined}>
              {fmtPct(it.pct)}% · {usd.format(amountFor(amount, it.exact ?? it.pct))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// The two lists inside each stage's table, in order.
const LISTS = [
  { kind: "c", title: "Completed Submissions", icon: "bi-check2-circle" },
  { kind: "u", title: "Yet to be Completed", icon: "bi-hourglass-split" },
];

/**
 * One compact table per billing stage: a group row per list (Completed / Yet
 * to be Completed) carrying that list's count and totals, its submissions
 * under it, and the stage's grand total at the bottom. A row's percentage and
 * amount are both editable — typing either recalculates the other.
 */
function StageTable({ stage, stageAmount, lists, pcts, saved, setPct, amtDrafts, setRowAmount, endAmountEdit, stageByKey, onUpdate, updatingKey, rowLocks, onToggleLock, lockingKey, readOnly }) {
  // Amount ↔ percentage needs a stage with an amount to divide by.
  const canPrice = !!stage.key && Number(stageAmount) > 0;
  const amountLockedTip = stage.key ? `Set the ${stage.label} amount first` : "Type is in neither IFA nor IFC";
  const money = (pct) => (stage.key ? usd.format(amountFor(stageAmount, pct)) : "—");
  const stageTotal = LISTS.reduce((s, l) => s + sumPct(pcts, stageByKey, l.kind, stage.key), 0);

  function renderRow(kind, row, i) {
    const key = keyOf(kind, row.id);
    const value = pcts[key] ?? String(row.percentage ?? 0);
    const savedValue = saved[key] ?? String(row.percentage ?? 0);
    const changed = Number(value) !== Number(savedValue) || value.trim() === "";
    const draft = amtDrafts[key];
    const draftError = draft !== undefined ? amountError(draft, stageAmount) : null;
    const pctValid = isValidPct(value);
    const valid = pctValid && !draftError;
    const submitOnEnter = (ev) => { if (ev.key === "Enter" && changed && valid) onUpdate(key, value); };
    const wasTip = changed ? `Was ${fmtPct(savedValue)}% · ${usd.format(amountFor(stageAmount, savedValue))}` : undefined;
    // Per-submission lock: no percentage/amount edits for this row, on any page, until unlocked.
    const lock = rowLocks[key] || {};
    const locked = !!lock.locked;
    const financeLocked = !!lock.finance;
    const lockedTip = financeLocked
      ? "Sent to Finance — the percentage and amount are locked; click to unlock"
      : `Locked${lock.by ? ` by ${lock.by}` : ""}${lock.at ? ` on ${new Date(lock.at).toLocaleString()}` : ""} — unlock to change it`;
    return (
      <tr key={key} className={changed ? "billing-row-changed" : locked ? "billing-row-locked" : undefined}>
        <td className="cl-muted">{i + 1}</td>
        <td className="cl-primary text-truncate" title={row.submission_name}>{row.submission_name}</td>
        <td className="text-truncate" title={row.steel_type || undefined}>
          <TypePill type={row.submission_type} /> <span className="cl-muted small">{row.steel_type || "N/A"}</span>
        </td>
        <td className="text-truncate" title={row.team}>{row.team}</td>
        <td className="text-nowrap">
          <span className="cl-muted">{(kind === "c" ? row.completed_at : row.due_date) || "—"}</span>
          {kind === "u" && <div><StatusBadge status={row.status} tag={row.status_tag} /></div>}
        </td>
        <td title={locked ? lockedTip : wasTip}>
          <div className="input-group input-group-sm billing-pct">
            <input
              type="number"
              min={0}
              max={100}
              step="any"
              disabled={locked || readOnly}
              className={`form-control text-end${pctValid ? "" : " is-invalid"}`}
              value={pctInputValue(value)}
              onChange={(ev) => setPct(key, ev.target.value)}
              onKeyDown={submitOnEnter}
            />
            <span className="input-group-text">%</span>
          </div>
        </td>
        <td title={locked ? lockedTip : canPrice ? draftError || wasTip : amountLockedTip}>
          <div className="input-group input-group-sm billing-amt">
            <span className="input-group-text">$</span>
            <input
              type="number"
              min={0}
              step="0.01"
              disabled={!canPrice || locked || readOnly}
              className={`form-control text-end${draftError ? " is-invalid" : ""}`}
              value={draft ?? amountInputValue(stageAmount, value)}
              onChange={(ev) => setRowAmount(key, ev.target.value, stageAmount)}
              onBlur={() => endAmountEdit(key, stageAmount)}
              onKeyDown={submitOnEnter}
            />
          </div>
        </td>
        <td className="text-end text-nowrap">
          {!changed && (locked || !readOnly) && (
            <button
              type="button"
              className={`billing-lock-btn${locked ? " locked" : ""}`}
              onClick={() => onToggleLock(key)}
              disabled={lockingKey === key || readOnly}
              title={financeLocked ? lockedTip : locked ? `${lockedTip.replace(" — unlock to change it", "")} — click to unlock` : "Lock this submission's percentage and amount everywhere"}
            >
              {lockingKey === key ? <span className="spinner-border spinner-border-sm" /> : <i className={`bi ${locked ? "bi-lock-fill" : "bi-unlock"}`} />}
              {financeLocked ? "Sent to Finance" : locked ? "Locked" : "Lock"}
            </button>
          )}
          {changed && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-success py-0"
                disabled={!valid || updatingKey === key}
                title={valid ? "Save this row" : draftError || "Enter a percentage from 0 to 100"}
                onClick={() => onUpdate(key, value)}
              >
                {updatingKey === key ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-check-lg" />} Update
              </button>
              <button type="button" className="btn btn-sm btn-link text-secondary px-1 py-0" title="Undo change" onClick={() => setPct(key, savedValue)}>
                <i className="bi bi-arrow-counterclockwise" />
              </button>
            </>
          )}
        </td>
      </tr>
    );
  }

  return (
    <div className={`billing-stage billing-stage-${stage.key ?? "other"}`}>
      <div className="billing-stage-head">
        <span className={`stage-tag stage-${stage.key ?? "other"}`}>{stage.label}</span>
        <span className="billing-stage-name">{stage.name}</span>
        <span className="billing-stage-types">{stage.typeLabel}</span>
        {stage.key && <span className="billing-stage-amount">{usd.format(Number(stageAmount) || 0)}</span>}
      </div>
      <div className="table-wrap theme-emerald">
        <table className="table table-sm table-hover align-middle mb-0 billing-table billing-stage-table">
          <colgroup>
            <col style={{ width: 44 }} />
            <col />
            <col style={{ width: 230 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 130 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 150 }} />
          </colgroup>
          <thead>
            <tr>
              <th>#</th><th>Submission</th><th>Type</th><th>Team</th><th>Date / Status</th>
              <th>Percentage</th><th>Amount</th><th />
            </tr>
          </thead>
          {LISTS.map((l) => {
            const rows = lists[l.kind];
            const pct = sumPct(pcts, stageByKey, l.kind, stage.key);
            return (
              <tbody key={l.kind}>
                <tr className={`billing-group-row billing-group-${l.kind}`}>
                  <td colSpan={5}>
                    <i className={`bi ${l.icon}`} /> {l.title} <span className="billing-group-count">{rows.length}</span>
                  </td>
                  <td className="text-end pe-4">{fmtPct(pct)}%</td>
                  <td className="text-end pe-2">{money(pct)}</td>
                  <td />
                </tr>
                {rows.map((row, i) => renderRow(l.kind, row, i))}
                {!rows.length && (
                  <tr className="billing-empty-row">
                    <td colSpan={8}>None</td>
                  </tr>
                )}
              </tbody>
            );
          })}
          <tfoot>
            <tr className="billing-total">
              <td colSpan={5} className="text-end">{stage.label} Total</td>
              <td className="text-end pe-4">{fmtPct(stageTotal)}%</td>
              <td className="text-end pe-2">{money(stageTotal)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

/** Hours/total in a currency — COs carry their own currency, defaulting to USD. */
function fmtMoney(value, currency) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(Number(value) || 0);
  } catch {
    return `${currency} ${(Number(value) || 0).toFixed(2)}`;
  }
}

/**
 * The project's Change Orders — read-only here. They're billed on their own
 * hours × rate, outside the IFA/IFC split, so they get their own totals
 * (one per currency, in case a project mixes them). `submissions` are the
 * CO-type submissions, listed below them (CoSubmissionTable).
 */
function ChangeOrderTable({ rows, submissions }) {
  const totals = {};
  // Void COs are listed but left out of the totals.
  const counted = rows.filter((co) => !co.voided);
  for (const co of counted) totals[co.currency] = (totals[co.currency] || 0) + (Number(co.total) || 0);
  const totalHours = counted.reduce((s, co) => s + (Number(co.hours) || 0), 0);
  const currencies = Object.keys(totals);

  return (
    <div className="mb-4">
      <div className="section-title mb-2">
        <i className="bi bi-arrow-left-right" /> Change Orders
        <span className="badge rounded-pill text-bg-light border">{rows.length}</span>
      </div>
      <div className="table-wrap theme-emerald">
        <table className="table table-sm table-hover align-middle mb-0 billing-table billing-co-table">
          <colgroup>
            <col style={{ width: 70 }} />
            <col style={{ width: 100 }} />
            <col />
            <col style={{ width: 150 }} />
            <col style={{ width: 130 }} />
            <col style={{ width: 90 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 170 }} />
            <col style={{ width: 140 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Sl No</th><th>CO No</th><th>Change</th><th>Team</th><th>Date</th>
              <th className="text-end">Hours</th><th className="text-end">Rate</th><th className="text-end">Total</th><th>Status</th><th>Client Approved</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((co, i) => {
              const status = getChangeOrderStatus(co);
              const awaiting = co.requires_approval && co.approval !== "Approved";
              return (
                <tr key={co.id}>
                  <td className="cl-muted">{i + 1}</td>
                  <td><span className="co-number-pill">CO{co.co_number}</span></td>
                  <td className="text-truncate" title={co.notes || co.change_type}>
                    <div className="cl-primary text-truncate">{co.change_type || <span className="cl-muted">—</span>}</div>
                    {co.notes && <div className="billing-co-notes text-truncate">{co.notes}</div>}
                  </td>
                  <td className="text-truncate" title={co.team}>{co.team || <span className="cl-muted">—</span>}</td>
                  <td className="cl-muted">{co.date || "—"}</td>
                  <td className="text-end billing-amount">{co.hours}</td>
                  <td className="text-end">{fmtMoney(co.amount, co.currency)}</td>
                  <td className="text-end billing-amount">{fmtMoney(co.total, co.currency)}</td>
                  <td>
                    <div className="d-flex flex-column align-items-start gap-1">
                      <span className={`co-status-pill co-status-${status.key}`}>
                        <i className={`bi ${status.icon}`} /> {status.label.toUpperCase()}
                      </span>
                      {awaiting && (
                        <span className={`co-status-pill co-approval-${co.approval === "Rejected" ? "rejected" : "pending"}`}>
                          {co.approval === "Rejected" ? "REJECTED" : "AWAITING APPROVAL"}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    {co.voided ? (
                      <span className="co-status-pill co-status-void">
                        <i className="bi bi-slash-circle" /> VOID
                      </span>
                    ) : co.client_approved ? (
                      <div className="d-flex flex-column align-items-start gap-1">
                        <span className="co-status-pill co-approval-approved">
                          <i className="bi bi-person-check" /> YES
                        </span>
                        {co.client_approved_date && <span className="cl-muted small">{co.client_approved_date}</span>}
                      </div>
                    ) : (
                      <span className="co-status-pill co-approval-rejected">
                        <i className="bi bi-person-x" /> NO
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={10} className="text-center text-muted py-5">
                  <i className="bi bi-inbox" style={{ fontSize: "1.4rem", display: "block", marginBottom: 6 }} />
                  No change orders added for this project.
                </td>
              </tr>
            )}
          </tbody>
          {!!rows.length && (
            <tfoot>
              {currencies.map((cur, i) => (
                <tr key={cur} className="billing-total">
                  <td colSpan={5} className="text-end">{currencies.length > 1 ? `Total (${cur})` : "Total"}</td>
                  <td className="text-end">{i === 0 ? totalHours : ""}</td>
                  <td />
                  <td className="text-end">{fmtMoney(totals[cur], cur)}</td>
                  <td />
                  <td />
                </tr>
              ))}
            </tfoot>
          )}
        </table>
      </div>
      <CoSubmissionTable rows={submissions} />
    </div>
  );
}

/**
 * Submissions whose Type of Submission is a CO one (Main Steel - CO, etc.) —
 * billed as Change Orders, so they're listed under them instead of in the
 * Completed/Upcoming tables, with no IFA/IFC percentage or amount.
 */
function CoSubmissionTable({ rows }) {
  if (!rows.length) return null;
  return (
    <>
      <div className="billing-co-subtitle">
        <i className="bi bi-file-earmark-diff" /> CO Submissions
        <span className="badge rounded-pill text-bg-light border">{rows.length}</span>
      </div>
      <div className="table-wrap theme-emerald">
        <table className="table table-sm table-hover align-middle mb-0 billing-table">
          <colgroup>
            <col style={{ width: 70 }} />
            <col />
            <col style={{ width: 170 }} />
            <col style={{ width: 200 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 170 }} />
            <col style={{ width: 170 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Sl No</th><th>Submission</th><th>Type</th><th>Type of Submission</th><th>Team</th><th>Date</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={row.key}>
                <td className="cl-muted">{i + 1}</td>
                <td className="cl-primary text-truncate" title={row.submission_name}>{row.submission_name}</td>
                <td className="text-nowrap"><TypePill type={row.submission_type} /></td>
                <td>{row.steel_type}</td>
                <td className="text-truncate" title={row.team}>{row.team}</td>
                <td className="cl-muted">{(row.completed ? row.completed_at : row.due_date) || "—"}</td>
                <td>
                  {row.completed ? (
                    <StatusBadge status="COMPLETED" tag="completed" />
                  ) : (
                    <StatusBadge status={row.status} tag={row.status_tag} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Highlighted project picker — the navy twin of the amount box. `hint` is the line under the input. */
function ProjectBox({ project, onChange, options, hint }) {
  return (
    <div className="billing-field-box billing-project-box">
      <label className="billing-field-label">
        <i className="bi bi-folder-fill" /> Project
      </label>
      <SearchableDropdown strict value={project} onChange={onChange} options={options} placeholder="Select a project…" />
      <div className="billing-field-hint">{hint}</div>
    </div>
  );
}

/** Editable dollar amount — the green twin of the project box; `variant` tints it (IFA / IFC). */
function AmountBox({ label, sub, variant, value, savedValue, onChange, hint, readOnly }) {
  const edited = Number(value) !== Number(savedValue) || value.trim() === "";
  const valid = isValidAmount(value);
  return (
    <div className={`billing-field-box billing-amount-box${variant ? ` billing-amount-${variant}` : ""}${edited ? " edited" : ""}`}>
      <label className="billing-field-label">
        <i className="bi bi-cash-stack" /> {label}
        {sub && <span className="billing-field-sub">{sub}</span>}
        {edited && <span className="badge text-bg-warning ms-auto">edited</span>}
      </label>
      <div className="input-group">
        <span className="input-group-text">$</span>
        <input
          type="number"
          min={0}
          step="0.01"
          className={`form-control${valid ? "" : " is-invalid"}`}
          value={value}
          disabled={readOnly}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      <div className="billing-field-hint">{valid ? hint : "Enter a valid amount"}</div>
    </div>
  );
}

/**
 * The editable form for one project, seeded once from the loaded data (the
 * parent remounts it via `key` when another project is picked). `saved`
 * holds what's on the server, so a row/amount differing from it is "changed";
 * saves update `saved` locally instead of refetching, so saving one row
 * never wipes out edits still pending on the others.
 */
function BillingForm({ data, project, client, projectOptions, onProjectChange, readOnly }) {
  const toast = useToast();
  // Per-submission locks (row key → { locked, by, at }) — saved straight away, not part of Save all.
  const [rowLocks, setRowLocks] = useState(() => {
    const lockOf = (r) => ({ locked: !!r.billing_locked, finance: !!r.finance_locked, by: r.billing_locked_by || "", at: r.billing_locked_at || "" });
    return {
      ...Object.fromEntries(data.entries.map((e) => [keyOf("c", e.id), lockOf(e)])),
      ...Object.fromEntries(data.upcoming.map((r) => [keyOf("u", r.id), lockOf(r)])),
    };
  });
  const [saved, setSaved] = useState(() => ({
    amounts: { total: String(data.amount ?? 0), ifa: String(data.ifa_amount ?? 0), ifc: String(data.ifc_amount ?? 0) },
    pcts: seedPcts(data),
  }));
  const [amounts, setAmounts] = useState(saved.amounts);
  const [pcts, setPcts] = useState(saved.pcts);
  const [updatingKey, setUpdatingKey] = useState(null);
  const [stageByKey] = useState(() => seedStages(data));
  // Row amounts typed in but not yet left (key → raw input text). The percentage
  // is the saved value; it's recalculated from each valid keystroke here, and the
  // draft keeps the input showing exactly what was typed until blur.
  const [amtDrafts, setAmtDrafts] = useState({});
  const dropDraft = (key) =>
    setAmtDrafts((d) => {
      if (!(key in d)) return d;
      const { [key]: _, ...rest } = d;
      return rest;
    });

  const setPct = (key, v) => {
    dropDraft(key);
    setPcts((p) => ({ ...p, [key]: v }));
  };
  function setRowAmount(key, v, stageAmount) {
    setAmtDrafts((d) => ({ ...d, [key]: v }));
    if (!amountError(v, stageAmount)) setPcts((p) => ({ ...p, [key]: pctFromAmount(v, stageAmount) }));
  }
  // On blur a valid typed amount is replaced by the one its percentage gives
  // (normally the same, to the cent); an invalid one stays so it can be fixed.
  function endAmountEdit(key, stageAmount) {
    if (amtDrafts[key] !== undefined && !amountError(amtDrafts[key], stageAmount)) dropDraft(key);
  }
  // A new stage amount re-prices every row from its percentage, so typed row amounts no longer apply.
  const setAmount = (key, v) => {
    setAmtDrafts({});
    setAmounts((a) => balanceAmounts(a, key, v));
  };

  const changedKeys = Object.keys(pcts).filter((k) => Number(pcts[k]) !== Number(saved.pcts[k]) || pcts[k].trim() === "");
  const changedAmounts = AMOUNT_KEYS.filter((k) => Number(amounts[k]) !== Number(saved.amounts[k]) || amounts[k].trim() === "");
  const changeCount = changedKeys.length + changedAmounts.length;
  const amountsValid = AMOUNT_KEYS.every((k) => isValidAmount(amounts[k]));
  // Also catches projects saved before the IFA/IFC split, which only have a total.
  const unbalanced = amountsValid && !isBalanced(amounts);
  const draftsValid = Object.entries(amtDrafts).every(([k, v]) => !amountError(v, amounts[stageByKey[k]]));
  const allValid = amountsValid && !unbalanced && draftsValid && changedKeys.every((k) => isValidPct(pcts[k]));

  // IFA, then IFC, then (only if any submission's type is in neither) Other.
  const hasOther = Object.values(stageByKey).some((s) => s === null);
  const groups = hasOther ? [...STAGES, OTHER_STAGE] : STAGES;
  const inStage = (kind, rows, stageKey) => rows.filter((row) => stageByKey[keyOf(kind, row.id)] === stageKey);
  const total = Number(amounts.total) || 0;
  const shareOf = (v) => (total > 0 ? Math.round((Number(v) / total) * 100) : 0);

  // Warn before closing/reloading the tab with unsaved edits.
  useEffect(() => {
    if (!changeCount) return;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [changeCount]);

  const updateRow = useMutation({
    mutationFn: ({ key, value }) => api.put(`/project-billing/${encodeURIComponent(data.project)}`, toPayload({ [key]: value })),
    onMutate: ({ key }) => setUpdatingKey(key),
    onSuccess: (_res, { key, value }) => {
      setSaved((s) => ({ ...s, pcts: { ...s.pcts, [key]: value } }));
      toast.success("Percentage updated.");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Failed to update."),
    onSettled: () => setUpdatingKey(null),
  });

  const saveAll = useMutation({
    mutationFn: (snapshot) =>
      api.put(`/project-billing/${encodeURIComponent(data.project)}`, {
        amount: Number(snapshot.amounts.total),
        ifa_amount: Number(snapshot.amounts.ifa),
        ifc_amount: Number(snapshot.amounts.ifc),
        ...toPayload(Object.fromEntries(changedKeys.map((k) => [k, snapshot.pcts[k]]))),
      }),
    onSuccess: (res, snapshot) => {
      setSaved(snapshot);
      toast.success(res.message || "Saved.");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Failed to save."),
  });

  const toggleLock = useMutation({
    mutationFn: ({ key, locked }) => {
      const [kind, id] = key.split(":");
      return api.post(`/project-billing/${encodeURIComponent(data.project)}/lock`, { kind, id, locked });
    },
    onSuccess: (res, { key, locked }) => {
      // Unlocking lifts the Finance lock too (admin override); locking again re-applies it server-side.
      setRowLocks((l) => ({ ...l, [key]: { ...l[key], locked, finance: false, by: res.locked_by || "", at: res.locked_at || "" } }));
      toast.success(res.message || (locked ? "Locked." : "Unlocked."));
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Failed to change the lock."),
  });

  // The button only shows on rows without unsaved edits, so a lock never strands one.
  function handleToggleLock(key) {
    const locking = !rowLocks[key]?.locked;
    if (!locking && rowLocks[key]?.finance && !window.confirm("This submission has been sent to Finance. Unlock it anyway? Its percentage (and so its amount) can then be changed from any page until it's locked again.")) return;
    if (locking && !window.confirm("Lock this submission? Its percentage (and so its amount) can't be changed from any page, by anyone, admins included, until it's unlocked.")) return;
    toggleLock.mutate({ key, locked: locking });
  }

  function switchProject(next) {
    if (next === project) return;
    if (changeCount && !window.confirm("You have unsaved changes on this project. Discard them?")) return;
    onProjectChange(next);
  }

  return (
    <>
      <div className="filter-bar">
        <div className="row g-3 align-items-center">
          <div className="col-md-6 col-xl">
            <ProjectBox
              project={project}
              onChange={switchProject}
              options={projectOptions}
              hint={
                <>
                  {client ? <>Client: <strong>{client}</strong> · </> : null}
                  {data.entries.length} completed · {data.upcoming.length} upcoming
                </>
              }
            />
          </div>
          <div className="col-md-6 col-xl">
            <AmountBox
              label="Total Amount"
              value={amounts.total}
              savedValue={saved.amounts.total}
              onChange={(v) => setAmount("total", v)}
              readOnly={readOnly}
              hint={`${usd.format(total)} total project value`}
            />
          </div>
          {STAGES.map((s) => (
            <div key={s.key} className="col-md-6 col-xl">
              <AmountBox
                label={`${s.label} Amount`}
                sub={s.name}
                variant={s.key}
                value={amounts[s.key]}
                savedValue={saved.amounts[s.key]}
                onChange={(v) => setAmount(s.key, v)}
                readOnly={readOnly}
                hint={`${shareOf(amounts[s.key])}% of total · ${s.typeLabel}`}
              />
            </div>
          ))}
          <div className="col-12 col-xl-auto d-flex flex-column align-items-xl-end gap-1">
            {!readOnly && <div className="d-flex align-items-center gap-2">
              <button
                className="btn btn-outline-secondary"
                disabled={!changeCount || saveAll.isPending}
                onClick={() => { setAmounts(saved.amounts); setPcts(saved.pcts); setAmtDrafts({}); }}
              >
                Discard
              </button>
              <button className="btn btn-primary" disabled={!changeCount || !allValid || saveAll.isPending} onClick={() => saveAll.mutate({ amounts, pcts })}>
                {saveAll.isPending ? <span className="spinner-border spinner-border-sm me-1" /> : <i className="bi bi-save me-1" />}
                Save all
              </button>
            </div>}
            {changeCount > 0 && <span className="small text-muted">{changeCount} unsaved change{changeCount > 1 ? "s" : ""}</span>}
            {unbalanced && (
              <div
                className="billing-balance-warning"
                title={`IFA + IFC = ${usd.format(Number(amounts.ifa) + Number(amounts.ifc))}, must equal the total ${usd.format(total)}`}
              >
                <i className="bi bi-exclamation-triangle-fill me-1" />
                IFA + IFC ≠ total
              </div>
            )}
          </div>
        </div>
      </div>

      <AllocationCard amounts={amounts} pcts={pcts} stageByKey={stageByKey} changeOrders={data.change_orders || []} />

      {groups.map((g) => (
        <StageTable
          key={g.key ?? "other"}
          stage={g}
          stageAmount={g.key ? amounts[g.key] : 0}
          lists={{ c: inStage("c", data.entries, g.key), u: inStage("u", data.upcoming, g.key) }}
          pcts={pcts}
          saved={saved.pcts}
          setPct={setPct}
          amtDrafts={amtDrafts}
          setRowAmount={setRowAmount}
          endAmountEdit={endAmountEdit}
          stageByKey={stageByKey}
          onUpdate={(key, value) => updateRow.mutate({ key, value })}
          updatingKey={updatingKey}
          rowLocks={rowLocks}
          onToggleLock={handleToggleLock}
          readOnly={readOnly}
          lockingKey={toggleLock.isPending ? toggleLock.variables?.key : null}
        />
      ))}

      <ChangeOrderTable rows={data.change_orders || []} submissions={data.co_submissions || []} />
    </>
  );
}

export default function ProjectBillingPage() {
  const { user } = useAuth();
  const readOnly = isReviewer(user);
  const [project, setProjectState] = useState("");

  // The picked project lives in the URL (?project=…) so a refresh reopens it.
  // Read from window.location rather than useSearchParams, which would need a
  // Suspense boundary for this page to build.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("project");
    if (fromUrl) setProjectState(fromUrl);
  }, []);
  function setProject(name) {
    setProjectState(name);
    const url = new URL(window.location.href);
    if (name) url.searchParams.set("project", name);
    else url.searchParams.delete("project");
    window.history.replaceState(null, "", url);
  }

  const { data: projectsData } = useQuery({ queryKey: ["projects"], queryFn: () => api.get("/projects") });
  const { data, isFetching } = useQuery({
    queryKey: ["project-billing", project],
    queryFn: () => api.get(`/project-billing/${encodeURIComponent(project)}`),
    enabled: !!project,
    // Edits live in BillingForm's state; a background refetch would just be ignored.
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  });
  const projectOptions = projectsData?.projects || [];
  const client = projectsData?.projectDetails?.find((p) => p.name === project)?.client || "";

  return (
    <AppLayout allow={["admin"]}>
      <PageHero theme="emerald" icon="bi-currency-dollar" title="Percentage & Amount" meta={readOnly ? "A project's amount and each submission's share of it" : "Set a project's amount and each submission's share of it"} />

      {project && data ? (
        <BillingForm
          key={project}
          data={data}
          project={project}
          client={client}
          projectOptions={projectOptions}
          onProjectChange={setProject}
          readOnly={readOnly}
        />
      ) : (
        <div className="filter-bar">
          <div className="row g-3 align-items-center">
            <div className="col-md-4">
              <ProjectBox
                project={project}
                onChange={setProject}
                options={projectOptions}
                hint={
                  project && isFetching ? (
                    <><span className="spinner-border spinner-border-sm me-1" style={{ width: 10, height: 10 }} />Loading…</>
                  ) : (
                    readOnly ? "Pick a project to see its amount and each submission's percentage." : "Pick a project to set its amount and each submission's percentage."
                  )
                }
              />
            </div>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
