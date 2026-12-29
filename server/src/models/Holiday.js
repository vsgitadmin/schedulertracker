const mongoose = require("mongoose");

// A company holiday shown on the Holiday Calendar page (routes/holidays.js).
// `date` is a plain "YYYY-MM-DD" string so it never shifts across time zones.
const HOLIDAY_TYPES = ["General Holiday", "Flexible Holiday", "Zonal Holiday"];

const holidaySchema = new mongoose.Schema(
  {
    // Not unique: holidays for different departments or of different leave types can share a date
    // (routes/holidays.js findClash refuses real duplicates).
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    day: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: HOLIDAY_TYPES, default: "General Holiday" },
    // The departments and Zonal Teams (Department kind "zonal") this holiday is linked to. Clients
    // see the zonal team names, never the departments (services/holidayTeams.js). A General Holiday is for everyone and has none. On a Zonal Holiday their users are on leave that day
    // (services/holidayImpact.js); on a Flexible Holiday the link is for reference.
    departments: { type: [mongoose.Schema.Types.ObjectId], ref: "Department", default: [] },
    zonalTeams: { type: [mongoose.Schema.Types.ObjectId], ref: "Department", default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Holiday", holidaySchema);
module.exports.HOLIDAY_TYPES = HOLIDAY_TYPES;
