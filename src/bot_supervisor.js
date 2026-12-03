/**
 * Runs bot.js as a child process next to the radar, restarting it if it exits.
 * Enabled only with RUN_BOT=true (set in the Dockerfile) so that hosts which already run
 * bot.js separately (e.g. pm2) never end up with two pollers on one token.
 */

const path = require('path');
const { spawn } = require('child_process');

const MIN_DELAY_MS = 5000;
const MAX_DELAY_MS = 5 * 60 * 1000;
const STABLE_UPTIME_MS = 60 * 1000;

function startBotSupervisor(options = {}) {
  const env = options.env || process.env;
  const state = { status: 'disabled', restarts: 0, stop() {} };

  if (String(env.RUN_BOT || '').toLowerCase() !== 'true') return state;
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.warn('[bot-supervisor] RUN_BOT=true but TELEGRAM_BOT_TOKEN is missing. Bot not started.');
    state.status = 'missing_token';
    return state;
  }

  // Private bot: bot.js treats an empty whitelist as "open to everyone", so fail closed here.
  if (!String(env.ALLOWED_CHAT_IDS || '').split(',').some(id => id.trim())) {
    console.warn('[bot-supervisor] ALLOWED_CHAT_IDS is empty. Private bot not started.');
    state.status = 'missing_whitelist';
    return state;
  }

  const script = options.script || path.join(__dirname, '..', 'bot.js');
  const minDelay = options.minDelayMs || MIN_DELAY_MS;
  let delay = minDelay;
  let child = null;
  let timer = null;
  let stopped = false;

  const launch = () => {
    const startedAt = Date.now();
    let ended = false;
    child = spawn(process.execPath, [script], { stdio: 'inherit', env });
    state.status = 'running';
    console.log(`[bot-supervisor] Bot started (pid ${child.pid}).`);

    const onEnd = reason => {
      if (ended) return;
      ended = true;
      if (stopped) return;
      if (Date.now() - startedAt >= STABLE_UPTIME_MS) delay = minDelay;
      state.status = 'restarting';
      state.restarts++;
      console.warn(`[bot-supervisor] Bot exited (${reason}). Restarting in ${delay / 1000}s...`);
      timer = setTimeout(launch, delay);
      delay = Math.min(delay * 2, MAX_DELAY_MS);
    };
    child.on('error', err => onEnd(err.message));
    child.on('exit', (code, signal) => onEnd(signal || `code ${code}`));
  };

  state.stop = () => {
    stopped = true;
    state.status = 'stopped';
    clearTimeout(timer);
    if (child) child.kill('SIGTERM');
  };

  launch();
  return state;
}

module.exports = { startBotSupervisor };
