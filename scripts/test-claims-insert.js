#!/usr/bin/env node

/*
Offline checks that a claims insert stays inside BigQuery's query-length limit.
No database and no warehouse.

  node scripts/test-claims-insert.js
*/

const assert = require('assert');

const { buildInsertQuery, BATCH_SIZE } = require('../src/steps/process-claims');

// BigQuery: "The maximum standard SQL query length is 1024.00K characters,
// including comments and white space characters."
const MAX_QUERY_CHARS = 1024 * 1024;

// The real youtube_mcn_claims columns, 65 of them. Kept verbatim so the row
// built here is the width production actually inserts.
const SCHEMA = {
  claim_id: 'STRING', claim_status: 'STRING', claim_status_detail: 'STRING',
  claim_origin: 'STRING', claim_type: 'STRING', asset_id: 'STRING',
  video_id: 'STRING', uploader: 'STRING', channel_id: 'STRING',
  channel_display_name: 'STRING', video_title: 'STRING', views: 'INTEGER',
  matching_duration: 'STRING', longest_match: 'INTEGER', content_type: 'STRING',
  reference_video_id: 'STRING', reference_id: 'STRING', claim_policy_id: 'STRING',
  asset_policy_id: 'STRING', claim_policy_monetize: 'STRING',
  claim_policy_track: 'STRING', claim_policy_block: 'STRING',
  asset_policy_monetize: 'STRING', asset_policy_track: 'STRING',
  asset_policy_block: 'STRING', claim_created_date: 'STRING',
  video_upload_date: 'STRING', custom_id: 'STRING',
  video_duration_sec: 'INTEGER', asset_title: 'STRING', asset_labels: 'STRING',
  tms: 'STRING', director: 'STRING', studio: 'STRING', season: 'STRING',
  episode_number: 'STRING', episode_title: 'STRING', release_date: 'STRING',
  hfa_song_code: 'STRING', isrc: 'STRING', grid: 'STRING', artist: 'STRING',
  album: 'STRING', record_label: 'STRING', upc: 'STRING', iswc: 'STRING',
  writers: 'STRING', duration: 'STRING', duration_seconds: 'INTEGER',
  verdict: 'STRING', wave: 'STRING', language_id: 'STRING',
  media_component_id: 'STRING', views_last_updated_date: 'TIMESTAMP',
  claim_last_updated_date: 'TIMESTAMP', verdict_last_updated_date: 'TIMESTAMP',
  no_code: 'STRING', claim_report_source: 'STRING', engaged_views: 'INTEGER',
  video_matching_length: 'INTEGER', is_shorts_eligible: 'STRING',
  available: 'INTEGER', short: 'INTEGER', is_edited: 'INTEGER', new: 'INTEGER'
};

// The 1 Dec failure reported 2906.36K characters for a 5000-row batch, so a
// claim row costs about 581 characters in the SQL text. Build a row that wide
// rather than a toy one, or the test passes on data production never sends.
const CHARS_PER_ROW = 581;

function makeRow() {
  const cols = Object.keys(SCHEMA);
  const row = {};
  for (const col of cols) {
    row[col] = SCHEMA[col] === 'INTEGER' ? 1234567 : 'x';
  }
  // Pad the title until the row reaches the measured width. video_title is
  // where the length really sits: YouTube titles run long.
  const measure = () => buildInsertQuery('t', [row], SCHEMA).length;
  const overhead = measure();
  const pad = CHARS_PER_ROW - overhead;
  if (pad > 0) row.video_title = 'x'.repeat(pad + 1);
  return row;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('a row built for this test is at least as wide as production measured', () => {
  const query = buildInsertQuery('youtube_mcn_claims', [makeRow()], SCHEMA);
  assert.ok(query.length >= CHARS_PER_ROW,
    `test row is ${query.length} chars, production measured ${CHARS_PER_ROW}`);
});

test('a full batch at BATCH_SIZE stays under the 1024K query limit', () => {
  const batch = Array.from({ length: BATCH_SIZE }, makeRow);
  const query = buildInsertQuery('youtube_mcn_claims', batch, SCHEMA);

  assert.ok(query.length < MAX_QUERY_CHARS,
    `BATCH_SIZE ${BATCH_SIZE} builds ${query.length} chars, limit is ${MAX_QUERY_CHARS}`);
});

test('the batch leaves real headroom, not a few bytes', () => {
  const batch = Array.from({ length: BATCH_SIZE }, makeRow);
  const query = buildInsertQuery('youtube_mcn_claims', batch, SCHEMA);

  // Under 80% of the limit. A batch that only just fits breaks the first time
  // a title gets longer, and the daily ingest then goes quiet for days.
  assert.ok(query.length < MAX_QUERY_CHARS * 0.8,
    `${query.length} chars is over 80% of ${MAX_QUERY_CHARS}; lower BATCH_SIZE`);
});

test('5000 rows, the old BATCH_SIZE, would still break the limit', () => {
  const batch = Array.from({ length: 5000 }, makeRow);
  const query = buildInsertQuery('youtube_mcn_claims', batch, SCHEMA);

  // This is the bug: the daily ingest failed every night from 1 Dec with
  // "The query is too large (2906.36K characters ... maximum 1024.00K)".
  assert.ok(query.length > MAX_QUERY_CHARS,
    'if 5000 now fits, the row got narrower and this test needs rereading');
});

test('an empty batch is never asked for a query', () => {
  // insertBatch returns before calling buildInsertQuery, which reads batch[0].
  assert.throws(() => buildInsertQuery('youtube_mcn_claims', [], SCHEMA));
});

test('a column the table does not have is left out of the insert', () => {
  const row = { ...makeRow(), not_a_column: 'should not appear' };
  const query = buildInsertQuery('youtube_mcn_claims', [row], SCHEMA);

  assert.ok(!query.includes('not_a_column'));
  assert.ok(!query.includes('should not appear'));
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log(`✓ ${name}`); }
  catch (error) { failed++; console.error(`✗ ${name}\n  ${error.message}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
