const mongoose = require("mongoose");
const createSafeRouter = require("../utils/safeRouter");
const { User, ChangeOrder, Record, CompletedLog } = require("../models");
const { requireAuth, requireRole, viewerOf } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const statusEngine = require("../services/statusEngine");
const { canEditInvoiceReleased, canDeleteChangeOrders } = require("../services/settingsService");
const { teamMatch } = require("../services/recordVisibility");
const {
  getLinkedTls,
  getManagementUsersForTeamlead,
  getAllTeamleadsInManagement,
  getChangeOrderApprovers,
  canApproveChangeOrder,
} = require("../services/userHelpers");
const { mountMarkupRoutes, deleteMarkupFiles } = require("../utils/markupRoutes");

const APPROVAL_VALUES = ["Pending", "Approved", "Rejected"];

/** A team-lead CO that hasn't been Approved yet — blocked from finance/invoice release. */
function isAwaitingApproval(co) {
  return !!co.requiresApproval && co.approval !== "Approved";
}

const AWAITING_APPROVAL_ERROR = "This change order needs management approval first.";

const router = createSafeRouter();

/**
 * Same team-visibility shape as recordVisibility.loadRecords(), applied to a
 * Change Order's own `team` field (see the model — set from the source
 * record's team when auto-added, or picked on the create/edit form
 * otherwise). Admins/management see every CO for the project; a blank team
 * (legacy rows never assigned one) stays visible to everyone rather than
 * disappearing.
 */
async function filterChangeOrdersForViewer(rows, username, role) {
  if (role === "admin" || role === "management") return rows;

  let linkedLower = null;
  let mgmtCross = null;
  let mgmtPeerTls = null;
  if (role === "user" || role === "coordinator" || role === "qaqc") {
    const linked = await getLinkedTls(username);
    linkedLower = linked.map((l) => l.toLowerCase());
  } else if (role === "team_lead") {
    mgmtCross = await getManagementUsersForTeamlead(username);
    mgmtPeerTls = {};
    for (const mu of mgmtCross) {
      mgmtPeerTls[mu] = (await getAllTeamleadsInManagement(mu)).map((p) => p.toLowerCase());
    }
  }

  const unameLower = (username || "").toLowerCase();

  return rows.filter((co) => {
    const teamLower = (co.team || "").toLowerCase();
    if (!teamLower) return true;

    if (role === "user" || role === "coordinator" || role === "qaqc") {
      if (linkedLower.length) return linkedLower.some((l) => teamMatch(teamLower, l));
      return role === "qaqc"; // qaqc w/ no linked TLs = auditor, sees all; user/coordinator = sees nothing
    }
    if (role === "team_lead") {
      if (teamMatch(teamLower, unameLower)) return true;
      for (const mu of mgmtCross) {
        const ml = mu.toLowerCase();
        if (teamMatch(teamLower, ml)) return true;
        if (mgmtPeerTls[mu].some((p) => teamMatch(teamLower, p))) return true;
      }
      return false;
    }
    return true;
  });
}

/** Roles that can create/edit Change Orders. Approving, billing, releasing and the
 * PE fee stay admin/management-only (see the routes below). */
const CO_EDIT_ROLES = ["admin", "management", "team_lead", "coordinator"];

/** Whether a team lead may edit this CO: one they raised, or one a coordinator raised for their
 * team. When that CO has no team (its project had no submissions yet), the coordinator must be linked to them. */
async function isTeamLeadsCo(co, username) {
  if (co.createdBy === username) return true;
  const creator = await User.findOne({ username: co.createdBy, role: "coordinator" }).select("linkedTls").lean();
  if (!creator) return false;
  const me = username.toLowerCase();
  const team = (co.team || "").toLowerCase();
  return team ? teamMatch(team, me) : (creator.linkedTls || []).some((t) => t.toLowerCase() === me);
}

/** The 403 message when a team lead or coordinator can't edit this CO, else null (always null for other
 * roles). `editTerms` as in coordinatorCoError: also refuse once Approved or released / invoiced. */
async function coEditError(req, co, { editTerms = true } = {}) {
  if (req.session.role !== "team_lead" || !co) return coordinatorCoError(req, co, { editTerms });
  if (!(await isTeamLeadsCo(co, req.session.username))) {
    return "You can only edit change orders you created, or that a coordinator created for your team.";
  }
  return editTerms ? coLockedError(co) : null;
}

/** Why a CO's terms are locked for team leads and coordinators, or null. */
function coLockedError(co) {
  if (co.approval === "Approved") return "This change order is already approved and can't be edited.";
  if (co.releasedToFinance || co.invoiceReleased === "Yes") return "This change order has been released and can't be edited.";
  return null;
}

/** A coordinator may only touch COs they can see (their linked teams' — same rule
 * as the list, filterChangeOrdersForViewer). With `editTerms`, also the team-lead
 * locks: no edits once Approved or released to finance / invoiced. Returns the 403
 * message, or null (always null for other roles). */
async function coordinatorCoError(req, co, { editTerms = true } = {}) {
  if (req.session.role !== "coordinator" || !co) return null;
  const visible = await filterChangeOrdersForViewer([co], req.session.username, "coordinator");
  if (!visible.length) return "This change order isn't in one of your linked teams.";
  return editTerms ? coLockedError(co) : null;
}

/** Client Approved Yes/No/Void + its date from the create/edit body. Returns
 * `{ error }` when Yes is picked without a date; the date is dropped on No/Void.
 * Void marks the CO voided (see the model). */
function parseClientApproval(b) {
  const voided = b.client_approved === "Void";
  const clientApproved = !voided && (b.client_approved === true || b.client_approved === "Yes");
  const dateRaw = String(b.client_approved_date || "").trim();
  if (clientApproved && !dateRaw) return { error: "Client approved date is required when Approved by Client is Yes." };
  return { voided, clientApproved, clientApprovedDate: clientApproved ? statusEngine.parseDate(dateRaw) : null };
}

const VOIDED_ERROR = "This change order is void and can't be sent to finance or invoiced.";

/** Fields to $set when a CO's voided flag changes. Voiding also takes it back
 * off the Finance Dashboard and clears its Invoice Released state. */
