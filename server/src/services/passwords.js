/**
 * Password hashing with scrypt (Node's built-in crypto, no extra dependency).
 *
 * Stored format:  scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
 * Each password gets its own random salt, so equal passwords store differently.
 *
 * Passwords saved before hashing was added are plain text. verifyPassword still accepts
 * those (compared in constant time) and reports them as needing a rehash, so login can
 * upgrade them; scripts/hash-passwords.js converts them all in one go.
 */
const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

const PREFIX = "scrypt";
const N = 16384; // CPU/memory cost
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
// scrypt needs 128 * N * r bytes; give it headroom over Node's 32 MiB default.
const MAXMEM = 64 * 1024 * 1024;

function isHashed(stored) {
  return typeof stored === "string" && stored.startsWith(`${PREFIX}$`) && stored.split("$").length === 6;
}

async function hashPassword(plain) {
  const salt = crypto.randomBytes(SALT_LEN);
  const key = await scrypt(String(plain), salt, KEY_LEN, { N, r: R, p: P, maxmem: MAXMEM });
  return [PREFIX, N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/** Hashes `value` unless it already is a hash (so saving a hash again never double-hashes). */
async function ensureHashed(value) {
  return isHashed(value) ? value : hashPassword(value);
}

/**
 * Checks `plain` against what's stored. Returns { ok, needsRehash }:
 * needsRehash is true when the stored value is legacy plain text or uses older cost settings.
 */
async function verifyPassword(plain, stored) {
  plain = String(plain ?? "");
  if (typeof stored !== "string" || !stored) return { ok: false, needsRehash: false };

  if (!isHashed(stored)) {
    // Legacy plain text. Compare digests so the comparison takes the same time whatever matches.
    const a = crypto.createHash("sha256").update(plain).digest();
    const b = crypto.createHash("sha256").update(stored).digest();
    const ok = crypto.timingSafeEqual(a, b);
    return { ok, needsRehash: ok };
  }

  const [, n, r, p, saltB64, hashB64] = stored.split("$");
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(plain, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  const ok = key.length === expected.length && crypto.timingSafeEqual(key, expected);
  const outdated = Number(n) !== N || Number(r) !== R || Number(p) !== P || expected.length !== KEY_LEN;
  return { ok, needsRehash: ok && outdated };
}

// A real hash to check against when the username doesn't exist, so a wrong username
// takes as long as a wrong password and response times don't reveal which usernames exist.
let dummyHash = null;
async function burnVerifyTime(plain) {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString("hex"));
  await verifyPassword(plain, dummyHash);
}

module.exports = { isHashed, hashPassword, ensureHashed, verifyPassword, burnVerifyTime };
