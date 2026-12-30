/**
 * Whole-system backup — every MongoDB collection plus every uploaded file
 * (hold images, project images, ...) zipped into one archive. Unlike
 * backupJob.js's daily Excel export (records only, human-readable), this is
 * the "restore everything" snapshot.
 *
 * Archive layout:
 *   manifest.json            — when/who/what, per-collection doc counts
 *   db/<collection>.ndjson   — one canonical Extended JSON doc per line, so
 *                              ObjectIds/Dates round-trip exactly on restore
 *                              (mongoimport-compatible)
 *   files/<subdir>/...       — the upload folder, minus the backups folder itself
 *
 * Runs automatically every Sunday at 06:00 (server local time) and on demand
 * from the admin "⋮" menu. Only the newest `fullBackupKeep` archives are kept.
 * restoreFullBackup() reverses it (from a stored archive or an uploaded one).
 */
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const cron = require("node-cron");
const archiver = require("archiver");
const unzipper = require("unzipper");
const mongoose = require("mongoose");
const env = require("../config/env");
const { writeLog } = require("./logging");
const { HOLD_IMAGES_DIR, PROJECT_IMAGES_DIR } = require("../utils/fileStorage");

const { EJSON } = mongoose.mongo.BSON;
const FULL_BACKUP_DIR = path.join(env.backupDir, "full");
const FILE_RE = /^full_backup_\d{4}-\d{2}-\d{2}_\d{6}\.zip$/;
// Login sessions are transient and restoring them would resurrect old logins — leave them out.
const SKIP_COLLECTIONS = new Set(["sessions"]);

let running = null; // { kind: "backup" | "restore", promise } — only one job at a time

function stamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function* collectionLines(coll) {
  for await (const doc of coll.find({})) {
    yield EJSON.stringify(doc, { relaxed: false }) + "\n";
  }
}

async function buildArchive(filepath, { trigger, by }) {
  const db = mongoose.connection.db;
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !SKIP_COLLECTIONS.has(n) && !n.startsWith("system."))
    .sort();

  const counts = {};
  for (const name of collections) counts[name] = await db.collection(name).countDocuments();

  const out = fs.createWriteStream(filepath);
  const archive = archiver("zip", { zlib: { level: 9 } });
  const done = new Promise((resolve, reject) => {
    out.on("close", resolve);
    out.on("error", reject);
    archive.on("error", reject);
    archive.on("warning", (e) => console.warn("[FULL BACKUP] warning:", e.message));
  });
  archive.pipe(out);

  const manifest = { app: "schedule-tracker", createdAt: new Date().toISOString(), trigger, by, format: "ndjson-ejson-canonical", collections: counts };
  archive.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" });

  for (const name of collections) {
    archive.append(Readable.from(collectionLines(db.collection(name))), { name: `db/${name}.ndjson` });
  }

  const backupRoot = path.resolve(env.backupDir);
  if (fs.existsSync(env.uploadDir)) {
    for (const entry of fs.readdirSync(env.uploadDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".restore_")) continue; // left by an interrupted restore
      const full = path.resolve(env.uploadDir, entry.name);
      if (full === backupRoot || backupRoot.startsWith(full + path.sep)) continue; // never zip backups into backups
      if (entry.isDirectory()) archive.directory(full, `files/${entry.name}`);
      else if (entry.isFile()) archive.file(full, { name: `files/${entry.name}` });
    }
  }

  await archive.finalize();
  await done;
}

function pruneOldBackups() {
  const files = listFullBackups();
  for (const f of files.slice(env.fullBackupKeep)) {
    try {
      fs.unlinkSync(path.join(FULL_BACKUP_DIR, f.name));
    } catch (e) {
      console.error("[FULL BACKUP] failed pruning", f.name, e.message);
    }
  }
}

