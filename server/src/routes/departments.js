const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { Department, User, Holiday } = require("../models");
const { requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");

const router = createSafeRouter();

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sameNameRegex = (name) => new RegExp(`^${escapeRegex(name)}$`, "i");

// A Department document is either a department (User.department) or a Zonal Team (User.zonalTeam).
// Older documents have no `kind` and are departments.
const kindOf = (d) => (d.kind === "zonal" ? "zonal" : "department");
const LABEL = { department: "Department", zonal: "Zonal Team" };
const USER_FIELD = { department: "department", zonal: "zonalTeam" };

// The department ↔ zonal team link is one-to-one, stored on the zonal team (`department`).
// `linked_id` is, for a zonal team, its department; for a department, the zonal team linked to it.
function toClient(d, userCount = 0, linkedId = null) {
  return {
    _id: String(d._id),
    name: d.name,
    description: d.description || "",
    kind: kindOf(d),
    user_count: userCount,
    linked_id: linkedId ? String(linkedId) : null,
    created_at: d.createdAt,
    updated_at: d.updatedAt,
  };
}

/**
 * Reads body.linkedId for an item of `kind`: undefined = not sent (leave the link alone),
 * null = unlink, otherwise the _id of an existing item of the other kind. Throws a 400 message.
 */
async function parseLinkedId(raw, kind) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const otherKind = kind === "zonal" ? "department" : "zonal";
  const other = mongoose.isValidObjectId(raw) ? await Department.findById(raw, { kind: 1 }).lean() : null;
  if (!other || kindOf(other) !== otherKind) throw new Error(`The ${LABEL[otherKind].toLowerCase()} to link was not found.`);
  return other._id;
}

/**
 * Link item `selfId` (of `kind`) to `otherId`, or unlink it when `otherId` is null, keeping the
 * link one-to-one: whatever the department or zonal team was linked to before is released.
 */
async function setLink(kind, selfId, otherId) {
  const [zonalId, deptId] = kind === "zonal" ? [selfId, otherId] : [otherId, selfId];
  // Release the department from any other zonal team (for a department being unlinked, from all).
  if (deptId) await Department.updateMany({ kind: "zonal", department: deptId, _id: { $ne: zonalId } }, { $set: { department: null } });
  // Point the zonal team at the department (moving it off its previous one, if any).
  if (zonalId) await Department.updateOne({ _id: zonalId }, { $set: { department: deptId || null } });
}

/** The id this item is linked to, read back after a change. */
async function linkedIdOf(kind, id) {
  if (kind === "zonal") return (await Department.findById(id, { department: 1 }).lean())?.department || null;
  return (await Department.findOne({ kind: "zonal", department: id }, { _id: 1 }).lean())?._id || null;
}

/** GET /api/departments — admin only: departments and zonal teams, sorted by name, with how many users each has. */
router.get("/", requireRole("admin"), async (req, res) => {
  const countBy = (field) => User.aggregate([{ $match: { [field]: { $ne: null } } }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }]);
  const [departments, deptCounts, zonalCounts] = await Promise.all([
    Department.find({}).collation({ locale: "en", strength: 2 }).sort({ name: 1 }).lean(),
    countBy("department"),
    countBy("zonalTeam"),
  ]);
  const counts = { department: new Map(deptCounts.map((c) => [String(c._id), c.n])), zonal: new Map(zonalCounts.map((c) => [String(c._id), c.n])) };
  // Reverse the zonal → department links so each department shows its zonal team.
  const existing = new Set(departments.map((d) => String(d._id)));
  const teamByDept = new Map();
  for (const z of departments) {
    if (kindOf(z) === "zonal" && z.department && existing.has(String(z.department)) && !teamByDept.has(String(z.department))) {
      teamByDept.set(String(z.department), z._id);
    }
  }
  res.json({
    departments: departments.map((d) => {
      const linked = kindOf(d) === "zonal" ? (d.department && String(teamByDept.get(String(d.department))) === String(d._id) ? d.department : null) : teamByDept.get(String(d._id));
      return toClient(d, counts[kindOf(d)].get(String(d._id)) || 0, linked);
    }),
  });
});