function voidUpdate(existing, voided, user) {
  if (!!existing?.voided === voided) return {};
  const out = { voided, voidedBy: user, voidedAt: new Date() };
  if (voided) {
    Object.assign(out, {
      releasedToFinance: false,
      releasedToFinanceBy: "",
      releasedToFinanceAt: null,
      financeAcknowledged: false,
      financeAcknowledgedBy: "",
      financeAcknowledgedAt: null,
      invoiceReleased: "",
      invoiceReleasedReason: "",
    });
  }
  return out;
}

function parseLinkedSubmissionIds(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => Number(v)).filter((n) => Number.isFinite(n)))];
}

/** Itemised changes from the create/edit body — rows without a description are dropped. */
function parseChangeItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((it) => {
      const amount = Number(it?.amount);
      return { description: String(it?.description || "").trim(), amount: Number.isFinite(amount) ? amount : 0 };
    })
    .filter((it) => it.description);
}

/** PE S&S calc fee from the body — only admins and management may set it; everyone else keeps `fallback`. */
function parsePeFee(b, role, fallback = 0) {
  if ((role !== "admin" && role !== "management") || b.pe_fee === undefined) return fallback;
  const fee = Number(b.pe_fee);
  return Number.isFinite(fee) && fee > 0 ? fee : 0;
}

/** Total = hours * rate + PE S&S calc fee. Itemised changes are a breakdown of it, not added in. */
function computeTotal(hours, amount, peFee = 0) {
  return hours * amount + (Number(peFee) || 0);
}

/**
 * The itemised changes' amounts may not add up to more than the total
 * (hours * rate + PE fee). Returns an error message, or null when it's fine.
 */
function checkItemsWithinTotal(total, changeItems) {
  const itemsTotal = changeItems.reduce((sum, it) => sum + it.amount, 0);
  if (itemsTotal > total + 1e-9) {
    return `Description of Changes amount (${itemsTotal.toFixed(2)}) can't be more than the Total (${total.toFixed(2)}).`;
  }
  return null;
}

/**
 * Moves billable submissions onto the CO they were just linked to (`target`).
 * For each linked submission that is billable and already sits on another CO:
 * it's pulled out of that CO's manual links, and if that other CO was
 * auto-added for it (sourceRecordId) the CO is removed from the list — unless
 * it still carries other linked submissions, in which case it's kept and only
 * detached from this submission.
 */
async function moveBillableSubmissionsToCo(target, linkedIds, user) {
  if (!linkedIds.length) return;
  const billable = await Record.find({ legacyId: { $in: linkedIds }, billable: "Yes" }).select("legacyId").lean();
  const billableIds = billable.map((r) => r.legacyId);
  if (!billableIds.length) return;

  const others = await ChangeOrder.find({
    _id: { $ne: target._id },
    $or: [{ linkedSubmissionIds: { $in: billableIds } }, { sourceRecordId: { $in: billableIds } }],
  });
  for (const co of others) {
    const remaining = (co.linkedSubmissionIds || []).filter((id) => !billableIds.includes(id));
    const isAutoSource = co.sourceRecordId != null && billableIds.includes(co.sourceRecordId);
    if (isAutoSource && !remaining.length) {
      await ChangeOrder.deleteOne({ _id: co._id });
      writeLog("DELETE-CHANGE-ORDER", `Change Order #${co.coNumber} (${co.changeType}) replaced by link to CO #${target.coNumber}`, user, co.project);
      continue;
    }
    co.linkedSubmissionIds = remaining;
    if (isAutoSource) co.sourceRecordId = null;
    co.updatedBy = user;
    co.updatedAt = new Date();
    await co.save();
  }
}

/** Marks every submission tied to a CO (manual links + auto-add source) as Invoice Released = Yes. */
async function releaseLinkedRecordInvoices(co) {
  const ids = new Set(co.linkedSubmissionIds || []);
  if (co.sourceRecordId != null) ids.add(co.sourceRecordId);
  if (!ids.size) return;
  await Record.updateMany({ legacyId: { $in: [...ids] } }, { $set: { invoiceReleased: "Yes" } });
  // Mirror onto the Completed Log snapshots so the sent-to-finance percentage lock holds there too.
  await CompletedLog.updateMany({ recordId: { $in: [...ids] } }, { $set: { invoiceReleased: "Yes" } });
}

/**
 * Builds markupPoints from the form's `[{ id?, text }]`, dropping blank rows.
 * An id is kept only when it's one of `existing`'s points, so the marks tied
 * to that point (markupDocs[].marks[].questionId) stay connected.
 */
function parsePoints(raw, existing = []) {
  if (!Array.isArray(raw)) return [];
  const known = new Set(existing.map((p) => String(p._id)));
  return raw
    .slice(0, 500)
    .map((p) => ({ id: String(p?.id || ""), text: String(p?.text || "").trim() }))
    .filter((p) => p.text)
    .map((p) => (known.has(p.id) ? { _id: p.id, text: p.text } : { text: p.text }));
}

/** Replaces a CO doc's markupPoints from the form's list and drops marks tied to removed points. */
function applyPoints(co, raw) {
  co.markupPoints = parsePoints(raw, co.markupPoints || []);
  const kept = new Set(co.markupPoints.map((p) => String(p._id)));
  for (const doc of co.markupDocs || []) doc.marks = doc.marks.filter((m) => !m.questionId || kept.has(m.questionId));
}

const APP_TEXT_FIELDS = [
  ["customer", "customer"],
  ["attention", "attention"],
  ["cc", "cc"],
  ["project", "project"],
  ["job_number", "jobNumber"],
  ["from", "from"],
  ["areas_revised", "areasRevised"],
  ["description", "description"],
  ["detailed_account", "detailedAccount"],
];
const APP_TEXT_MAX = { description: 2000, detailed_account: 5000 }; // others: 500