/** Newest first: [{ name, size, createdAt }] */
function listFullBackups() {
  let names;
  try {
    names = fs.readdirSync(FULL_BACKUP_DIR);
  } catch {
    return [];
  }
  return names
    .filter((n) => FILE_RE.test(n))
    .map((name) => {
      const st = fs.statSync(path.join(FULL_BACKUP_DIR, name));
      return { name, size: st.size, createdAt: st.mtime };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Resolves a user-supplied backup name to its path, or null — guards against path traversal. */
function resolveFullBackup(name) {
  if (!FILE_RE.test(String(name || ""))) return null;
  const p = path.join(FULL_BACKUP_DIR, name);
  return fs.existsSync(p) ? p : null;
}

/**
 * Writes one archive. Written under a .partial name and renamed on success,
 * so a crash mid-backup never leaves a truncated zip that looks valid.
 * No locking/pruning — callers (createFullBackup, restoreFullBackup) own that.
 */
async function writeBackup({ trigger, by }) {
  fs.mkdirSync(FULL_BACKUP_DIR, { recursive: true });
  const name = `full_backup_${stamp()}.zip`;
  const finalPath = path.join(FULL_BACKUP_DIR, name);
  const tmpPath = `${finalPath}.partial`;
  try {
    await buildArchive(tmpPath, { trigger, by });
    fs.renameSync(tmpPath, finalPath);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw e;
  }
  const { size } = fs.statSync(finalPath);
  console.log(`[FULL BACKUP] Created ${finalPath} (${size} bytes, ${trigger})`);
  writeLog("FULL BACKUP", `${name} (${trigger})`, by);
  return { name, size, createdAt: new Date() };
}

/** User-facing failure (bad file, busy, ...) — routes turn these into a 400/409 with the message. */
class BackupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function withLock(kind, fn) {
  running = { kind, promise: fn().finally(() => { running = null; }) };
  return running.promise;
}

function createFullBackup({ trigger = "manual", by = "system" } = {}) {
  if (running?.kind === "backup") return running.promise; // a second request just waits on the same run
  if (running) return Promise.reject(new BackupError("A restore is in progress — try again once it finishes.", 409));
  return withLock("backup", async () => {
    const backup = await writeBackup({ trigger, by });
    pruneOldBackups();
    return backup;
  });
}

/**
 * Reads + validates the whole archive up front so a bad/foreign zip is
 * rejected before anything is touched. Returns parsed docs per collection and
 * the file entries to extract.
 */
async function readArchive(zipPath) {
  let dir;
  try {
    dir = await unzipper.Open.file(zipPath);
  } catch {
    throw new BackupError("That file is not a valid zip archive.");
  }
  const byPath = new Map(dir.files.map((f) => [f.path.replace(/\\/g, "/"), f]));

  const mf = byPath.get("manifest.json");
  let manifest;
  try {
    manifest = mf && JSON.parse((await mf.buffer()).toString("utf8"));
  } catch {}
  if (!manifest || manifest.app !== "schedule-tracker" || !manifest.collections) {
    throw new BackupError("That file is not a Schedule Tracker full backup.");
  }

  const collections = {};
  for (const name of Object.keys(manifest.collections)) {
    if (!/^[\w.-]+$/.test(name) || SKIP_COLLECTIONS.has(name) || name.startsWith("system.")) continue;
    const f = byPath.get(`db/${name}.ndjson`);
    if (!f) throw new BackupError(`Backup is incomplete — db/${name}.ndjson is missing.`);
    const lines = (await f.buffer()).toString("utf8").split("\n").filter(Boolean);
    try {
      collections[name] = lines.map((l) => EJSON.parse(l, { relaxed: false }));
    } catch {
      throw new BackupError(`Backup is corrupt — db/${name}.ndjson could not be parsed.`);
    }
  }

  const files = [];
  for (const f of dir.files) {
    const p = f.path.replace(/\\/g, "/");
    if (f.type !== "File" || !p.startsWith("files/")) continue;
    const rel = path.normalize(p.slice("files/".length));
    if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes("..")) {
      throw new BackupError(`Backup contains an unsafe file path: ${p}`);
    }
    files.push({ rel, entry: f });
  }

  return { manifest, collections, files };
}

async function restoreCollections(collections) {
  const db = mongoose.connection.db;
  for (const [name, docs] of Object.entries(collections)) {
    const coll = db.collection(name);
    await coll.deleteMany({});
    for (let i = 0; i < docs.length; i += 1000) {
      await coll.insertMany(docs.slice(i, i + 1000), { ordered: true });
    }
  }
}

const LOCK_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** Renames a file/folder. On Windows this fails while anything (antivirus, indexing, an editor, a
 * download) has a file inside open, usually for a moment — so keep trying for about 15 seconds. */
async function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (e) {
      if (!LOCK_CODES.has(e.code) || attempt >= 12) throw e;
      await new Promise((r) => setTimeout(r, Math.min(attempt * 250, 1500)));
    }
  }
}

const removeDir = (dir) => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });

/** Extracts the backup's files next to the live ones, touching nothing else. Returns the staging folder. */
async function stageFiles(files) {
  const staging = path.join(path.resolve(env.uploadDir), `.restore_staging_${Date.now()}`);
  try {
    await fs.promises.mkdir(staging, { recursive: true });
    for (const { rel, entry } of files) {
      const dest = path.join(staging, rel);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await pipeline(entry.stream(), fs.createWriteStream(dest)); // resolves once the file is closed; rejects on a bad entry or full disk
    }
    return staging;
  } catch (e) {
    await removeDir(staging).catch(() => {});
    throw e;
  }
}

/**
 * Swaps the upload folder's contents for the staged ones: move current items aside, put the
 * staged ones in, and delete the old ones only once all are in place. If a step fails, the
 * current items are put back; any that can't be stay in the .restore_old_ folder, which is then
 * named in the error. The backups folder itself is never touched.
 */
