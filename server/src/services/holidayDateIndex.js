const { Holiday } = require("../models");

/**
 * Several holidays can now share a date (e.g. a Flexible Holiday for one department and a Zonal
 * Holiday for another), but databases created earlier still have a unique index on `date` that
 * refuses the second one. Drops it. Runs at every server start (server.js) — once it is gone
 * this changes nothing. Returns true when it dropped the index.
 */
async function dropUniqueHolidayDateIndex() {
  let indexes;
  try {
    indexes = await Holiday.collection.indexes();
  } catch (e) {
    if (e.codeName === "NamespaceNotFound") return false; // no holidays collection yet
    throw e;
  }
  const old = indexes.find((i) => i.unique && Object.keys(i.key).join() === "date");
  if (!old) return false;
  await Holiday.collection.dropIndex(old.name);
  return true;
}

module.exports = { dropUniqueHolidayDateIndex };
