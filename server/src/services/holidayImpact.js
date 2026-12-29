/**
 * Which submissions a Zonal Holiday puts "team on leave". A Zonal Holiday names the departments
 * and Zonal Teams (Department kind "zonal") off that day; users are linked to one of each
 * (User.department, User.zonalTeam).
 * A submission's team is on leave when its team lead (Record.team) or its creator is one of
 * those users. Used by the Holiday Calendar (routes/holidays.js) and the client's holiday
 * notice (GET /client-portal/holiday-alerts).
 */
const { User } = require("../models");
const { teamMatch } = require("./recordVisibility");

const ZONAL = "Zonal Holiday";

/** Holiday _id → Set of lowercased usernames on leave, for each Zonal Holiday that names departments or zonal teams. */
async function membersOnLeaveByHoliday(holidays) {
  const zonal = holidays.filter((h) => h.type === ZONAL && (h.zonalTeams?.length || h.departments?.length));
  const out = new Map();
  if (!zonal.length) return out;
  const idsOf = (h) => [...(h.zonalTeams || []), ...(h.departments || [])].map(String);
  const allIds = [...new Set(zonal.flatMap(idsOf))];
  const users = await User.find({ $or: [{ zonalTeam: { $in: allIds } }, { department: { $in: allIds } }] }).select("username zonalTeam department").lean();
  for (const h of zonal) {
    const ids = new Set(idsOf(h));
    out.set(String(h._id), new Set(users.filter((u) => ids.has(String(u.zonalTeam)) || ids.has(String(u.department))).map((u) => u.username.toLowerCase())));
  }
  return out;
}

/** True when the submission's team lead (`team`) or creator is among `members` (lowercased usernames). */
function isTeamOnLeave(members, team, createdBy) {
  if (!members?.size) return false;
  const t = String(team || "").toLowerCase();
  const cb = String(createdBy || "").toLowerCase();
  for (const m of members) if (cb === m || teamMatch(t, m)) return true;
  return false;
}

module.exports = { membersOnLeaveByHoliday, isTeamOnLeave, ZONAL };
