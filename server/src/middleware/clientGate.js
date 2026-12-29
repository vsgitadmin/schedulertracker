// The only API a client-role session may call. Everything else is refused here, before
// any route runs: many staff routes are open to every signed-in user (requireAuth), so
// clients are kept out by default — including from routes added later.
// /suggestions scopes clients to their own data itself (routes/suggestions.js).
// /holidays lets clients read the calendar; its writes are admin-only (routes/holidays.js).
const CLIENT_PREFIXES = ["/auth", "/client-portal", "/suggestions", "/holidays"];

// The client login uses the same pages as staff, and those pages make these reads. Each is
// served by its client-scoped counterpart in routes/clientPortal.js (same path after
// /client-portal), never by the staff route. GET only: clients can't change anything here.
const CLIENT_VIEWS = [
  /^\/records(\/dashboard-config|\/by-project|\/\d+(\/linked)?)?$/,
  /^\/projects$/,
  /^\/projects\/image\/[^/]+$/,
  /^\/projects\/[^/]+(\/weekly-status)?$/,
  /^\/change-orders$/,
  /^\/rfis$/,
  /^\/rfis\/[^/]+\/markups(\/.*)?$/,
  /^\/completed-log$/,
];

/** Mounted at /api, so req.path is the part after it. */
function clientGate(req, res, next) {
  if (req.session?.role !== "client") return next();
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  if (CLIENT_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return next();
  if (req.method === "GET" && CLIENT_VIEWS.some((re) => re.test(path))) {
    req.url = `/client-portal${req.url}`;
    return next();
  }
  return res.status(403).json({ ok: false, error: "Permission denied" });
}

module.exports = clientGate;
