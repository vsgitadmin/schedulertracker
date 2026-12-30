/**
 * "Linked OFA(s)" rules: which submissions a follow-up can link to, and when it must. Used by routes/records.js and routes/completedLog.js.
 */
const { Record, CompletedLog } = require("../models");
const { rowToRecord, completedLogToRow } = require("./recordVisibility");

// Mirrors FAB_TYPES in client/src/lib/projectLifecycle.js.
const FAB_TYPES = new Set(["FAB", "FIELD USE", "REVISION"]);
const isFabType = (submissionType) => FAB_TYPES.has(String(submissionType || "").trim().toUpperCase());

const OFA_TYPE_RE = /^\s*OFA\s*$/i;
// Submissions a follow-up can link to (Linked OFA(s)): an OFA, or a Reapproval
// (which itself follows up on an OFA, and a FAB may follow up on it in turn).
const LINKABLE_TYPE_RE = /^\s*(OFA|REAPPROVAL)\s*$/i;

/**
 * Every completed OFA / Reapproval submission on `project` — live Records plus
 * Completed Log entries that no longer have one — shaped by rowToRecord, oldest
 * first. Only these can be linked from a follow-up submission. Deliberately
 * not role-scoped (unlike loadRecords): which OFA a follow-up submission
 * belongs to shouldn't depend on which team raised that OFA.
 */
async function loadProjectOfas(project) {
  if (!project) return [];
  const live = await Record.find({ project, submissionType: LINKABLE_TYPE_RE }).lean();
  const archived = await CompletedLog.find({ project, submissionType: LINKABLE_TYPE_RE, recordId: { $ne: null } }).lean();
  let rows = live;
  if (archived.length) {
    const stillLive = new Set(
      (await Record.find({ legacyId: { $in: archived.map((e) => e.recordId) } }).select("legacyId").lean()).map((r) => r.legacyId)
    );
    rows = [...live, ...archived.filter((e) => !stillLive.has(e.recordId)).map(completedLogToRow)];
  }
  rows.sort((a, b) => (a.subDate ? new Date(a.subDate).getTime() : 0) - (b.subDate ? new Date(b.subDate).getTime() : 0));
  return rows.map(rowToRecord).filter((r) => r.tag.startsWith("completed")); // completed / completed_overdue
}

/** linked_ofa_ids arrives as a JSON array string (FormData), a comma list, or
 * an array (an existing record's stored value) — normalized to unique ids. */
function parseLinkedOfaIds(raw) {
  let list = raw;
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) return [];
    try {
      list = s.startsWith("[") ? JSON.parse(s) : s.split(",");
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const ids = list.map((v) => parseInt(String(v).trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(ids)];
}

/** Keeps only ids that are actually completed OFAs / Reapprovals of `project`
 * (and not the record itself); an OFA submission never links to anything. */
async function resolveLinkedOfaIds(raw, project, submissionType, selfId = null) {
  if (OFA_TYPE_RE.test(submissionType || "")) return [];
  const ids = parseLinkedOfaIds(raw);
  if (!ids.length) return [];
  const allowed = new Set((await loadProjectOfas(project)).map((r) => Number(r.id)));
  return ids.filter((id) => allowed.has(id) && id !== selfId);
}

/** "Direct Fab" (fabricated without an OFA) only applies to type FAB. `raw` is a boolean or FormData text. */
const resolveDirectFab = (raw, submissionType) =>
  String(submissionType || "").trim().toUpperCase() === "FAB" && String(raw ?? "").trim().toLowerCase() === "true";

const LINK_REQUIRED_ERROR = "Link at least one completed OFA or Reapproval of this project.";

/**
 * Error text when a submission's OFA links aren't allowed, else null:
 * - a new non-OFA submission needs at least one OFA / Reapproval linked, unless its date is tentative
 *   or it is a Direct Fab;
 * - each one linked to a FAB-group submission must have its BFA received, tentative or not.
 *
 * `before` is the stored submission on an edit. Replacing its tentative date by a real one, or
 * it no longer being a Direct Fab, is checked like a new submission. Otherwise only FAB-group ones are: links already there are left
 * alone, and one saved without any link before this rule can still be edited.
 *
 * `requestedIds` are the ids asked for, `linkedOfaIds` those still valid (resolveLinkedOfaIds):
 * a stored link whose OFA was since reopened drops out without blocking the edit.
 */
async function ofaLinkError({ project, submissionType, tentativeDate, directFab = false, requestedIds, linkedOfaIds, before = null }) {
  if (OFA_TYPE_RE.test(submissionType || "")) return null;
  const isNew = !before || (!!before.tentativeDate && !tentativeDate) || (!!before.directFab && !directFab);
  const wasFab = !isNew && isFabType(before.submissionType);
  const settled = wasFab ? (before.linkedOfaIds || []).map(Number) : [];
  if (!linkedOfaIds.length) {
    if (tentativeDate || directFab) return null;
    if (isNew) return LINK_REQUIRED_ERROR;
    if (!isFabType(submissionType)) return null;
    const nothingToKeep = wasFab && !settled.length && !requestedIds.length;
    const droppedOut = requestedIds.some((id) => settled.includes(id));
    return nothingToKeep || droppedOut ? null : LINK_REQUIRED_ERROR;
  }
  if (!isFabType(submissionType)) return null;
  const toCheck = linkedOfaIds.filter((id) => !settled.includes(id));
  if (!toCheck.length) return null;
  const received = new Set((await loadProjectOfas(project)).filter((r) => r.bfa_received_date).map((r) => Number(r.id)));
  const missing = toCheck.filter((id) => !received.has(id));
  if (!missing.length) return null;
  return `BFA is not marked received on ${missing.map((id) => `#${id}`).join(", ")}. Enter its BFA Received Date first.`;
}

module.exports = { LINKABLE_TYPE_RE, FAB_TYPES, loadProjectOfas, parseLinkedOfaIds, resolveLinkedOfaIds, resolveDirectFab, ofaLinkError };
