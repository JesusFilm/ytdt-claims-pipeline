const axios = require('axios');
const fs = require('fs');
const { pipeline } = require('node:stream/promises');

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;

async function downloadSlackFile(source, destPath) {
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error('Invalid Slack file URL');
  }
  if (url.protocol !== 'https:' || url.host !== 'files.slack.com' || url.username || url.password) {
    throw new Error('Invalid Slack file URL');
  }

  const response = await axios.get(url.href, {
    headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` },
    responseType: 'stream',
    // Never forward the bot credential to a redirect destination.
    maxRedirects: 0,
  });

  const contentType = response.headers['content-type'] || '';
  if (contentType.toLowerCase().includes('text/html')) {
    response.data.destroy();
    throw new Error('Slack returned HTML instead of file content — check bot permissions');
  }

  await pipeline(response.data, fs.createWriteStream(destPath));
}

module.exports = { downloadSlackFile };
