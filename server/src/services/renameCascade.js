const mongoose = require("mongoose");
const { Project, Client, Record, CompletedLog, EditingLog, Issue, Rfi, ChangeOrder, ActivityLog, User } = require("../models");

/**
 * Projects and clients are referenced everywhere by *name* (the name-string
 * convention Record started with — see MasterList.js), so renaming one must
 * rewrite that name in every collection that carries it, or the renamed
 * project/client loses its submissions, completed log, RFIs, change orders,
 * issues, editing log and activity history. These lists are the single place
 * that knows which collections hold which reference — add a model here when
 * it gains a `project`/`client` field.
 */
const PROJECT_REF_MODELS = [Record, CompletedLog, EditingLog, Issue, Rfi, ChangeOrder, ActivityLog];
const CLIENT_REF_MODELS = [Record, CompletedLog, EditingLog, Issue];

let transactionsSupported = null;

/**
 * Multi-document transactions need a replica set or sharded cluster; a plain
 * standalone mongod (the default local MONGO_URI) rejects them. Checked once
 * per process via the `hello` handshake.
 */
async function supportsTransactions() {
  if (transactionsSupported === null) {
    try {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      transactionsSupported = !!hello.setName || hello.msg === "isdbgrid";
    } catch {
      transactionsSupported = false;
    }
  }
  return transactionsSupported;
}

/**
 * Runs `fn(session)` inside a transaction when the deployment supports it, so
 * a rename lands in every collection or none. On a standalone server `fn`
 * runs with no session — each updateMany is still atomic per collection, and
 * since every step is an idempotent old→new rewrite, re-running the same
 * rename after a mid-way failure finishes the job.
 */
async function runAtomic(fn) {
  if (!(await supportsTransactions())) return fn(undefined);
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

class RenameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Renames a project (and optionally moves it to another client), carrying the
 * change to every collection. Moving client also rewrites `client` on that
 * project's records/logs/issues so they stay consistent with Project.client.
 * Returns per-collection modified counts for logging.
 */
async function renameProject(oldName, newName, newClient) {
  const existing = await Project.findOne({ name: oldName }).lean();
  if (!existing) throw new RenameError("Project not found.", 404);
  if (newName !== oldName && (await Project.exists({ name: newName }))) {
    throw new RenameError(`A project named '${newName}' already exists.`, 409);
  }
  const clientChanged = newClient !== undefined && newClient !== (existing.client || "");

  return runAtomic(async (session) => {
    const counts = {};
    const update = { name: newName };
    if (newClient !== undefined) update.client = newClient;
    await Project.updateOne({ name: oldName }, { $set: update }, { session });

    for (const Model of PROJECT_REF_MODELS) {
      const set = {};
      if (newName !== oldName) set.project = newName;
      if (clientChanged && CLIENT_REF_MODELS.includes(Model)) set.client = newClient;
      if (!Object.keys(set).length) continue;
      const res = await Model.updateMany({ project: oldName }, { $set: set }, { session });
      if (res.modifiedCount) counts[Model.modelName] = res.modifiedCount;
    }
    return counts;
  });
}

/** Renames a client, carrying the change to its projects, its client logins and every collection that stores the client name. */
async function renameClient(oldName, newName) {
  if (!(await Client.exists({ name: oldName }))) throw new RenameError("Client not found.", 404);
  if (newName === oldName) return {};
  if (await Client.exists({ name: newName })) {
    throw new RenameError(`A client named '${newName}' already exists.`, 409);
  }

  return runAtomic(async (session) => {
    const counts = {};
    await Client.updateOne({ name: oldName }, { $set: { name: newName } }, { session });
    for (const Model of [Project, ...CLIENT_REF_MODELS]) {
      const res = await Model.updateMany({ client: oldName }, { $set: { client: newName } }, { session });
      if (res.modifiedCount) counts[Model.modelName] = res.modifiedCount;
    }
    const logins = await User.updateMany({ clientName: oldName }, { $set: { clientName: newName } }, { session });
    if (logins.modifiedCount) counts.User = logins.modifiedCount;
    return counts;
  });
}

module.exports = { renameProject, renameClient, RenameError, runAtomic };
