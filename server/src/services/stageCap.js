const { Record, CompletedLog } = require("../models");
const { BILLING_STAGES, isChangeOrderSteelType } = require("../utils/billingStages");
const { displayPct } = require("../utils/percentage");

/**
 * A project's IFA and IFC submissions can't add up to more than 100% each. The
 * totals are counted the same way as the project's Billing Progress
 * (routes/projects.js billingProgressFrom): Completed Log entries plus live
 * not-completed Records, leaving out change-order submissions ("... - CO").
 */

const STAGE_LABEL = { ifa: "IFA", ifc: "IFC" };

/** "ifa" | "ifc" | null — null for change-order submissions and types in neither stage. */
function billedStage(submissionType, steelType) {
  if (isChangeOrderSteelType(steelType)) return null;
  const t = String(submissionType || "").trim().toUpperCase();
  return Object.keys(BILLING_STAGES).find((s) => BILLING_STAGES[s].includes(t)) || null;
}

/** The rows a project's stage totals are made of. `key` is "log:<entry _id>" or "rec:<legacyId>";
 * `recordId` is the submission's legacyId (null for a log entry with none). */
async function projectRows(project) {
  const fields = "submissionType steelType percentage";
  const [logged, live] = await Promise.all([
    CompletedLog.find({ project }).select(`recordId ${fields}`).lean(),
    Record.find({ project, status: { $not: /^COMPLETED/i } }).select(`legacyId ${fields}`).lean(),
  ]);
  const row = (key, recordId, d) => ({ key, recordId, submissionType: d.submissionType, steelType: d.steelType, percentage: d.percentage || 0 });
  return [
    ...logged.map((e) => row(`log:${e._id}`, e.recordId ?? null, e)),
    ...live.map((r) => row(`rec:${r.legacyId}`, r.legacyId, r)),
  ];
}

function stageTotals(rows) {
  const totals = { ifa: 0, ifc: 0 };
  for (const r of rows) {
    const stage = billedStage(r.submissionType, r.steelType);
    if (stage) totals[stage] += Number(r.percentage) || 0;
  }
  return totals;
}

/**
 * Error message when `edit` would take one of `project`'s stages over 100%, else null.
 * `edit(rows)` returns the rows as they'd be after the save. A stage that's already over
 * 100% (older data) only blocks a save that raises it further, so unrelated edits still work.
 * `own` (optional): the edited submission's new row, to say how much room it has left.
 */
async function stageCapError(project, edit, own = null) {
  if (!project) return null;
  const rows = await projectRows(project);
  const before = stageTotals(rows);
  const after = stageTotals(edit(rows));
  for (const stage of Object.keys(after)) {
    if (displayPct(after[stage]) <= 100 || displayPct(after[stage]) <= displayPct(before[stage])) continue;
    const label = STAGE_LABEL[stage];
    let msg = `${label} submissions on this project would total ${displayPct(after[stage])}% — the ${label} total can't go over 100%.`;
    if (own && billedStage(own.submissionType, own.steelType) === stage) {
      const left = Math.max(0, displayPct(100 - (after[stage] - (Number(own.percentage) || 0))));
      msg += ` ${left}% is left for this submission.`;
    }
    return msg;
  }
  return null;
}

/** Adding or editing one submission: every row of it (live and logged) replaced by its new values. */
function replaceSubmission(recordId, next, extraKeys = []) {
  return (rows) => [...rows.filter((r) => !(recordId != null && r.recordId === recordId) && !extraKeys.includes(r.key)), next];
}

module.exports = { stageCapError, replaceSubmission, billedStage };
