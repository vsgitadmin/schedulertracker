/**
 * The teams a holiday is for, as shown on the Holiday Calendar (routes/holidays.js) and in the
 * client's Holiday Notice: each Zonal Team, plus (staff only) each department that has no zonal
 * team. Names are read from the Department documents every time, so a rename on the Departments
 * page shows everywhere. Clients see zonal team names, never department names.
 */
const { Department } = require("../models");

const GENERAL = "General Holiday";

/** Sorted by name: [{ id, name, department: its linked department's name or "", isZonal, ids: Set of its
 * zonal team / department ids }]. A department without a zonal team goes by its own name. */
async function loadTeams() {
  const all = await Department.find({}).select("name kind department").lean();
  const byId = new Map(all.map((d) => [String(d._id), d]));
  const zonal = all.filter((d) => d.kind === "zonal");
  const linked = new Set(zonal.map((z) => String(z.department || "")));
  const teams = [
    ...zonal.map((z) => {
      const dept = byId.get(String(z.department || ""));
      return { id: String(z._id), name: z.name, department: dept?.name || "", isZonal: true, ids: new Set([z, dept].filter(Boolean).map((d) => String(d._id))) };
    }),
    ...all
      .filter((d) => d.kind !== "zonal" && !linked.has(String(d._id)))
      .map((d) => ({ id: String(d._id), name: d.name, department: "", isZonal: false, ids: new Set([String(d._id)]) })),
  ];
  return teams.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

/** The teams a holiday is for: every team on a General Holiday, or when it names none. */
function teamsOfHoliday(h, teams) {
  const named = [...(h.departments || []), ...(h.zonalTeams || [])].map(String);
  const everyone = !h.type || h.type === GENERAL || !named.length;
  return teams.filter((t) => everyone || named.some((id) => t.ids.has(id)));
}

/** The names of those teams that a client may see: zonal teams only. */
const clientTeamNames = (h, teams) => teamsOfHoliday(h, teams).filter((t) => t.isZonal).map((t) => t.name);

module.exports = { loadTeams, teamsOfHoliday, clientTeamNames };
