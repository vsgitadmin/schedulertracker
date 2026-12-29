/**
 * The client Holiday Notice's wording: one message template per leave type, edited by admins on
 * the Holiday Calendar page and stored in Settings.holidayMessages. A type with no saved template
 * uses the default below. Filled in by GET /client-portal/holiday-alerts.
 */
const { getSettings } = require("./settingsService");
const { teamsOfHoliday } = require("./holidayTeams");

const DELAY = "You might get a delayed response from the team on this day.";
const DEFAULT_MESSAGES = {
  "General Holiday": `The team working in {jobs} is on Holiday on this day. ${DELAY}`,
  "Flexible Holiday": `The team working in {jobs} has limited availability on this day. ${DELAY}`,
  "Zonal Holiday": `The team working in {jobs} is on Holiday on this day. ${DELAY}`,
};
const PLACEHOLDERS = ["holiday", "date", "day", "next_day", "teams", "jobs"];
const MAX_LENGTH = 500;

/** Leave type → its template, defaults filled in. */
async function getHolidayMessages() {
  const saved = (await getSettings()).holidayMessages || {};
  return Object.fromEntries(Object.entries(DEFAULT_MESSAGES).map(([type, text]) => [type, saved[type] || text]));
}

/** Validates { [leave type]: template }; returns { error } or { messages } to store. A blank or
 * default template is left out, so that type keeps following the default. */
function parseHolidayMessages(raw) {
  const messages = {};
  for (const [type, fallback] of Object.entries(DEFAULT_MESSAGES)) {
    const text = String(raw?.[type] ?? "").replace(/\s+/g, " ").trim();
    if (text.length > MAX_LENGTH) return { error: `The ${type} message can be at most ${MAX_LENGTH} characters.` };
    const unknown = [...text.matchAll(/\{([^{}]*)\}/g)].find((m) => !PLACEHOLDERS.includes(m[1]));
    if (unknown) return { error: `${type}: ${unknown[0]} is not a known placeholder. Use ${PLACEHOLDERS.map((p) => `{${p}}`).join(", ")}.` };
    if (text && text !== fallback) messages[type] = text;
  }
  return { messages };
}

/** "A", "A & B", "A, B, & C" */
function joinNames(names) {
  if (names.length <= 2) return names.join(" & ");
  return `${names.slice(0, -1).join(", ")}, & ${names[names.length - 1]}`;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const usDate = (ymd) => ymd.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$2-$3-$1");

/** The next working day after a holiday, "MM-DD-YYYY (Monday)": skips Saturdays, Sundays and any
 * holiday (of any leave type) for at least one of the same teams. `holidays`: every holiday after
 * this one, `teams`: from loadTeams(). */
function nextWorkingDay(holiday, holidays, teams) {
  const mine = teamsOfHoliday(holiday, teams);
  // With no teams set up at all, every holiday is for everyone.
  const off = new Set(holidays.filter((h) => !teams.length || teamsOfHoliday(h, teams).some((t) => mine.includes(t))).map((h) => h.date));
  const d = new Date(`${holiday.date}T00:00:00Z`);
  let ymd;
  do {
    d.setUTCDate(d.getUTCDate() + 1);
    ymd = d.toISOString().slice(0, 10);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || off.has(ymd));
  return `${usDate(ymd)} (${DAYS[d.getUTCDay()]})`;
}

/** Fills in a template for one holiday. `jobs`: project names, `teams`: zonal team names (maybe none),
 * `nextDay`: from nextWorkingDay(). */
function fillHolidayMessage(template, holiday, { jobs, teams, nextDay }) {
  const values = {
    holiday: holiday.name,
    date: usDate(holiday.date),
    day: holiday.day,
    next_day: nextDay,
    teams: joinNames(teams) || "Our team",
    jobs: `${joinNames(jobs)} ${jobs.length === 1 ? "job" : "jobs"}`,
  };
  return template.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);
}

module.exports = { DEFAULT_MESSAGES, getHolidayMessages, parseHolidayMessages, fillHolidayMessage, nextWorkingDay };
