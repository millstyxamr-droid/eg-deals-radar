const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startBotSupervisor } = require('../src/bot_supervisor');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botsup-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn) {
  for (let i = 0; i < 100 && !fn(); i++) await sleep(50);
  assert.ok(fn());
}

describe('Bot supervisor', () => {
  it('does nothing unless RUN_BOT=true and a token exists', () => {
    assert.strictEqual(startBotSupervisor({ env: { TELEGRAM_BOT_TOKEN: 't' } }).status, 'disabled');
    assert.strictEqual(startBotSupervisor({ env: { RUN_BOT: 'true' } }).status, 'missing_token');
    assert.strictEqual(startBotSupervisor({ env: { RUN_BOT: 'true', TELEGRAM_BOT_TOKEN: 't', ALLOWED_CHAT_IDS: ' , ' } }).status, 'missing_whitelist');
  });

  it('restarts a crashed bot, and stop() ends it for good', async () => {
    const log = path.join(dir, 'log');
    const script = path.join(dir, 'crash.js');
    fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(log)}, 'x'); process.exit(1);`);
    const s = startBotSupervisor({ env: { ...process.env, RUN_BOT: 'true', TELEGRAM_BOT_TOKEN: 't', ALLOWED_CHAT_IDS: '1' }, script, minDelayMs: 20 });
    await waitFor(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8').length >= 2);
    s.stop();
    const restarts = s.restarts;
    await sleep(600);
    assert.strictEqual(s.restarts, restarts);
    assert.strictEqual(s.status, 'stopped');
  });
});
