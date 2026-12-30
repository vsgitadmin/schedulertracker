/**
 * Ported verbatim from app.py's `_row_to_record()` + `load_records()`.
 * Fetches everything and filters in JS (exactly like the original did in
 * Python) rather than translating the role rules into Mongo query
 * operators — this keeps the fiddly string-matching logic (`_team_match`)
 * byte-for-byte identical and easy to audit against the source.
 */
const env = require("../config/env");
const { Record, CompletedLog } = require("../models");
const statusEngine = require("./statusEngine");
const { displayPct } = require("../utils/percentage");
const { isPercentageLocked, isFinanceLocked } = require("./billingLocks");
const {
  getLinkedTls,
  getManagementUsersForTeamlead,
  getAllTeamleadsInManagement,
} = require("./userHelpers");

function teamMatch(team, username) {
  return team === username || team.startsWith(username + "(") || team.startsWith(username + " ");
}

/** The user a stored team value ("tl", "tl (…)") refers to, from `usernames` — the closest match, so
 * "john smith" isn't taken for "john". A value matching nobody (e.g. a deleted user) is returned as is. */
function teamOwner(team, usernames) {
  const value = String(team || "").trim();
  const lower = value.toLowerCase();
  const matches = usernames.filter((u) => teamMatch(lower, u.toLowerCase()));
  return matches.sort((a, b) => b.length - a.length)[0] || value;
}

/** A Record/CompletedLog row belongs to a user when they created it or its team
 * is theirs. `usernameLower` must already be lowercased. */
function belongsTo(row, usernameLower) {
  const cb = (row.createdBy || "").toLowerCase();
  const t = (row.team || "").toLowerCase();
  return cb === usernameLower || teamMatch(t, usernameLower);
}

function rowToRecord(row) {
  const { status, tag } = statusEngine.rowStatus(row);
  return {
    id: String(row.legacyId),
    _id: String(row._id),
    project: row.project || "",
    submission_name: row.submissionName || "",
    client: row.client || "",
    submission_type: row.submissionType || "",
    steel_type: row.steelType || "",
    team: row.team || "",
    sub_date: statusEngine.fmtDate(row.subDate),
    sub_date_raw: statusEngine.fmtDateOnlyISO(row.subDate),
    due_date: statusEngine.fmtDate(row.dueDate),
    due_date_raw: statusEngine.fmtDateOnlyISO(row.dueDate),
    tentative_date: !!row.tentativeDate,
    remarks: row.remarks || "",
    transmittal_number: row.transmittalNumber || "",
    status,
    tag,
    created_at: statusEngine.fmtDateTime(row.createdAt),
    created_at_raw: row.createdAt || null,
    completed_at: row.completedAt ? new Date(row.completedAt).toISOString() : "",
    created_by: row.createdBy || "",
    qaqc: row.qaqc || "",
    back_comment: row.backComment || "",
    further_comment: row.furtherComment || "",
    billable: row.billable || "",
    invoice_released: row.invoiceReleased || "",
    percentage: displayPct(row.percentage),
    billing_locked: isPercentageLocked(row),
    finance_locked: isFinanceLocked(row),
    type_completed: !!row.typeCompleted,
    type_completed_at: row.typeCompletedAt ? new Date(row.typeCompletedAt).toISOString() : "",
    bfa_received_date: statusEngine.fmtDateOnlyISO(row.bfaReceivedDate),
    linked_ofa_ids: (row.linkedOfaIds || []).map(String),
    direct_fab: !!row.directFab,
    hold_text: row.hold ? row.hold.text || "" : "",
    hold_image: row.hold ? row.hold.imageFilename || "" : "",
    hold_ts: row.hold && row.hold.ts ? new Date(row.hold.ts).toISOString() : "",
    hold_user: row.hold ? row.hold.user || "" : "",
    archived: !!row.archived,
  };
}

function toDateOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * A CompletedLog entry shaped like a Record row, so it can run through the
 * same visibility rules and rowToRecord. Only used for entries whose live
 * Record no longer exists (deleted, or only ever imported into the log) —
 * `archived: true` marks it read-only for the client.
 */
function completedLogToRow(e) {
  const completedAt = toDateOrNull(e.completedAt);
  const dueDate = toDateOrNull(e.dueDate);
  const overdue = completedAt && dueDate && completedAt.getTime() > dueDate.getTime() + 86400000;
  return {
    _id: e._id,
    legacyId: e.recordId,
    project: e.project,
    submissionName: e.submissionName,
    client: e.client,
    submissionType: e.submissionType,
    steelType: e.steelType,
    team: e.team,
    subDate: toDateOrNull(e.subDate),
    dueDate,
    remarks: e.remarks,
    status: overdue ? "COMPLETED (OVERDUE)" : "COMPLETED",
    createdAt: toDateOrNull(e.createdAt),
    completedAt,
    createdBy: e.createdBy,
    qaqc: e.qaqc,
    percentage: e.percentage,
    billingLocked: e.billingLocked,
    billingFinanceUnlocked: e.billingFinanceUnlocked,
    billable: e.billable,
    invoiceReleased: e.invoiceReleased,
    tentativeDate: e.tentativeDate,
    transmittalNumber: e.transmittalNumber,
    bfaReceivedDate: e.bfaReceivedDate,
    linkedOfaIds: e.linkedOfaIds,
    directFab: e.directFab,
    archived: true,
  };
}

