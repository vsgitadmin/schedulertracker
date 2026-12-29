/**
 * One-time backfill: gives documents saved before the schemas turned on
 * timestamps their `createdAt` / `updatedAt` (models/*.js — Mongoose keeps
 * them from now on). Only fills fields that are missing or null; nothing
 * already set is changed, so it's safe to re-run.
 *
 * Where the time comes from, best first:
 *   createdAt — the document's own creation field (e.g. ActivityLog.ts,
 *               EditingLog.uploadedAt), else the time in its ObjectId,
 *               else now (string _ids: Notification, Settings, Counter).
 *   updatedAt — its createdAt (it may have changed since, but when isn't known).
 *
 * Not touched:
 *   - Rfi / ChangeOrder / Issue `updatedAt`: there it means "last edited by a
 *     person" (null = never edited) and drives the Activity feed, so it's set
 *     by the routes, not by Mongoose. Their missing `createdAt` is filled.
 *   - CompletedLog `createdAt`: a display string — the archived submission's
 *     own created date. Only its updatedAt is filled (from archivedAt).
 *
 * Usage (from server/):  node scripts/backfill-timestamps.js [--dry-run]
 */
require("dotenv").config();
const mongoose = require("mongoose");
const env = require("../src/config/env");
const models = require("../src/models");
const { Counter } = require("../src/models/Counter");

const DRY_RUN = process.argv.includes("--dry-run");

// model → { from: its own creation-time field, createdAt: false to skip, updatedAt: false to skip }
const PLAN = [
  { model: models.ActivityLog, from: "ts" },
  { model: models.ChangeOrder, updatedAt: false },
  { model: models.CompletedLog, createdAt: false, updatedFrom: "archivedAt" },
  { model: Counter },
  { model: models.Department },
  { model: models.EditingLog, from: "uploadedAt" },
  { model: models.Issue, updatedAt: false },
  { model: models.MonthlyTarget },
  { model: models.Notification, from: "ts" },
  { model: models.Record },
  { model: models.RequestLog, from: "ts" },
  { model: models.Rfi, updatedAt: false },
  { model: models.Settings },
  { model: models.Suggestion },
  { model: models.User },
  { model: models.Team },
  { model: models.Project },
  { model: models.Client },
];

const missing = (field) => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }] });
// The ObjectId's creation time, or now for a string _id.
const idTime = { $cond: [{ $eq: [{ $type: "$_id" }, "objectId"] }, { $toDate: "$_id" }, "$$NOW"] };
const firstOf = (...exprs) => exprs.reduceRight((rest, e) => ({ $ifNull: [e, rest] }));

async function main() {
  await mongoose.connect(env.mongoUri);
  console.log(`${DRY_RUN ? "[DRY RUN] " : ""}Backfilling timestamps in ${mongoose.connection.name}\n`);
  for (const { model, from, createdAt = true, updatedAt = true, updatedFrom } of PLAN) {
    if (!model) continue;
    // The native collection, so Mongoose doesn't stamp these updates with "now".
    const coll = model.collection;
    const steps = [];
    if (createdAt) steps.push(["createdAt", firstOf(...(from ? [`$${from}`] : []), idTime)]);
    if (updatedAt) steps.push(["updatedAt", firstOf(...(updatedFrom ? [`$${updatedFrom}`] : []), ...(createdAt ? ["$createdAt"] : []), idTime)]);
    const counts = [];
    for (const [field, value] of steps) {
      // Only real dates are copied; a stray non-date (e.g. a string) falls through to the ObjectId time.
      const expr = { $cond: [{ $eq: [{ $type: value }, "date"] }, value, idTime] };
      const n = DRY_RUN
        ? await coll.countDocuments(missing(field))
        : (await coll.updateMany(missing(field), [{ $set: { [field]: expr } }])).modifiedCount;
      counts.push(`${field}: ${n}`);
    }
    console.log(`${coll.collectionName.padEnd(16)} ${counts.join("   ")}`);
  }
  await mongoose.disconnect();
  console.log(`\n${DRY_RUN ? "Nothing was changed (dry run)." : "Done."}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