/** Request body `application` (snake_case, from ChangeOrderApplicationFields) → model shape; null when not sent. */
function parseApplication(raw, user) {
  if (!raw || typeof raw !== "object") return null;
  const str = (v, max = 500) => String(v ?? "").trim().slice(0, max);
  const rows = (list) =>
    (Array.isArray(list) ? list : [])
      .map((r) => ({ text: str(r?.text), date: /^\d{4}-\d{2}-\d{2}$/.test(String(r?.date || "")) ? String(r.date) : "" }))
      .filter((r) => r.text || r.date)
      .slice(0, 20);
  const out = {};
  for (const [key, field] of APP_TEXT_FIELDS) out[field] = str(raw[key], APP_TEXT_MAX[key] || 500);
  out.contractDocs = rows(raw.contract_docs);
  out.shopDrawings = rows(raw.shop_drawings);
  out.savedBy = user;
  out.savedAt = new Date();
  return out;
}

function applicationRow(app) {
  if (!app) return null;
  const out = {};
  for (const [key, field] of APP_TEXT_FIELDS) out[key] = app[field] || "";
  out.contract_docs = (app.contractDocs || []).map((r) => ({ text: r.text || "", date: r.date || "" }));
  out.shop_drawings = (app.shopDrawings || []).map((r) => ({ text: r.text || "", date: r.date || "" }));
  out.saved_by = app.savedBy || "";
  out.saved_at = app.savedAt ? new Date(app.savedAt).toISOString() : "";
  return out;
}

/** The client's answers (Approve / Reject / Revise and resubmit), oldest first — see the model's clientResponses. */
function clientResponseRows(co) {
  return (co.clientResponses || []).map((r) => ({
    decision: r.decision,
    comment: r.comment || "",
    by: r.by || "",
    at: r.at ? new Date(r.at).toISOString() : "",
  }));
}

function toRow(co) {
  return {
    client_responses: clientResponseRows(co),
    application: applicationRow(co.application),
    id: String(co._id),
    project: co.project,
    co_number: co.coNumber,
    team: co.team || "",
    date: co.date ? statusEngine.fmtDateOnlyISO(co.date) : "",
    change_type: co.changeType || "",
    notes: co.notes || "",
    hours: co.hours ?? 0,
    linked_submission_ids: co.linkedSubmissionIds || [],
    approval: co.approval || "Pending",
    requires_approval: !!co.requiresApproval,
    approval_by: co.approvalBy || "",
    approval_at: co.approvalAt ? new Date(co.approvalAt).toISOString() : "",
    billed: !!co.billed,
    client_approved: !!co.clientApproved,
    client_approved_date: co.clientApprovedDate ? statusEngine.fmtDateOnlyISO(co.clientApprovedDate) : "",
    voided: !!co.voided,
    voided_by: co.voidedBy || "",
    voided_at: co.voidedAt ? new Date(co.voidedAt).toISOString() : "",
    invoice_released: co.invoiceReleased || "",
    invoice_released_reason: co.invoiceReleasedReason || "",
    invoice_released_by: co.invoiceReleasedBy || "",
    invoice_released_at: co.invoiceReleasedAt ? new Date(co.invoiceReleasedAt).toISOString() : "",
    currency: co.currency || "USD",
    amount: co.amount ?? 0,
    change_items: (co.changeItems || []).map((it) => ({ description: it.description || "", amount: it.amount ?? 0 })),
    pe_fee: co.peFee ?? 0,
    total: co.total ?? 0,
    released_to_finance: !!co.releasedToFinance,
    released_to_finance_by: co.releasedToFinanceBy || "",
    released_to_finance_at: co.releasedToFinanceAt ? new Date(co.releasedToFinanceAt).toISOString() : "",
    finance_acknowledged: !!co.financeAcknowledged,
    finance_acknowledged_by: co.financeAcknowledgedBy || "",
    finance_acknowledged_at: co.financeAcknowledgedAt ? new Date(co.financeAcknowledgedAt).toISOString() : "",
    created_by: co.createdBy || "",
    created_at: co.createdAt ? new Date(co.createdAt).toISOString() : "",
    updated_by: co.updatedBy || "",
    updated_at: co.updatedAt ? new Date(co.updatedAt).toISOString() : "",
    // Mark Up workspace — see the model's markupPoints / markupDocs.
    points: (co.markupPoints || []).map((p) => ({ id: String(p._id), text: p.text })),
    markup_doc_count: (co.markupDocs || []).length,
  };
}

/** GET /api/change-orders?project=X — list a project's change orders, newest first,
 * scoped to the viewer's own team (see filterChangeOrdersForViewer above). Each
 * row also carries `approvers` (who can approve it) and `can_approve` (whether
 * the viewer is one of them — admins always are). */
router.get("/", requireAuth, async (req, res) => {
  const project = String(req.query.project || "").trim();
  if (!project) return res.json({ change_orders: [] });
  const { username, role } = viewerOf(req);
  const rows = await ChangeOrder.find({ project }).sort({ createdAt: -1 }).lean();
  const visible = await filterChangeOrdersForViewer(rows, username, role);

  const approversByTeam = new Map();
  const out = [];
  for (const co of visible) {
    const teamKey = (co.team || "").toLowerCase();
    if (!approversByTeam.has(teamKey)) approversByTeam.set(teamKey, await getChangeOrderApprovers(co.team));
    const approvers = approversByTeam.get(teamKey);
    // Admin/management-created COs keep the old rule: any admin/management can set approval.
    const canApprove =
      req.session.role === "admin" || (role === "management" && (!co.requiresApproval || approvers.includes(username)));
    // Team leads: whether this CO is theirs to edit while it's still open (the client adds the open check).
    const ownCo = role === "team_lead" ? { is_own: await isTeamLeadsCo(co, username) } : {};
    out.push({ ...toRow(co), approvers, can_approve: canApprove, ...ownCo });
  }
  res.json({ change_orders: out });
});

// A team-lead CO still Pending approval this many days after it was submitted
// shows up on the Reminders page (same threshold as rfis.js's RFI reminders).
const APPROVAL_REMINDER_AFTER_DAYS = 5;

/**
 * GET /api/change-orders/reminders — team-lead COs still Pending approval more
 * than APPROVAL_REMINDER_AFTER_DAYS days since they were submitted (approvalAt
 * is set when a rejected CO is resubmitted, else createdAt). Oldest first.
 * Admins see all; management only the ones they can approve; team leads only
 * their own.
 */
