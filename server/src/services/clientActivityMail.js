const { User } = require("../models");
const { getSettings, VIEW_ONLY_ROLES } = require("./settingsService");
const { sendClientActivityEmail } = require("./mailer");

/** The users picked in Settings ("Client Activity Emails") who can be emailed: [{ username, email }]. Roles and
 * addresses are read now, so one who has since become a client / reviewer, or has no email, is left out. */
async function clientMailUsers() {
  const ids = (await getSettings()).clientMailRecipients || [];
  if (!ids.length) return [];
  return User.find({ _id: { $in: ids }, role: { $nin: VIEW_ONLY_ROLES }, email: { $gt: "" } })
    .select("username email")
    .lean();
}

/**
 * Emails the users picked in Settings ("Client Activity Emails") that a client did something
 * in the portal. Fire-and-forget, like pushNotification: the client's request never waits for
 * the mail server or fails because of it.
 * `rows` is [[label, value], ...]; blank values are left out.
 */
function notifyClientActivity({ subject, intro, rows }, actor) {
  (async () => {
    const users = await clientMailUsers();
    if (users.length) await sendClientActivityEmail({ users, subject, intro, rows: rows.filter(([, v]) => v) }, actor);
  })().catch((e) => console.error("[CLIENT MAIL ERROR]", e.message));
}

module.exports = { clientMailUsers, notifyClientActivity };
