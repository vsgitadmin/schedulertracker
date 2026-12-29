// The reviewer role sees what an admin sees (except the pages in BLOCKED_READS) but can't change anything. Every request
// from a reviewer session passes through here before any route runs: reads go on (requireRole
// and viewerOf in auth.js then treat the reviewer as an admin), everything else is refused —
// including routes added later.

// The only non-GET calls a reviewer may make. mark-seen only touches their own read state.
const ALLOWED_WRITES = new Set(["/auth/login", "/auth/logout", "/reports/export", "/notifications/mark-seen"]);

// GETs that are refused anyway: file exports other than Reports and Weekly Status, backups
// (they hold the whole database), the maintenance GETs that write, and the data of admin pages
// a reviewer doesn't get (client: REVIEWER_HIDDEN_PATHS). /targets/summary stays readable
// for the Dashboard's team targets; /activity-log/project is the project page's own history.
const BLOCKED_READS = [
  /^\/(completed-log|projects)\/export$/,
  /^\/(settings|users|bulk-upload|project-billing|request-log)(\/|$)/,
  /^\/targets(\/(?!summary$)|$)/,
  /^\/activity-log$/,
  /^\/backups(\/|$)/,
  /^\/(completed-log|change-orders)\/backfill-[^/]+$/,
];

/** Mounted at /api, so req.path is the part after it. */
function reviewerGate(req, res, next) {
  if (req.session?.role !== "reviewer") return next();
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  const isRead = ["GET", "HEAD", "OPTIONS"].includes(req.method);
  const allowed = isRead ? !BLOCKED_READS.some((re) => re.test(path)) : req.method === "POST" && ALLOWED_WRITES.has(path);
  if (allowed) return next();
  return res.status(403).json({ ok: false, error: "Reviewer accounts are view only." });
}

module.exports = reviewerGate;