router.get("/reminders", requireRole("admin", "management", "team_lead"), async (req, res) => {
  const { username, role } = viewerOf(req);
  const today = statusEngine.todayUTC();
  const cutoff = new Date(today.getTime() - APPROVAL_REMINDER_AFTER_DAYS * 86400000);
  const query = { requiresApproval: true, approval: "Pending" };
  if (role === "team_lead") query.createdBy = username;
  const candidates = await ChangeOrder.find(query).lean();

  const approversByTeam = new Map();
  const reminders = [];
  for (const co of candidates) {
    const since = co.approvalAt || co.createdAt;
    if (!since || since >= cutoff) continue;
    const teamKey = (co.team || "").toLowerCase();
    if (!approversByTeam.has(teamKey)) approversByTeam.set(teamKey, await getChangeOrderApprovers(co.team));
    const approvers = approversByTeam.get(teamKey);
    if (role === "management" && !approvers.includes(username)) continue;
    const sinceDay = statusEngine.parseDate(since);
    reminders.push({
      ...toRow(co),
      approvers,
      pending_since: statusEngine.fmtDateOnlyISO(sinceDay),
      days_pending: statusEngine.daysBetween(today, sinceDay),
    });
  }
  reminders.sort((a, b) => b.days_pending - a.days_pending);
  res.json({ threshold_days: APPROVAL_REMINDER_AFTER_DAYS, reminders });
});

/** Team for a CO created without one: the first linked submission's team, else the
 * project's most recent submission's team, else "" (blank = visible to everyone). */
async function deriveTeam(project, linkedIds) {
  const ids = (linkedIds || []).map(Number).filter(Number.isFinite);
  const query = ids.length ? { legacyId: { $in: ids } } : { project };
  const rec = await Record.findOne(query).sort({ createdAt: -1 }).select("team").lean();
  return rec?.team || "";
}

/** POST /api/change-orders — create a change order (admin/management/team_lead).
 * A team lead's CO is always for their own team and, like any other new CO, needs
 * no approval. requiresApproval is never set on new COs; it only remains on older
 * team-lead COs still going through POST /:id/approval. A coordinator's CO takes
 * its team from the project like admin/management's, must land in one of their
 * linked teams, and — like a team lead's — can't set approval or billed. */
