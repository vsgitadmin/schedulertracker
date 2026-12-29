/**
 * Login rate limit: at most MAX_ATTEMPTS wrong passwords, then the account is locked for
 * LOCK_MS from that IP. Counts are kept in memory (a server restart clears them) and keyed
 * by IP + account, so one person mistyping can't lock the account out for everyone else.
 * An unknown username is counted the same way as a real one, so the replies don't reveal
 * which usernames exist.
 */
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000; // 15 minutes
const WINDOW_MS = 15 * 60 * 1000; // failures older than this are forgotten

const entries = new Map(); // key -> { count, firstAt, lockedUntil }

function keyFor(ip, accountKey) {
  return `${ip || "?"}|${accountKey}`;
}

function current(key) {
  const e = entries.get(key);
  if (!e) return null;
  const now = Date.now();
  if (e.lockedUntil && e.lockedUntil <= now) {
    entries.delete(key);
    return null;
  }
  if (!e.lockedUntil && now - e.firstAt > WINDOW_MS) {
    entries.delete(key);
    return null;
  }
  return e;
}

/** Milliseconds until this key may try again, or 0 when it isn't locked. */
function lockedFor(key) {
  const e = current(key);
  return e && e.lockedUntil ? e.lockedUntil - Date.now() : 0;
}

/** Records a wrong password; returns { remaining, lockedMs }. */
function recordFailure(key) {
  const now = Date.now();
  const e = current(key) || { count: 0, firstAt: now, lockedUntil: 0 };
  e.count += 1;
  if (e.count >= MAX_ATTEMPTS) e.lockedUntil = now + LOCK_MS;
  entries.set(key, e);
  return { remaining: Math.max(0, MAX_ATTEMPTS - e.count), lockedMs: e.lockedUntil ? e.lockedUntil - now : 0 };
}

function reset(key) {
  entries.delete(key);
}

// Drop stale entries now and then so the map can't grow without bound.
setInterval(() => {
  for (const key of entries.keys()) current(key);
}, 5 * 60 * 1000).unref();

module.exports = { MAX_ATTEMPTS, keyFor, lockedFor, recordFailure, reset };
