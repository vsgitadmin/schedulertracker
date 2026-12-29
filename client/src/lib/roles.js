/** Reviewer logins see what an admin sees, except REVIEWER_HIDDEN_PATHS, but can't change anything. Their only
 * downloads are Reports and Weekly Status. The server enforces this
 * (server/src/middleware/reviewerGate.js); the client only hides what they can't use. */
export const isReviewer = (user) => user?.role === "reviewer";

/** Admin pages a reviewer can't open: not in their menu, and the address goes to the home page. */
export const REVIEWER_HIDDEN_PATHS = ["/settings", "/users", "/bulk-upload", "/project-billing", "/targets", "/activity-log", "/request-log"];

/** Whether to show admin-only information. For anything that edits, check role === "admin" instead. */
export const isAdminView = (user) => user?.role === "admin" || isReviewer(user);
