const { Holiday } = require("../models");

/**
 * "Restricted Holiday" is now called "Flexible Holiday": moves holidays saved under the
 * old name to the new one. Runs at every server start (server.js) — once they are
 * converted it changes nothing. Returns how many holidays it changed.
 */
async function renameRestrictedHolidays() {
  const res = await Holiday.updateMany({ type: "Restricted Holiday" }, { $set: { type: "Flexible Holiday" } });
  return res.modifiedCount || 0;
}

module.exports = { renameRestrictedHolidays };