async function swapInFiles(staging) {
  const uploadDir = path.resolve(env.uploadDir);
  const backupRoot = path.resolve(env.backupDir);
  const old = path.join(uploadDir, `.restore_old_${Date.now()}`);
  const isProtected = (full) => full === backupRoot || backupRoot.startsWith(full + path.sep);
  const setAside = [];
  const placed = [];
  try {
    await fs.promises.mkdir(old, { recursive: true });
    for (const name of await fs.promises.readdir(uploadDir)) {
      if (isProtected(path.join(uploadDir, name)) || name.startsWith(".restore_")) continue;
      await renameWithRetry(path.join(uploadDir, name), path.join(old, name));
      setAside.push(name);
    }
    for (const name of await fs.promises.readdir(staging)) {
      const from = path.join(staging, name);
      const target = path.join(uploadDir, name);
      if (isProtected(target)) continue;
      placed.push(name);
      try {
        await renameWithRetry(from, target);
      } catch (e) {
        if (!LOCK_CODES.has(e.code)) throw e;
        await fs.promises.cp(from, target, { recursive: true }); // still locked: a copy works where a move doesn't
      }
    }
  } catch (e) {
    const stuck = [];
    for (const name of placed) await removeDir(path.join(uploadDir, name)).catch(() => {});
    for (const name of setAside) {
      await renameWithRetry(path.join(old, name), path.join(uploadDir, name)).catch(() => stuck.push(name));
    }
    if (stuck.length) e.message += ` — the previous ${stuck.join(", ")} files are kept in ${old}`;
    else await removeDir(old).catch(() => {});
    throw e;
  }
  // Everything is in place: leftovers here are only clutter, not a failed restore.
  await removeDir(old).catch((e) => console.warn("[FULL BACKUP] could not remove", old, e.message));
  // The app expects these to exist even if the backup had them empty (zip drops empty dirs).
  fs.mkdirSync(HOLD_IMAGES_DIR, { recursive: true });
  fs.mkdirSync(PROJECT_IMAGES_DIR, { recursive: true });
}

/**
 * Replaces every backed-up collection and the upload folder with the archive's
 * contents. A "pre-restore" backup of the current state is taken first, so a
 * restore can itself be undone by restoring that one. Login sessions are
 * excluded from backups, so everyone stays logged in.
 */
function restoreFullBackup(zipPath, { by, source }) {
  if (running) {
    return Promise.reject(new BackupError(`A ${running.kind} is already in progress — try again once it finishes.`, 409));
  }
  return withLock("restore", async () => {
    const { manifest, collections, files } = await readArchive(zipPath);
    const safety = await writeBackup({ trigger: "pre-restore", by });
    let staging;
    try {
      staging = await stageFiles(files); // the slow part, before anything is changed
    } catch (e) {
      console.error("[FULL BACKUP] Restore failed while extracting:", e);
      throw new BackupError(`Couldn't extract the backup's files (${e.message}). Nothing was changed.`, 500);
    }
    try {
      await restoreCollections(collections);
      await swapInFiles(staging);
    } catch (e) {
      console.error("[FULL BACKUP] Restore failed:", e);
      throw new BackupError(`Restore failed part-way (${e.message}). Restore "${safety.name}" to get back to the state before this attempt.`, 500);
    } finally {
      await removeDir(staging).catch((e) => console.warn("[FULL BACKUP] could not remove", staging, e.message));
    }
    console.log(`[FULL BACKUP] Restored ${source} (taken ${manifest.createdAt}) by ${by}`);
    writeLog("FULL RESTORE", `${source} (backup taken ${manifest.createdAt}); pre-restore copy: ${safety.name}`, by);
    pruneOldBackups();
    return { restoredFrom: source, backupCreatedAt: manifest.createdAt, safetyBackup: safety.name };
  });
}

/** Permanently removes one stored archive. Refused mid-job: a restore may be reading that very file. */
function deleteFullBackup(name, { by }) {
  if (running) throw new BackupError(`A ${running.kind} is in progress — try again once it finishes.`, 409);
  const p = resolveFullBackup(name);
  if (!p) throw new BackupError("Backup not found", 404);
  try {
    fs.unlinkSync(p);
  } catch (e) {
    if (e.code === "ENOENT") throw new BackupError("Backup not found", 404);
    if (e.code === "EBUSY" || e.code === "EPERM") {
      throw new BackupError("That backup could not be deleted — it may be in use (e.g. downloading). Try again shortly.", 409);
    }
    throw e;
  }
  console.log(`[FULL BACKUP] Deleted ${name} by ${by}`);
  writeLog("FULL BACKUP DELETED", name, by);
}

function startFullBackupScheduler() {
  // Every Sunday at 06:00, server local time.
  cron.schedule("0 6 * * 0", () => {
    createFullBackup({ trigger: "scheduled", by: "system" }).catch((e) => console.error("[FULL BACKUP] Failed:", e.message));
  });
}

module.exports = {
  BackupError,
  createFullBackup,
  restoreFullBackup,
  listFullBackups,
  resolveFullBackup,
  deleteFullBackup,
  startFullBackupScheduler,
  currentJob: () => running?.kind || null,
};
