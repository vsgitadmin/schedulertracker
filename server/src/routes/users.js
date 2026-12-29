const express = require("express");
const createSafeRouter = require("../utils/safeRouter");
const ExcelJS = require("exceljs");
const mongoose = require("mongoose");
const { User, MonthlyTarget, Client, Department } = require("../models");
const { requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const { bdayToDisplay, bdayFromDisplay } = require("../utils/birthday");
const upload = require("../middleware/upload");
const { countOwned, reassignOwned } = require("../services/userReassign");
const { sendCredentialsEmail } = require("../services/mailer");

const router = createSafeRouter();

const VALID_ROLES = ["admin", "team_lead", "management", "finance", "qaqc", "user", "coordinator", "client", "reviewer"];
const ROLE_ORDER = { admin: 0, management: 1, finance: 2, team_lead: 3, qaqc: 4, user: 5, coordinator: 6, client: 7, reviewer: 8 };

function toClient(u, deptNameById = new Map()) {
  const departmentId = u.department ? String(u.department) : "";
  const zonalTeamId = u.zonalTeam ? String(u.zonalTeam) : "";
  return {
    username: u.username,
    role: u.role,
    allowed_teams: u.allowedTeams || [],
    cross_team: !!u.crossTeam,
    linked_tls: u.linkedTls || [],
    default_tl: u.defaultTl || "",
    birthday: u.birthday || "",
    client_name: u.clientName || "",
    email: u.email || "",
    department_id: departmentId,
    department_name: deptNameById.get(departmentId) || "",
    zonal_team_id: zonalTeamId,
    zonal_team_name: deptNameById.get(zonalTeamId) || "",
  };
}

/** The department a user is linked to, from the form's department_id: { department } (an ObjectId or null), or { error }.
 * Client logins are external, so they never carry one. */
async function parseDepartment(role, raw) {
  if (role === "client") return { department: null };
  const id = String(raw || "").trim();
  if (!id) return { department: null };
  if (!mongoose.isValidObjectId(id) || !(await Department.exists({ _id: id, kind: { $ne: "zonal" } }))) return { error: "Selected department no longer exists." };
  return { department: new mongoose.Types.ObjectId(id) };
}

/** The Zonal Team (a Department with kind "zonal") from the form's zonal_team_id: { zonalTeam } (an ObjectId or null), or { error }.
 * Client logins never carry one. */
async function parseZonalTeam(role, raw) {
  if (role === "client") return { zonalTeam: null };
  const id = String(raw || "").trim();
  if (!id) return { zonalTeam: null };
  if (!mongoose.isValidObjectId(id) || !(await Department.exists({ _id: id, kind: "zonal" }))) return { error: "Selected zonal team no longer exists." };
  return { zonalTeam: new mongoose.Types.ObjectId(id) };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The optional email from the form: { email } ("" when blank, lowercased), or { error } if malformed or taken by another user. */
async function parseEmail(raw, excludeId = null) {
  const email = String(raw || "").trim().toLowerCase();
  if (!email) return { email: "" };
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email address." };
  const clash = await User.exists({ email, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
  if (clash) return { error: `Email '${email}' is already used by another user.` };
  return { email };
}

/** True for a duplicate-key error on the email index (two saves racing past parseEmail's check). */
const isDuplicateEmail = (err) => err?.code === 11000 && "email" in (err.keyPattern || err.keyValue || {});
const DUPLICATE_EMAIL = (email) => ({ ok: false, error: `Email '${email}' is already used by another user.` });

async function departmentNameMap() {
  const depts = await Department.find({}).select("name").lean();
  return new Map(depts.map((d) => [String(d._id), d.name]));
}

/** The client a client-role login is linked to: { clientName } from the form, or { error }. Other roles get "". */
async function parseClientName(role, raw) {
  if (role !== "client") return { clientName: "" };
  const clientName = String(raw || "").trim();
  if (!clientName) return { error: "Select the client this login belongs to." };
  if (!(await Client.exists({ name: clientName }))) return { error: `Client '${clientName}' not found.` };
  return { clientName };
}

/** Signs a user out everywhere. The role is kept in the session, so someone moved to or from
 * the client or reviewer role must log in again — otherwise they'd keep their old access until then. */
async function endUserSessions(user) {
  // connect-mongo stores each session as a JSON string.
  const ids = [`"userId":"${user._id}"`, `"username":${JSON.stringify(user.username)}`].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  await mongoose.connection.collection("sessions").deleteMany({ session: new RegExp(ids.join("|")) });
}
const crossesRestrictedRole = (from, to) => from !== to && ["client", "reviewer"].some((r) => from === r || to === r);

/**
 * Remove references to users that no longer exist from every other user's
 * linkedTls / allowedTeams / defaultTl. Idempotent; cheap no-op when clean.
 */
async function pruneOrphanUserRefs() {
  const names = (await User.find({}).select("username").lean()).map((u) => u.username);
  await Promise.all([
    User.updateMany({ linkedTls: { $elemMatch: { $nin: names } } }, { $pull: { linkedTls: { $nin: names } } }),
    User.updateMany({ allowedTeams: { $elemMatch: { $nin: names } } }, { $pull: { allowedTeams: { $nin: names } } }),
    User.updateMany({ defaultTl: { $nin: [...names, "", null] } }, { $set: { defaultTl: "" } }),
  ]);
}

/** Rewrite references to a renamed user on every other user. */
async function renameUserRefs(oldName, newName) {
  await Promise.all([
    User.updateMany({ linkedTls: oldName }, { $set: { "linkedTls.$[x]": newName } }, { arrayFilters: [{ x: oldName }] }),
    User.updateMany({ allowedTeams: oldName }, { $set: { "allowedTeams.$[x]": newName } }, { arrayFilters: [{ x: oldName }] }),
    User.updateMany({ defaultTl: oldName }, { $set: { defaultTl: newName } }),
  ]);
}

/** GET /api/users — admin only, sorted like users.html (role_order, then username). */
router.get("/", requireRole("admin"), async (req, res) => {
  await pruneOrphanUserRefs();
  const users = await User.find({}).lean();
  users.sort((a, b) => {
    const ra = ROLE_ORDER[a.role] ?? 99;
    const rb = ROLE_ORDER[b.role] ?? 99;
    if (ra !== rb) return ra - rb;
    return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
  });
  const deptNameById = await departmentNameMap();
  res.json({ users: users.map((u) => toClient(u, deptNameById)) });
});

/** POST /api/users — add a user (admin only). */
router.post("/", requireRole("admin"), async (req, res) => {
  const b = req.body;
  const username = String(b.new_username || "").trim();
  const password = String(b.new_password || "").trim();
  const confirm = String(b.confirm_password || "").trim();
  const role = String(b.new_role || "team_lead").trim();

  if (!username || !password) return res.status(400).json({ ok: false, error: "Username and password are required." });
  if (password !== confirm) return res.status(400).json({ ok: false, error: "Passwords do not match." });
  if (!VALID_ROLES.includes(role)) return res.status(400).json({ ok: false, error: "Invalid role." });

  const existing = await User.findOne({ username: new RegExp(`^${username}$`, "i") });
  if (existing) return res.status(409).json({ ok: false, error: `Username '${username}' already exists.` });

  let allowedTeams = [],
    crossTeam = false,
    linkedTls = [],
    defaultTl = "";
  if (role === "management") {
    allowedTeams = arrify(b.allowed_teams_chk);
    crossTeam = b.cross_team === "1";
  } else if (role === "admin") {
    allowedTeams = arrify(b.allowed_teams_chk);
  } else if (role === "user" || role === "coordinator" || role === "qaqc") {
    linkedTls = arrify(b.linked_tls_chk);
    if (role === "qaqc") defaultTl = String(b.default_tl_radio || "").trim();
  }
  const birthday = b.bday_month && b.bday_day ? `${b.bday_month}-${b.bday_day}` : "";
  const { clientName, error } = await parseClientName(role, b.client_name);
  if (error) return res.status(400).json({ ok: false, error });
  const dept = await parseDepartment(role, b.department_id);
  if (dept.error) return res.status(400).json({ ok: false, error: dept.error });
  const zonal = await parseZonalTeam(role, b.zonal_team_id);
  if (zonal.error) return res.status(400).json({ ok: false, error: zonal.error });

  const mail = await parseEmail(b.email);
  if (mail.error) return res.status(400).json({ ok: false, error: mail.error });

  try {
    await User.create({ username, password, role, allowedTeams, crossTeam, linkedTls, defaultTl, birthday, clientName, department: dept.department, zonalTeam: zonal.zonalTeam, email: mail.email });
  } catch (err) {
    if (isDuplicateEmail(err)) return res.status(409).json(DUPLICATE_EMAIL(mail.email));
    throw err;
  }
  writeLog("ADD-USER", `User '${username}' role=${role}${clientName ? ` client='${clientName}'` : ""}`, req.session.username);
  const emailed = await sendCredentialsEmail({ kind: "created", username, password, email: mail.email }, req.session.username);
  res.json({ ok: true, message: `User '${username}' added successfully.`, email_status: emailed.status });
});

/** PUT /api/users/:username — edit (admin only). */
router.put("/:username", requireRole("admin"), async (req, res) => {
  const oldUsername = req.params.username;
  const b = req.body;
  const newUsername = String(b.edit_username || "").trim();
  const newPassword = String(b.edit_password || "").trim();
  const newRole = String(b.edit_role || "").trim();

  if (!newUsername || !VALID_ROLES.includes(newRole)) {
    return res.status(400).json({ ok: false, error: "Invalid input." });
  }

  const existing = await User.findOne({ username: oldUsername });
  if (!existing) return res.status(404).json({ ok: false, error: "User not found." });

  if (newUsername.toLowerCase() !== oldUsername.toLowerCase()) {
    const clash = await User.findOne({ username: new RegExp(`^${newUsername}$`, "i") });
    if (clash) return res.status(409).json({ ok: false, error: `Username '${newUsername}' already exists.` });
  }

  let allowedTeams = [],
    crossTeam = false,
    linkedTls = [],
    defaultTl = "";
  if (newRole === "management") {
    allowedTeams = arrify(b.allowed_teams_chk);
    crossTeam = b.cross_team === "1";
  } else if (newRole === "admin") {
    allowedTeams = arrify(b.allowed_teams_chk);
  } else if (newRole === "user" || newRole === "coordinator" || newRole === "qaqc") {
    linkedTls = arrify(b.linked_tls_chk);
    if (newRole === "qaqc") defaultTl = String(b.default_tl_radio || "").trim();
  }
  const birthday = b.bday_month && b.bday_day ? `${b.bday_month}-${b.bday_day}` : "";

  const { clientName, error } = await parseClientName(newRole, b.client_name);
  if (error) return res.status(400).json({ ok: false, error });
  const dept = await parseDepartment(newRole, b.department_id);
  if (dept.error) return res.status(400).json({ ok: false, error: dept.error });
  const zonal = await parseZonalTeam(newRole, b.zonal_team_id);
  if (zonal.error) return res.status(400).json({ ok: false, error: zonal.error });
  const mail = await parseEmail(b.email, existing._id);
  if (mail.error) return res.status(400).json({ ok: false, error: mail.error });

  if (crossesRestrictedRole(existing.role, newRole)) await endUserSessions({ _id: existing._id, username: oldUsername });
  existing.username = newUsername;
  existing.role = newRole;
  existing.allowedTeams = allowedTeams;
  existing.crossTeam = crossTeam;
  existing.linkedTls = linkedTls;
  existing.defaultTl = defaultTl;
  existing.birthday = birthday;
  existing.clientName = clientName;
  existing.department = dept.department;
  existing.zonalTeam = zonal.zonalTeam;
  existing.email = mail.email;
  if (newPassword) existing.password = newPassword;
  try {
    await existing.save();
  } catch (err) {
    if (isDuplicateEmail(err)) return res.status(409).json(DUPLICATE_EMAIL(mail.email));
    throw err;
  }
  let moved = null;
  if (newUsername !== oldUsername) {
    await MonthlyTarget.updateMany({ team: oldUsername }, { team: newUsername });
    await renameUserRefs(oldUsername, newUsername);
    // Records, completed log and change orders hold the username as their team / creator —
    // carry them over, or they'd drop out of every dashboard under the old name.
    moved = await reassignOwned(oldUsername, newUsername);
  }

  // Keep the current session in sync if the admin renamed/re-roled themselves.
  if (req.session.username === oldUsername) {
    req.session.username = newUsername;
    req.session.role = newRole;
  }

  const movedText = moved && (moved.records || moved.completed_log || moved.change_orders)
    ? ` | moved ${moved.records} record(s), ${moved.completed_log} completed log, ${moved.change_orders} change order(s)`
    : "";
  writeLog("EDIT-USER", `'${oldUsername}'→'${newUsername}' role=${newRole}${clientName ? ` client='${clientName}'` : ""}${movedText}`, req.session.username);
  // Only when the password was changed; other edits send nothing (email_status null).
  const emailed = newPassword
    ? await sendCredentialsEmail({ kind: "password", username: newUsername, password: newPassword, email: mail.email }, req.session.username)
    : null;
  res.json({ ok: true, message: `User '${newUsername}' updated.`, email_status: emailed ? emailed.status : null });
});

const REASSIGN_ROLES = ["team_lead", "management"];

/** GET /api/users/:username/delete-info — admin only. What the user owns by name (records,
 * completed log, change orders) and the team lead / management users it can be moved to. */
router.get("/:username/delete-info", requireRole("admin"), async (req, res) => {
  const username = req.params.username;
  if (!(await User.exists({ username }))) return res.status(404).json({ ok: false, error: "User not found." });
  const [owned, candidates] = await Promise.all([
    countOwned(username),
    User.find({ role: { $in: REASSIGN_ROLES }, username: { $ne: username } }).select("username role").lean(),
  ]);
  candidates.sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
  res.json({ owned, reassign_options: candidates.map((u) => ({ username: u.username, role: u.role })) });
});

/** DELETE /api/users/:username — admin only, no self-delete. Body (optional): { reassign_to } —
 * a team lead / management username to move the user's records, completed log and change
 * orders to first. Without it they're left under the deleted name. */
router.delete("/:username", requireRole("admin"), async (req, res) => {
  const username = req.params.username;
  if (username === req.session.username) {
    return res.status(400).json({ ok: false, error: "You cannot delete your own account." });
  }
  if (!(await User.exists({ username }))) return res.status(404).json({ ok: false, error: "User not found." });

  const reassignTo = String(req.body?.reassign_to || "").trim();
  let moved = null;
  if (reassignTo) {
    const target = await User.findOne({ username: reassignTo, role: { $in: REASSIGN_ROLES } }).select("username").lean();
    if (!target || target.username === username) {
      return res.status(400).json({ ok: false, error: `Can't reassign to '${reassignTo}': pick another team lead or management user.` });
    }
    // Before the delete, so a failure here leaves the user (and their records) as they were.
    moved = await reassignOwned(username, target.username);
  }

  await User.deleteOne({ username });
  await MonthlyTarget.deleteMany({ team: username });
  await pruneOrphanUserRefs();
  const movedText = moved
    ? ` — reassigned to '${reassignTo}': ${moved.records} record(s), ${moved.completed_log} completed log, ${moved.change_orders} change order(s)`
    : "";
  writeLog("DEL-USER", `User '${username}' deleted${movedText}`, req.session.username);
  res.json({ ok: true, message: `User '${username}' deleted${moved ? `; records reassigned to '${reassignTo}'` : ""}.`, reassigned: moved });
});

/** POST /api/users/bulk-birthday — admin only. Body: { bulk_data: "username,MM-DD\n..." }. */
router.post("/bulk-birthday", requireRole("admin"), async (req, res) => {
  const raw = String(req.body.bulk_data || "");
  const users = await User.find({}).select("username").lean();
  const known = new Set(users.map((u) => u.username));

  let updated = 0,
    skippedFmt = 0,
    skippedUser = 0;
  const updatedPairs = [];

  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const commaIdx = line.indexOf(",");
    if (commaIdx === -1) {
      skippedFmt++;
      continue;
    }
    const username = line.slice(0, commaIdx).trim();
    const bday = line.slice(commaIdx + 1).trim();
    if (!username) {
      skippedFmt++;
      continue;
    }
    if (username.toLowerCase() === "username") continue; // header row
    if (!known.has(username)) {
      skippedUser++;
      continue;
    }
    if (bday && !/^\d{2}-\d{2}$/.test(bday)) {
      skippedFmt++;
      continue;
    }
    if (bday) {
      const [mm, dd] = bday.split("-").map(Number);
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
        skippedFmt++;
        continue;
      }
    }
    await User.updateOne({ username }, { birthday: bday });
    updated++;
    updatedPairs.push(`${username}:${bday || "(cleared)"}`);
  }

  const logDetail = updatedPairs.slice(0, 10).join(", ") + (updatedPairs.length > 10 ? " …" : "");
  writeLog("BULK-BIRTHDAY", logDetail, req.session.username);

  res.json({ ok: updated > 0, updated, skipped_fmt: skippedFmt, skipped_user: skippedUser });
});

/** GET /api/users/export — admin only, passwords always blank. */
router.get("/export", requireRole("admin"), async (req, res) => {
  const users = await User.find({}).sort({ username: 1 }).lean();
  const deptNameById = await departmentNameMap();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Users");
  const headers = ["Username", "Password", "Role", "Allowed Teams", "Cross Team", "Linked TLs", "Default TL", "Birthday", "Client", "Department", "Email", "Zonal Team"];
  ws.addRow(headers);
  const headerRow = ws.getRow(1);
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F3D2E" } };
    cell.font = { color: { argb: "FFFFFFFF" }, bold: true };
    cell.alignment = { horizontal: "center" };
  });

  for (const u of users) {
    const row = ws.addRow([
      u.username,
      "", // passwords are never exported (matches the original app.py); blank = keep existing on re-import
      u.role,
      (u.allowedTeams || []).join(","),
      u.crossTeam ? "Yes" : "No",
      (u.linkedTls || []).join(","),
      u.defaultTl || "",
      bdayToDisplay(u.birthday || ""),
      u.clientName || "",
      deptNameById.get(String(u.department || "")) || "",
      u.email || "",
      deptNameById.get(String(u.zonalTeam || "")) || "",
    ]);
    row.getCell(8).numFmt = "@"; // force text format so Excel doesn't auto-convert "28-May" to a date serial
  }

  ws.columns.forEach((col) => {
    let maxLen = 10;
    col.eachCell({ includeEmpty: true }, (cell) => {
      maxLen = Math.max(maxLen, String(cell.value ?? "").length);
    });
    col.width = Math.min(Math.max(maxLen + 2, 14), 45);
  });

  writeLog("EXPORT-USERS", `Exported ${users.length} users`, req.session.username);

  const ts = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const filename = `users_${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(
    ts.getMinutes()
  )}${pad(ts.getSeconds())}.xlsx`;

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
});

