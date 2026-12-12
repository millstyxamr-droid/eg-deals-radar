#!/usr/bin/env node
/**
 * 24/7 Event-Driven Fast Radar & Smart Jitter Publisher
 *
 * Replaces rigid 15-minute cron / fixed-hour publishing with:
 * 1. Continuous fast rotating scans (every 2-4 min randomized) on Amazon Deals,
 *    Jumia Flash Sales, and top Bestsellers.
 * 2. Instant publishing the moment a real deal is detected (e.g. 10:11 -> 10:11).
 * 3. Human-like random jitter (3-9 min) between queued deals instead of :00/:15 bursts.
 * 4. Periodic full-store crawl in the background (default every 120 min).
 * 5. Built-in HTTP healthcheck server (PORT || 7860) for free cloud hosting (HF Spaces, etc.).
 */

const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');

const config = require('../src/config');
const db = require('../src/db');
const repo = require('../src/repo');
const {
  buildPostContent,
  buildInlineKeyboard,
  getCairoDateString,
  selectCandidateDeals,
  isPublishableDeal
} = require('../src/channel_post');
const { sendPostToChannel, validateProductImage, sleep } = require('../src/telegram');
const { analyzeDeals } = require('../deals_tracker');
const { checkAndSendAlerts } = require('../src/alerts');
const { scrapeFullStore } = require('../full_store_scraper');
const { startBotSupervisor } = require('../src/bot_supervisor');

const DEFAULT_RADAR_SETTINGS = {
  fast_scan_min_minutes: 2,
  fast_scan_max_minutes: 4,
  post_jitter_min_minutes: 3,
  post_jitter_max_minutes: 9,
  max_posts_per_hour: 4,
  full_crawl_interval_minutes: 120,
  fast_categories: [
    'amazon-deals',
    'amz-electronics',
    'amz-appliances',
    'amz-kitchen',
    'amz-mobiles'
  ],
  include_jumia_flash: true
};

function getRadarSettings() {
  const userRadar = (config.userSettings && config.userSettings.radar) || {};
  return { ...DEFAULT_RADAR_SETTINGS, ...userRadar };
}

/**
 * Returns a random integer in [minMs, maxMs] for natural jitter.
 */
function randomBetweenMs(minMinutes, maxMinutes) {
  const min = Math.max(0, Number(minMinutes) || 0) * 60 * 1000;
  const max = Math.max(min, (Number(maxMinutes) || 0) * 60 * 1000);
  return Math.floor(min + Math.random() * (max - min + 1));
}

/**
 * Picks the primary deals category + 1 rotating bestseller category per fast cycle
 * so each scan completes quickly (~15-30s) and avoids Amazon rate-limits.
 */
function pickNextFastTargets(fastCategories, cursor = 0) {
  const list = Array.isArray(fastCategories) && fastCategories.length > 0
    ? fastCategories
    : DEFAULT_RADAR_SETTINGS.fast_categories;

  if (list.length <= 2) {
    return { targets: [...list], nextCursor: 0 };
  }

  const primary = list[0];
  const rotatingPool = list.slice(1);
  const idx = Math.abs(cursor) % rotatingPool.length;
  const secondary = rotatingPool[idx];

  return {
    targets: primary === secondary ? [primary] : [primary, secondary],
    nextCursor: (idx + 1) % rotatingPool.length
  };
}

/**
 * Current Cairo hour (0-23).
 */
function getCurrentCairoHour() {
  const cairoTimeStr = new Date().toLocaleString('en-US', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    hour12: false
  });
  return parseInt(cairoTimeStr, 10) % 24;
}

function isWithinPublishingHours(options = {}) {
  const allowedHours = Array.isArray(options.allowedHours)
    ? options.allowedHours
    : (config.cairoPublishingHours || config.CAIRO_PUBLISHING_HOURS || []);
  if (allowedHours.length === 0) return true;
  const hour = typeof options.currentHour === 'number' ? options.currentHour : getCurrentCairoHour();
  return allowedHours.includes(hour);
}

