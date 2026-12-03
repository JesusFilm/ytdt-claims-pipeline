const { BigQuery } = require('@google-cloud/bigquery');


// The dataset Airbyte and dbt read. There is no `youtube` dataset in the
// project, so that is the one to default to.
function datasetId() {
  return process.env.BQ_DATASET || 'airbyte';
}

const BQ_CORE_DATASET = process.env.BQ_CORE_ANALYTICS_DATASET || 'core_analytics_views';

// The dataset dbt publishes the export views into. Production is `prod`, built
// by the prod dbt run. `dbt_tcarvalho` holds identical copies but is one
// person's dev schema, so it is not a fallback: pointing production at it would
// read whatever that person last built.
const BQ_DBT_DATASET = process.env.BQ_DBT_DATASET || 'prod';


let client = null;

function getBigQueryClient() {
  if (client) return client;

  client = new BigQuery({
    projectId: process.env.BQ_PROJECT_ID || 'jfp-data-warehouse',
    keyFilename: process.env.BQ_KEY_FILE || './config/service-account-key.json',
  });

  return client;
}

function getDataset() {
  return getBigQueryClient().dataset(datasetId());
}

function getTable(tableName) {
  return getDataset().table(tableName);
}

function tableRef(tableName) {
  const projectId = process.env.BQ_PROJECT_ID || 'jfp-data-warehouse';
  return `\`${projectId}.${datasetId()}.${tableName}\``;
}

function coreTableRef(tableName) {
  const projectId = process.env.BQ_PROJECT_ID || 'jfp-data-warehouse';
  return `\`${projectId}.${BQ_CORE_DATASET}.${tableName}\``;
}

// The export views live in dbt's output dataset, not alongside the Airbyte
// tables. On MySQL they sat in the same schema as everything else, so one
// dataset name covered the lot; in BigQuery it does not.
function dbtTableRef(tableName) {
  const projectId = process.env.BQ_PROJECT_ID || 'jfp-data-warehouse';
  return `\`${projectId}.${BQ_DBT_DATASET}.${tableName}\``;
}

// Escape a value for safe use in BQ SQL
function escapeValue(val, bqType) {
  if (val === null || val === undefined || val === '') return 'NULL';
  const str = String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  if (bqType && ['INT64', 'INTEGER', 'FLOAT64', 'FLOAT', 'NUMERIC'].includes(bqType)) {
    return isNaN(Number(str)) ? 'NULL' : str;
  }
  return `'${str}'`;
}

module.exports = { getBigQueryClient, datasetId, getDataset, getTable, tableRef, coreTableRef, dbtTableRef, escapeValue };