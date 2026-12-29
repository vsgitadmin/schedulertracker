const express = require("express");
const createSafeRouter = require("../utils/safeRouter");
const { User } = require("../models");
const { writeLog } = require("../services/logging");
const { requireAuth } = require("../middleware/auth");
const loginLimiter = require("../services/loginLimiter");
const { verifyPassword, burnVerifyTime } = require("../services/passwords");
const {
  canEditInvoiceReleased,
  canUpdateRecords,
  canDeleteRecords,
  canDeleteChangeOrders,
  canDeleteRfis,
  canEditCompletedLog,
} = require("../services/settingsService");

const router = createSafeRouter();

/** The user a login identifier names: an email (anything with "@") or a username.
 * Usernames match case-insensitively (an exact match wins), as the login page no longer
 * offers a name list that would correct the case. */
async function findLoginUser(identifier) {
  if (identifier.includes("@")) {
    const byEmail = await User.findOne({ email: identifier.toLowerCase() });
    if (byEmail) return byEmail;
    // Fall through: a username could itself contain "@".
  }
  const exact = await User.findOne({ username: identifier });
  if (exact) return exact;
  const esc = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return User.findOne({ username: new RegExp(`^${esc}$`, "i") });
}

/** POST /api/auth/login — { username, password }; `username` may be the username or the user's email. */
router.post("/login", async (req, res) => {
  const identifier = String(req.body.username || "").trim();
  const pw = String(req.body.password || "").trim();

  if (!identifier) {
    return res.status(400).json({ ok: false, error: "Please enter your username or email." });
  }
  const user = await findLoginUser(identifier);
  // One count per account however it's named (username or email); unknown names by their text.
  const limitKey = loginLimiter.keyFor(req.ip, user ? `u:${user._id}` : `n:${identifier.toLowerCase()}`);

  const waitMs = loginLimiter.lockedFor(limitKey);
  if (waitMs > 0) {
    const mins = Math.ceil(waitMs / 60000);
    return res.status(429).json({
      ok: false,
      error: `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`,
      remaining_attempts: 0,
      retry_after_seconds: Math.ceil(waitMs / 1000),
    });
  }

  let pwOk = false;
  if (user) {
    const check = await verifyPassword(pw, user.password);
    pwOk = check.ok;
    // A legacy plain-text (or outdated) password: store it hashed now that we know it.
    if (check.needsRehash) {
      await User.updateOne({ _id: user._id }, { $set: { password: pw } }); // the model hook hashes it
      writeLog("PASSWORD-HASHED", "Plain-text password converted to a hash at login", user.username);
    }
  } else {
    await burnVerifyTime(pw); // same delay as a real check
  }

  if (!pwOk) {
    const { remaining, lockedMs } = loginLimiter.recordFailure(limitKey);
    if (lockedMs > 0) {
      if (user) writeLog("LOGIN-LOCKED", `Locked after ${loginLimiter.MAX_ATTEMPTS} wrong passwords | ip=${req.ip}`, user.username);
      const mins = Math.ceil(lockedMs / 60000);
      return res.status(429).json({
        ok: false,
        error: `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`,
        remaining_attempts: 0,
        retry_after_seconds: Math.ceil(lockedMs / 1000),
      });
    }
    return res.status(401).json({
      ok: false,
      error: `Incorrect username/email or password. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`,
      remaining_attempts: remaining,
    });
  }

  loginLimiter.reset(limitKey);

  req.session.username = user.username;
  req.session.role = user.role;
  // The stable id — not the username — is what Settings' permission lists
  // are keyed by (settingsService.js), so renaming this user later can't
  // silently drop their granted permissions. See middleware/auth.js for the
  // matching backfill on already-logged-in sessions.
  req.session.userId = String(user._id);

  writeLog("STARTUP", `Logged in | role=${user.role}`, user.username);

  res.json({
    ok: true,
    user: {
      username: user.username,
      role: user.role,
      birthday: user.birthday || "",
      client_name: user.clientName || "",
      can_edit_invoice_released: await canEditInvoiceReleased(user._id, user.role),
      can_update_records: await canUpdateRecords(user._id, user.role),
      can_delete_records: await canDeleteRecords(user._id, user.role),
      can_delete_change_orders: await canDeleteChangeOrders(user._id, user.role),
      can_delete_rfis: await canDeleteRfis(user._id, user.role),
      can_edit_completed_log: await canEditCompletedLog(user._id, user.role),
    },
  });
});

/**
 * POST /api/auth/bootstrap-admin — { username, password }. Creates the first
 * admin user with no auth required, but ONLY when the Users collection is
 * completely empty (e.g. after an accidental wipe) — every other user-create
 * path (POST /api/users, the navbar "Add User" modal) requires an existing
 * admin session, which is impossible when there are zero users at all. Once
 * any user exists, this route always 409s — it cannot be used to create a
 * second admin or bypass normal auth.
 */
router.post("/bootstrap-admin", async (req, res) => {
  const existing = await User.countDocuments();
  if (existing > 0) {
    return res.status(409).json({ ok: false, error: "Users already exist — use the normal Add User flow instead." });
  }
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "").trim();
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: "username and password are required." });
  }
  await User.create({ username, password, role: "admin" });
  writeLog("BOOTSTRAP-ADMIN", `Created first admin user '${username}'`, username);
  res.json({ ok: true, message: `Admin user '${username}' created. You can now log in normally.` });
});

router.post("/logout", (req, res) => {
  const user = req.session.username || "unknown";
  req.session.destroy(() => {
    writeLog("CLOSE", "Logged out", user);
    res.clearCookie("connect.sid");
    res.json({ ok: true });
  });
});

/** GET /api/auth/me — lets the client bootstrap auth state on load/refresh. */
router.get("/me", requireAuth, async (req, res) => {
  const user = await User.findOne({ username: req.session.username }).lean();
  if (!user) return res.status(401).json({ ok: false, error: "Not authenticated" });
  res.json({
    ok: true,
    user: {
      username: user.username,
      role: user.role,
      birthday: user.birthday || "",
      client_name: user.clientName || "",
      can_edit_invoice_released: await canEditInvoiceReleased(user._id, user.role),
      can_update_records: await canUpdateRecords(user._id, user.role),
      can_delete_records: await canDeleteRecords(user._id, user.role),
      can_delete_change_orders: await canDeleteChangeOrders(user._id, user.role),
      can_delete_rfis: await canDeleteRfis(user._id, user.role),
      can_edit_completed_log: await canEditCompletedLog(user._id, user.role),
    },
  });
});

module.exports = router;
