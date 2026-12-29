"use client";
import { SkeletonBlock } from "../../../components/Skeleton";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import AppLayout from "../../../components/AppLayout";
import MultiSelectDropdown from "../../../components/MultiSelectDropdown";
import PageHero from "../../../components/PageHero";
import { useToast } from "../../../lib/ToastContext";
import { api, ApiError } from "../../../lib/api";
import StickyTableWrap from "../../../components/StickyTableWrap";
import { useAuth } from "../../../lib/AuthContext";
import { isReviewer } from "../../../lib/roles";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Default bonus = target × 35/30, to the cent: $3,000 target → $3,500 bonus. */
function defaultBonus(target) {
  return String(Math.round(((Number(target) * 35) / 30) * 100) / 100);
}

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** The "YYYY-MM" `delta` months away from `month`. */
function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** "2026-11" → "Nov 2026". */
function monthLabel(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "numeric" });
}

const MAX_COPY_MONTHS = 24;

/** The whole number of months typed into "Copy to _ months", or null if it isn't valid yet. */
function parseCopyMonths(v) {
  const n = Number(v);
  return /^\d+$/.test(v) && n >= 1 && n <= MAX_COPY_MONTHS ? n : null;
}

const isBlank = (v) => v.trim() === "";

function isValidAmount(v) {
  const n = Number(v);
  return !isBlank(v) && Number.isFinite(n) && n >= 0;
}

/** Same amount, however it's typed ("3500" / "3500.00"). */
function sameAmount(a, b) {
  return isBlank(a) || isBlank(b) ? isBlank(a) && isBlank(b) : Number(a) === Number(b);
}

/** Same linked users, whatever order they were ticked in. Only admin rows have any. */
function sameLinks(a = [], b = []) {
  return a.length === b.length && a.every((name) => b.includes(name));
}

const isRowChanged = (row, saved) =>
  !sameAmount(row.target, saved.target) || !sameAmount(row.bonus, saved.bonus) || !sameLinks(row.links, saved.links);

/** A row is either fully blank (no target this month) or has both amounts. */
function isRowValid({ target, bonus }) {
  return (isBlank(target) && isBlank(bonus)) || (isValidAmount(target) && isValidAmount(bonus));
}

const amountText = (v) => (v === null || v === undefined ? "" : String(v));

function seedValues(rows) {
  return Object.fromEntries(
    rows.map((r) => [
      r.team,
      {
        target: amountText(r.target_amount),
        bonus: amountText(r.bonus_amount),
        auto: r.role !== "team_lead" && r.target_amount === null,
        ...(r.role === "admin" && { links: [...r.management, ...r.team_leads] }),
      },
    ])
  );
}

/**
 * What a management or admin user on auto gets: the sum of their links' figures,
 * or "" if none are typed. Mirrors the server's autoDocs: a linked management
 * user with their own figure counts in place of their team leads, and any other
 * team lead counts once.
 */
function autoAmount(row, values, key, rows) {
  const figure = (team) => {
    const v = values[team]?.[key];
    return v && !isBlank(v) ? v : null;
  };
  const rowOf = (team) => rows.find((r) => r.team === team);
  const leadsOf = (manager) => rowOf(manager)?.team_leads || [];
  // An admin's links are being edited on this page, so they're read from the form.
  const picked = values[row.team].links;
  const management = picked ? picked.filter((team) => rowOf(team)?.role === "management") : row.management;
  const directLeads = picked ? picked.filter((team) => rowOf(team)?.role === "team_lead") : row.team_leads;
  const setManagers = management.filter((m) => !values[m]?.auto && figure(m) !== null);
  const covered = new Set(setManagers.flatMap(leadsOf));
  const leads = new Set([...directLeads, ...management.filter((m) => !setManagers.includes(m)).flatMap(leadsOf)]);
  const typed = [...setManagers, ...[...leads].filter((team) => !covered.has(team))].map(figure).filter((v) => v !== null);
  return typed.length ? String(Math.round(typed.reduce((s, v) => s + (Number(v) || 0), 0) * 100) / 100) : "";
}

const ROLE_LABELS = { team_lead: "Team Lead", management: "Management", admin: "Admin" };

