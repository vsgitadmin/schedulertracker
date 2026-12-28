const { Project, Record, CompletedLog } = require("../models");
const { BILLING_STAGES, isChangeOrderSteelType } = require("../utils/billingStages");

/**
 * Stored per-submission billing amount — the same figure the Percentage &
 * Amount page shows: the project's stage amount (Project.ifaAmount for
 * IFA types, ifcAmount for IFC types) × the submission's percentage / 100,
 * to the cent. Saved on both Record and its CompletedLog snapshot as
 * `billingStage` ("ifa" | "ifc" | "co" | "") and `billingAmount` (null when
 * it can't be priced: CO-type submission, type in neither stage, or no stage
 * amount set on the project).
 *
 * Recomputed whenever an input changes — a percentage or type edit, or the
 * project's IFA/IFC amounts (callers below) — and backfilled for every
 * project at server start.
 */

function stageOf(submissionType, steelType) {
  if (isChangeOrderSteelType(steelType)) return "co";
  const t = String(submissionType || "").trim().toUpperCase();
  return Object.keys(BILLING_STAGES).find((s) => BILLING_STAGES[s].includes(t)) ?? "";
}

function computeBilling(doc, project) {
  const stage = stageOf(doc.submissionType, doc.steelType);
  if (stage !== "ifa" && stage !== "ifc") return { billingStage: stage, billingAmount: null };
  const stageAmount = Number(stage === "ifa" ? project?.ifaAmount : project?.ifcAmount) || 0;
  if (stageAmount <= 0) return { billingStage: stage, billingAmount: null };
  return { billingStage: stage, billingAmount: Math.round(stageAmount * (Number(doc.percentage) || 0)) / 100 };
}

const FIELDS = "project submissionType steelType percentage billingStage billingAmount";

async function writeChanged(Model, docs, projectByName) {
  const ops = [];
  for (const d of docs) {
    const next = computeBilling(d, projectByName.get(d.project));
    if (d.billingStage === next.billingStage && (d.billingAmount ?? null) === next.billingAmount) continue;
    ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: next } } });
  }
  if (ops.length) await Model.bulkWrite(ops, { ordered: false });
  return ops.length;
}

/** Recomputes stored amounts for the given project names (all projects when omitted). */
async function recomputeAmounts(projectNames) {
  const names = projectNames ? [...new Set(projectNames.filter(Boolean))] : null;
  if (names && !names.length) return 0;
  const filter = names ? { project: { $in: names } } : {};
  const [projects, records, entries] = await Promise.all([
    Project.find(names ? { name: { $in: names } } : {}).select("name ifaAmount ifcAmount").lean(),
    Record.find(filter).select(FIELDS).lean(),
    CompletedLog.find(filter).select(FIELDS).lean(),
  ]);
  const byName = new Map(projects.map((p) => [p.name, p]));
  return (await writeChanged(Record, records, byName)) + (await writeChanged(CompletedLog, entries, byName));
}

/** Fire-and-forget wrapper for routes — a failure is logged, never fails the request. */
function refreshAmounts(...projectNames) {
  return recomputeAmounts(projectNames.flat()).catch((e) => console.error("[BILLING AMOUNTS]", e.message));
}

module.exports = { computeBilling, recomputeAmounts, refreshAmounts };
