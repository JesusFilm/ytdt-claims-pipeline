#!/usr/bin/env node

/*
Offline checks that each kind of table name resolves to the right dataset.
No database and no warehouse.

  node scripts/test-dataset-refs.js
*/

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// The dataset name is read once at load, but the project id is read on every
// call, so the env has to stay in place while the assertion runs.
function loadWith(env, fn) {
  const keys = ['BQ_PROJECT_ID', 'BQ_DATASET', 'BQ_CORE_ANALYTICS_DATASET', 'BQ_DBT_DATASET'];
  const saved = {};
  for (const k of keys) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);

  const modulePath = require.resolve('../src/lib/bigquery');
  delete require.cache[modulePath];

  try {
    fn(require(modulePath));
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    delete require.cache[modulePath];
  }
}

test('the export views default to prod, not to airbyte', () => {
  loadWith({}, ({ dbtTableRef }) => {
    // The 3 Dec failure: tableRef put `airbyte` in front and BigQuery said
    // "Not found: Table jfp-data-warehouse:airbyte.export_all_claims".
    assert.strictEqual(dbtTableRef('export_all_claims'),
      '`jfp-data-warehouse.prod.export_all_claims`');
  });
});

test('the export views never default to a personal dbt schema', () => {
  loadWith({}, ({ dbtTableRef }) => {
    // dbt_tcarvalho holds identical copies of all three views. It is one
    // person's dev schema, so production reading from it would pick up
    // whatever they last built.
    assert.ok(!dbtTableRef('export_all_claims').includes('dbt_tcarvalho'));
  });
});

test('BQ_DBT_DATASET overrides the default', () => {
  loadWith({ BQ_DBT_DATASET: 'dbt_someone' }, ({ dbtTableRef }) => {
    assert.strictEqual(dbtTableRef('export_owned_videos'),
      '`jfp-data-warehouse.dbt_someone.export_owned_videos`');
  });
});

test('the three dataset kinds stay separate', () => {
  loadWith({}, ({ tableRef, coreTableRef, dbtTableRef }) => {
    assert.strictEqual(tableRef('youtube_mcn_claims'),
      '`jfp-data-warehouse.airbyte.youtube_mcn_claims`');
    assert.strictEqual(coreTableRef('bi_view_media_language'),
      '`jfp-data-warehouse.core_analytics_views.bi_view_media_language`');
    assert.strictEqual(dbtTableRef('export_unprocessed_claims'),
      '`jfp-data-warehouse.prod.export_unprocessed_claims`');
  });
});

test('BQ_PROJECT_ID is honoured by the dbt ref too', () => {
  loadWith({ BQ_PROJECT_ID: 'some-other-project' }, ({ dbtTableRef }) => {
    assert.strictEqual(dbtTableRef('export_all_claims'),
      '`some-other-project.prod.export_all_claims`');
  });
});

test('export-views asks for the dbt dataset, not the airbyte one', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'steps', 'export-views.js'), 'utf8');

  // Both query paths: the streaming one and the enriched one.
  assert.strictEqual((src.match(/dbtTableRef\(view\.name\)/g) || []).length, 2);
  assert.ok(!/[^t]tableRef\(view\.name\)/.test(src),
    'a bare tableRef would send it back to the airbyte dataset');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log(`✓ ${name}`); }
  catch (error) { failed++; console.error(`✗ ${name}\n  ${error.message}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