/**
 * Counts how many posts were published in the last 60 minutes.
 */
function getPostsInLastHour() {
  try {
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM channel_queue
      WHERE status = 'posted'
        AND datetime(posted_at) >= datetime('now', '-1 hour')
    `).get();
    return row ? row.cnt : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Formats a radar slot identifier like "2026-11-30-1011".
 */
function buildRadarSlot() {
  const now = new Date();
  const cairoDate = getCairoDateString(now);
  const hm = now.toLocaleTimeString('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).replace(':', '');
  return `radar-${cairoDate}-${hm}`;
}

/**
 * Publishes a single deal to Telegram and records it in channel_queue for deduplication.
 */
async function publishDealNow(item, { isDryRun = false } = {}) {
  const slot = buildRadarSlot();
  const text = buildPostContent(item, slot);
  const replyMarkup = buildInlineKeyboard(item, slot);

  let imageUrl = item.image_url;
  if (validateProductImage(imageUrl).valid) {
    try {
      const { generateDealCardImage } = require('../src/screenshot_card');
      const cardPath = await generateDealCardImage(item);
      if (cardPath && fs.existsSync(cardPath)) {
        imageUrl = cardPath;
      }
    } catch (err) {
      console.warn(`[radar] Screenshot card failed (${err.message}), using image_url`);
    }
  } else {
    imageUrl = null;
  }

  const res = await sendPostToChannel({
    text,
    imageUrl,
    asin: item.asin,
    slot,
    replyMarkup,
    dryRun: isDryRun
  });

  if (!isDryRun) {
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO channel_queue (asin, slot, scheduled_at, posted_at, status, message_id)
      VALUES (?, ?, ?, ?, 'posted', ?)
      ON CONFLICT(asin, slot) DO UPDATE SET
        status = 'posted',
        posted_at = excluded.posted_at,
        message_id = excluded.message_id
    `).run(item.asin, slot, nowIso, nowIso, res.message_id || null);
  }

  return { slot, messageId: res.message_id };
}

/**
 * Runs Jumia flash sales scraper as a child process with timeout protection.
 */
function runJumiaFlashScan() {
  return new Promise(resolve => {
    const scriptPath = path.join(__dirname, '..', 'scrapers', 'jumia_scraper.js');
    if (!fs.existsSync(scriptPath)) {
      return resolve({ skipped: true });
    }
    const child = spawn(process.execPath, [scriptPath, '--pages', '1'], {
      stdio: 'inherit',
      env: process.env
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch (e) {}
      resolve({ timedOut: true });
    }, 180000);

    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code });
    });
    child.on('error', err => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
  });
}

/**
 * Executes one fast radar cycle:
 * 1. Scrapes fast deal targets (Amazon Deals + 1 rotating Bestseller + optional Jumia Flash)
 * 2. Runs deal & price-drop analyzer
 * 3. Sends instant watchlist/price-drop alerts
 * 4. Publishes newly detected deals immediately (first one now, extras spaced with random jitter)
 */
