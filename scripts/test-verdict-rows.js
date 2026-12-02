#!/usr/bin/env node

/*
Offline checks for shaping verdict CSV rows. No database and no warehouse.

  node scripts/test-verdict-rows.js
*/

const assert = require('assert');
const csv = require('csv-parse/sync');

const { cleanVerdictRows } = require('../src/steps/process-verdicts');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const HEADER = 'video_id,is_edited,wave,verdict,no_code,media_component_id,language_id,';

function parse(body) {
  return csv.parse(`${HEADER}\n${body}`, { columns: true });
}

test("Excel's empty trailing row is dropped, not inserted", () => {
  // The 2 Dec failure: the last line of the MCN export was eight commas.
  const rows = parse('rmTrr-Dug9w,0,265,Y,,1_cl-0-0,5546,\r\n,,,,,,,\r\n');
  const { cleaned, dropped } = cleanVerdictRows(rows);

  assert.strictEqual(dropped, 1, 'the all-empty row must be dropped');
  assert.strictEqual(cleaned.length, 1);
  assert.strictEqual(cleaned[0].video_id, 'rmTrr-Dug9w');
});

test('a row whose video_id is only whitespace is dropped too', () => {
  const rows = parse('  ,0,265,Y,,1_cl-0-0,5546,\r\n');
  const { cleaned, dropped } = cleanVerdictRows(rows);

  assert.strictEqual(dropped, 1);
  assert.deepStrictEqual(cleaned, []);
});

test('good rows keep every value and their defaults', () => {
  const rows = parse('4jGFWiu03Iw,0,265,N,V,,,\r\n');
  const { cleaned, dropped } = cleanVerdictRows(rows);

  assert.strictEqual(dropped, 0);
  assert.deepStrictEqual(cleaned[0], {
    video_id: '4jGFWiu03Iw',
    verdict: 'N',
    media_component_id: null,
    language_id: null,
    wave: '265',
    no_code: 'V',
    is_edited: 0
  });
});

test('an empty verdict still becomes U and an empty wave still becomes 0', () => {
  const rows = parse('abc123,,,,,,,\r\n');
  const { cleaned } = cleanVerdictRows(rows);

  assert.strictEqual(cleaned[0].verdict, 'U');
  assert.strictEqual(cleaned[0].wave, '0');
  assert.strictEqual(cleaned[0].is_edited, null);
});

test('the real 2 Dec file shape yields 2768 rows from 2769 parsed', () => {
  // 2768 good rows plus the one empty tail row Excel left.
  const body = Array.from({ length: 2768 }, (_, i) => `vid${i},0,265,N,V,,,`).join('\r\n')
    + '\r\n,,,,,,,\r\n';
  const rows = parse(body);
  assert.strictEqual(rows.length, 2769, 'csv.parse sees the empty row as a row');

  const { cleaned, dropped } = cleanVerdictRows(rows);
  assert.strictEqual(cleaned.length, 2768);
  assert.strictEqual(dropped, 1);
});

test('no row is left with a null video_id, which is what BigQuery rejected', () => {
  const rows = parse(',,,,,,,\r\nok1,0,265,Y,,,,\r\n,,,,,,,\r\n');
  const { cleaned } = cleanVerdictRows(rows);

  assert.ok(cleaned.every(r => r.video_id && r.video_id.trim()),
    'a null video_id reaching the insert fails the whole run');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log(`✓ ${name}`); }
  catch (error) { failed++; console.error(`✗ ${name}\n  ${error.message}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
