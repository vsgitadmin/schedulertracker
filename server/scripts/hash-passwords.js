/**
 * One-time conversion: replaces every plain-text password in the Users collection with a
 * scrypt hash (services/passwords.js). Users keep logging in with the same password.
 *
 * Passwords that are already hashed are skipped, so it's safe to re-run (for example after
 * restoring an old backup, which brings plain-text passwords back).
 *
 * Even without this script, a plain-text password is converted the next time that user
 * logs in. Run it so users who don't log in aren't left in plain text.
 *
 * Usage (from server/):  node scripts/hash-passwords.js [--dry-run]
 * Take a backup first: the conversion can't be undone (the plain text is gone).
 */
require("dotenv").config();
const mongoose = require("mongoose");
const env = require("../src/config/env");
const { isHashed, hashPassword } = require("../src/services/passwords");

const DRY_RUN = process.argv.includes("--dry-run");

async function main() {
  await mongoose.connect(env.mongoUri);
  // The raw collection, not the User model: no hooks, no validation, just this one field.
  const users = mongoose.connection.collection("users");
  console.log(`${DRY_RUN ? "[DRY RUN] " : ""}Hashing passwords in ${mongoose.connection.name}.users\n`);

  let converted = 0, alreadyHashed = 0, empty = 0;
  const cursor = users.find({}, { projection: { username: 1, password: 1 } });
  for await (const u of cursor) {
    if (typeof u.password !== "string" || u.password === "") {
      empty++;
      console.log(`  ! ${u.username}: no password stored — left as is`);
      continue;
    }
    if (isHashed(u.password)) {
      alreadyHashed++;
      continue;
    }
    // Login trims what's typed, and always has, so hash the trimmed value to keep it matching.
    const hash = await hashPassword(u.password.trim());
    if (!DRY_RUN) {
      // Only if it's still the same plain text (a login may have converted it meanwhile).
      await users.updateOne({ _id: u._id, password: u.password }, { $set: { password: hash } });
    }
    converted++;
    console.log(`  ✓ ${u.username}`);
  }

  console.log(
    `\n${DRY_RUN ? "Would convert" : "Converted"}: ${converted}   Already hashed: ${alreadyHashed}   No password: ${empty}`
  );
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