/**
 * @param {string} username
 * @param {string} role
 * @param {string[]|null} teamsFilter
 * @param {{ includeAllCompleted?: boolean }} [options] - includeAllCompleted skips the
 *   grace-period cutoff below, so every completed record for the caller's role/team
 *   still shows up regardless of how long ago it completed (used by the project detail
 *   page's Submission Details panel — see GET /api/records/by-project).
 * @param {string} [options.archivedProject] - also include this project's Completed Log
 *   entries that no longer have a live Record (see completedLogToRow), so a project
 *   whose submissions only survive in the log doesn't show up empty.
 * @param {boolean} [options.includeArchived] - same as archivedProject, but for every
 *   project's Completed Log entries (used by the Reports export's Completed Log checkbox).
 */
async function loadRecords(username = "", role = "admin", teamsFilter = null, options = {}) {
  const { includeAllCompleted = false, archivedProject = null, includeArchived = false } = options;
  const rawRows = await Record.find({}).sort({ subDate: 1, createdAt: 1 }).lean();
  if (includeArchived || archivedProject != null) {
    const liveIds = new Set(rawRows.map((r) => r.legacyId));
    const archived = await CompletedLog.find(includeArchived ? {} : { project: archivedProject }).lean();
    const extra = archived.filter((e) => !liveIds.has(e.recordId)).map(completedLogToRow);
    rawRows.push(...extra);
    rawRows.sort((a, b) => (a.subDate?.getTime() ?? 0) - (b.subDate?.getTime() ?? 0) || (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
  }

  const graceDays =
    role === "admin" || role === "qaqc" ? env.completedDaysGraceExtended : env.completedDaysGrace;
  const graceCutoff = new Date();
  graceCutoff.setUTCHours(0, 0, 0, 0);
  graceCutoff.setUTCDate(graceCutoff.getUTCDate() - graceDays);

  // Precompute expensive per-role lookups once instead of per-record.
  let linkedLower = null;
  let mgmtCross = null;
  let mgmtPeerTls = null;
  if (role === "user" || role === "coordinator" || role === "qaqc") {
    const linked = await getLinkedTls(username);
    linkedLower = linked.map((l) => l.toLowerCase());
  } else if (role === "team_lead") {
    mgmtCross = await getManagementUsersForTeamlead(username);
    mgmtPeerTls = {};
    for (const mu of mgmtCross) {
      mgmtPeerTls[mu] = (await getAllTeamleadsInManagement(mu)).map((p) => p.toLowerCase());
    }
  }

  const records = [];
  for (const row of rawRows) {
    const rec = rowToRecord(row);
    const tag = rec.tag;

    // Grace period: hide completed records older than the cutoff (never deleted).
    if (!includeAllCompleted && (tag === "completed" || tag === "completed_overdue")) {
      if (row.completedAt) {
        const caDate = new Date(row.completedAt);
        caDate.setUTCHours(0, 0, 0, 0);
        if (caDate.getTime() < graceCutoff.getTime()) continue;
      }
    }

    const teamLower = rec.team.toLowerCase();
    const cbLower = rec.created_by.toLowerCase();

    if (role === "user" || role === "coordinator" || role === "qaqc") {
      if (linkedLower.length) {
        const visible = linkedLower.some((l) => teamMatch(teamLower, l) || cbLower === l);
        if (!visible) continue;
      } else if (role === "user" || role === "coordinator") {
        continue;
      }
    } else if (role === "team_lead") {
      const unameLower = username.toLowerCase();
      const own = teamMatch(teamLower, unameLower) || cbLower === unameLower;
      if (!own) {
        let visible = false;
        for (const mu of mgmtCross) {
          const ml = mu.toLowerCase();
          if (teamMatch(teamLower, ml) || cbLower === ml) {
            visible = true;
            break;
          }
          if (mgmtPeerTls[mu].some((p) => teamMatch(teamLower, p))) {
            visible = true;
            break;
          }
        }
        if (!visible) continue;
      }
    }

    // Array.isArray (not just truthy+length) so an explicitly empty selection
    // — teamsFilter === [] — filters everything out instead of being treated
    // the same as "no filter requested" (teamsFilter === null).
    if (Array.isArray(teamsFilter) && ["management", "team_lead", "qaqc", "user", "coordinator"].includes(role)) {
      const tf = teamsFilter.map((t) => t.toLowerCase());
      if (!tf.includes(teamLower) && !tf.includes(cbLower)) continue;
    }

    records.push(rec);
  }

  return records;
}

module.exports = { loadRecords, rowToRecord, completedLogToRow, teamMatch, teamOwner, belongsTo };