/**
 * POST /api/departments — create (admin only).
 * Body: { name, description, kind: "department" | "zonal", linkedId?: id of the zonal team / department to link (one-to-one) }.
 */
router.post("/", requireRole("admin"), async (req, res) => {
  const name = String(req.body.name || "").trim();
  const description = String(req.body.description || "").trim();
  const kind = req.body.kind === "zonal" ? "zonal" : "department";
  const label = LABEL[kind];
  if (!name) return res.status(400).json({ ok: false, error: `${label} name is required.` });
  // Names are unique across departments and zonal teams alike.
  if (await Department.exists({ name: sameNameRegex(name) })) {
    return res.status(409).json({ ok: false, error: `A department or zonal team named '${name}' already exists.` });
  }
  let linkedId;
  try {
    linkedId = await parseLinkedId(req.body.linkedId, kind);
  } catch (e) {
    return res.status(400).json({ ok: false, error: e.message });
  }
  const d = await Department.create({ name, description, kind });
  if (linkedId) await setLink(kind, d._id, linkedId);
  writeLog(kind === "zonal" ? "ADD-ZONAL-TEAM" : "ADD-DEPARTMENT", `${label} '${name}'`, req.session.username);
  res.json({ ok: true, message: `${label} '${name}' added.`, department: toClient(d, 0, linkedId) });
});

/**
 * PUT /api/departments/:id — rename / edit description / change the link (admin only).
 * The kind can't change; users keep their link (it's by _id). `linkedId` (an id, or null to
 * unlink) replaces the one-to-one link when sent.
 */
router.put("/:id", requireRole("admin"), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Not found." });
  const d = await Department.findById(req.params.id);
  if (!d) return res.status(404).json({ ok: false, error: "Not found." });
  const kind = kindOf(d);
  const label = LABEL[kind];
  const name = String(req.body.name || "").trim();
  const description = String(req.body.description || "").trim();
  if (!name) return res.status(400).json({ ok: false, error: `${label} name is required.` });
  if (await Department.exists({ _id: { $ne: d._id }, name: sameNameRegex(name) })) {
    return res.status(409).json({ ok: false, error: `A department or zonal team named '${name}' already exists.` });
  }
  let linkedId;
  try {
    linkedId = await parseLinkedId(req.body.linkedId, kind);
  } catch (e) {
    return res.status(400).json({ ok: false, error: e.message });
  }
  const oldName = d.name;
  d.name = name;
  d.description = description;
  await d.save();
  if (linkedId !== undefined) await setLink(kind, d._id, linkedId);
  writeLog(kind === "zonal" ? "EDIT-ZONAL-TEAM" : "EDIT-DEPARTMENT", `'${oldName}'→'${name}'`, req.session.username);
  res.json({ ok: true, message: `${label} '${name}' updated.`, department: toClient(d, 0, await linkedIdOf(kind, d._id)) });
});

/** DELETE /api/departments/:id — admin only. Users in it are left without one; it also comes off its holidays. */
router.delete("/:id", requireRole("admin"), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Not found." });
  const d = await Department.findByIdAndDelete(req.params.id);
  if (!d) return res.status(404).json({ ok: false, error: "Not found." });
  const kind = kindOf(d);
  const field = USER_FIELD[kind];
  const { modifiedCount } = await User.updateMany({ [field]: d._id }, { $set: { [field]: null } });
  const holidayField = kind === "zonal" ? "zonalTeams" : "departments";
  await Holiday.updateMany({ [holidayField]: d._id }, { $pull: { [holidayField]: d._id } });
  if (kind !== "zonal") await Department.updateMany({ kind: "zonal", department: d._id }, { $set: { department: null } });
  writeLog(kind === "zonal" ? "DEL-ZONAL-TEAM" : "DEL-DEPARTMENT", `${LABEL[kind]} '${d.name}' deleted (${modifiedCount} user(s) unlinked)`, req.session.username);
  res.json({ ok: true, message: `${LABEL[kind]} '${d.name}' deleted.`, users_unlinked: modifiedCount });
});

module.exports = router;