function AmountInput({ value, invalid, label, onChange, disabled }) {
  return (
    <div className="input-group input-group-sm billing-amt">
      <span className="input-group-text">$</span>
      <input
        type="number"
        min={0}
        step="0.01"
        aria-label={label}
        className={`form-control${invalid ? " is-invalid" : ""}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * The editable table for one month, seeded once from the loaded data (the page
 * remounts it via `key` when another month is picked). `saved` holds what's on
 * the server, so a row differing from it is "changed". `dirtyRef` tells the
 * page's month picker whether there are unsaved edits to warn about.
 */
function TargetForm({ data, dirtyRef, readOnly }) {
  const toast = useToast();
  const [saved, setSaved] = useState(() => seedValues(data.rows));
  const [values, setValues] = useState(saved);
  const [copyMonths, setCopyMonths] = useState("");

  const changedTeams = data.rows.map((r) => r.team).filter((team) => isRowChanged(values[team], saved[team]));
  const changeCount = changedTeams.length;
  const allValid = changedTeams.every((team) => isRowValid(values[team]));
  // Last month's figures, for the rows that have nothing typed in yet.
  const copyable = data.rows.filter((r) => r.previous && isBlank(values[r.team].target));
  const targetCount = data.rows.filter((r) => !isBlank(values[r.team].target)).length;
  const copyCount = parseCopyMonths(copyMonths);
  const copyRange = copyCount
    ? `${monthLabel(shiftMonth(data.month, 1))}${copyCount > 1 ? ` – ${monthLabel(shiftMonth(data.month, copyCount))}` : ""}`
    : "";

  useEffect(() => {
    dirtyRef.current = changeCount;
    return () => { dirtyRef.current = 0; };
  }, [changeCount, dirtyRef]);

  // Warn before closing/reloading the tab with unsaved edits.
  useEffect(() => {
    if (!changeCount) return;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [changeCount]);

  // A new target re-prices the bonus at the default; the bonus can then be edited on its own.
  function setTarget(team, v) {
    setValues((all) => ({ ...all, [team]: { ...all[team], target: v, bonus: isValidAmount(v) ? defaultBonus(v) : "" } }));
  }
  // Auto has no amounts of its own, so either switch starts the row blank.
  function setAuto(team, auto) {
    setValues((all) => ({ ...all, [team]: { ...all[team], target: "", bonus: "", auto } }));
  }
  function setBonus(team, v) {
    setValues((all) => ({ ...all, [team]: { ...all[team], bonus: v } }));
  }
  function setLinks(team, links) {
    setValues((all) => ({ ...all, [team]: { ...all[team], links } }));
  }
  function copyPrevious() {
    setValues((all) => ({
      ...all,
      ...Object.fromEntries(
        copyable.map((r) => [r.team, { ...all[r.team], target: amountText(r.previous.target_amount), bonus: amountText(r.previous.bonus_amount), auto: false }])
      ),
    }));
  }

  const putChanges = (snapshot) =>
    api.put(`/targets/${data.month}`, {
      targets: changedTeams.map((team) => {
        const { target, bonus, links } = snapshot[team];
        return {
          team,
          ...(isBlank(target) ? { target_amount: null } : { target_amount: Number(target), bonus_amount: Number(bonus) }),
          ...(links && { links }),
        };
      }),
    });

  const save = useMutation({
    mutationFn: putChanges,
    onSuccess: (res, snapshot) => {
      setSaved(snapshot);
      toast.success(res.message || "Saved.");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Failed to save."),
  });

  // Copies what's on screen, so any unsaved edits are saved to this month first.
  const copyForward = useMutation({
    mutationFn: async ({ snapshot, months }) => {
      if (changedTeams.length) {
        await putChanges(snapshot);
        setSaved(snapshot);
      }
      return api.post(`/targets/${data.month}/copy`, { months });
    },
    onSuccess: (res, { range }) => {
      setCopyMonths("");
      toast.success(`${res.copied} target${res.copied === 1 ? "" : "s"} copied to ${range}.`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Failed to copy."),
  });

  function submitCopy() {
    const unsaved = changeCount ? ` Unsaved changes for ${monthLabel(data.month)} will be saved first.` : "";
    const ok = window.confirm(
      `Copy ${targetCount} target${targetCount === 1 ? "" : "s"} to ${copyRange}? Targets already set for these users in those months will be overwritten.${unsaved}`
    );
    if (ok) copyForward.mutate({ snapshot: values, months: copyCount, range: copyRange });
  }

  const linkOptions = data.rows.filter((r) => r.role !== "admin").map((r) => [r.team, `${r.team} (${ROLE_LABELS[r.role]})`]);
  const linkedNames = (r) => (values[r.team].links || [...r.management, ...r.team_leads]).join(", ");

  // Team leads only: a management user's target covers those same team leads.
  const sum = (key) =>
    data.rows.filter((r) => r.role === "team_lead").reduce((s, r) => s + (Number(values[r.team][key]) || 0), 0);

  return (
    <>
      {!readOnly && <div className="d-flex align-items-center flex-wrap gap-2 mb-2">
        <button className="btn btn-outline-secondary btn-sm" disabled={!copyable.length} onClick={copyPrevious}>
          <i className="bi bi-copy me-1" />
          Copy {monthLabel(data.previous_month)} targets
        </button>
        <div className="input-group input-group-sm" style={{ width: "auto" }}>
          <span className="input-group-text">Copy to</span>
          <input
            type="number"
            min={1}
            max={MAX_COPY_MONTHS}
            step={1}
            aria-label="Number of upcoming months to copy to"
            className={`form-control${copyMonths && !copyCount ? " is-invalid" : ""}`}
            style={{ width: 70, flex: "none" }}
            value={copyMonths}
            onChange={(e) => setCopyMonths(e.target.value)}
          />
          <span className="input-group-text">{copyCount === 1 ? "month" : "months"}</span>
          <button
            className="btn btn-outline-primary"
            disabled={!copyCount || !targetCount || !allValid || copyForward.isPending || save.isPending}
            onClick={submitCopy}
          >
            {copyForward.isPending && <span className="spinner-border spinner-border-sm me-1" />}
            Update
          </button>
        </div>
        {copyRange && <span className="small text-muted">{copyRange}</span>}
        <div className="ms-auto d-flex align-items-center gap-2">
          {changeCount > 0 && <span className="small text-muted">{changeCount} unsaved change{changeCount > 1 ? "s" : ""}</span>}
          <button className="btn btn-outline-secondary btn-sm" disabled={!changeCount || save.isPending || copyForward.isPending} onClick={() => setValues(saved)}>
            Discard
          </button>
          <button className="btn btn-primary btn-sm" disabled={!changeCount || !allValid || save.isPending || copyForward.isPending} onClick={() => save.mutate(values)}>
            {save.isPending ? <span className="spinner-border spinner-border-sm me-1" /> : <i className="bi bi-save me-1" />}
            Save all
          </button>
        </div>
      </div>}

      {/* Not the usual overflow: auto wrapper, which would clip the admin rows' link picker. */}
      <fieldset disabled={readOnly} style={{ minWidth: 0 }}>
      <StickyTableWrap className="theme-emerald">
        <table className="table table-sm table-hover align-middle mb-0 billing-table">
          <colgroup>
            <col style={{ width: 70 }} />
            <col style={{ width: "22%" }} />
            <col style={{ width: 130 }} />
            <col />
            <col style={{ width: 130 }} />
            <col style={{ width: 170 }} />
            <col style={{ width: 300 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Sl No</th><th>Name</th><th>Role</th><th>Linked</th><th>Target Mode</th><th>Target</th><th>Bonus</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => {
              const row = values[r.team];
              const valid = isRowValid(row);
              const showDefault = isValidAmount(row.target) && !sameAmount(row.bonus, defaultBonus(row.target));
              return (
                <tr key={r.team} className={isRowChanged(row, saved[r.team]) ? "billing-row-changed" : ""}>
                  <td className="cl-muted">{i + 1}</td>
                  <td className="cl-primary text-truncate" title={r.team}>{r.team}</td>
                  <td className="cl-muted">{ROLE_LABELS[r.role]}</td>
                  <td>
                    {r.role === "admin" && row.auto && !readOnly ? (
                      <>
                        <MultiSelectDropdown
                          searchable
                          flip
                          width="100%"
                          value={row.links}
                          onChange={(links) => setLinks(r.team, links)}
                          options={linkOptions}
                          placeholder="Choose management / team leads…"
                        />
                        {row.links.length > 0 && (
                          <div className="d-flex flex-wrap gap-1 mt-1">
                            {linkOptions.filter(([name]) => row.links.includes(name)).map(([name, label]) => (
                              <span key={name} className="badge rounded-pill text-bg-light border fw-normal d-inline-flex align-items-center gap-1">
                                {label}
                                <button
                                  type="button"
                                  className="btn btn-link btn-sm p-0 lh-1 text-muted"
                                  aria-label={`Remove ${name}`}
                                  title={`Remove ${name}`}
                                  onClick={() => setLinks(r.team, row.links.filter((x) => x !== name))}
                                >
                                  <i className="bi bi-x" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="small cl-muted mt-1">Applies to every month</div>
                      </>
                    ) : (
                      linkedNames(r) || <span className="cl-muted">—</span>
                    )}
                  </td>
                  <td>
                    {r.role !== "team_lead" ? (
                      <div className="btn-group btn-group-sm" role="group" aria-label={`Target mode for ${r.team}`}>
                        <button
                          type="button"
                          className={`btn ${row.auto ? "btn-primary" : "btn-outline-secondary"}`}
                          title={`Sum of linked users: ${linkedNames(r) || "none"}`}
                          onClick={() => setAuto(r.team, true)}
                        >
                          Auto
                        </button>
                        <button
                          type="button"
                          className={`btn ${row.auto ? "btn-outline-secondary" : "btn-primary"}`}
                          onClick={() => row.auto && setAuto(r.team, false)}
                        >
                          Set
                        </button>
                      </div>
                    ) : (
                      <span className="cl-muted">Set</span>
                    )}
                  </td>
                  <td>
                    <AmountInput
                      label={`Target for ${r.team}`}
                      value={row.auto ? autoAmount(r, values, "target", data.rows) : row.target}
                      disabled={row.auto}
                      invalid={!valid && !isValidAmount(row.target)}
                      onChange={(v) => setTarget(r.team, v)}
                    />
                  </td>
                  <td>
                    <div className="d-flex align-items-center gap-2">
                      <AmountInput
                        label={`Bonus for ${r.team}`}
                        value={row.auto ? autoAmount(r, values, "bonus", data.rows) : row.bonus}
                        disabled={row.auto}
                        invalid={!valid && !isValidAmount(row.bonus)}
                        onChange={(v) => setBonus(r.team, v)}
                      />
                      {showDefault && <span className="small cl-muted text-nowrap">Default {usd.format(Number(defaultBonus(row.target)))}</span>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!data.rows.length && (
              <tr>
                <td colSpan={7} className="text-center text-muted py-4">No team lead, management or admin users found.</td>
              </tr>
            )}
          </tbody>
          {!!data.rows.length && (
            <tfoot>
              <tr className="billing-total">
                <td colSpan={5} className="text-end">Team Lead Total</td>
                <td>{usd.format(sum("target"))}</td>
                <td>{usd.format(sum("bonus"))}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </StickyTableWrap>
      </fieldset>
    </>
  );
}

export default function ManageTargetsPage() {
  const { user } = useAuth();
  const readOnly = isReviewer(user);
  const [month, setMonthState] = useState(currentMonth);
  const dirtyRef = useRef(0);

  function setMonth(next) {
    if (!next || next === month) return;
    if (dirtyRef.current && !window.confirm(`You have unsaved changes for ${monthLabel(month)}. Discard them?`)) return;
    setMonthState(next);
  }

  const { data, isError } = useQuery({
    queryKey: ["targets", month],
    queryFn: () => api.get(`/targets/${month}`),
    // Edits live in TargetForm's state; a background refetch would just be ignored.
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  });

  return (
    <AppLayout allow={["admin"]}>
      <PageHero
        theme="emerald"
        icon="bi-bullseye"
        title={readOnly ? "Targets & Bonus" : "Set Targets & Bonus"}
        meta={readOnly ? "Each team lead, management and admin user's monthly target and bonus" : "Set each team lead, management and admin user's monthly target and bonus. The bonus defaults to 35/30 of the target and can be changed. A management or admin user on Auto gets the sum of their linked users. For an admin on Auto, choose those management users and team leads in their row."}
        right={
          <a href="/targets" className="btn btn-light btn-sm">
            <i className="bi bi-arrow-left me-1" /> Back to Target
          </a>
        }
      />

      <div className="filter-bar">
        <div className="row g-3 align-items-center">
          <div className="col-md-5 col-xl-4">
            <div className="billing-field-box billing-project-box">
              <label className="billing-field-label" htmlFor="target-month">
                <i className="bi bi-calendar-month" /> Month
              </label>
              <div className="input-group">
                <button className="btn btn-outline-secondary" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
                  <i className="bi bi-chevron-left" />
                </button>
                <input id="target-month" type="month" className="form-control" value={month} onChange={(e) => setMonth(e.target.value)} />
                <button className="btn btn-outline-secondary" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
                  <i className="bi bi-chevron-right" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {data ? (
        <TargetForm key={month} data={data} dirtyRef={dirtyRef} readOnly={readOnly} />
      ) : isError ? (
        <div className="text-center text-danger py-4">Failed to load targets.</div>
      ) : (
        <SkeletonBlock rows={5} />
      )}
    </AppLayout>
  );
}
