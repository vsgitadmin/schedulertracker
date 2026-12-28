const createSafeRouter = require("../utils/safeRouter");
const { User, MonthlyTarget, Record, CompletedLog, Project, ChangeOrder } = require("../models");
const { requireRole } = require("../middleware/auth");
const { writeLog } = require("../services/logging");
const { getChangeOrderApprovers, getAllTeamleadsInManagement, getTeamsFromUsers } = require("../services/userHelpers");
const { teamMatch, completedLogToRow } = require("../services/recordVisibility");
const { computeStatus } = require("../services/statusEngine");
const { BILLING_STAGES, isChangeOrderSteelType } = require("../utils/billingStages");
const { displayPct } = require("../utils/percentage");

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_COPY_MONTHS = 24;
const DAY_MS = 86400000;
const TARGET_ROLES = ["team_lead", "management", "admin"];
const LINKABLE_ROLES = ["team_lead", "management"];

const router = createSafeRouter();

/** A real calendar "YYYY-MM-DD" as its UTC midnight, or null. */
function parseDay(v) {
  if (!DATE_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? d : null;
}

const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");

const roundCents = (n) => Math.round(n * 100) / 100;

/**
 * The "YYYY-MM-DD" a CompletedLog createdAt string was written on, or "". Most
 * are zoneless wall-clock text, some "MM-DD-YYYY", so it's read off the text —
 * parsing would shift them across a month boundary by the server's time zone.
 */
function logDay(value) {
  const v = String(value || "");
  const iso = v.match(/^\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const us = v.match(/^(\d{2})-(\d{2})-(\d{4})/);
  return us ? `${us[3]}-${us[1]}-${us[2]}` : "";
}

/** "ifa" / "ifc" for a submission type, or null for a type in neither stage. */
function stageOfType(type) {
  const t = String(type || "").trim().toUpperCase();
  return Object.keys(BILLING_STAGES).find((s) => BILLING_STAGES[s].includes(t)) ?? null;
}

/**
 * One submission on the report. Its dollar value is the same stage amount ×
 * percentage as the Percentage & Amount page; CO-type submissions are billed
 * as Change Orders and other types are in neither stage, so those have none.
 */
function submissionRow(row, projects) {
  const isCo = isChangeOrderSteelType(row.steelType);
  const stage = isCo ? null : stageOfType(row.submissionType);
  const project = projects.get(row.project);
  const stageAmount = stage === "ifa" ? project?.ifaAmount : project?.ifcAmount;
  const { status, tag } = computeStatus(row.dueDate, row.status);
  return {
    id: String(row._id),
    project: row.project || "",
    submission_name: row.submissionName || "",
    submission_type: row.submissionType || "",
    steel_type: row.steelType || "",
    added_on: row.addedOn || isoDay(row.createdAt),
    sub_date: isoDay(row.subDate),
    due_date: isoDay(row.dueDate),
    status,
    status_tag: tag,
    completed: /^COMPLETED/i.test(row.status || ""),
    stage: isCo ? "co" : stage,
    percentage: isCo ? null : displayPct(row.percentage),
    value: stage ? roundCents(((stageAmount || 0) * (Number(row.percentage) || 0)) / 100) : null,
  };
}

function changeOrderRow(co) {
  return {
    id: String(co._id),
    co_number: co.coNumber,
    project: co.project,
    change_type: co.changeType || "",
    date: isoDay(co.date || co.createdAt),
    currency: co.currency || "USD",
    total: co.total ?? 0,
    approval: co.approval || "Pending",
    requires_approval: !!co.requiresApproval,
    voided: !!co.voided,
    released_to_finance: !!co.releasedToFinance,
    finance_acknowledged: !!co.financeAcknowledged,
  };
}

/**
 * Who a user's Auto target adds up: `management` is [{ username, team_leads }],
 * `team_leads` the team leads linked directly. A management user covers their
 * linked team leads. An admin covers the users picked as their links, and unlike
 * a management user's, an admin's empty list means nobody rather than everybody.
 */
async function targetLinksOf(user) {
  if (user.role === "management") {
    return { management: [], team_leads: await getAllTeamleadsInManagement(user.username) };
  }
  if (user.role !== "admin") return { management: [], team_leads: [] };
  const linked = await User.find({ username: { $in: user.allowedTeams || [] }, role: { $in: LINKABLE_ROLES } })
    .sort({ username: 1 })
    .select("username role")
    .lean();
  const management = await Promise.all(
    linked
      .filter((u) => u.role === "management")
      .map(async (u) => ({ username: u.username, team_leads: await getAllTeamleadsInManagement(u.username) }))
  );
  return { management, team_leads: linked.filter((u) => u.role === "team_lead").map((u) => u.username) };
}

/**
 * The documents one month's Auto figure adds up. A management user with their
 * own target counts as that figure in place of their team leads; any other team
 * lead counts once, however many links reach them, so nothing is double counted.
 */
function autoDocs(ofMonth, links) {
  const docOf = (team) => ofMonth.find((t) => t.team === team);
  const setManagers = links.management.filter((m) => docOf(m.username));
  const covered = new Set(setManagers.flatMap((m) => m.team_leads));
  const leads = new Set([...links.team_leads, ...links.management.filter((m) => !docOf(m.username)).flatMap((m) => m.team_leads)]);
  return [
    ...setManagers.map((m) => docOf(m.username)),
    ...[...leads].filter((team) => !covered.has(team)).map(docOf).filter(Boolean),
  ];
}

/**
 * A user's target and bonus over every month in `targets`. A month with the
 * user's own document uses it; otherwise it's the sum of their links ("auto").
 */
function overallTarget(targets, username, links) {
  const overall = { target_amount: null, bonus_amount: null, target_source: null };
  const sources = new Set();
  for (const month of new Set(targets.map((t) => t.month))) {
    const ofMonth = targets.filter((t) => t.month === month);
    const own = ofMonth.filter((t) => t.team === username);
    const docs = own.length ? own : autoDocs(ofMonth, links);
    if (!docs.length) continue;
    sources.add(own.length ? "set" : "auto");
    for (const t of docs) {
      overall.target_amount = (overall.target_amount || 0) + t.targetAmount;
      overall.bonus_amount = (overall.bonus_amount || 0) + t.bonusAmount;
    }
  }
  if (sources.size) overall.target_source = sources.size > 1 ? "mixed" : [...sources][0];
  return overall;
}

/**
 * Whose work a user's target is measured against: an admin's linked management
 * users and every team lead their links reach; anyone else themself and their
 * team leads (none for a team lead).
 */
function peopleOf(user, links) {
  const leads = [...new Set([...links.team_leads, ...links.management.flatMap((m) => m.team_leads)])];
  leads.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return user.role === "admin" ? [...links.management.map((m) => m.username), ...leads] : [user.username, ...leads];
}

/**
 * The submissions with a sub date in the inclusive "YYYY-MM-DD" range `from`–`to`
 * (the creation date when they have none, including those only left in the
 * Completed Log) whose team belongs to one of `owners` (lowercase usernames),
 * oldest first. `ownerOf` maps a team to the longest username it matches, so
 * "John Smith"'s work is never also counted for "John"; `projects` has the
 * IFA/IFC amounts the rows are priced with.
 */
async function loadRangeSubmissions(from, to, owners) {
  const start = parseDay(from);
  const end = new Date(parseDay(to).getTime() + DAY_MS);
  const [allNames, live, archived] = await Promise.all([
    getTeamsFromUsers(),
    Record.find({
      $or: [{ subDate: { $gte: start, $lt: end } }, { subDate: null, createdAt: { $gte: start, $lt: end } }],
    }).lean(),
    CompletedLog.find({}).lean(),
  ]);

  const lowerNames = allNames.map((n) => n.toLowerCase()).sort((a, b) => b.length - a.length);
  const ownerOf = (team) => {
    const t = String(team || "").toLowerCase();
    return lowerNames.find((n) => teamMatch(t, n));
  };
  const isOurs = (row) => owners.has(ownerOf(row.team));

  // CompletedLog keeps createdAt as a string, so its range check happens here.
  // `rangeDay` is the "YYYY-MM-DD" that put each row in the range — what a
  // per-day or per-month breakdown of it should bucket by.
  const archivedRows = archived
    .map((e) => {
      const addedOn = logDay(e.createdAt);
      return { ...completedLogToRow(e), addedOn, rangeDay: logDay(e.subDate) || addedOn };
    })
    .filter((r) => isOurs(r) && r.rangeDay >= from && r.rangeDay <= to);
  const stillLive = new Set(
    await Record.find({ legacyId: { $in: archivedRows.map((r) => r.legacyId).filter((id) => id != null) } }).distinct("legacyId")
  );
  const liveRows = live.filter(isOurs).map((r) => ({ ...r, rangeDay: isoDay(r.subDate) || isoDay(r.createdAt) }));
  const rows = [...liveRows, ...archivedRows.filter((r) => !stillLive.has(r.legacyId))];
  const dayOf = (r) => isoDay(r.subDate) || r.addedOn || isoDay(r.createdAt);
  rows.sort((a, b) => dayOf(a).localeCompare(dayOf(b)));

  const projectDocs = await Project.find({ name: { $in: [...new Set(rows.map((r) => r.project))] } })
    .select("name ifaAmount ifcAmount")
    .lean();
  return { rows, ownerOf, projects: new Map(projectDocs.map((p) => [p.name, p])) };
}

/**
 * GET /api/targets/report?user=&from=&to= — admin only. `from`/`to` are
 * inclusive YYYY-MM-DD. One section for a team lead; for a management user,
 * their own first and then one per linked team lead. Each has the submissions
 * with a sub date in the range (the creation date when they have none, including those only left in the
 * Completed Log), the Change Orders dated in it, and that team lead's monthly
 * targets and bonuses summed over every month the range touches (null if none
 * are set). `overall` is the picked user's figures: see overallTarget. A
 * management user's target covers their whole team, so their own section has none.
 * An admin has no section of their own, only one per user linked to them: a linked
 * management user's carries their overall figures and their whole team's work, and
 * team leads who aren't linked get no section. `team_completed_value` is what a
 * section's target is measured against. `totals` counts each submission once.
 * A row goes to the longest username its team matches, so "John Smith"'s work
 * is never also counted for "John".
 */
router.get("/report", requireRole("admin"), async (req, res) => {
  const username = String(req.query.user || "").trim();
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  const start = parseDay(from);
  const toDay = parseDay(to);
  if (!start || !toDay || start > toDay) return res.status(400).json({ ok: false, error: "Invalid date range." });
  const end = new Date(toDay.getTime() + DAY_MS);

  const user = await User.findOne({ username, role: { $in: TARGET_ROLES } }).select("username role allowedTeams").lean();
  if (!user) return res.status(400).json({ ok: false, error: "Pick a team lead, management or admin user." });

  const links = await targetLinksOf(user);
  const people = peopleOf(user, links);

  const [{ rows, ownerOf, projects }, changeOrders, targets] = await Promise.all([
    loadRangeSubmissions(from, to, new Set(people.map((p) => p.toLowerCase()))),
    ChangeOrder.find({
      $or: [{ date: { $gte: start, $lt: end } }, { date: null, createdAt: { $gte: start, $lt: end } }],
    }).sort({ date: 1, createdAt: 1 }).lean(),
    MonthlyTarget.find({ team: { $in: [user.username, ...people] }, month: { $gte: from.slice(0, 7), $lte: to.slice(0, 7) } }).lean(),
  ]);

  const priced = (list) => roundCents(list.reduce((s, r) => s + (r.value || 0), 0));
  const allSubmissions = rows.map((r) => submissionRow(r, projects));
  const totals = {
    added_value: priced(allSubmissions),
    completed_value: priced(allSubmissions.filter((r) => r.completed)),
    submissions: allSubmissions.length,
  };

  const shown = user.role === "admin" ? [...links.management.map((m) => m.username), ...links.team_leads] : people;
  const sections = shown.map((team) => {
    const manager = links.management.find((m) => m.username === team);
    const owners = new Set([team, ...(manager ? manager.team_leads : [])].map((name) => name.toLowerCase()));
    const owned = (row) => owners.has(ownerOf(row.team));
    const isOwn = team === user.username && user.role === "management";
    const own = isOwn ? [] : targets.filter((t) => t.team === team);
    const managerOverall = manager && overallTarget(targets, team, { management: [], team_leads: manager.team_leads });
    const submissions = rows.filter(owned).map((r) => submissionRow(r, projects));
    const completedValue = priced(submissions.filter((r) => r.completed));
    return {
      team,
      role: isOwn || manager ? "management" : "team_lead",
      is_own: isOwn,
      target_amount: manager ? managerOverall.target_amount : own.length ? own.reduce((s, t) => s + t.targetAmount, 0) : null,
      bonus_amount: manager ? managerOverall.bonus_amount : own.length ? own.reduce((s, t) => s + t.bonusAmount, 0) : null,
      target_source: manager ? managerOverall.target_source : null,
      added_value: priced(submissions),
      completed_value: completedValue,
      team_completed_value: isOwn ? totals.completed_value : completedValue,
      submissions,
      change_orders: changeOrders.filter(owned).map(changeOrderRow),
    };
  });

  res.json({
    user: user.username,
    role: user.role,
    from,
    to,
    overall: overallTarget(targets, user.username, links),
    totals,
    sections,
  });
});

const MAX_SUMMARY_MONTHS = 36;

/**
 * Who a viewer may see on the Team Target card: an admin everyone (null), a
 * management user themself and their linked team leads, a team lead only
 * themself.
 */
async function visibleTargetUsers(username, role) {
  if (role === "admin") return null;
  if (role === "management") return new Set([username, ...(await getAllTeamleadsInManagement(username))]);
  return new Set([username]);
}

/**
 * GET /api/targets/summary?from=YYYY-MM&to=YYYY-MM — the Dashboard's Team
 * Target card, over the months `from`–`to` inclusive (a month, quarter, half,
 * year or any custom span; `?month=` is the same as from = to = month). Every
 * team lead, management and admin user with a target in any of those months
 * (their own, or Auto from their links: see overallTarget, summed month by
 * month), admins first, then management, then team leads, each with the
 * management users and team leads linked to them. Admins get everyone;
 * management users and team leads only themselves and those under them
 * (visibleTargetUsers). Each is measured as on the Target report:
 * `completed_value` is what the work it covers (peopleOf) completed out of the
 * submissions dated in the span, `added_value` all of them.
 */
router.get("/summary", requireRole(...TARGET_ROLES), async (req, res) => {
  const fromMonth = String(req.query.from || req.query.month || "");
  const toMonth = String(req.query.to || req.query.month || "");
  if (!MONTH_RE.test(fromMonth) || !MONTH_RE.test(toMonth) || fromMonth > toMonth) {
    return res.status(400).json({ ok: false, error: "Invalid month range." });
  }
  const [fy, fm] = fromMonth.split("-").map(Number);
  const [ty, tm] = toMonth.split("-").map(Number);
  if ((ty - fy) * 12 + (tm - fm) + 1 > MAX_SUMMARY_MONTHS) {
    return res.status(400).json({ ok: false, error: `Pick at most ${MAX_SUMMARY_MONTHS} months.` });
  }
  const from = `${fromMonth}-01`;
  const to = `${toMonth}-${String(new Date(Date.UTC(ty, tm, 0)).getUTCDate()).padStart(2, "0")}`;

  const [allUsers, targets, visible] = await Promise.all([
    User.find({ role: { $in: TARGET_ROLES } }).select("username role allowedTeams").lean(),
    MonthlyTarget.find({ month: { $gte: fromMonth, $lte: toMonth } }).lean(),
    visibleTargetUsers(req.session.username, req.session.role),
  ]);
  const users = visible ? allUsers.filter((u) => visible.has(u.username)) : allUsers;
  const order = ["admin", "management", "team_lead"];
  users.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.username.toLowerCase().localeCompare(b.username.toLowerCase()));

  const withTargets = (
    await Promise.all(
      users.map(async (user) => {
        const links = await targetLinksOf(user);
        return { user, links, people: peopleOf(user, links), overall: overallTarget(targets, user.username, links) };
      })
    )
  ).filter((e) => e.overall.target_amount !== null);

  const owners = new Set(withTargets.flatMap((e) => e.people.map((p) => p.toLowerCase())));
  const byOwner = new Map();
  if (owners.size) {
    const { rows, ownerOf, projects } = await loadRangeSubmissions(from, to, owners);
    for (const row of rows) {
      const owner = ownerOf(row.team);
      const sub = submissionRow(row, projects);
      const sums = byOwner.get(owner) || { added: 0, completed: 0, count: 0, days: new Map() };
      const day = sums.days.get(row.rangeDay) || { completed: 0, added: 0 };
      sums.added += sub.value || 0;
      day.added += sub.value || 0;
      if (sub.completed) {
        sums.completed += sub.value || 0;
        day.completed += sub.value || 0;
      }
      sums.count++;
      sums.days.set(row.rangeDay, day);
      byOwner.set(owner, sums);
    }
  }

  const months = Array.from({ length: (ty - fy) * 12 + (tm - fm) + 1 }, (_, i) => shiftMonth(fromMonth, i));
  const targetsByMonth = new Map(months.map((m) => [m, targets.filter((t) => t.month === m)]));

  /** Each month's target and bonus (null with none that month) — overallTarget, one month at a time. */
  const monthlyOf = (username, links) =>
    months.map((month) => {
      const t = overallTarget(targetsByMonth.get(month), username, links);
      return { month, target_amount: t.target_amount, bonus_amount: t.bonus_amount };
    });

  /** The days with any value in the span, oldest first, summed over everyone a row covers. */
  function dailyOf(sums) {
    const total = new Map();
    for (const s of sums) {
      for (const [day, v] of s.days) {
        const d = total.get(day) || { completed: 0, added: 0 };
        d.completed += v.completed;
        d.added += v.added;
        total.set(day, d);
      }
    }
    return [...total]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, v]) => ({ day, completed: roundCents(v.completed), added: roundCents(v.added) }));
  }

  res.json({
    from_month: fromMonth,
    to_month: toMonth,
    from,
    to,
    rows: withTargets.map(({ user, links, people, overall }) => {
      const sums = [...new Set(people.map((p) => p.toLowerCase()))].map((p) => byOwner.get(p)).filter(Boolean);
      return {
        team: user.username,
        role: user.role,
        // Who sits directly under them on the Dashboard's tree: an admin's linked
        // management users and team leads, a management user's team leads.
        management: links.management.map((m) => m.username),
        team_leads: links.team_leads,
        target_amount: overall.target_amount,
        bonus_amount: overall.bonus_amount,
        target_source: overall.target_source,
        completed_value: roundCents(sums.reduce((s, x) => s + x.completed, 0)),
        added_value: roundCents(sums.reduce((s, x) => s + x.added, 0)),
        submissions: sums.reduce((s, x) => s + x.count, 0),
        // For the person's detail chart: target and bonus per month, and the
        // completed / added value per day (only days with submissions).
        monthly: monthlyOf(user.username, links),
        daily: dailyOf(sums),
      };
    }),
  });
});