async function runFastRadarCycle(state, options = {}) {
  const { isDryRun = false, skipScrape = false } = options;
  const radar = getRadarSettings();
  const userSettings = config.userSettings || {};
  const dealsFilter = userSettings.deals_filter || {};
  const allowTransitional = Boolean(dealsFilter.allow_transitional_deals);
  const minDiscountPct = dealsFilter.min_discount_pct !== undefined ? Number(dealsFilter.min_discount_pct) : 25;
  const maxPerCategory = dealsFilter.max_posts_per_category !== undefined ? Number(dealsFilter.max_posts_per_category) : 2;

  const { targets, nextCursor } = pickNextFastTargets(radar.fast_categories, state.cursor);
  state.cursor = nextCursor;

  console.log(`\n[radar] 🔍 Fast scan started at ${new Date().toISOString()} | Targets: ${targets.join(', ')}`);

  if (!skipScrape) {
    for (const cat of targets) {
      try {
        await scrapeFullStore({ category: cat, resume: false });
      } catch (err) {
        console.warn(`[radar] Fast category "${cat}" failed: ${err.message}`);
      }
    }

    if (radar.include_jumia_flash) {
      await runJumiaFlashScan();
    }
  }

  state.lastFastScanAt = new Date().toISOString();

  // Analyze newly scraped prices
  try {
    analyzeDeals();
  } catch (err) {
    console.warn(`[radar] analyzeDeals warning: ${err.message}`);
  }

  // Trigger instant personal watchlist / price-drop alerts
  if (isDryRun) {
    console.log('[radar] DRY-RUN: skipping Telegram alerts.');
  } else {
    try {
      await checkAndSendAlerts();
    } catch (err) {
      console.warn(`[radar] checkAndSendAlerts warning: ${err.message}`);
    }
  }

  if (!isWithinPublishingHours()) {
    console.log(`[radar] Outside Cairo publishing hours (${getCurrentCairoHour()}h). Skipping channel posts.`);
    return { published: 0 };
  }

  const postsLastHour = getPostsInLastHour();
  const hourlyBudget = Math.max(0, radar.max_posts_per_hour - postsLastHour);
  if (hourlyBudget === 0) {
    console.log(`[radar] Hourly post cap reached (${postsLastHour}/${radar.max_posts_per_hour}). Waiting for budget.`);
    return { published: 0 };
  }

  const dateStr = getCairoDateString();
  if (state.postsDate !== dateStr) {
    state.postsDate = dateStr;
    state.postsToday = 0;
  }
  const candidates = selectCandidateDeals({
    limit: hourlyBudget,
    maxPerCategory,
    minDiscountPct,
    dateStr,
    allowFallback: allowTransitional
  }).filter(item => isPublishableDeal(item, { allowTransitional, minDiscountPct, requireTitle: true }));

  if (candidates.length === 0) {
    console.log('[radar] No fresh publishable deals found in this cycle.');
    return { published: 0 };
  }

  console.log(`[radar] 🎯 Found ${candidates.length} fresh deal(s)! Publishing first immediately, spacing any extras with random jitter...`);

  let published = 0;
  try {
    for (let i = 0; i < candidates.length; i++) {
      if (state.stopping) break;

      if (i > 0) {
        const jitterMs = isDryRun ? 500 : randomBetweenMs(radar.post_jitter_min_minutes, radar.post_jitter_max_minutes);
        console.log(`[radar] ⏳ Jitter wait ${(jitterMs / 60000).toFixed(1)} min before next post (${i + 1}/${candidates.length})...`);
        await sleep(jitterMs);
        if (state.stopping) break;
      }

      const item = candidates[i];
      try {
        const res = await publishDealNow(item, { isDryRun });
        published++;
        state.postsToday++;
        state.lastPostAt = new Date().toISOString();
        console.log(`[radar] ✅ Published ${item.asin} at ${state.lastPostAt} (slot=${res.slot}, msg=${res.messageId || 'dry-run'})`);
      } catch (err) {
        console.error(`[radar] ❌ Failed to publish ${item.asin}: ${err.message}`);
      }
    }
  } finally {
    // The screenshot-card browser would otherwise stay open (~100+ MB) during the next crawl.
    try {
      const { closeBrowser } = require('../src/screenshot_card');
      await closeBrowser();
    } catch (e) {}
  }

  return { published };
}

/**
 * Starts a lightweight HTTP healthcheck endpoint for free PaaS/Docker hosts
 * (Hugging Face Spaces uses port 7860 by default).
 */
