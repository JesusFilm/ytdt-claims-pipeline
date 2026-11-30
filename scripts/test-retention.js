#!/usr/bin/env node

/*
Offline checks for disk retention. Real folders and files in a temp dir, no
database and no warehouse.

  node scripts/test-retention.js
*/

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { pruneExportRuns, sweepUploads, isRunFolder } = require('../src/lib/retention');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const DAY = 24 * 60 * 60 * 1000;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'));
}

// A run folder holding one file, with both stamped `ageDays` old.
function makeRun(base, name, ageDays) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'all_claims.csv');
  fs.writeFileSync(file, 'video_id\nabc\n');
  const at = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(file, at, at);
  fs.utimesSync(dir, at, at);
  return dir;
}

function makeUpload(dir, name, ageDays, body = 'x') {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  const at = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(file, at, at);
  return file;
}

test('pruning keeps the newest runs and deletes the rest', async () => {
  const base = tempDir();
  for (let i = 1; i <= 8; i++) makeRun(base, `2026110${i}120000`, 8 - i);
  await pruneExportRuns({ baseDir: base, keep: 3 });

  const left = fs.readdirSync(base).sort();
  assert.deepStrictEqual(left, ['20261106120000', '20261107120000', '20261108120000']);
  fs.rmSync(base, { recursive: true, force: true });
});

test('the protected folder survives however old it is', async () => {
  const base = tempDir();
  const ancient = makeRun(base, '20260101120000', 300);
  for (let i = 1; i <= 5; i++) makeRun(base, `2026110${i}120000`, 5 - i);

  await pruneExportRuns({ baseDir: base, keep: 2, protect: ancient });

  assert.ok(fs.existsSync(ancient), 'the run being written must not be deleted');
  // Protecting it does not use up a slot: 2 others survive alongside it.
  assert.strictEqual(fs.readdirSync(base).length, 3);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a legacy label folder is ranked by its mtime, not its name', async () => {
  // The production format, so the legacy names on disk are recognised as run
  // folders here the way they are on the VM.
  process.env.EXPORT_FOLDER_NAME_FORMAT = 'MMM d yyyy hh:mm:ss a';
  const base = tempDir();
  // 'Nov 6 2026...' sorts before every '2026...' name, so a name sort would
  // delete it first even though it is the newest folder here.
  const legacy = makeRun(base, 'Nov 6 2026 03:00:00 PM', 0);
  const older = makeRun(base, 'Aug 12 2026 09:51:43 PM', 100);
  makeRun(base, '20261101120000', 10);

  await pruneExportRuns({ baseDir: base, keep: 1 });

  assert.ok(fs.existsSync(legacy), 'the newest folder must survive whatever it is called');
  assert.ok(!fs.existsSync(older), 'an old legacy folder is still ours to prune');
  assert.strictEqual(fs.readdirSync(base).length, 1);
  delete process.env.EXPORT_FOLDER_NAME_FORMAT;
  fs.rmSync(base, { recursive: true, force: true });
});

test('the daily ingest tree is not a run folder and is never pruned', async () => {
  const base = tempDir();
  // claimsIngest writes to data/exports/claims-ingest/<run>, so this sits in
  // the same directory as the run folders. Deleting it would take every day
  // of ingest exports with it.
  const ingest = path.join(base, 'claims-ingest', '20261101060000');
  fs.mkdirSync(ingest, { recursive: true });
  fs.writeFileSync(path.join(ingest, 'export_unprocessed_claims.csv'), 'video_id\nabc\n');
  const at = new Date(Date.now() - 200 * DAY);
  fs.utimesSync(path.join(base, 'claims-ingest'), at, at);

  for (let i = 1; i <= 6; i++) makeRun(base, `2026110${i}120000`, 6 - i);
  await pruneExportRuns({ baseDir: base, keep: 1 });

  assert.ok(fs.existsSync(ingest), 'the ingest tree must survive however old it looks');
  fs.rmSync(base, { recursive: true, force: true });
});

test('a run folder is recognised by name, anything else is left alone', () => {
  process.env.EXPORT_FOLDER_NAME_FORMAT = 'MMM d yyyy hh:mm:ss a';
  assert.ok(isRunFolder('20261106150055'), 'runDirName timestamps are run folders');
  assert.ok(isRunFolder('Aug 12 2026 09:51:43 PM'), 'legacy Drive labels are run folders');
  assert.ok(!isRunFolder('claims-ingest'), 'the ingest tree is not a run folder');
  assert.ok(!isRunFolder('tmp'), 'nor is anything else someone drops in');
  delete process.env.EXPORT_FOLDER_NAME_FORMAT;
});

