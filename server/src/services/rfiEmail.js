const { User, Project, Record, CompletedLog } = require("../models");
const { rfiLabel } = require("./weeklyStatusExport");

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const MAX_RECIPIENTS = 20;
const MAX_SUBJECT = 300;
const MAX_BODY = 10000;

/** One or more addresses typed with commas, semicolons or spaces between them:
 * { list: [unique, lowercase], error: why it can't be saved, or null }. */
function parseEmailList(raw) {
  const list = [...new Set(String(raw || "").split(/[\s,;]+/).filter(Boolean).map((a) => a.toLowerCase()))];
  const bad = list.find((a) => !EMAIL_RE.test(a));
  if (bad) return { list, error: `"${bad}" is not a valid email address.` };
  return { list, error: list.length > MAX_RECIPIENTS ? `Too many email addresses (${MAX_RECIPIENTS} max).` : null };
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The names of the submissions linked to an RFI, in link order. A completed one may be left only in the Completed Log. */
async function linkedSubmissionNames(rfi) {
  const ids = rfi.linkedSubmissionIds || [];
  if (!ids.length) return [];
  const [live, logged] = await Promise.all([
    Record.find({ legacyId: { $in: ids } }).select("legacyId submissionName").lean(),
    CompletedLog.find({ recordId: { $in: ids } }).select("recordId submissionName").lean(),
  ]);
  const names = new Map([...logged.map((e) => [e.recordId, e.submissionName]), ...live.map((r) => [r.legacyId, r.submissionName])]);
  return [...new Set(ids.map((id) => String(names.get(id) || "").trim()).filter(Boolean))];
}

const joinName = (rfi, last) =>
  [rfi.project, rfiLabel(rfi) || rfi.type || "RFI", last].map((s) => String(s || "").trim()).filter(Boolean).join(" - ");

/** What the email calls the RFI: project - type#number - linked submission name(s), e.g. "Grace Bible Church -
 * BFA CLR#02 - Anchor Bolt Drawings". With no submission linked, the RFI's title takes that place. */
async function rfiEmailName(rfi) {
  const names = await linkedSubmissionNames(rfi);
  return joinName(rfi, names.length ? names.join(" & ") : rfi.title);
}

/** The attached PDF's file name. */
const rfiEmailPdfName = (name) => `${name.replace(/[\\/:*?"<>|\r\n]+/g, "_").slice(0, 180).trim()}.pdf`;

/** A saved email's subject and message, with the RFI's name brought up to date where they mention it (a
 * submission linked, or the RFI renumbered, since). Emails saved before `name` was stored used the title. */
function refreshSavedEmail(rfi, name) {
  const { subject, body, name: savedName } = rfi.clientEmail;
  const old = savedName || joinName(rfi, rfi.title);
  return { subject: subject.split(old).join(name), body: body.split(old).join(name) };
}

/** The client a project belongs to: the project's own (`doc`), else the one on its submissions. */
async function projectClientName(project, doc) {
  if (doc?.client) return doc.client;
  return (await Record.findOne({ project, client: { $nin: [null, ""] } }).select("client").lean())?.client || "";
}

/** The email as first shown in the preview, addressed to the project's Client Project Manager email(s),
 * or when that's blank to the client's portal logins that have an email. */
async function buildRfiEmailDraft(rfi, name) {
  const project = await Project.findOne({ name: rfi.project }).select("client clientProjectManagerEmail").lean();
  const clientName = (await projectClientName(rfi.project, project)).trim();
  const pmEmail = project?.clientProjectManagerEmail || "";
  const users = !pmEmail && clientName
    ? await User.find({ role: "client", clientName: new RegExp(`^\\s*${escapeRegex(clientName)}\\s*$`, "i"), email: { $gt: "" } })
        .select("email")
        .lean()
    : [];
  return {
    client_name: clientName,
    to: pmEmail || users.map((u) => u.email).join(", "),
    subject: name,
    body: `Hi,\nRefer to the attached ${name}. Kindly review and provide a response to proceed further.`,
  };
}

/** Checks the edited email: { to: [address], subject, body } or { error }. `needRecipient` is off for a
 * request to the admins, who can fill the address in when they approve. */
function parseRfiEmail(b, { needRecipient }) {
  const { list: to, error } = parseEmailList(b?.to);
  const subject = String(b?.subject || "").replace(/\s+/g, " ").trim();
  const body = String(b?.body || "").replace(/\r\n/g, "\n").trim();
  if (error) return { error };
  if (needRecipient && !to.length) return { error: "Enter the client's email address." };
  if (!subject) return { error: "Subject is required." };
  if (!body) return { error: "The message is empty." };
  if (subject.length > MAX_SUBJECT || body.length > MAX_BODY) return { error: "The subject or message is too long." };
  return { to, subject, body };
}

/** An RFI's `clientEmail` as the API returns it; null when no email was ever requested. */
function toRfiEmailRow(e) {
  if (!e?.status) return null;
  const iso = (d) => (d ? new Date(d).toISOString() : "");
  return {
    status: e.status,
    to: (e.to || []).join(", "),
    subject: e.subject || "",
    body: e.body || "",
    requested_by: e.requestedBy || "",
    requested_at: iso(e.requestedAt),
    reviewed_by: e.reviewedBy || "",
    reviewed_at: iso(e.reviewedAt),
    reject_reason: e.rejectReason || "",
  };
}

module.exports = { parseEmailList, buildRfiEmailDraft, parseRfiEmail, toRfiEmailRow, rfiEmailName, rfiEmailPdfName, refreshSavedEmail, linkedSubmissionNames };