function startHealthServer(state, port = process.env.PORT || 7860) {
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'amazon-eg-deals-radar',
        uptimeSeconds: Math.floor(process.uptime()),
        lastFastScanAt: state.lastFastScanAt,
        lastFullCrawlAt: state.lastFullCrawlAt,
        lastPostAt: state.lastPostAt,
        postsToday: state.postsToday,
        bot: state.bot ? { status: state.bot.status, restarts: state.bot.restarts } : null
      }));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[radar] 🌐 Healthcheck server listening on http://0.0.0.0:${port}/health`);
  });

  return server;
}

async function main() {
  const args = process.argv.slice(2);
  const runOnce = args.includes('--once');
  const isDryRun = args.includes('--dry-run');
  const skipScrape = args.includes('--skip-scrape');
  const noFullCrawl = args.includes('--no-full-crawl');
  const radar = getRadarSettings();

  const state = {
    cursor: 0,
    stopping: false,
    lastFastScanAt: null,
    lastFullCrawlAt: null,
    lastPostAt: null,
    postsToday: 0
  };

  console.log('===============================================================');
  console.log('   ⚡ رادار الصفقات الفوري 24/7 (Event-Driven + Random Jitter)   ');
  console.log('===============================================================');
  console.log(`[radar] Mode: ${isDryRun ? 'DRY-RUN' : 'PRODUCTION'} | Fast scan: ${radar.fast_scan_min_minutes}-${radar.fast_scan_max_minutes}m | Post jitter: ${radar.post_jitter_min_minutes}-${radar.post_jitter_max_minutes}m`);

  if (runOnce) {
    await runFastRadarCycle(state, { isDryRun, skipScrape });
    try {
      const { closeBrowser } = require('../src/screenshot_card');
      await closeBrowser();
    } catch (e) {}
    process.exit(0);
  }

  const healthServer = startHealthServer(state);

  // Interactive Telegram bot shares this container (and its database)
  if (!isDryRun) state.bot = startBotSupervisor();

  const shutdown = async () => {
    if (state.stopping) return;
    state.stopping = true;
    console.log('\n[radar] Shutting down gracefully...');
    if (state.bot) state.bot.stop();
    try { healthServer.close(); } catch (e) {}
    try {
      const { closeBrowser } = require('../src/screenshot_card');
      await closeBrowser();
    } catch (e) {}
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  let lastFullCrawlMs = 0;
  const fullCrawlIntervalMs = (radar.full_crawl_interval_minutes || 120) * 60 * 1000;

  while (!state.stopping) {
    try {
      await runFastRadarCycle(state, { isDryRun, skipScrape });
    } catch (err) {
      console.error(`[radar] Fast cycle error: ${err.message}`);
    }

    if (state.stopping) break;

    const nowMs = Date.now();
    if (!noFullCrawl && !skipScrape && (nowMs - lastFullCrawlMs) >= fullCrawlIntervalMs) {
      // Stamp before crawling: a failing crawl must wait for the next interval, not retry every cycle
      lastFullCrawlMs = nowMs;
      console.log('[radar] 📦 Starting periodic full-store catalog refresh...');
      try {
        await scrapeFullStore({ resume: true });
        state.lastFullCrawlAt = new Date().toISOString();
      } catch (err) {
        console.warn(`[radar] Full crawl warning: ${err.message}`);
      }
    }

    if (state.stopping) break;

    const waitMs = randomBetweenMs(radar.fast_scan_min_minutes, radar.fast_scan_max_minutes);
    console.log(`[radar] 💤 Next fast scan in ${(waitMs / 60000).toFixed(1)} min...`);
    await sleep(waitMs);
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error(`[radar] Fatal error: ${err.message}`, err);
    process.exit(1);
  });
}

module.exports = {
  getRadarSettings,
  randomBetweenMs,
  pickNextFastTargets,
  getCurrentCairoHour,
  isWithinPublishingHours,
  getPostsInLastHour,
  buildRadarSlot,
  publishDealNow,
  runFastRadarCycle
};