router.post("/", requireRole(...CO_EDIT_ROLES), async (req, res) => {
  const user = req.session.username;
  const isTl = req.session.role === "team_lead";
  // Team leads and coordinators can't decide approval/billed — management's call.
  const isRestricted = isTl || req.session.role === "coordinator";
  const b = req.body;
  try {
    const project = String(b.project || "").trim();
    const coNumber = String(b.co_number || "").trim();
    const dateRaw = String(b.date || "").trim();
    const changeType = String(b.change_type || "").trim();

    if (!project || !coNumber || !dateRaw || !changeType) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields." });
    }

    const clientApproval = parseClientApproval(b);
    if (clientApproval.error) return res.status(400).json({ ok: false, error: clientApproval.error });

    const linkedIds = parseLinkedSubmissionIds(b.linked_submission_ids);
    const team = isTl ? user : String(b.team || "").trim() || (await deriveTeam(project, linkedIds));
    if (await coordinatorCoError(req, { team }, { editTerms: false })) {
      return res.status(403).json({ ok: false, error: "You can only create change orders for your linked teams." });
    }

    const hours = Number(b.hours);
    const hoursVal = Number.isFinite(hours) ? hours : 0;
    const amount = Number(b.amount);
    const amountVal = Number.isFinite(amount) ? amount : 0;
    const changeItems = parseChangeItems(b.change_items);
    const peFee = parsePeFee(b, req.session.role);
    const total = computeTotal(hoursVal, amountVal, peFee);
    const totalError = checkItemsWithinTotal(total, changeItems);
    if (totalError) return res.status(400).json({ ok: false, error: totalError });
    const co = await ChangeOrder.create({
      project,
      coNumber,
      team,
      date: statusEngine.parseDate(dateRaw),
      changeType,
      notes: String(b.notes || "").trim(),
      hours: hoursVal,
      linkedSubmissionIds: linkedIds,
      approval: !isRestricted && APPROVAL_VALUES.includes(b.approval) ? b.approval : "Pending",
      requiresApproval: false,
      billed: isRestricted ? false : !!b.billed,
      clientApproved: clientApproval.clientApproved,
      clientApprovedDate: clientApproval.clientApprovedDate,
      ...voidUpdate(null, clientApproval.voided, user),
      currency: String(b.currency || "USD").trim() || "USD",
      amount: amountVal,
      changeItems,
      peFee,
      total,
      application: parseApplication(b.application, user),
      markupPoints: parsePoints(b.points),
      createdBy: user,
      createdAt: new Date(),
    });

    await moveBillableSubmissionsToCo(co, co.linkedSubmissionIds || [], user);

    writeLog("ADD-CHANGE-ORDER", `project='${project}' co='${coNumber}'`, user);
    res.json({ ok: true, message: `Change Order #${coNumber} created.`, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** PUT /api/change-orders/:id — edit an existing change order (admin/management,
 * or the team lead who raised it or whose coordinator raised it for their team (isTeamLeadsCo), until it's Approved or released to finance /
 * invoiced — saving a Rejected one resubmits it as Pending). A coordinator gets the
 * same limits on any CO in their linked teams, not just ones they raised. */
router.put("/:id", requireRole(...CO_EDIT_ROLES), async (req, res) => {
  const user = req.session.username;
  const role = req.session.role;
  const isRestricted = role === "team_lead" || role === "coordinator";
  const b = req.body;
  try {
    const existing = await ChangeOrder.findById(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: "Change order not found." });
    const editErr = await coEditError(req, existing);
    if (editErr) return res.status(403).json({ ok: false, error: editErr });

    const project = String(b.project || "").trim();
    const coNumber = String(b.co_number || "").trim();
    const dateRaw = String(b.date || "").trim();
    const changeType = String(b.change_type || "").trim();

    if (!project || !coNumber || !dateRaw || !changeType) {
      return res.status(400).json({ ok: false, error: "Please fill all required fields." });
    }

    const clientApproval = parseClientApproval(b);
    if (clientApproval.error) return res.status(400).json({ ok: false, error: clientApproval.error });
    if (clientApproval.voided && !existing.voided && existing.invoiceNumber) {
      return res.status(400).json({ ok: false, error: "Finance has already invoiced this change order, so it can't be voided." });
    }

    const hours = Number(b.hours);
    const hoursVal = Number.isFinite(hours) ? hours : 0;
    const amount = Number(b.amount);
    const amountVal = Number.isFinite(amount) ? amount : 0;
    const changeItems = parseChangeItems(b.change_items);
    const peFee = parsePeFee(b, role, existing.peFee || 0);
    const total = computeTotal(hoursVal, amountVal, peFee);
    const totalError = checkItemsWithinTotal(total, changeItems);
    if (totalError) return res.status(400).json({ ok: false, error: totalError });
    // The form no longer has a Team field — only touch `team` if one is sent
    // (never for a team lead or coordinator: the CO stays on its team).
    const teamUpdate = !isRestricted && String(b.team || "").trim() ? { team: String(b.team).trim() } : {};

    // Approval only moves through someone allowed to approve this CO; a team
    // lead's or coordinator's edit always (re)submits it as Pending.
    let approval = existing.approval || "Pending";
    if (isRestricted) approval = "Pending";
    else if (APPROVAL_VALUES.includes(b.approval) && (!existing.requiresApproval || (await canApproveChangeOrder(user, role, existing.team)))) {
      approval = b.approval;
    }
    const approvalUpdate =
      approval !== (existing.approval || "Pending") ? { approval, approvalBy: user, approvalAt: new Date() } : {};

    existing.set({
      project,
      coNumber,
      ...teamUpdate,
      date: statusEngine.parseDate(dateRaw),
      changeType,
      notes: String(b.notes || "").trim(),
      hours: hoursVal,
      linkedSubmissionIds: parseLinkedSubmissionIds(b.linked_submission_ids),
      ...approvalUpdate,
      billed: isRestricted ? existing.billed : !!b.billed,
      clientApproved: clientApproval.clientApproved,
      clientApprovedDate: clientApproval.clientApprovedDate,
      ...voidUpdate(existing, clientApproval.voided, user),
      currency: String(b.currency || "USD").trim() || "USD",
      amount: amountVal,
      changeItems,
      peFee,
      total,
      // Only replaced when the form sends it (it does once the application has been filled in).
      ...(b.application ? { application: parseApplication(b.application, user) } : {}),
      updatedBy: user,
      updatedAt: new Date(),
    });
    // Points (the "Points" list under Notes, also used by Mark Up) — only replaced when sent.
    if (Array.isArray(b.points)) applyPoints(existing, b.points);
    const co = await existing.save();

    if (!isAwaitingApproval(co)) await moveBillableSubmissionsToCo(co, co.linkedSubmissionIds || [], user);
    // Already-released CO: newly linked submissions follow its released state.
    if (co.invoiceReleased === "Yes") await releaseLinkedRecordInvoices(co);

    writeLog("EDIT-CHANGE-ORDER", `project='${project}' co='${coNumber}'`, user);
    res.json({ ok: true, message: `Change Order #${coNumber} updated.`, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** POST /api/change-orders/:id/application — saves just the CO application PDF
 * details ("Download Application" in the CO edit modal). Same roles as
 * editing a CO; a team lead only for COs they may edit (isTeamLeadsCo). Unlike PUT it isn't blocked
 * once the CO is approved/released (it's paperwork, not the CO's terms), and it
 * doesn't bump updatedAt, so it doesn't show up as a CO edit in Activity. */
router.post("/:id/application", requireRole(...CO_EDIT_ROLES), async (req, res) => {
  const user = req.session.username;
  try {
    const co = await ChangeOrder.findById(req.params.id);
    if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
    const editErr = await coEditError(req, co, { editTerms: false });
    if (editErr) return res.status(403).json({ ok: false, error: editErr });
    const application = parseApplication(req.body?.application, user);
    if (!application) return res.status(400).json({ ok: false, error: "No application details sent." });
    co.application = application;
    await co.save();
    writeLog("CHANGE-ORDER-APPLICATION", `project='${co.project}' co='${co.coNumber}'`, user);
    res.json({ ok: true, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: `Error: ${e.message}` });
  }
});

/** DELETE /api/change-orders/:id — gated by the Settings page's "who can delete
 * change orders" list (settingsService.canDeleteChangeOrders), not a shared password.
 * Coordinators always can, but only for COs they could still edit (coordinatorCoError). */
router.delete("/:id", requireAuth, async (req, res) => {
  if (!(await canDeleteChangeOrders(req.session.userId, req.session.role))) {
    return res.status(403).json({ ok: false, error: "You don't have permission to delete change orders." });
  }
  try {
    if (req.session.role === "coordinator" && mongoose.isValidObjectId(req.params.id)) {
      const coordErr = await coordinatorCoError(req, await ChangeOrder.findById(req.params.id).lean());
      if (coordErr) return res.status(403).json({ ok: false, error: coordErr });
    }
    const co = await ChangeOrder.findByIdAndDelete(req.params.id);
    if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
    deleteMarkupFiles(co.markupDocs);
    // `project` passed through so the submission detail page's Activity
    // panel can recover this after the document itself is gone (see
    // GET /api/activity-log/project and logging.js's writeLog()).
    writeLog(
      "DELETE-CHANGE-ORDER",
      `Change Order #${co.coNumber} (${co.changeType}) deleted`,
      req.session.username,
      co.project
    );
    res.json({ ok: true, message: `Change Order #${co.coNumber} deleted.` });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/change-orders/:id/approval — set approval to Pending/Approved/Rejected.
 * A team lead's CO (requiresApproval) can only be decided by an admin or one of
 * its team's management approvers — management users with that team lead in
 * their allowed teams, or with no teams assigned at all (see
 * userHelpers.getChangeOrderApprovers). Other COs: any admin/management.
 */
router.post("/:id/approval", requireRole("admin", "management"), async (req, res) => {
  const user = req.session.username;
  const approval = String(req.body.approval || "").trim();
  if (!APPROVAL_VALUES.includes(approval)) {
    return res.status(400).json({ ok: false, error: "Invalid approval value." });
  }
  try {
    const existing = await ChangeOrder.findById(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: "Change order not found." });
    if (existing.requiresApproval && !(await canApproveChangeOrder(user, req.session.role, existing.team))) {
      return res.status(403).json({ ok: false, error: "You're not an approver for this team's change orders." });
    }
    if (existing.approval === "Approved" && approval === "Rejected") {
      return res.status(400).json({ ok: false, error: "This change order is already approved and can't be rejected." });
    }

    existing.set({ approval, approvalBy: user, approvalAt: new Date(), updatedBy: user, updatedAt: new Date() });
    const co = await existing.save();
    if (co.requiresApproval && approval === "Approved") {
      await moveBillableSubmissionsToCo(co, co.linkedSubmissionIds || [], user);
    }
    writeLog("CHANGE-ORDER-APPROVAL", `co='${co.coNumber}' approval='${approval}'`, user, co.project);
    res.json({ ok: true, approval, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** POST /api/change-orders/:id/billed — set the billed flag (admin/management only). */
router.post("/:id/billed", requireRole("admin", "management"), async (req, res) => {
  const billed = !!req.body.billed;
  try {
    const co = await ChangeOrder.findByIdAndUpdate(
      req.params.id,
      { billed, updatedBy: req.session.username, updatedAt: new Date() },
      { new: true }
    );
    if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
    writeLog("CHANGE-ORDER-BILLED", `co='${co.coNumber}' billed='${billed}'`, req.session.username);
    res.json({ ok: true, billed });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * The submissions a CO is tied to — its auto-add source (sourceRecordId) plus
 * whatever was manually linked (linkedSubmissionIds) — that aren't yet
 * Completed (same "completed"/"completed_overdue" tag statusEngine.computeStatus
 * gives the submissions list). Empty when the CO has no related submissions
 * at all, since there's nothing to block on.
 */
async function getIncompleteLinkedSubmissions(co) {
  const ids = new Set(co.linkedSubmissionIds || []);
  if (co.sourceRecordId != null) ids.add(co.sourceRecordId);
  if (!ids.size) return [];

  const records = await Record.find({ legacyId: { $in: [...ids] } })
    .select("legacyId submissionName status dueDate")
    .lean();
  return records
    .filter((r) => !statusEngine.computeStatus(r.dueDate, r.status).tag.startsWith("completed"))
    .map((r) => ({ id: r.legacyId, name: r.submissionName || "" }));
}

/**
 * POST /api/change-orders/:id/invoice-released — set "" | "Yes" | "No", with
 * a required reason whenever the value is "No" (surfaced on the Management
 * Dashboard's Yes/No lists). Permission-gated the same way as Record's
 * Invoice Released field — see settingsService.canEditInvoiceReleased — not
 * a role check, since a non-management user can be individually granted
 * this via the Settings page.
 *
 * Setting it to "Yes" also auto-releases the CO to Finance (if it hasn't
 * been already) — an invoice can't really be released before finance has
 * it, so the two workflows would otherwise drift out of sync waiting on a
 * separate manual "Release" click for something that's already happened.
 * That auto-release (and the Yes itself) is blocked unless both:
 *   1. every submission the CO is tied to is Completed (getIncompleteLinkedSubmissions), and
 *   2. the CO is Approved by Client = Yes with a client approved date.
 */
router.post("/:id/invoice-released", requireAuth, async (req, res) => {
  const allowed = await canEditInvoiceReleased(req.session.userId, req.session.role);
  if (!allowed) return res.status(403).json({ ok: false, error: "Permission denied" });

  const value = String(req.body.invoice_released ?? "").trim();
  if (!["", "Yes", "No"].includes(value)) {
    return res.status(400).json({ ok: false, error: "Invalid invoice released value." });
  }
  const reason = String(req.body.reason || "").trim();
  if (value === "No" && !reason) {
    return res.status(400).json({ ok: false, error: "A reason is required when Invoice Released is No." });
  }

  try {
    const existing = await ChangeOrder.findById(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: "Change order not found." });

    if (value === "Yes" && existing.voided) {
      return res.status(400).json({ ok: false, error: VOIDED_ERROR });
    }
    if (value === "Yes" && isAwaitingApproval(existing)) {
      return res.status(400).json({ ok: false, error: AWAITING_APPROVAL_ERROR });
    }
    if (value === "Yes") {
      // Both conditions are checked together so the user sees every blocker at once.
      const clientApprovalMissing = !existing.clientApproved || !existing.clientApprovedDate;
      const incomplete = await getIncompleteLinkedSubmissions(existing);
      if (clientApprovalMissing || incomplete.length) {
        const reasons = [];
        if (clientApprovalMissing) reasons.push("the CO isn't approved by the client (Approved by Client = Yes with a client approved date)");
        if (incomplete.length) {
          reasons.push(`${incomplete.length} linked submission${incomplete.length > 1 ? "s are" : " is"} not completed yet`);
        }
        return res.status(400).json({
          ok: false,
          error: `Invoice can't be released — ${reasons.join(" and ")}.`,
          client_approval_missing: clientApprovalMissing,
          incomplete_submissions: incomplete,
        });
      }
    }

    const update = {
      invoiceReleased: value,
      invoiceReleasedReason: value === "No" ? reason : "",
      invoiceReleasedBy: req.session.username,
      invoiceReleasedAt: new Date(),
      updatedBy: req.session.username,
      updatedAt: new Date(),
    };
    const autoReleasedToFinance = value === "Yes" && !existing.releasedToFinance;
    if (autoReleasedToFinance) {
      update.releasedToFinance = true;
      update.releasedToFinanceBy = req.session.username;
      update.releasedToFinanceAt = new Date();
    }

    const co = await ChangeOrder.findByIdAndUpdate(req.params.id, update, { new: true });
    if (value === "Yes") await releaseLinkedRecordInvoices(co);

    writeLog(
      "CHANGE-ORDER-INVOICE-RELEASED",
      `co='${co.coNumber}' invoice_released='${value || "(not set)"}'${value === "No" ? ` reason='${reason}'` : ""}`,
      req.session.username
    );
    if (autoReleasedToFinance) {
      writeLog(
        "CHANGE-ORDER-RELEASE-TO-FINANCE",
        `co='${co.coNumber}' released_to_finance='true' (auto, invoice released)`,
        req.session.username
      );
    }
    res.json({ ok: true, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/change-orders/:id/release-to-finance — hands a CO off to the
 * Finance dashboard (admin/management only, a plain role split rather than
 * a Settings permission list). Un-releasing (released:false) also clears any
 * finance acknowledgement, since an unreleased CO has nothing to acknowledge.
 */
router.post("/:id/release-to-finance", requireRole("admin", "management"), async (req, res) => {
  const released = !!req.body.released;
  try {
    if (released) {
      const existing = await ChangeOrder.findById(req.params.id).select("requiresApproval approval voided").lean();
      if (!existing) return res.status(404).json({ ok: false, error: "Change order not found." });
      if (existing.voided) return res.status(400).json({ ok: false, error: VOIDED_ERROR });
      if (isAwaitingApproval(existing)) return res.status(400).json({ ok: false, error: AWAITING_APPROVAL_ERROR });
    }
    const update = {
      releasedToFinance: released,
      releasedToFinanceBy: req.session.username,
      releasedToFinanceAt: new Date(),
      updatedBy: req.session.username,
      updatedAt: new Date(),
    };
    if (!released) {
      update.financeAcknowledged = false;
      update.financeAcknowledgedBy = "";
      update.financeAcknowledgedAt = null;
    }
    const co = await ChangeOrder.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });

    writeLog(
      "CHANGE-ORDER-RELEASE-TO-FINANCE",
      `co='${co.coNumber}' released_to_finance='${released}'`,
      req.session.username
    );
    res.json({ ok: true, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/change-orders/:id/finance-acknowledge — Finance (or admin)
 * acknowledges a CO already released to finance. Feeds back onto the
 * Management Dashboard's own Acknowledged column.
 */
router.post("/:id/finance-acknowledge", requireRole("admin", "finance"), async (req, res) => {
  try {
    const existing = await ChangeOrder.findById(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: "Change order not found." });
    if (!existing.releasedToFinance) {
      return res.status(400).json({ ok: false, error: "This change order hasn't been released to finance yet." });
    }

    const acknowledged = req.body.acknowledged === undefined ? true : !!req.body.acknowledged;
    const co = await ChangeOrder.findByIdAndUpdate(
      req.params.id,
      {
        financeAcknowledged: acknowledged,
        financeAcknowledgedBy: req.session.username,
        financeAcknowledgedAt: new Date(),
      },
      { new: true }
    );

    writeLog(
      "CHANGE-ORDER-FINANCE-ACKNOWLEDGE",
      `co='${co.coNumber}' finance_acknowledged='${acknowledged}'`,
      req.session.username
    );
    res.json({ ok: true, change_order: toRow(co) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/** GET /api/change-orders/backfill-team — admin only, one-off repair: fill in `team`
 * (added after these rows existed) on auto-added COs from their source record. Manually
 * created COs have no source record to pull a team from — left blank (visible to
 * everyone until someone edits them in with a team). */
router.get("/backfill-team", requireRole("admin"), async (req, res) => {
  try {
    const missing = await ChangeOrder.find({
      team: { $in: [null, ""] },
      sourceRecordId: { $ne: null },
    }).lean();
    let updated = 0;
    for (const co of missing) {
      const record = await Record.findOne({ legacyId: co.sourceRecordId }).select("team").lean();
      if (record && record.team) {
        await ChangeOrder.updateOne({ _id: co._id }, { team: record.team });
        updated++;
      }
    }
    writeLog("BACKFILL-CO-TEAM", `Updated ${updated} change_orders rows`, req.session.username);
    res.type("text").send(`Backfill done. Updated ${updated} rows.`);
  } catch (e) {
    res.type("text").status(500).send(`Error: ${e.message}`);
  }
});

// ---------------------------------------------------------------------------
// Mark Up workspace — the same PDF markup tool RFIs use (utils/markupRoutes.js),
// with the CO's markupPoints in place of an RFI's questions.
// ---------------------------------------------------------------------------

const CO_MARKUP_ROLES = CO_EDIT_ROLES;

/** Same team-lead/coordinator limits as PUT /:id: a team lead may only mark up COs
 * they or their team's coordinator created, a coordinator only COs in their linked teams — both until they're
 * Approved or released. Returns the 403 message, or null. */
async function coMarkupEditError(req, id) {
  if (!["team_lead", "coordinator"].includes(req.session.role)) return null;
  // A CO that doesn't exist passes: the route itself answers 404.
  return coEditError(req, await ChangeOrder.findById(id).select("createdBy team approval releasedToFinance invoiceReleased").lean());
}

async function requireCoMarkupEdit(req, res, next) {
  try {
    const err = mongoose.isValidObjectId(req.params.id) ? await coMarkupEditError(req, req.params.id) : null;
    if (err) return res.status(403).json({ ok: false, error: err });
    next();
  } catch (e) {
    next(e);
  }
}

const coLogLabel = (co) => `co='#${co.coNumber}'`;

function touch(co, user) {
  co.updatedBy = user;
  co.updatedAt = new Date();
}

/** PUT /api/change-orders/:id/details — just the CO's main fields and linked submissions, from the
 * Mark Up workspace without re-saving the whole form. Same rules as PUT /:id. Body: any of { co_number,
 * date, change_type, notes, hours, currency, amount, linked_submission_ids } — fields not sent are left alone. */
router.put("/:id/details", requireRole(...CO_MARKUP_ROLES), requireCoMarkupEdit, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Change order not found." });
  const user = req.session.username;
  const b = req.body || {};
  const co = await ChangeOrder.findById(req.params.id);
  if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });

  if (b.co_number !== undefined) co.coNumber = String(b.co_number ?? "").trim();
  if (b.change_type !== undefined) co.changeType = String(b.change_type ?? "").trim();
  if (b.date !== undefined) co.date = statusEngine.parseDate(String(b.date ?? "").trim());
  if (!co.coNumber || !co.date || !co.changeType) {
    return res.status(400).json({ ok: false, error: "CO #, Date and Change are required." });
  }
  if (b.notes !== undefined) co.notes = String(b.notes ?? "").trim();
  if (b.currency !== undefined) co.currency = String(b.currency ?? "").trim() || "USD";
  for (const key of ["hours", "amount"]) {
    if (b[key] === undefined) continue;
    const n = Number(b[key]);
    if (!Number.isFinite(n) || n < 0) return res.status(400).json({ ok: false, error: "Hours and Amount can't be negative or non-numeric." });
    co[key] = n;
  }
  if (b.hours !== undefined || b.amount !== undefined) {
    const total = computeTotal(co.hours || 0, co.amount || 0, co.peFee);
    const totalError = checkItemsWithinTotal(total, co.changeItems || []);
    if (totalError) return res.status(400).json({ ok: false, error: totalError });
    co.total = total;
  }
  const linksSent = Array.isArray(b.linked_submission_ids);
  if (linksSent) co.linkedSubmissionIds = parseLinkedSubmissionIds(b.linked_submission_ids);
  // A team lead's or coordinator's edit resubmits a Rejected CO, as in PUT /:id.
  if (["team_lead", "coordinator"].includes(req.session.role) && (co.approval || "Pending") !== "Pending") {
    co.set({ approval: "Pending", approvalBy: user, approvalAt: new Date() });
  }
  touch(co, user);
  await co.save();

  if (linksSent) {
    if (!isAwaitingApproval(co)) await moveBillableSubmissionsToCo(co, co.linkedSubmissionIds || [], user);
    // Already-released CO: newly linked submissions follow its released state.
    if (co.invoiceReleased === "Yes") await releaseLinkedRecordInvoices(co);
  }
  writeLog("EDIT-CHANGE-ORDER", `${coLogLabel(co)} (details from Mark Up)`, user, co.project);
  res.json({ ok: true, message: `Change Order #${co.coNumber} updated.`, change_order: toRow(co) });
});

/** POST /api/change-orders/:id/points — add a markup point. Body: { text }. */
router.post("/:id/points", requireRole(...CO_MARKUP_ROLES), requireCoMarkupEdit, async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ ok: false, error: "Point text is required." });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Change order not found." });
  const co = await ChangeOrder.findById(req.params.id);
  if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
  co.markupPoints.push({ text });
  touch(co, req.session.username);
  await co.save();
  const added = co.markupPoints[co.markupPoints.length - 1];
  writeLog("EDIT-CHANGE-ORDER", `${coLogLabel(co)} added markup point='${text}'`, req.session.username, co.project);
  res.json({ ok: true, change_order: toRow(co), point_id: String(added._id) });
});

/** PUT /api/change-orders/:id/points — replace the whole points list. Body: { points: [{ id?, text }] }.
 * Used by the CO modal to save its point edits before opening Mark Up. */
router.put("/:id/points", requireRole(...CO_MARKUP_ROLES), requireCoMarkupEdit, async (req, res) => {
  if (!Array.isArray(req.body?.points)) return res.status(400).json({ ok: false, error: "points must be a list." });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Change order not found." });
  const co = await ChangeOrder.findById(req.params.id);
  if (!co) return res.status(404).json({ ok: false, error: "Change order not found." });
  applyPoints(co, req.body.points);
  touch(co, req.session.username);
  await co.save();
  writeLog("EDIT-CHANGE-ORDER", `${coLogLabel(co)} updated markup points (${co.markupPoints.length})`, req.session.username, co.project);
  res.json({ ok: true, change_order: toRow(co) });
});

/** PUT /api/change-orders/:id/points/:pid — edit a markup point's text. Body: { text }. */
router.put("/:id/points/:pid", requireRole(...CO_MARKUP_ROLES), requireCoMarkupEdit, async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ ok: false, error: "Point text is required." });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Change order not found." });
  const co = await ChangeOrder.findById(req.params.id);
  const point = co?.markupPoints.id(req.params.pid);
  if (!point) return res.status(404).json({ ok: false, error: "Point not found." });
  point.text = text;
  touch(co, req.session.username);
  await co.save();
  writeLog("EDIT-CHANGE-ORDER", `${coLogLabel(co)} edited markup point='${text}'`, req.session.username, co.project);
  res.json({ ok: true, change_order: toRow(co) });
});

/** DELETE /api/change-orders/:id/points/:pid — remove a markup point and every mark tied to it. */
router.delete("/:id/points/:pid", requireRole(...CO_MARKUP_ROLES), requireCoMarkupEdit, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, error: "Change order not found." });
  const co = await ChangeOrder.findById(req.params.id);
  const point = co?.markupPoints.id(req.params.pid);
  if (!point) return res.status(404).json({ ok: false, error: "Point not found." });
  const { text } = point;
  point.deleteOne();
  for (const doc of co.markupDocs) doc.marks = doc.marks.filter((m) => m.questionId !== req.params.pid);
  touch(co, req.session.username);
  await co.save();
  writeLog("EDIT-CHANGE-ORDER", `${coLogLabel(co)} removed markup point='${text}'`, req.session.username, co.project);
  res.json({ ok: true, change_order: toRow(co) });
});

mountMarkupRoutes(router, {
  Model: ChangeOrder,
  name: "Change order",
  logPrefix: "CO",
  logLabel: coLogLabel,
  editRoles: CO_MARKUP_ROLES,
  checkEdit: coMarkupEditError,
});

module.exports = router;
// Reused by the project Weekly Status export (routes/projects.js) so its CO section
// shows the same team-scoped set as the project page.
module.exports.filterChangeOrdersForViewer = filterChangeOrdersForViewer;
// The client portal's CO rows (routes/clientPortal.js toCoRow): the application PDF details and the client's answers.
module.exports.applicationRow = applicationRow;
module.exports.clientResponseRows = clientResponseRows;
