const express = require('express');
const { createHmac, timingSafeEqual } = require('node:crypto');

// Express calls verify with the bytes it will parse, including form escapes and JSON whitespace.
function checkSignature(req, res, body) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  const timestamp = req.get('X-Slack-Request-Timestamp');
  const signature = req.get('X-Slack-Signature');
  if (!secret?.trim() || !/^\d+$/.test(timestamp) || !/^v0=[a-f0-9]{64}$/.test(signature)) return;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return;

  const expected = createHmac('sha256', secret).update(`v0:${timestamp}:`).update(body).digest();
  req.slackVerified = timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'));
}

function requireSignature(req, res, next) {
  if (!process.env.SLACK_SIGNING_SECRET?.trim()) return res.sendStatus(503);
  // A parser may skip the request entirely, e.g. for an unsupported content type.
  if (req.slackVerified !== true) return res.sendStatus(401);
  next();
}

function createSlackRoutes(controller) {
  const router = express.Router();
  const options = { verify: checkSignature, inflate: false };
  const form = express.urlencoded({ ...options, extended: true });
  router.post('/interactions', form, requireSignature, controller.handleInteraction);
  router.post('/events', express.json(options), requireSignature, controller.handleEvent);
  router.post('/commands', form, requireSignature, controller.handleSlashCommand);
  return router;
}

module.exports = { createSlackRoutes };
