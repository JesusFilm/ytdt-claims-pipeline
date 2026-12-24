// Offline checks. Run with node --test scripts/test-slack-files.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const axios = require('axios');

process.env.SLACK_BOT_TOKEN = 'test-only';
const { downloadSlackFile } = require('../src/lib/slackFiles');

test('only Slack file URLs over HTTPS can start a download', async t => {
  const get = t.mock.method(axios, 'get', async () => { throw new Error('unexpected download'); });
  for (const url of [
    undefined,
    'not a URL',
    'http://files.slack.com/file.csv',
    'https://files.slack.com.example.org/file.csv',
    'https://files.slack.com:444/file.csv',
    'https://user@files.slack.com/file.csv',
  ]) {
    await assert.rejects(downloadSlackFile(url), /Invalid Slack file URL/);
  }
  assert.equal(get.mock.callCount(), 0);
});

test('a direct file download uses the bot token without following redirects', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'file.csv');
  const source = 'https://files.slack.com/files-pri/example/file.csv';
  t.mock.method(axios, 'get', async (url, options) => {
    assert.equal(url, source);
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    assert.equal(options.maxRedirects, 0);
    return { headers: { 'content-type': 'text/csv' }, data: Readable.from(['id,verdict\n']) };
  });
  await downloadSlackFile(source, target);
  assert.equal(fs.readFileSync(target, 'utf8'), 'id,verdict\n');
});

test('an HTML response is discarded instead of being saved as a file', async t => {
  const data = Readable.from(['<html></html>']);
  t.mock.method(axios, 'get', async () => ({ headers: { 'content-type': 'text/html' }, data }));
  await assert.rejects(downloadSlackFile('https://files.slack.com/file.csv'), /returned HTML/);
  assert.equal(data.destroyed, true);
});
