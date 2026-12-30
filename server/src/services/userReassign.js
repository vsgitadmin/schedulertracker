const { Record, CompletedLog, ChangeOrder, Project, User } = require("../models");
const { runAtomic } = require("./renameCascade");
const { getCustomTeams } = require("./settingsService");

/**
 * Records, completed-log rows and change orders belong to a user by name: their `team`
 * is the user's username (optionally followed by " ..." or "(...)" — see
 * recordVisibility.teamMatch) and/or `createdBy` is. Deleting or renaming the user
 * leaves those names behind, so the rows drop out of everyone's dashboards. These
 * helpers count what a user owns and move it all to another name — another user on
 * delete (routes/users.js DELETE), or the user's new username on rename (PUT).
 */
const OWNED_MODELS = [
  { key: "records", model: Record },
  { key: "completed_log", model: CompletedLog },
  { key: "change_orders", model: ChangeOrder },
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Same rule as recordVisibility.teamMatch, case-insensitive.
const teamRegex = (name) => new RegExp(`^${esc(name)}($|[( ])`, "i");
const nameRegex = (name) => new RegExp(`^${esc(name)}$`, "i");
const ownedFilter = (username) => ({ $or: [{ team: teamRegex(username) }, { createdBy: nameRegex(username) }] });

/**
 * Longer names that start with `username` — other users and Settings > Teams names (e.g.
 * "John Smith" for "John"). A team like "John Smith (Steel)" matches "John" by prefix but
 * is theirs, not John's, so it's never moved. `alsoExclude` are names that aren't "others"
 * here (the rename's new username, which is already saved on the user).
 */
async function longerNames(username, alsoExclude = []) {
  const lower = username.toLowerCase();
  const skip = new Set([lower, ...alsoExclude.map((n) => n.toLowerCase())]);
  const users = (await User.find({ username: teamRegex(username) }).select("username").lean()).map((u) => u.username);
  return [...users, ...(await getCustomTeams())].filter((n) => {
    const l = String(n || "").trim().toLowerCase();
    return l.length > lower.length && !skip.has(l) && l.startsWith(lower);
  });
}

/** The `$set` that moves one row from `fromUser` to `toUser` (empty when nothing of it is theirs). */
function rowUpdate(row, fromUser, toUser, others) {
  const set = {};
  const team = row.team || "";
  if (teamRegex(fromUser).test(team) && !others.some((n) => teamRegex(n).test(team))) {
    set.team = toUser + team.slice(fromUser.length);
  }
  if (nameRegex(fromUser).test(row.createdBy || "")) set.createdBy = toUser;
  return set;
}

/** { records, completed_log, change_orders } — how many rows each collection has for this user. */
async function countOwned(username) {
  const others = await longerNames(username);
  const counts = {};
  for (const { key, model } of OWNED_MODELS) {
    const rows = await model.find(ownedFilter(username)).select("team createdBy").lean();
    counts[key] = rows.filter((r) => Object.keys(rowUpdate(r, username, username, others)).length).length;
  }
  return counts;
}

/**
 * Rewrites `team` and `createdBy` from `fromUser` to `toUser` in every owned collection.
 * A team like "old (Steel)" keeps its suffix and becomes "new (Steel)". Projects assigned to
 * `fromUser` move too (not counted). All or nothing
 * where the database supports transactions (see renameCascade.runAtomic); otherwise
 * re-running the same move finishes a half-done one. Returns modified counts.
 */
async function reassignOwned(fromUser, toUser) {
  const others = await longerNames(fromUser, [toUser]);
  return runAtomic(async (session) => {
    const counts = {};
    for (const { key, model } of OWNED_MODELS) {
      const rows = await model.find(ownedFilter(fromUser)).select("team createdBy").session(session || null).lean();
      const ops = rows
        .map((r) => ({ r, set: rowUpdate(r, fromUser, toUser, others) }))
        .filter(({ set }) => Object.keys(set).length)
        .map(({ r, set }) => ({ updateOne: { filter: { _id: r._id }, update: { $set: set } } }));
      counts[key] = ops.length ? (await model.bulkWrite(ops, { session })).modifiedCount : 0;
    }
    await Project.updateMany({ team: nameRegex(fromUser) }, { $set: { team: toUser } }, { session });
    return counts;
  });
}

module.exports = { countOwned, reassignOwned };