test('pruning a missing exports dir is quiet, not an error', async () => {
  const deleted = await pruneExportRuns({ baseDir: path.join(os.tmpdir(), 'retention-absent-' + Date.now()) });
  assert.deepStrictEqual(deleted, []);
});

test('pruning leaves loose files alone', async () => {
  const base = tempDir();
  makeRun(base, '20261101120000', 10);
  const loose = makeUpload(base, 'notes.txt', 400);
  await pruneExportRuns({ baseDir: base, keep: 0 });

  assert.ok(fs.existsSync(loose), 'only run folders are ours to delete');
  fs.rmSync(base, { recursive: true, force: true });
});

test('the sweep deletes stale uploads and keeps recent ones', async () => {
  const dir = tempDir();
  const old = makeUpload(dir, 'f78c6f36a8963a68b94d855933424d32', 60);
  const fresh = makeUpload(dir, 'b4f86336b58da4f77b0980c954957e33', 2);
  const edge = makeUpload(dir, 'slack_U1_mcn_verdicts_123.csv', 13.9);

  await sweepUploads({ dir, maxAgeDays: 14 });

  assert.ok(!fs.existsSync(old), '60 days old must go');
  assert.ok(fs.existsSync(fresh), '2 days old must stay');
  assert.ok(fs.existsSync(edge), 'just under the cutoff must stay');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the sweep leaves subdirectories alone', async () => {
  const dir = tempDir();
  const nested = path.join(dir, 'keepme');
  fs.mkdirSync(nested);
  const at = new Date(Date.now() - 90 * DAY);
  fs.utimesSync(nested, at, at);

  await sweepUploads({ dir, maxAgeDays: 1 });

  assert.ok(fs.existsSync(nested), 'only files are swept');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing uploads dir is quiet, not an error', async () => {
  const deleted = await sweepUploads({ dir: path.join(os.tmpdir(), 'uploads-absent-' + Date.now()) });
  assert.deepStrictEqual(deleted, []);
});

test('dropping a pending run deletes the files it staged', async () => {
  // pendingRun needs a database, so the collection is faked. What is under
  // test is that discardStagedClaims runs for the record being dropped.
  const dir = tempDir();
  const staged = makeUpload(dir, 'staged_claims.csv', 0, 'video_id\nabc\n');
  const other = makeUpload(dir, 'staged_claims_2.csv', 0, 'video_id\ndef\n');

  const docs = [{ status: 'awaiting_verdicts', claims: { matter_entertainment: staged, matter_2: other } }];
  const fakeCollection = {
    find: () => ({ toArray: async () => docs.slice() }),
    deleteMany: async () => { docs.length = 0; return { deletedCount: 1 }; },
    insertOne: async doc => { docs.push(doc); return { insertedId: 'x' }; },
    findOne: async () => docs[0] || null,
  };

  const dbPath = require.resolve('../src/database');
  const saved = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getDatabase: () => ({ collection: () => fakeCollection }) } };
  delete require.cache[require.resolve('../src/lib/pendingRun')];
  const { clearPendingRun } = require('../src/lib/pendingRun');

  await clearPendingRun();

  assert.ok(!fs.existsSync(staged), 'the staged claims file must be deleted');
  assert.ok(!fs.existsSync(other), 'the second staged file must be deleted too');

  if (saved) require.cache[dbPath] = saved; else delete require.cache[dbPath];
  delete require.cache[require.resolve('../src/lib/pendingRun')];
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a pruned run reports no files rather than a server error', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/controllers/exportsController.js'), 'utf8');
  const listing = source.slice(source.indexOf('async function listExports'));
  assert.match(listing, /ENOENT/, 'listExports must handle a missing export folder');
  assert.match(listing, /res\.json\(\{\s*files:\s*\[\]\s*\}\)/, 'it must answer with an empty file list');
});

test('the pipeline protects the folder the finished run just wrote', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/pipeline.js'), 'utf8');
  assert.match(source, /pruneExportRuns\(\{\s*protect:\s*resolveRunExportDir\(context\.startTime\)\s*\}\)/,
    'pruning without protect would delete the run that just succeeded');
});

let failed = 0;
(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`✓ ${name}`); }
    catch (error) { failed++; console.error(`✗ ${name}\n  ${error.message}`); }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
