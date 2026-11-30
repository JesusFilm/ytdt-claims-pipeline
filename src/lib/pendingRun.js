const fs = require('fs').promises;
const { getDatabase } = require('../database');

function collection() {
  return getDatabase().collection('pending_runs');
}

async function getPendingRun() {
  return collection().findOne({ status: 'awaiting_verdicts' });
}

// Delete the CSVs a pending run staged under data/uploads.
//
// Dropping the record used to leave them behind, so every new pending run
// orphaned the last one's files: 3.1GB of them had collected by 2026-11-30,
// including three pairs of ~800MB from July and August. The files are staging,
// and the only path to them is the record we are about to delete.
async function discardStagedClaims(run) {
  for (const filePath of Object.values(run?.claims || {})) {
    if (!filePath) continue;
    try {
      await fs.unlink(filePath);
    } catch (err) {
      // Already gone is the expected case on a re-run; anything else is worth
      // a line in the log but must not fail the request.
      if (err.code !== 'ENOENT') console.error(`Could not delete staged claims file ${filePath}:`, err.message);
    }
  }
}

async function savePendingRun(claims, uploadedBy) {
  const previous = await collection().find({}).toArray();
  await collection().deleteMany({}); // only one pending run at a time
  for (const run of previous) await discardStagedClaims(run);
  return collection().insertOne({
    status: 'awaiting_verdicts',
    claims,
    uploadedBy,
    uploadedAt: new Date(),
  });
}

// Called once the pipeline has finished with the staged files
// (slackController, after runPipeline resolves) or when someone cancels the
// pending run outright, so the files are no longer needed either way.
async function clearPendingRun() {
  const existing = await collection().find({}).toArray();
  const result = await collection().deleteMany({});
  for (const run of existing) await discardStagedClaims(run);
  return result;
}

module.exports = { getPendingRun, savePendingRun, clearPendingRun };
