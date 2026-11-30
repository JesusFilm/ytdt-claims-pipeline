const fs = require('fs').promises;
const path = require('path');
const { parse, isValid } = require('date-fns');

// How many export run folders to keep. Each run writes an all_claims.csv of
// roughly 235MB, and only the newest owned_videos.csv is ever read again
// (see verdictFiles.ownedVideoIds), so older runs are kept for downloads
// alone. Five is about a week of daily runs.
const EXPORT_RUNS_KEPT = parseInt(process.env.EXPORT_RUNS_KEPT) || 5;

// How long a staged upload may sit in data/uploads. A run that finishes
// deletes its own staging, so anything older than this was left by a run
// that died partway.
const UPLOAD_MAX_AGE_DAYS = parseInt(process.env.UPLOAD_MAX_AGE_DAYS) || 14;

function exportsBaseDir() {
  return path.join(process.cwd(), 'data', 'exports');
}

function uploadsDir() {
  return path.join(process.cwd(), 'data', 'uploads');
}

// data/exports holds more than run folders: the daily claims ingest writes
// its own exports under data/exports/claims-ingest (claimsIngest.js), and
// loose files sit there too. Only a folder whose name is a run timestamp is
// ours to delete. The two shapes are runDirName's 14 digits and the legacy
// Drive label, which resolveRunExportDir still falls back to.
function isRunFolder(name) {
  if (/^\d{14}$/.test(name)) return true;
  if (!/\d/.test(name)) return false;
  const legacyFormat = process.env.EXPORT_FOLDER_NAME_FORMAT || 'yyyyMMddHHmmss';
  try {
    return isValid(parse(name, legacyFormat, new Date()));
  } catch {
    return false;
  }
}


// Delete all but the newest `keep` export run folders.
//
// Sorted by mtime rather than by name: resolveRunExportDir falls back to the
// legacy Drive-label folder for older runs, and those names do not sort
// chronologically the way runDirName's timestamps do.
//
// `protect` is a folder that must survive whatever its age, so a caller can
// name the run it has just written. Never throws: a run must not fail because
// its own housekeeping did.
async function pruneExportRuns({ baseDir = exportsBaseDir(), keep = EXPORT_RUNS_KEPT, protect = null } = {}) {
  const deleted = [];
  try {
    const entries = await fs.readdir(baseDir, { withFileTypes: true });
    const dirs = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!isRunFolder(entry.name)) continue;
      const full = path.join(baseDir, entry.name);
      if (protect && path.resolve(full) === path.resolve(protect)) continue;
      const stats = await fs.stat(full);
      dirs.push({ full, at: stats.mtimeMs });
    }

    // The protected folder is excluded above, so it does not use up a slot:
    // keeping 5 alongside the current run leaves 6 on disk at most.
    dirs.sort((a, b) => b.at - a.at);
    for (const dir of dirs.slice(keep)) {
      await fs.rm(dir.full, { recursive: true, force: true });
      deleted.push(dir.full);
    }
    if (deleted.length) {
      console.log(`Retention: removed ${deleted.length} export run folder(s), kept the newest ${keep}`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Retention: pruning export runs failed:', err.message);
  }
  return deleted;
}

// Delete staged uploads older than `maxAgeDays`.
//
// data/uploads is staging, not storage: the pending-run store deletes a file
// once its run is done or cancelled. This is the backstop for the case that
// store never gets to run. Never throws, for the same reason as above.
async function sweepUploads({ dir = uploadsDir(), maxAgeDays = UPLOAD_MAX_AGE_DAYS } = {}) {
  const deleted = [];
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      const stats = await fs.stat(full);
      if (stats.mtimeMs >= cutoff) continue;
      await fs.unlink(full);
      deleted.push(full);
    }
    if (deleted.length) {
      console.log(`Retention: removed ${deleted.length} staged upload(s) older than ${maxAgeDays} days`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Retention: sweeping uploads failed:', err.message);
  }
  return deleted;
}

module.exports = { pruneExportRuns, sweepUploads, isRunFolder, EXPORT_RUNS_KEPT, UPLOAD_MAX_AGE_DAYS };