/** The "YYYY-MM" `delta` months away from `month`. */
function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

const isValidAmount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * GET /api/targets/:month — admin only. Every team lead with their management
 * users, then every management user with their linked team leads, each with
 * this month's target and bonus (null if not set yet) and last month's as
 * `previous` so the page can copy them over when a month repeats. A management
 * or admin user with none set is on auto: the sum of their links (targetLinksOf).
 * An admin's `management` and `team_leads` are those they're linked to directly.
 */
router.get("/:month", requireRole("admin"), async (req, res) => {
  const { month } = req.params;
  if (!MONTH_RE.test(month)) return res.status(400).json({ ok: false, error: "Invalid month." });

  const prev = shiftMonth(month, -1);
  const [users, targets] = await Promise.all([
    User.find({ role: { $in: TARGET_ROLES } }).select("username role allowedTeams").lean(),
    MonthlyTarget.find({ month: { $in: [month, prev] } }).lean(),
  ]);
  const people = users.sort(
    (a, b) => TARGET_ROLES.indexOf(a.role) - TARGET_ROLES.indexOf(b.role) || a.username.toLowerCase().localeCompare(b.username.toLowerCase())
  );
  const links = await Promise.all(
    people.map(async (u) =>
      u.role === "team_lead"
        ? { management: (await getChangeOrderApprovers(u.username)).map((username) => ({ username })), team_leads: [] }
        : targetLinksOf(u)
    )
  );
  const find = (team, m) => targets.find((t) => t.team === team && t.month === m);

  res.json({
    month,
    previous_month: prev,
    rows: people.map(({ username: team, role }, i) => {
      const current = find(team, month);
      const previous = find(team, prev);
      return {
        team,
        role,
        management: links[i].management.map((m) => m.username),
        team_leads: links[i].team_leads,
        target_amount: current ? current.targetAmount : null,
        bonus_amount: current ? current.bonusAmount : null,
        previous: previous ? { target_amount: previous.targetAmount, bonus_amount: previous.bonusAmount } : null,
      };
    }),
  });
});

