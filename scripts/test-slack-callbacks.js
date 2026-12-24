// Offline checks. Run with node --test scripts/test-slack-callbacks.js
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { IncomingMessage, ServerResponse } = require('node:http');
const { beforeEach, test } = require('node:test');
const express = require('express');
const { createSlackRoutes } = require('../src/routes/slack');

const secret = 'offline-test-key';
const now = 1800000000;
const json = 'application/json';
const form = 'application/x-www-form-urlencoded';
const callbacks = [
  {
    path: '/events', type: json,
    body: '{ "type": "url_verification", "challenge": "hello" }',
    expected: ['event', { type: 'url_verification', challenge: 'hello' }],
  },
  {
    path: '/commands', type: form,
    body: 'command=%2Frun-verdicts&text=a+b',
    expected: ['command', { command: '/run-verdicts', text: 'a b' }],
  },
  {
    path: '/interactions', type: form,
    body: 'payload=%7B%22type%22%3A%22block_actions%22%7D',
    expected: ['interaction', { payload: '{"type":"block_actions"}' }],
  },
];

beforeEach(t => {
  process.env.SLACK_SIGNING_SECRET = secret;
  t.mock.method(Date, 'now', () => now * 1000);
});

function signed(body, timestamp = now) {
  const digest = createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex');
  return { 'x-slack-request-timestamp': String(timestamp), 'x-slack-signature': 'v0=' + digest };
}

// Exercise Express parsing and routing in memory, without a listener or a pipeline.
function submit({ path, type, body }, headers = {}, controller = {}) {
  const app = express();
  const calls = [];
  const record = handler => (req, res) => {
    calls.push([handler, req.body]);
    res.sendStatus(200);
  };
  app.use('/api/slack', createSlackRoutes({
    handleEvent: record('event'),
    handleSlashCommand: record('command'),
    handleInteraction: record('interaction'),
    ...controller,
  }));

  const req = new IncomingMessage();
  req.method = 'POST';
  req.url = '/api/slack' + path;
  req.headers = { 'content-type': type, 'content-length': String(Buffer.byteLength(body)), ...headers };
  req.push(Buffer.from(body));
  req.push(null);
  return new Promise((resolve, reject) => {
    const res = new ServerResponse(req);
    res.end = () => resolve({ status: res.statusCode, calls });
    app(req, res, err => reject(err || new Error('Callback route not found')));
  });
}

test('unsigned requests never reach any Slack handler, including URL verification', async () => {
  for (const callback of callbacks) {
    assert.deepEqual(await submit(callback), { status: 401, calls: [] });
  }
});

test('signed callbacks deliver parsed JSON and forms with their original values', async () => {
  for (const callback of callbacks) {
    const result = await submit(callback, signed(callback.body));
    assert.deepEqual(result, { status: 200, calls: [callback.expected] });
  }
});

test('changed bytes, malformed signatures and timestamps outside the five-minute window fail', async () => {
  for (const callback of callbacks) {
    const { body } = callback;
    for (const headers of [
      signed(body + ' '),
      { ...signed(body), 'x-slack-signature': 'v0=short' },
      signed(body, 'invalid'),
      signed(body, now - 301),
      signed(body, now + 301),
    ]) {
      assert.deepEqual(await submit(callback, headers), { status: 401, calls: [] });
    }
  }
});

test('unparsed bodies cannot skip verification', async () => {
  const event = { ...callbacks[0], type: 'text/plain' };
  assert.deepEqual(await submit(event, signed(event.body)), { status: 401, calls: [] });
});

test('missing signing configuration stops all three callbacks', async () => {
  delete process.env.SLACK_SIGNING_SECRET;
  for (const callback of callbacks) {
    assert.deepEqual(await submit(callback, signed(callback.body)), { status: 503, calls: [] });
  }
});

test('only a signed file event reaches the CSV workflow', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Readable } = require('node:stream');
  const axios = require('axios');
  const database = require('../src/database');
  const db = t.mock.method(database, 'getDatabase', () => ({
    collection: () => ({ findOne: async () => null }),
  }));
  process.env.SLACK_BOT_TOKEN = 'test-only';
  const controller = require('../src/controllers/slackController');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-event-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(process, 'cwd', () => dir);
  const get = t.mock.method(axios, 'get', async () => ({
    headers: { 'content-type': 'text/csv' },
    data: Readable.from(['claim_id,asset_id,video_title\n1,2,Example\n']),
  }));
  // Slack receives its acknowledgement before processing finishes.
  const reply = new Promise(resolve => {
    t.mock.method(axios, 'post', async (url, message) => resolve(message));
  });
  const body = JSON.stringify({
    type: 'event_callback',
    event: {
      type: 'message', user: 'user', channel: 'channel',
      files: [{ name: 'file.csv', url_private_download: 'https://files.slack.com/file.csv' }],
    },
  });
  const event = { path: '/events', type: json, body };
  assert.equal((await submit(event, {}, controller)).status, 401);
  assert.equal(db.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 0);
  assert.equal(axios.post.mock.callCount(), 0);

  assert.equal((await submit(event, signed(body), controller)).status, 200);
  assert.match((await reply).text, /a \*claims\* file/);
  assert.equal(get.mock.callCount(), 1);
});
