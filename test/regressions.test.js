const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.CATALOG_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'regress-')), 'catalog.db');

const db = require('../src/db');
const repo = require('../src/repo');
const telegram = require('../src/telegram');
const alerts = require('../src/alerts');
const bot = require('../bot');
const { extractBrand } = require('../src/normalize');
const { hasValidTitle, buildCairoScheduleSlots, buildInlineKeyboard } = require('../src/channel_post');

const iso = ms => new Date(Date.now() - ms).toISOString();
const HOUR = 3600 * 1000;

function addProduct(asin, extra = {}) {
  repo.upsertProduct({ asin, title: `منتج تجريبي ${asin}`, ...extra });
}

describe('Regressions', () => {
  it('telegram.getUpdates exists and long-polls with the given offset', async () => {
    let call;
    const res = await telegram.getUpdates(7, 25, {
      token: 't',
      fetchFn: async (url, o) => {
        call = { url, body: JSON.parse(o.body) };
        return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) };
      }
    });
    assert.ok(call.url.endsWith('/getUpdates'));
    assert.strictEqual(call.body.offset, 7);
    assert.strictEqual(call.body.timeout, 25);
    assert.deepStrictEqual(res.result, []);
  });

  it('/watch on an ASIN missing from the catalog replies instead of throwing', async () => {
    const orig = telegram.sendMessage;
    const sent = [];
    telegram.sendMessage = async (c, t) => { sent.push(t); };
    try {
      await bot.handleMessage({ chat: { id: 1 }, text: '/watch B0NOTFOUND 100' });
    } finally {
      telegram.sendMessage = orig;
    }
    assert.strictEqual(sent.length, 1);
    assert.ok(!sent[0].includes('بنجاح'));
  });

  it('brand extraction: Samsung Galaxy, Mr Brown, Nivea with ve', () => {
    assert.strictEqual(extractBrand('Samsung Galaxy A55 128GB'), 'Samsung');
    assert.strictEqual(extractBrand('سامسونج جالاكسي A15'), 'Samsung');
    assert.strictEqual(extractBrand('مستر براون ايس كوفى بندق 240 مل'), 'Mr. Brown');
    assert.strictEqual(extractBrand('ماكينة حلاقة براون'), 'Braun');
    assert.strictEqual(extractBrand('مزيل عرق من نيڤيا'), 'Nivea');
    assert.strictEqual(extractBrand('L’Oréal Paris Shampoo'), "L'Oréal");
    assert.strictEqual(extractBrand('EVA foam puzzle mat'), null);
  });

  it('hasValidTitle rejects prices in any layout or digits', () => {
    for (const t of ['199 ج.م', '1,199.00 EGP', 'EGP 1,199', '١٩٩٩٩', 'جنيه 199']) {
      assert.strictEqual(hasValidTitle(t), false, t);
    }
    assert.strictEqual(hasValidTitle('شاي العروسة 100 جم'), true);
  });

  it('Cairo slots follow daylight saving time', () => {
    assert.ok(buildCairoScheduleSlots('2026-12-03', [9])[0].scheduled_at.endsWith('+02:00'));
    assert.ok(buildCairoScheduleSlots('2026-07-15', [9])[0].scheduled_at.endsWith('+03:00'));
  });

  it('Jumia posts get no track deep-link (bot only accepts Amazon ASINs)', () => {
    const kb = buildInlineKeyboard({ asin: 'jumia:X1', store: 'jumia', product_url: 'https://www.jumia.com.eg/x.html' }, 's', { botUsername: 'b' });
    assert.ok(!JSON.stringify(kb).includes('track_'));
  });

  it('radar posts after Cairo midnight are counted on the Cairo day, not the UTC day', () => {
    addProduct('B0RADAR001');
    db.prepare(`INSERT INTO channel_queue (asin, slot, scheduled_at, status) VALUES (?,?,?,'posted')`)
      .run('B0RADAR001', 'radar-2026-12-03-0030', '2026-12-02T22:30:00.000Z');
    const count = d => [...repo.getCategoryPostCountsForDate(d).values()].reduce((a, b) => a + b, 0);
    assert.strictEqual(count('2026-12-03'), 1);
    assert.strictEqual(count('2026-12-02'), 0);
    assert.ok(repo.getScheduledProductKeysForDate('2026-12-03').asins.has('B0RADAR001'));
    assert.ok(!repo.getScheduledProductKeysForDate('2026-12-02').asins.has('B0RADAR001'));
  });

  it('wasAlertSent respects the window for ISO timestamps', () => {
    addProduct('B0ALERT001');
    repo.logAlert({ asin: 'B0ALERT001', rule: 'r', sent_at: iso(90 * 60 * 1000) });
    assert.strictEqual(repo.wasAlertSent('B0ALERT001', 'r', 1), false);
    assert.strictEqual(repo.wasAlertSent('B0ALERT001', 'r', 2), true);
  });

  it('saveDealScore does not duplicate an unchanged score', () => {
    addProduct('B0SCORE001');
    const s = { asin: 'B0SCORE001', typical_price: 10, is_real_deal: true, confidence: 'high' };
    repo.saveDealScore({ ...s, computed_at: iso(2000) });
    repo.saveDealScore({ ...s, computed_at: iso(1000) });
    const n = () => db.prepare('SELECT count(*) n FROM deals_scores WHERE asin=?').get('B0SCORE001').n;
    assert.strictEqual(n(), 1);
    repo.saveDealScore({ ...s, typical_price: 11, computed_at: iso(0) });
    assert.strictEqual(n(), 2);
  });

  it('unit price follows the current price', () => {
    addProduct('B0UNIT0001', { title: 'جبنة تجريبية 500 جرام', weight_value: 500, weight_unit: 'جم', pack_count: 1, unit_price: 150, unit_price_unit: 'ج.م/كجم' });
    repo.insertSnapshot({ asin: 'B0UNIT0001', scraped_at: iso(0), price: 100 });
    const p = repo.getProductsForExport().find(x => x.asin === 'B0UNIT0001');
    assert.strictEqual(p.unit_price, 200);
    assert.strictEqual(db.prepare('SELECT unit_price u FROM products WHERE asin=?').get('B0UNIT0001').u, 200);
  });

  it('unit price refresh keeps the pack count when the stored size misses it', () => {
    addProduct('B0UNIT0002', { title: 'كابتشينو 8 أكياس 18 جرام', weight_value: 18, weight_unit: 'جم', pack_count: 1, unit_price: 548.26, unit_price_unit: 'ج.م/كجم' });
    repo.insertSnapshot({ asin: 'B0UNIT0002', scraped_at: iso(0), price: 72 });
    assert.strictEqual(repo.getProductsForExport().find(x => x.asin === 'B0UNIT0002').unit_price, 500);
  });

  it('millimetres are not parsed as millilitres', () => {
    const { parseSize } = require('../src/pricing');
    const s = parseSize('سوار ساعة 44 ملم');
    assert.ok(!s || s.weight_unit !== 'مل');
    assert.strictEqual(parseSize('شامبو 400 مل').weight_unit, 'مل');
  });

  it('amazon-deals is exempt from the per-category cap, other categories are not', () => {
    const { selectCandidateDeals } = require('../src/channel_post');
    for (const cat of ['amazon-deals', 'capped-cat']) {
      repo.upsertCategory({ id: cat, name: cat, node_id: cat });
      for (let i = 0; i < 4; i++) {
        const asin = `B0${cat === 'amazon-deals' ? 'DEALS' : 'CAPPD'}00${i}`;
        addProduct(asin, { category_id: cat });
        repo.insertSnapshot({ asin, scraped_at: iso(0), price: 50, list_price: 100 });
        repo.saveDealScore({ asin, historical_discount_pct: 50, is_real_deal: true, confidence: 'high' });
      }
    }
    const picked = selectCandidateDeals({ limit: 20, maxPerCategory: 2, minDiscountPct: 25, dateStr: '2026-12-03' });
    const n = cat => picked.filter(p => p.category_id === cat).length;
    assert.strictEqual(n('amazon-deals'), 4);
    assert.strictEqual(n('capped-cat'), 2);
  });

  it('flat-price products do not trigger an all-time-low alert', async () => {
    addProduct('B0FLAT0001');
    for (let d = 8; d >= 1; d--) repo.insertSnapshot({ asin: 'B0FLAT0001', scraped_at: iso(d * 24 * HOUR), price: 50 });
    const orig = telegram.sendPhoto;
    const sent = [];
    telegram.sendPhoto = async (c, i, caption) => { sent.push(caption); };
    try {
      await alerts.checkAndSendAlerts({ targetChats: ['1'] });
    } finally {
      telegram.sendPhoto = orig;
    }
    assert.ok(!sent.some(t => t.includes('B0FLAT0001') && t.includes('All-Time Low')));
  });

  it('resume: includes rate-limited runs, ignores stale or superseded ones', () => {
    const run = (id, started, status, total) => {
      repo.recordRun({ id, started_at: started, status, pages_total: total });
      repo.updateRun(id, { last_page: 'cat-' + id });
    };
    run('old', iso(72 * HOUR), 'running', 100);
    assert.strictEqual(repo.getLastCheckpointRun(), undefined);
    run('limited', iso(3 * HOUR), 'rate_limited_paused', 100);
    run('fast', iso(1 * HOUR), 'running', 1);
    assert.strictEqual(repo.getLastCheckpointRun().id, 'limited');
    run('done', iso(0.5 * HOUR), 'completed', 100);
    assert.strictEqual(repo.getLastCheckpointRun(), undefined);
  });
});
