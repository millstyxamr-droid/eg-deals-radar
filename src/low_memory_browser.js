/**
 * Low-memory Chromium settings for small containers (e.g. Render free plan, 512 MB).
 *
 * The crawler only reads the HTML/DOM of listing pages, so images, video, fonts,
 * ad iframes and trackers are pure memory cost: decoded images and one renderer
 * process per cross-site ad iframe are what pushed the container past 512 MB.
 */

const LOW_MEMORY_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  // Docker's /dev/shm is tiny; use /tmp instead so Chromium does not crash or balloon.
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--mute-audio',
  '--no-first-run',
  // One renderer process per cross-site iframe (Amazon ads) is the biggest hidden cost.
  '--disable-site-isolation-trials',
  '--renderer-process-limit=2',
  // Cap each page's JS heap: a runaway page crashes its tab (retryable) instead of the container.
  '--js-flags=--max-old-space-size=256'
];

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);

const BLOCKED_HOST_PATTERNS = [
  'amazon-adsystem.com',
  'doubleclick.net',
  'googlesyndication.com',
  'googletagmanager.com',
  'google-analytics.com',
  'googleadservices.com',
  'facebook.net',
  'facebook.com/tr',
  'criteo.com',
  'criteo.net',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'hotjar.com',
  'tiktok.com',
  'snapchat.com',
  'clarity.ms',
  'fls-eu.amazon',
  'unagi.amazon',
  'aax-eu'
];

function shouldBlockRequest(resourceType, url) {
  if (BLOCKED_RESOURCE_TYPES.has(resourceType)) return true;
  const u = String(url || '').toLowerCase();
  return BLOCKED_HOST_PATTERNS.some(p => u.includes(p));
}

/**
 * Aborts image/media/font and ad/tracker requests for every page of a context.
 * <img src> / data-src attributes stay in the DOM, so image URLs are still extracted.
 */
async function blockHeavyResources(context) {
  if (String(process.env.CRAWL_LOAD_IMAGES || '').toLowerCase() === 'true') return;
  await context.route('**/*', route => {
    const req = route.request();
    if (shouldBlockRequest(req.resourceType(), req.url())) {
      return route.abort().catch(() => {});
    }
    return route.continue().catch(() => {});
  });
}

// Jumia category pages are the heaviest the crawler opens; on Render's 512 MB plan a browser
// that has already loaded several of them pushes the whole service past the limit.
function isHeavyCategory(dept) {
  return /jumia\./i.test(String((dept && dept.url) || ''));
}

/**
 * Decides whether to relaunch Chromium before opening the next category's tab.
 * A fresh browser starts every heavy (Jumia) category, and every `recycleEvery` categories otherwise.
 */
function shouldRecycleBrowser({ crashed, pagesOnSession, recycleEvery, activePages, heavy }) {
  if (crashed) return true;
  if (activePages > 0 || pagesOnSession === 0) return false;
  if (heavy) return true;
  return pagesOnSession >= recycleEvery;
}

module.exports = {
  isHeavyCategory,
  shouldRecycleBrowser,
  LOW_MEMORY_ARGS,
  BLOCKED_RESOURCE_TYPES,
  BLOCKED_HOST_PATTERNS,
  shouldBlockRequest,
  blockHeavyResources
};
