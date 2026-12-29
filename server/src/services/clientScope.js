/**
 * What a client-role user may see. Their account is linked to one client
 * (User.clientName, a Client master-list name); everything in the client portal
 * (routes/clientPortal.js) is narrowed to that client here, so a row that isn't
 * theirs never reaches the portal:
 *
 * - Projects: those whose Project.client is this client. A project that only
 *   exists as a name on submissions (no Project doc, or one with no client)
 *   counts only when every submission under it is this client's.
 * - Submissions: those in these projects that are also recorded under this
 *   client (or under none). A submission recorded under another client name is
 *   left out even when its project is theirs.
 * - RFIs / Change Orders: those on these projects, unless every submission they
 *   are linked to was left out by the rule above.
 */
const mongoose = require("mongoose");
const { Project, Record, CompletedLog, Rfi, ChangeOrder } = require("../models");
const { completedLogToRow } = require("./recordVisibility");

const norm = (s) => String(s || "").trim().toLowerCase();

/** Case-insensitive, whitespace-tolerant exact match on a stored name. */
function nameRegex(name) {
  return new RegExp(`^\\s*${String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
}

/** This client's projects: [{ name, doc }] — `doc` is null for a submission-only project. */
async function loadClientProjects(clientName) {
  if (!norm(clientName)) return [];
  const re = nameRegex(clientName);
  const [docs, liveNames, loggedNames] = await Promise.all([
    Project.find({ client: re }).sort({ name: 1 }).lean(),
    Record.distinct("project", { client: re }),
    CompletedLog.distinct("project", { client: re }),
  ]);
  const projects = docs.map((doc) => ({ name: doc.name, doc }));
  const known = new Set(docs.map((d) => d.name));
  const extra = [...new Set([...liveNames, ...loggedNames])].filter((n) => n && !known.has(n));
  if (extra.length) {
    const others = { project: { $in: extra }, client: { $not: re, $nin: ["", null] } };
    const [owned, sharedLive, sharedLogged] = await Promise.all([
      Project.find({ name: { $in: extra } }).lean(),
      Record.distinct("project", others),
      CompletedLog.distinct("project", others),
    ]);
    const docByName = new Map(owned.map((p) => [p.name, p]));
    const shared = new Set([...sharedLive, ...sharedLogged]);
    for (const name of extra) {
      const doc = docByName.get(name) || null;
      if (norm(doc?.client) || shared.has(name)) continue; // another client's project
      projects.push({ name, doc });
    }
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

/** Predicate over linked submission ids (legacyIds) — false only when every one that
 * still exists is hidden from this client. No links, or only deleted ones, passes. */
function linksVisible(rows, isOwnRow) {
  const own = new Map();
  for (const r of rows) own.set(r.legacyId, own.get(r.legacyId) || isOwnRow(r));
  return (ids) => {
    const known = (ids || []).filter((id) => own.has(id));
    return !known.length || known.some((id) => own.get(id));
  };
}

/** Everything the portal shows, as raw docs: { projects, submissions, rfis, changeOrders },
 * plus `logged`, their Completed Log entries. A submission is `archived` when only the log has it. */
async function loadClientData(clientName) {
  const projects = await loadClientProjects(clientName);
  const names = projects.map((p) => p.name);
  if (!names.length) return { projects, submissions: [], logged: [], rfis: [], changeOrders: [] };

  const [live, logged, rfis, changeOrders] = await Promise.all([
    Record.find({ project: { $in: names } }).lean(),
    CompletedLog.find({ project: { $in: names } }).lean(),
    Rfi.find({ project: { $in: names } }).lean(),
    ChangeOrder.find({ project: { $in: names } }).lean(),
  ]);
  const isOwnRow = (r) => !norm(r.client) || norm(r.client) === norm(clientName);
  const liveIds = new Set(live.map((r) => r.legacyId));
  // Completed submissions whose live record is gone survive only in the Completed Log.
  const rows = [...live, ...logged.filter((e) => !liveIds.has(e.recordId)).map(completedLogToRow)];
  const visible = linksVisible(rows, isOwnRow);
  return {
    projects,
    submissions: rows.filter(isOwnRow),
    logged: logged.filter(isOwnRow),
    rfis: rfis.filter((r) => isClientFacingRfi(r) && visible(r.linkedSubmissionIds)),
    changeOrders: changeOrders.filter((co) =>
      isClientFacingCo(co) && visible([...(co.linkedSubmissionIds || []), ...(co.sourceRecordId != null ? [co.sourceRecordId] : [])])
    ),
  };
}

/** An RFI that has actually gone out to the client — the same set the customer Weekly Status
 * report lists (weeklyStatusExport.js): admin-approved, External, not a Connection Design Query. */
function isClientFacingRfi(rfi) {
  return rfi.approvalStatus !== "Pending" && rfi.scope !== "Internal" && rfi.type !== "Connection Design Query";
}

/** Internally rejected and voided COs never go to the client (same rule as the Weekly Status report). */
function isClientFacingCo(co) {
  return co.approval !== "Rejected" && !co.voided;
}

/** One RFI by id when this client may see it, else null: { rfi, hiddenIds } — hiddenIds
 * are its linked submissions recorded under another client. */
async function findClientRfi(clientName, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const rfi = await Rfi.findById(id).lean();
  if (!rfi || !isClientFacingRfi(rfi)) return null;
  const projects = await loadClientProjects(clientName);
  if (!projects.some((p) => p.name === rfi.project)) return null;
  const ids = rfi.linkedSubmissionIds || [];
  let hiddenIds = new Set();
  if (ids.length) {
    const [live, logged] = await Promise.all([
      Record.find({ legacyId: { $in: ids } }).select("legacyId client").lean(),
      CompletedLog.find({ recordId: { $in: ids } }).select("recordId client").lean(),
    ]);
    const liveIds = new Set(live.map((r) => r.legacyId));
    const rows = [...live, ...logged.filter((e) => !liveIds.has(e.recordId)).map((e) => ({ legacyId: e.recordId, client: e.client }))];
    const isOwnRow = (r) => !norm(r.client) || norm(r.client) === norm(clientName);
    if (!linksVisible(rows, isOwnRow)(ids)) return null;
    hiddenIds = new Set(rows.filter((r) => !isOwnRow(r)).map((r) => r.legacyId));
  }
  return { rfi, hiddenIds };
}

module.exports = { isClientFacingRfi, loadClientData, findClientRfi, loadClientProjects };
