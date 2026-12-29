const mongoose = require("mongoose");

// A department users belong to (User.department holds this document's _id), or — with
// kind "zonal" — a Zonal Team (User.zonalTeam; a Zonal Holiday puts its zonal teams on leave).
// Both are managed by admins on the Departments page (routes/departments.js). Documents saved
// before `kind` existed have none and count as departments.
const departmentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, default: "", trim: true },
    kind: { type: String, enum: ["department", "zonal"], default: "department" },
    // Zonal teams only: the one department this team is linked to. The link is one-to-one —
    // a department has at most one zonal team pointing at it (enforced in routes/departments.js),
    // and it is edited from either side on the Departments page.
    department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Department", departmentSchema);