/**
 * PUT /api/targets/:month — admin only. Body: `{ targets: [{ team,
 * target_amount, bonus_amount, links }] }`, just the rows that changed. A null
 * target_amount clears that user's target for the month. `links`, for an admin
 * only, replaces the management users and team leads their Auto target adds up;
 * unlike the amounts, those apply to every month. The whole request is validated
 * before anything is written.
 */
router.put("/:month", requireRole("admin"), async (req, res) => {
  const { month } = req.params;
  if (!MONTH_RE.test(month)) return res.status(400).json({ ok: false, error: "Invalid month." });
  const targets = req.body.targets;
  if (!Array.isArray(targets)) return res.status(400).json({ ok: false, error: "No targets given." });

  const users = await User.find({ role: { $in: TARGET_ROLES }, username: { $in: targets.map((t) => String(t?.team)) } })
    .select("username role")
    .lean();
  const known = new Set(users.map((u) => u.username));
  const admins = new Set(users.filter((u) => u.role === "admin").map((u) => u.username));
  const picked = targets.flatMap((t) => (Array.isArray(t?.links) ? t.links.map(String) : []));
  const linkable = new Set(
    (await User.find({ role: { $in: LINKABLE_ROLES }, username: { $in: picked } }).select("username").lean()).map((u) => u.username)
  );
  for (const t of targets) {
    if (!known.has(t?.team)) return res.status(400).json({ ok: false, error: `'${t?.team}' is not a team lead, management or admin user.` });
    if (t.links !== undefined) {
      if (!admins.has(t.team) || !Array.isArray(t.links)) return res.status(400).json({ ok: false, error: `Linked users can't be set for '${t.team}'.` });
      const unknown = t.links.find((name) => !linkable.has(name));
      if (unknown !== undefined) return res.status(400).json({ ok: false, error: `'${unknown}' is not a team lead or management user.` });
    }
    if (t.target_amount === null) continue;
    if (!isValidAmount(t.target_amount) || !isValidAmount(t.bonus_amount)) {
      return res.status(400).json({ ok: false, error: `Target and bonus for '${t.team}' must be non-negative numbers.` });
    }
  }

  if (targets.length) {
    await MonthlyTarget.bulkWrite(
      targets.map((t) =>
        t.target_amount === null
          ? { deleteOne: { filter: { team: t.team, month } } }
          : {
              updateOne: {
                filter: { team: t.team, month },
                update: { $set: { targetAmount: t.target_amount, bonusAmount: t.bonus_amount } },
                upsert: true,
              },
            }
      )
    );
  }

  const relinked = targets.filter((t) => t.links !== undefined);
  if (relinked.length) {
    await User.bulkWrite(relinked.map((t) => ({ updateOne: { filter: { username: t.team }, update: { $set: { allowedTeams: t.links } } } })));
  }

  const detail = targets
    .map((t) => {
      const amounts = t.target_amount === null ? `'${t.team}' cleared` : `'${t.team}' target=$${t.target_amount}, bonus=$${t.bonus_amount}`;
      return t.links === undefined ? amounts : `${amounts}, links=[${t.links.join(", ")}]`;
    })
    .join("; ");
  writeLog("TARGET-UPDATE", `${month}: ${detail}`, req.session.username);
  res.json({ ok: true, message: `${targets.length} target${targets.length === 1 ? "" : "s"} saved.` });
});

