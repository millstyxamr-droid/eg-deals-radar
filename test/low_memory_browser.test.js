const test = require('node:test');
const assert = require('node:assert');
const { shouldBlockRequest, LOW_MEMORY_ARGS, isHeavyCategory, shouldRecycleBrowser } = require('../src/low_memory_browser');

test('low-memory browser: blocks images, media, fonts and ad hosts only', () => {
  assert.strictEqual(shouldBlockRequest('image', 'https://m.media-amazon.com/images/I/x.jpg'), true);
  assert.strictEqual(shouldBlockRequest('media', 'https://example.com/v.mp4'), true);
  assert.strictEqual(shouldBlockRequest('font', 'https://example.com/f.woff2'), true);
  assert.strictEqual(shouldBlockRequest('script', 'https://aax-eu.amazon-adsystem.com/e/dtb/bid'), true);
  assert.strictEqual(shouldBlockRequest('document', 'https://www.amazon.eg/deals'), false);
  assert.strictEqual(shouldBlockRequest('script', 'https://www.jumia.com.eg/assets/app.js'), false);
  assert.strictEqual(shouldBlockRequest('xhr', 'https://www.amazon.eg/s?k=tv'), false);
});

test('low-memory browser: launch args include the memory-saving flags', () => {
  for (const flag of ['--disable-dev-shm-usage', '--disable-site-isolation-trials', '--no-sandbox']) {
    assert.ok(LOW_MEMORY_ARGS.includes(flag), `missing ${flag}`);
  }
});

test('low-memory browser: a fresh browser starts every Jumia category', () => {
  assert.strictEqual(isHeavyCategory({ url: 'https://www.jumia.com.eg/groceries/' }), true);
  assert.strictEqual(isHeavyCategory({ url: 'https://www.amazon.eg/deals' }), false);
  const base = { crashed: false, recycleEvery: 10, activePages: 0 };
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 1, heavy: true }), true);
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 0, heavy: true }), false);
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 3, heavy: false }), false);
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 10, heavy: false }), true);
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 10, heavy: true, activePages: 1 }), false);
  assert.strictEqual(shouldRecycleBrowser({ ...base, pagesOnSession: 0, heavy: false, crashed: true }), true);
});
