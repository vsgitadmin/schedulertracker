const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { Holiday, Department, Settings, User } = require("../models");
const { HOLIDAY_TYPES } = require("../models/Holiday");
const { requireAuth, requireRole, viewerOf } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const { loadRecords } = require("../services/recordVisibility");
const { membersOnLeaveByHoliday, isTeamOnLeave } = require("../services/holidayImpact");
const { loadTeams, teamsOfHoliday, clientTeamNames } = require("../services/holidayTeams");
const { holidaysForTeam, projectsByTeam, clientRowsDueFrom, staffRowsDueFrom } = require("../services/holidayProjects");
const { DEFAULT_MESSAGES, getHolidayMessages, parseHolidayMessages } = require("../services/holidayMessages");

const router = createSafeRouter();

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const GENERAL = "General Holiday";

/** Staff view of a holiday. `applies_to` lists who it is for by name: everyone on a General Holiday,
 * otherwise its linked departments / zonal teams, with a linked pair named once (`labelById`, see linkLabels). */
function toClient(h, labelById) {
  const type = h.type || GENERAL;
  const known = (ids) => (type === GENERAL ? [] : (ids || []).map(String).filter((id) => labelById.has(id)));
  const departmentIds = known(h.departments);
  const zonalTeamIds = known(h.zonalTeams);
  const appliesTo = type === GENERAL ? ["All departments"] : [...new Set([...departmentIds, ...zonalTeamIds].map((id) => labelById.get(id)))];
  return { _id: String(h._id), date: h.date, day: h.day, name: h.name, type, department_ids: departmentIds, zonal_team_ids: zonalTeamIds, applies_to: appliesTo };
}

/** _id → label for every department and zonal team. A department and the zonal team linked to it
 * share one label, "Department (Zonal Team)". */
async function linkLabels() {
  const all = await Department.find({}).select("name kind department").lean();
  const labels = new Map(all.map((d) => [String(d._id), d.name]));
  for (const z of all) {
    const dept = z.kind === "zonal" && z.department && all.find((d) => String(d._id) === String(z.department));
    if (!dept) continue;
    const label = `${dept.name} (${z.name})`;
    labels.set(String(dept._id), label);
    labels.set(String(z._id), label);
  }
  return labels;
}

/** A submitted list of department / zonal team ids as ObjectIds, or null if any isn't an existing one of that kind. */
async function parseLinkIds(raw, kind) {
  const ids = [...new Set((Array.isArray(raw) ? raw : []).map(String))];
  if (ids.some((id) => !mongoose.isValidObjectId(id))) return null;
  // Departments saved before `kind` existed have none.
  const kindFilter = kind === "zonal" ? "zonal" : { $ne: "zonal" };
  if (ids.length && (await Department.countDocuments({ _id: { $in: ids }, kind: kindFilter })) !== ids.length) return null;
  return ids.map((id) => new mongoose.Types.ObjectId(id));
}

/** Validates the body; returns { error } or { date, day, name, type, departments, zonalTeams }. Day defaults to the date's weekday.
 * department_ids and zonal_team_ids (both optional) must be existing ones; a General Holiday is for everyone, so it keeps none. */
async function parseBody(body) {
  const date = String(body.date || "").trim();
  const name = String(body.name || "").trim();
  let day = String(body.day || "").trim();
  const type = String(body.type || "").trim();
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!d || d.getUTCDate() !== +m[3] || d.getUTCMonth() !== +m[2] - 1) return { error: "A valid date is required." };
  if (!name) return { error: "Holiday name is required." };
  if (!HOLIDAY_TYPES.includes(type)) return { error: `Leave type must be one of: ${HOLIDAY_TYPES.join(", ")}.` };
  if (!day) day = DAYS[d.getUTCDay()];
  if (type === GENERAL) return { date, day, name, type, departments: [], zonalTeams: [] };
  const departments = await parseLinkIds(body.department_ids, "department");
  if (!departments) return { error: "Selected department no longer exists." };
  const zonalTeams = await parseLinkIds(body.zonal_team_ids, "zonal");
  if (!zonalTeams) return { error: "Selected zonal team no longer exists." };
  return { date, day, name, type, departments, zonalTeams };
}

