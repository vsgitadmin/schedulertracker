/**
 * The Holiday Calendar's info button (GET /holidays/:id/projects): the teams on a holiday, each with
 * the projects (jobs) that have a submission due on or after that day. A submission belongs to the team of its team lead
 * (Record.team), or when the lead isn't linked to one, of whoever created it; users are linked to a
 * department / zonal team on the Users page.
 */
const { User, Holiday } = require("../models");
const { teamMatch, loadRecords } = require("./recordVisibility");
const { loadTeams, teamsOfHoliday } = require("./holidayTeams");
const { loadClientData } = require("./clientScope");
const statusEngine = require("./statusEngine");

const lower = (s) => String(s || "").trim().toLowerCase();

/** (team, createdBy) of a submission → its team from loadTeams(), or null. */
async function teamFinder(teams) {
  const users = await User.find({ $or: [{ zonalTeam: { $ne: null } }, { department: { $ne: null } }] })
    .select("username zonalTeam department")
    .lean();
  const teamOfUser = (u) => teams.find((t) => t.ids.has(String(u.zonalTeam))) || teams.find((t) => t.ids.has(String(u.department))) || null;
  const linked = users.map((u) => ({ name: lower(u.username), team: teamOfUser(u) })).filter((u) => u.team);
  return (team, createdBy) =>
    (linked.find((u) => teamMatch(lower(team), u.name)) || linked.find((u) => u.name === lower(createdBy)))?.team || null;
}

/** The project names of `rows` ({ project }), each once, sorted. */
function projectNames(rows) {
  return [...new Set(rows.map((r) => r.project).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/**
 * `holidays`: the holiday, plus for a client the others shown as the same row (same date and name).
 * `rows`: the submissions due on or after that day this user may see, as { project, team, createdBy }.
 * Returns { teams: [{ name, department, projects }], unassigned: projects }, projects being names. Projects of a team that isn't on this
 * holiday are left out; `unassigned` are those whose team isn't known. `forClient`: only zonal teams are
 * named and departments stay hidden, so a department without a zonal team counts as unassigned.
 */
async function projectsByTeam(holidays, rows, forClient) {
  const all = await loadTeams();
  const off = all.filter((t) => holidays.some((h) => teamsOfHoliday(h, [t]).length));
  const findTeam = await teamFinder(all);
  const named = (t) => !forClient || t.isZonal;
  const byTeam = new Map(off.filter(named).map((t) => [t, []]));
  const unassigned = [];
  for (const row of rows) {
    const team = findTeam(row.team, row.createdBy);
    if (byTeam.has(team)) byTeam.get(team).push(row);
    else if (!team || off.includes(team)) unassigned.push(row);
  }
  return {
    teams: [...byTeam].map(([t, list]) => ({ name: t.name, department: forClient ? "" : t.department, projects: projectNames(list) })),
    unassigned: projectNames(unassigned),
  };
}

/** The submissions due on or after `date` ("YYYY-MM-DD") on this client login's projects. `viewer`: { clientName, email }. */
async function clientRowsDueFrom(viewer, date) {
  const { submissions } = await loadClientData(viewer);
  return submissions.filter((r) => statusEngine.fmtDateOnlyISO(r.dueDate) >= date);
}

/** The submissions due on or after `date` that this staff user may see (same rules as the Records page). */
async function staffRowsDueFrom({ username, role }, date) {
  const records = await loadRecords(username, role, null, { includeAllCompleted: true });
  return records.filter((r) => r.due_date_raw >= date).map((r) => ({ project: r.project, team: r.team, createdBy: r.created_by }));
}

/**
 * The holidays on `dates` ("YYYY-MM-DD") that a submission's team has: [{ date, name, type }]. A holiday for
 * everyone always counts; one for some departments / zonal teams only when the team user is linked to one of them.
 */
async function holidaysForTeam(team, dates) {
  const holidays = await Holiday.find({ date: { $in: dates } }).sort({ date: 1, name: 1 }).lean();
  if (!holidays.length) return [];
  const teams = await loadTeams();
  const mine = (await teamFinder(teams))(team, "");
  const isForEveryone = (h) => !h.type || h.type === "General Holiday" || !(h.departments?.length || h.zonalTeams?.length);
  return holidays
    .filter((h) => isForEveryone(h) || (mine && teamsOfHoliday(h, [mine]).length))
    .map((h) => ({ date: h.date, name: h.name, type: h.type || "General Holiday" }));
}

module.exports = { holidaysForTeam, projectsByTeam, clientRowsDueFrom, staffRowsDueFrom };