/** POST /api/users/import — admin only, .xlsx, update-only (never creates users). */
router.post("/import", requireRole("admin"), upload.single("users_file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: "No file uploaded." });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(req.file.buffer);
  const ws = wb.worksheets[0];

  const existingUsers = await User.find({}).lean();
  const byLower = new Map(existingUsers.map((u) => [u.username.toLowerCase(), u]));
  const clientNames = new Set((await Client.find({}).select("name").lean()).map((c) => c.name));
  // email → lowercased username holding it, so an imported email can't duplicate another user's.
  const emailOwner = new Map(existingUsers.filter((u) => u.email).map((u) => [u.email, u.username.toLowerCase()]));
  const allDepts = await Department.find({}).select("name kind").lean();
  const deptIdByLowerName = new Map(allDepts.filter((d) => d.kind !== "zonal").map((d) => [d.name.toLowerCase(), d._id]));
  const zonalIdByLowerName = new Map(allDepts.filter((d) => d.kind === "zonal").map((d) => [d.name.toLowerCase(), d._id]));

  let updated = 0,
    skippedUser = 0,
    skippedInvalid = 0;
  const updatedNames = [];

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return; // header
    const get = (i) => (row.getCell(i).value ?? "").toString().trim();
    const username = get(1);
    if (!username || !byLower.has(username.toLowerCase())) {
      skippedUser++;
      return;
    }
    const existing = byLower.get(username.toLowerCase());
    const password = get(2);
    const role = get(3);
    const allowedTeamsRaw = get(4);
    const crossTeamRaw = get(5).toLowerCase();
    const linkedTlsRaw = get(6);
    const defaultTl = get(7);
    const bdayCell = row.getCell(8).value;
    const finalRole = role || existing.role;
    const clientName = get(9) || existing.clientName || "";
    const departmentName = get(10); // blank = keep the existing department
    const email = get(11).toLowerCase(); // blank = keep the existing email
    const zonalTeamName = get(12); // blank (or a file from before this column) = keep the existing zonal team
    const emailTaken = email && emailOwner.has(email) && emailOwner.get(email) !== existing.username.toLowerCase();

    // A client login must be linked to a client that exists.
    // A department or zonal team, when given, must be one that exists.
    if (
      (role && !VALID_ROLES.includes(role)) ||
      (finalRole === "client" && !clientNames.has(clientName)) ||
      (departmentName && !deptIdByLowerName.has(departmentName.toLowerCase())) ||
      (zonalTeamName && !zonalIdByLowerName.has(zonalTeamName.toLowerCase())) ||
      (email && (!EMAIL_RE.test(email) || emailTaken))
    ) {
      skippedInvalid++;
      return;
    }

    const update = {};
    if (password) update.password = password;
    if (role) update.role = role;
    update.clientName = finalRole === "client" ? clientName : "";
    if (allowedTeamsRaw) update.allowedTeams = allowedTeamsRaw.split(",").map((t) => t.trim()).filter(Boolean);
    update.crossTeam = ["yes", "true", "1", "y"].includes(crossTeamRaw);
    if (linkedTlsRaw) update.linkedTls = linkedTlsRaw.split(",").map((t) => t.trim()).filter(Boolean);
    if (defaultTl) update.defaultTl = defaultTl;

    let birthday = "";
    if (bdayCell && typeof bdayCell === "object" && bdayCell.getMonth) {
      // openpyxl/exceljs auto-converted the text cell to a real Date
      birthday = `${String(bdayCell.getMonth() + 1).padStart(2, "0")}-${String(bdayCell.getDate()).padStart(2, "0")}`;
    } else if (bdayCell) {
      birthday = bdayFromDisplay(String(bdayCell).trim());
    }
    if (birthday) update.birthday = birthday;
    if (email) {
      update.email = email;
      emailOwner.set(email, existing.username.toLowerCase());
    }
    if (finalRole === "client") Object.assign(update, { department: null, zonalTeam: null });
    else {
      if (departmentName) update.department = deptIdByLowerName.get(departmentName.toLowerCase());
      if (zonalTeamName) update.zonalTeam = zonalIdByLowerName.get(zonalTeamName.toLowerCase());
    }

    existing.__pending = update;
    updated++;
    updatedNames.push(username);
  });

  const toEmail = []; // rows that set a new password
  for (const [, u] of byLower) {
    if (!u.__pending) continue;
    const newPassword = u.__pending.password; // read first: the model hook hashes it on update
    if (crossesRestrictedRole(u.role, u.__pending.role || u.role)) await endUserSessions(u);
    try {
      await User.updateOne({ username: u.username }, u.__pending);
      const email = u.__pending.email || u.email;
      if (newPassword && email) toEmail.push({ kind: "password", username: u.username, password: newPassword, email });
    } catch (err) {
      if (!isDuplicateEmail(err)) throw err;
      // Lost a race for this email to another save — skip the row like any other invalid one.
      updated--;
      skippedInvalid++;
      const i = updatedNames.findIndex((n) => n.toLowerCase() === u.username.toLowerCase());
      if (i !== -1) updatedNames.splice(i, 1);
    }
  }

  const logDetail = updatedNames.slice(0, 10).join(", ") + (updatedNames.length > 10 ? " …" : "");
  writeLog("IMPORT-USERS", logDetail, req.session.username);

  res.json({ ok: true, updated, skipped_user: skippedUser, skipped_invalid: skippedInvalid });

  // After the response, one at a time (Office 365 limits parallel sends). Results go to the activity log.
  const actor = req.session.username;
  for (const m of toEmail) await sendCredentialsEmail(m, actor);
});

function arrify(v) {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  return [String(v).trim()].filter(Boolean);
}

module.exports = router;