/**
 * A holiday that `p` (from parseBody) would duplicate: same date and leave type, for at least one
 * of the same departments / zonal teams. None selected means everyone. Different leave types, or
 * different departments, can share a date.
 */
async function findClash(p, exceptId = null) {
  const idsOf = (h) => [...(h.departments || []), ...(h.zonalTeams || [])].map(String);
  const mine = idsOf(p);
  const sameDay = await Holiday.find({ _id: { $ne: exceptId }, date: p.date, type: p.type }).lean();
  return sameDay.find((h) => {
    const theirs = idsOf(h);
    return p.type === GENERAL || !mine.length || !theirs.length || mine.some((id) => theirs.includes(id));
  });
}

const clashError = (clash) =>
  `${clash.type} '${clash.name}' already exists on ${clash.date}${clash.type === GENERAL ? "" : " for the same department(s)"}.`;

/** Staff only: the submissions due on each of these holidays that this user may see (same role/team
 * rules as the Records page, completed ones included), for the project page's holiday badge
 * (client hooks/useHolidayFlags.js). Map of holiday _id → rows. team_on_leave is true when that
 * Zonal Holiday puts the submission's team on leave (services/holidayImpact.js). */
async function submissionsByHoliday(req, holidays) {
  const byDate = new Map();
  for (const h of holidays) byDate.set(h.date, [...(byDate.get(h.date) || []), String(h._id)]);
  const out = new Map();
  if (!byDate.size) return out;
  const { username, role } = viewerOf(req);
  const records = await loadRecords(username, role, null, { includeAllCompleted: true });
  const onLeave = await membersOnLeaveByHoliday(holidays);
  for (const r of records) {
    if (!byDate.has(r.due_date_raw)) continue;
    for (const id of byDate.get(r.due_date_raw)) {
      if (!out.has(id)) out.set(id, []);
      out.get(id).push({ id: r.id, team_on_leave: isTeamOnLeave(onLeave.get(id), r.team, r.created_by) });
    }
  }
  return out;
}

/** Clients don't see leave types or departments, so holidays that share a date and name would look
 * like repeats: merge them into one row for all of their teams. `teamNames`: every team, in order. */
function mergeForClient(rows, teamNames) {
  const merged = new Map();
  for (const row of rows) {
    const key = `${row.date}|${row.name.toLowerCase()}`;
    const first = merged.get(key);
    if (first) first.teams = teamNames.filter((t) => first.teams.includes(t) || row.teams.includes(t));
    else merged.set(key, row);
  }
  return [...merged.values()];
}

/** GET /api/holidays?year=2026 — any signed-in user (clients included). Sorted by date,
 * each with the `teams` it is for (services/holidayTeams.js): zonal team names for clients,
 * [{ id, name, department }] for staff. */
router.get("/", requireAuth, async (req, res) => {
  const year = String(req.query.year || "").trim();
  const filter = /^\d{4}$/.test(year) ? { date: { $regex: `^${year}-` } } : {};
  const [holidays, all] = await Promise.all([
    Holiday.find(filter).sort({ date: 1, name: 1, type: 1 }).lean(),
    Holiday.distinct("date"),
  ]);
  const years = [...new Set(all.map((d) => d.slice(0, 4)))].sort();
  const teams = await loadTeams();
  // Client logins don't get the leave type or department names (staff-only).
  if (req.session.role === "client") {
    const rows = holidays.map((h) => ({ _id: String(h._id), date: h.date, day: h.day, name: h.name, teams: clientTeamNames(h, teams) }));
    return res.json({ holidays: mergeForClient(rows, teams.map((t) => t.name)), years });
  }
  const [subs, labelById] = await Promise.all([submissionsByHoliday(req, holidays), linkLabels()]);
  res.json({
    holidays: holidays.map((h) => ({
      ...toClient(h, labelById),
      teams: teamsOfHoliday(h, teams).map((t) => ({ id: t.id, name: t.name, department: t.department })),
      submissions: subs.get(String(h._id)) || [],
    })),
    years,
  });
});

/** GET /api/holidays/messages — admin only: the client Holiday Notice's message template per leave type. */
router.get("/messages", requireRole("admin"), async (req, res) => {
  res.json({ messages: await getHolidayMessages(), defaults: DEFAULT_MESSAGES });
});

