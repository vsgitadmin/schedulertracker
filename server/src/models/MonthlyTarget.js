const mongoose = require("mongoose");

/**
 * A team lead's, management or admin user's dollar target and bonus for one month, set
 * by admins on the Set Targets page (routes/targets.js). `team` is their username
 * (the name-string convention Record uses), kept in step by routes/users.js. A
 * month with no document for a user simply has no target set; a management or
 * admin user then falls back to the sum of their links (routes/targets.js).
 */
const monthlyTargetSchema = new mongoose.Schema({
  team: { type: String, required: true },
  month: { type: String, required: true }, // "YYYY-MM"
  targetAmount: { type: Number, required: true },
  bonusAmount: { type: Number, required: true },
},
  { timestamps: true } // createdAt / updatedAt, kept by Mongoose on every write
);

monthlyTargetSchema.index({ team: 1, month: 1 }, { unique: true });

module.exports = mongoose.model("MonthlyTarget", monthlyTargetSchema);