/**
 * POST /api/targets/:month/copy — admin only. Body: `{ months }`. Copies this
 * month's saved targets and bonuses onto each of the next `months` months,
 * overwriting what those users already have there. A user with no target this
 * month is left untouched in the upcoming months.
 */
router.post("/:month/copy", requireRole("admin"), async (req, res) => {
  const { month } = req.params;
  if (!MONTH_RE.test(month)) return res.status(400).json({ ok: false, error: "Invalid month." });
  const months = req.body.months;
  if (!Number.isInteger(months) || months < 1 || months > MAX_COPY_MONTHS) {
    return res.status(400).json({ ok: false, error: `Months must be a whole number from 1 to ${MAX_COPY_MONTHS}.` });
  }

  const users = await User.find({ role: { $in: TARGET_ROLES } }).select("username").lean();
  const targets = await MonthlyTarget.find({ month, team: { $in: users.map((u) => u.username) } }).lean();
  if (!targets.length) return res.status(400).json({ ok: false, error: "This month has no targets to copy." });

  const upcoming = Array.from({ length: months }, (_, i) => shiftMonth(month, i + 1));
  await MonthlyTarget.bulkWrite(
    upcoming.flatMap((m) =>
      targets.map((t) => ({
        updateOne: {
          filter: { team: t.team, month: m },
          update: { $set: { targetAmount: t.targetAmount, bonusAmount: t.bonusAmount } },
          upsert: true,
        },
      }))
    )
  );

  writeLog("TARGET-COPY", `${month} → ${upcoming[0]} to ${upcoming[months - 1]}: ${targets.length} user(s)`, req.session.username);
  res.json({ ok: true, copied: targets.length });
});

module.exports = router;