/** PUT /api/holidays/messages — admin only. Body: { messages: { [leave type]: template } }; blank = the default.
 * Must stay above PUT /:id. */
router.put("/messages", requireRole("admin"), async (req, res) => {
  const { error, messages } = parseHolidayMessages(req.body.messages);
  if (error) return res.status(400).json({ ok: false, error });
  await Settings.findByIdAndUpdate("app", { $set: { holidayMessages: messages } }, { upsert: true });
  writeLog("EDIT-HOLIDAY-MESSAGES", JSON.stringify(messages), req.session.username);
  res.json({ ok: true, message: "Holiday notice messages saved.", messages: await getHolidayMessages() });
});

/** GET /api/holidays/for-team?team=<team user>&dates=2026-12-25,2026-12-28 — staff: the holidays that team user has on
 * those dates, for the Add Record form's warning. */
router.get("/for-team", requireAuth, async (req, res) => {
  if (req.session.role === "client") return res.status(403).json({ ok: false, error: "Permission denied" });
  const team = String(req.query.team || "").trim();
  const dates = String(req.query.dates || "").split(",").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 5);
  res.json({ holidays: team && dates.length ? await holidaysForTeam(team, dates) : [] });
});

/** GET /api/holidays/:id/projects — any signed-in user: the teams on this holiday, each with the projects that
 * have a submission due on or after that day (services/holidayProjects.js). A client gets only its own projects. */
router.get("/:id/projects", requireAuth, async (req, res) => {
  const h = mongoose.isValidObjectId(req.params.id) ? await Holiday.findById(req.params.id).lean() : null;
  if (!h) return res.status(404).json({ ok: false, error: "Holiday not found." });
  if (req.session.role !== "client") {
    return res.json(await projectsByTeam([h], await staffRowsDueFrom(viewerOf(req), h.date), false));
  }
  const user = await User.findById(req.session.userId).select("role clientName").lean();
  const clientName = user?.role === "client" ? user.clientName : "";
  // The client's calendar shows these as one row (mergeForClient).
  const merged = (await Holiday.find({ date: h.date }).lean()).filter((x) => x.name.toLowerCase() === h.name.toLowerCase());
  res.json(await projectsByTeam(merged, clientName ? await clientRowsDueFrom(clientName, h.date) : [], true));
});

/** POST /api/holidays — admin only. Body: { date: "YYYY-MM-DD", day, name, type, department_ids, zonal_team_ids }. */
router.post("/", requireRole("admin"), async (req, res) => {
  const p = await parseBody(req.body);
  if (p.error) return res.status(400).json({ ok: false, error: p.error });
  const clash = await findClash(p);
  if (clash) return res.status(409).json({ ok: false, error: clashError(clash) });
  const h = await Holiday.create(p);
  writeLog("ADD-HOLIDAY", `${p.date} '${p.name}' (${p.type})`, req.session.username);
  res.json({ ok: true, message: `Holiday '${p.name}' added.`, holiday: toClient(h, await linkLabels()) });
});

/** PUT /api/holidays/:id — admin only. */
router.put("/:id", requireRole("admin"), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Holiday not found." });
  const p = await parseBody(req.body);
  if (p.error) return res.status(400).json({ ok: false, error: p.error });
  const h = await Holiday.findById(req.params.id);
  if (!h) return res.status(404).json({ ok: false, error: "Holiday not found." });
  const clash = await findClash(p, h._id);
  if (clash) return res.status(409).json({ ok: false, error: clashError(clash) });
  const before = `${h.date} '${h.name}'`;
  Object.assign(h, p);
  await h.save();
  writeLog("EDIT-HOLIDAY", `${before} → ${p.date} '${p.name}' (${p.type})`, req.session.username);
  res.json({ ok: true, message: `Holiday '${p.name}' updated.`, holiday: toClient(h, await linkLabels()) });
});

/** DELETE /api/holidays/:id — admin only. */
router.delete("/:id", requireRole("admin"), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Holiday not found." });
  const h = await Holiday.findByIdAndDelete(req.params.id);
  if (!h) return res.status(404).json({ ok: false, error: "Holiday not found." });
  writeLog("DEL-HOLIDAY", `${h.date} '${h.name}'`, req.session.username);
  res.json({ ok: true, message: `Holiday '${h.name}' deleted.` });
});

module.exports = router;
