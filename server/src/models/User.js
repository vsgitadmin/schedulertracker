const mongoose = require("mongoose");
const { ensureHashed } = require("../services/passwords");

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true },
  // A scrypt hash (services/passwords.js). Routes may assign plain text: the hooks at the
  // bottom of this file hash it on every save / update. Never compare it directly — use
  // verifyPassword(). Old plain-text values are converted by scripts/hash-passwords.js.
  password: { type: String, required: true },
  role: {
    type: String,
    enum: ["admin", "management", "finance", "team_lead", "qaqc", "user", "coordinator", "client", "reviewer"],
    default: "team_lead",
  },
  allowedTeams: { type: [String], default: [] }, // management; admin: only whose targets their Auto target adds up
  crossTeam: { type: Boolean, default: false },
  linkedTls: { type: [String], default: [] }, // user / coordinator / qaqc roles
  defaultTl: { type: String, default: "" }, // qaqc only — auto-selected team on login
  // client role only — the Client (master-list name) this login belongs to; the client portal
  // shows only that client's projects that list this login's `email` (services/clientScope.js).
  clientName: { type: String, default: "", trim: true },
  birthday: { type: String, default: "" }, // "MM-DD", no year
  email: { type: String, default: "", trim: true, lowercase: true }, // optional; "" = none
  // The Department (routes/departments.js) this user belongs to — null means none.
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", default: null },
  // The Zonal Team (a Department with kind "zonal") this user belongs to — null means none.
  // A Zonal Holiday for that team puts the user's submissions on "team on leave" (services/holidayImpact.js).
  zonalTeam: { type: mongoose.Schema.Types.ObjectId, ref: "Department", default: null },
},
  { timestamps: true } // createdAt / updatedAt, kept by Mongoose on every write
);

// Emails are optional, but no two users may share one. Partial, so the many users with
// email "" don't collide. Routes check first for a friendly message; this index is the
// guarantee when two saves race.
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $gt: "" } } });

// Hash the password whenever one is written, however it's written: create / doc.save(),
// and query updates (updateOne / updateMany / findOneAndUpdate, upserts included).
// ensureHashed leaves an existing hash alone, so nothing is hashed twice.
userSchema.pre("save", async function hashOnSave() {
  if (this.isModified("password")) this.password = await ensureHashed(this.password);
});

async function hashInUpdate() {
  const update = this.getUpdate();
  if (!update || Array.isArray(update)) return;
  if (typeof update.password === "string") update.password = await ensureHashed(update.password);
  for (const op of ["$set", "$setOnInsert"]) {
    if (update[op] && typeof update[op].password === "string") {
      update[op].password = await ensureHashed(update[op].password);
    }
  }
  this.setUpdate(update);
}
userSchema.pre(["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "findOneAndReplace"], hashInUpdate);

module.exports = mongoose.model("User", userSchema);
