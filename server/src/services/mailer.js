const nodemailer = require("nodemailer");
const env = require("../config/env");
const { writeLog } = require("./logging");

const { smtp, appUrl } = env;
const configured = !!(smtp.host && smtp.user && smtp.pass);

// Short timeouts: the Add / Edit User forms wait for the result.
const transporter = configured
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: !smtp.secure, // never send the login or a user's password unencrypted
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      logger: smtp.debug,
      debug: smtp.debug,
    })
  : null;

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Subject, text and HTML of the login-details email. `kind`: "created" or "password". */
function buildCredentialsEmail({ kind, username, password, email }) {
  const created = kind === "created";
  const subject = created ? "Your Schedule Tracker account" : "Your Schedule Tracker password was changed";
  const intro = created
    ? "An account has been created for you on Schedule Tracker. Your login details are:"
    : "Your Schedule Tracker password was changed by an administrator. Your new login details are:";
  const outro = "Keep these details private. If you weren't expecting this email, contact your administrator.";
  const rows = [["Username", username], ["Email", email], ["Password", password]];

  const text = [
    `Hello ${username},`,
    "",
    intro,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "You can log in with either your username or your email.",
    ...(appUrl ? [`Log in: ${appUrl}`] : []),
    "",
    outro,
    "",
    smtp.fromName,
  ].join("\n");

  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222;max-width:520px">
  <p>Hello ${esc(username)},</p>
  <p>${esc(intro)}</p>
  <table cellpadding="8" style="border-collapse:collapse;border:1px solid #ddd">
    ${rows.map(([k, v]) => `<tr><td style="border:1px solid #ddd;background:#f4f7f5"><strong>${k}</strong></td><td style="border:1px solid #ddd;font-family:Consolas,monospace">${esc(v)}</td></tr>`).join("\n    ")}
  </table>
  <p>You can log in with either your username or your email.</p>
  ${appUrl ? `<p><a href="${esc(appUrl)}" style="background:#0f3d2e;color:#fff;padding:9px 18px;border-radius:4px;text-decoration:none">Log in</a></p>` : ""}
  <p style="color:#666">${esc(outro)}</p>
  <p>${esc(smtp.fromName)}</p>
</div>`;

  return { subject, text, html };
}

/**
 * Email a user their login details. Never throws: the user is already saved by then, so a
 * mail problem is reported, not treated as a failed save. The password is never logged.
 * Returns { status: "sent" | "no_email" | "failed" }.
 */
async function sendCredentialsEmail({ kind, username, password, email }, actor) {
  if (!email) return { status: "no_email" };
  try {
    if (!transporter) throw new Error("SMTP is not configured (see SMTP_* in server/.env)");
    await transporter.sendMail({
      from: { name: smtp.fromName, address: smtp.fromEmail },
      to: { name: username, address: email },
      ...buildCredentialsEmail({ kind, username, password, email }),
    });
    writeLog("EMAIL-SENT", `Login details (${kind}) for '${username}' sent to ${email}`, actor);
    return { status: "sent" };
  } catch (err) {
    console.error("[EMAIL ERROR]", err.message);
    writeLog("EMAIL-FAILED", `Login details (${kind}) for '${username}' to ${email}: ${err.message}`, actor);
    return { status: "failed" };
  }
}

/** Subject, text and HTML of a client-activity email. `rows`: [[label, value], ...]. Values are client-written. */
function buildClientActivityEmail({ subject, intro, rows }) {
  const outro = "You get this email because an administrator added you to Client Activity Emails in Settings.";
  const text = [
    intro,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    ...(appUrl ? [`Open Schedule Tracker: ${appUrl}`, ""] : []),
    outro,
    "",
    smtp.fromName,
  ].join("\n");
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222;max-width:600px">
  <p>${esc(intro)}</p>
  <table cellpadding="8" style="border-collapse:collapse;border:1px solid #ddd">
    ${rows.map(([k, v]) => `<tr><td style="border:1px solid #ddd;background:#f4f7f5;vertical-align:top"><strong>${esc(k)}</strong></td><td style="border:1px solid #ddd;white-space:pre-wrap">${esc(v)}</td></tr>`).join("\n    ")}
  </table>
  ${appUrl ? `<p><a href="${esc(appUrl)}" style="background:#0f3d2e;color:#fff;padding:9px 18px;border-radius:4px;text-decoration:none">Open Schedule Tracker</a></p>` : ""}
  <p style="color:#666">${esc(outro)}</p>
  <p>${esc(smtp.fromName)}</p>
</div>`;
  return { subject, text, html };
}

/** One email to all `users` ({ username, email }) about something a client did. Never throws. */
async function sendClientActivityEmail({ users, subject, intro, rows }, actor) {
  const names = users.map((u) => u.username).join(", ");
  try {
    if (!transporter) throw new Error("SMTP is not configured (see SMTP_* in server/.env)");
    const info = await transporter.sendMail({
      from: { name: smtp.fromName, address: smtp.fromEmail },
      to: users.map((u) => ({ name: u.username, address: u.email })),
      ...buildClientActivityEmail({ subject, intro, rows }),
    });
    writeLog("EMAIL-SENT", `Client activity '${subject}' sent to ${names}`, actor);
    // The server can take the message but refuse some of the addresses.
    if (info.rejected?.length) writeLog("EMAIL-FAILED", `Client activity '${subject}' refused for ${info.rejected.join(", ")}`, actor);
  } catch (err) {
    console.error("[EMAIL ERROR]", err.message);
    writeLog("EMAIL-FAILED", `Client activity '${subject}' to ${names}: ${err.message}`, actor);
  }
}

/**
 * Email an RFI / Clarification with its PDF attached: to the Settings users when approval is requested (`pdf`
 * may be missing then), and the same email to the client once an admin approves it.
 * Unlike the emails above this throws when it can't be sent, so the admin sees it and can retry.
 * Returns the addresses the mail server refused (the others got it).
 */
async function sendRfiEmail({ to, subject, body, pdf, filename }) {
  if (!transporter) throw new Error("SMTP is not configured (see SMTP_* in server/.env)");
  const info = await transporter.sendMail({
    from: { name: smtp.fromName, address: smtp.fromEmail },
    to,
    subject,
    text: body,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222">${esc(body).replace(/\n/g, "<br>")}</div>`,
    attachments: pdf ? [{ filename, content: pdf, contentType: "application/pdf" }] : [],
  });
  return info.rejected || [];
}

module.exports = { sendRfiEmail, sendCredentialsEmail, buildCredentialsEmail, sendClientActivityEmail, buildClientActivityEmail };
