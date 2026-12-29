const { User } = require("../models");

/**
 * Sessions get `userId` set at login (see routes/auth.js) — it's the stable
 * reference used everywhere a permission check needs to survive a username
 * rename (Settings' recordUpdaters/recordDeleters/invoiceReleaseEditors are
 * stored by id, not name — see settingsService.js). Any session created
 * before this existed won't have it yet, so it's lazily backfilled here:
 * one lookup, then cached on the session for every request after.
 */
async function ensureUserId(req) {
  if (req.session.userId || !req.session.username) return;
  const u = await User.findOne({ username: req.session.username }).select("_id").lean();
  if (u) req.session.userId = String(u._id);
}

/** Mirrors Flask's `login_required` decorator + inline role checks scattered through app.py. */
async function requireAuth(req, res, next) {
  if (!req.session || !req.session.username || !req.session.role) {
    return res.status(401).json({ ok: false, error: "Not authenticated" });
  }
  await ensureUserId(req);
  next();
}

/** The role a session reads data as: a reviewer sees what an admin sees. Only for reads —
 * reviewerGate refuses a reviewer's writes, and write checks use req.session.role as is. */
function viewRole(role) {
  return role === "reviewer" ? "admin" : role;
}

/** { username, role } to scope a read by, with the role from viewRole(). */
function viewerOf(req) {
  const { username, role } = req.session || {};
  return { username, role: viewRole(role) };
}

/** Mirrors the many `if session.get("role") not in (...)` checks in app.py.
 * A reviewer passes wherever an admin does; reviewerGate has already refused their writes. */
function requireRole(...roles) {
  return async (req, res, next) => {
    if (!req.session || !req.session.username || !req.session.role) {
      return res.status(401).json({ ok: false, error: "Not authenticated" });
    }
    if (!roles.includes(viewRole(req.session.role))) {
      return res.status(403).json({ ok: false, error: "Permission denied" });
    }
    await ensureUserId(req);
    next();
  };
}

module.exports = { requireAuth, requireRole, viewerOf };
