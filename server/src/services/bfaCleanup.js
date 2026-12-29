const { Record } = require("../models");
const { syncCompletedLogByIds } = require("./completedLogArchiver");
const { BFA_TYPES } = require("../utils/bfa");
const { writeLog } = require("./logging");

// Same match as requiresBfa (utils/bfa.js): the type, trimmed, any case.
const BFA_TYPE_RE = new RegExp(`^\\s*(${BFA_TYPES.join("|")})\\s*$`, "i");

/**
 * Clears the BFA Received Date from every submission whose type doesn't get
 * one (anything but OFA / Revision / Reapproval). Older data could set it on
 * any type; the Edit route now refuses that, so this only finds old rows.
 * Runs at every server start (server.js) — once the old dates are gone it
 * changes nothing. Returns how many submissions it cleared.
 */
async function clearBfaOnOtherTypes() {
  const filter = { bfaReceivedDate: { $ne: null }, submissionType: { $not: BFA_TYPE_RE } };
  const ids = await Record.distinct("legacyId", filter);
  const res = await Record.updateMany(filter, { $set: { bfaReceivedDate: null } });
  await syncCompletedLogByIds(ids);
  const cleared = res.modifiedCount || 0;
  if (cleared) {
    console.log(`[BFA CLEANUP] Cleared the BFA Received Date on ${cleared} submission(s) that aren't OFA / Revision / Reapproval.`);
    writeLog("BFA-CLEANUP", `Cleared the BFA Received Date on ${cleared} submission(s) that aren't ${BFA_TYPES.join(" / ")}.`, "system");
  }
  return cleared;
}

module.exports = { clearBfaOnOtherTypes };
