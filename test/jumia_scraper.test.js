const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-deals-jumia-test-'));
process.env.CATALOG_DB_PATH = path.join(tmpRoot, 'catalog.db');

const db = require('../src/db');
const repo = require('../src/repo');
const pricing = require('../src/pricing');
const {
  JUMIA_TARGETS,
  normalizeJumiaUrl,
  extractJumiaSku,
  parseDiscountPct,
  parseInStock,
  extractJumiaProductsFromDocument
} = require('../scrapers/jumia_scraper');
const { withAffiliate, getJumiaConfig } = require('../src/affiliate');
const { buildCardHtml, isJumiaProduct } = require('../src/screenshot_card');
const {
  buildPostContent,
  buildInlineKeyboard,
  detectProductSource,
  selectCandidateDeals
} = require('../src/channel_post');

after(() => {
  try { db.close(); } catch (e) {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
});

describe('Jumia Egypt Scraper, Affiliate, Card & Channel Integration', () => {
  test('1. JUMIA_TARGETS covers Flash Sales, Deals, Supermarket, Appliances, and Cleaning', () => {
    const ids = JUMIA_TARGETS.map(t => t.id);
    assert.ok(ids.includes('jumia-flash-sales'));
    assert.ok(ids.includes('jumia-deals'));
    assert.ok(ids.includes('jumia-supermarket'));
    assert.ok(ids.includes('jumia-appliances'));
    assert.ok(ids.includes('jumia-cleaning'));
    for (const t of JUMIA_TARGETS) {
      assert.ok(t.url.startsWith('https://www.jumia.com.eg/'), `Invalid target URL: ${t.url}`);
    }
  });

  test('2. extractJumiaProductsFromDocument extracts SKU, title, prices, discount, image, stock, URL, and source', () => {
    const makeCard = ({ sku, href, title, img, price, oldPrice, discount, oos }) => ({
      tagName: 'ARTICLE',
      getAttribute: (attr) => (attr === 'data-id' ? sku : null),
      querySelector: (sel) => {
        if (sel.includes('a.core')) return { getAttribute: () => href };
        if (sel.includes('.name')) return { innerText: title };
        if (sel.includes('img')) {
          return {
            getAttribute: (a) => (a === 'data-src' ? img : 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==')
          };
        }
        if (sel.includes('.prc')) return { innerText: price };
        if (sel.includes('.old')) return oldPrice ? { innerText: oldPrice } : null;
        if (sel.includes('.bdg._dsct')) return discount ? { innerText: discount } : null;
        if (sel.includes('.bdg._oos')) return oos ? { innerText: oos } : null;
        return null;
      }
    });

    const mockDoc = {
      querySelectorAll: () => [
        makeCard({
          sku: 'AR-9901',
          href: '/ariel-automatic-detergent-4kg-AR-9901.html?utm_source=test',
          title: 'مسحوق غسيل أريال أوتوماتيك 4 كجم',
          img: 'https://eg.jumia.is/unsafe/fit-in/300x300/filters:fill(white)/product/ariel.jpg',
          price: 'EGP 299.00',
          oldPrice: 'EGP 450.00',
          discount: '-34%',
          oos: null
        }),
        makeCard({
          sku: 'TOR-552',
          href: '/tornado-blender-1500w-TOR-552.html',
          title: 'خلاط تورنيدو 1500 وات',
          img: 'https://eg.jumia.is/product/tornado.jpg',
          price: 'EGP 1,850.00',
          oldPrice: null,
          discount: null,
          oos: 'Out of Stock'
        })
      ]
    };

    const items = extractJumiaProductsFromDocument(mockDoc, {
      categoryName: 'المنظفات والعناية بالمنزل - جوميا',
      categoryId: 'jumia-cleaning'
    });

    assert.strictEqual(items.length, 2);

    const ariel = items[0];
    assert.strictEqual(ariel.asin, 'jumia:AR-9901');
    assert.strictEqual(ariel.sku, 'AR-9901');
    assert.strictEqual(ariel.store, 'jumia');
    assert.strictEqual(ariel.source, 'jumia');
    assert.strictEqual(ariel.title, 'مسحوق غسيل أريال أوتوماتيك 4 كجم');
    assert.strictEqual(ariel.currentPriceNum, 299);
    assert.strictEqual(ariel.oldPriceNum, 450);
    assert.strictEqual(ariel.discountPct, 34);
    assert.strictEqual(ariel.inStock, true);
    assert.strictEqual(ariel.in_stock, 1);
    assert.strictEqual(ariel.productUrl, 'https://www.jumia.com.eg/ariel-automatic-detergent-4kg-AR-9901.html');
    assert.ok(ariel.imgSrc.includes('ariel.jpg'));

    const tornado = items[1];
    assert.strictEqual(tornado.inStock, false);
    assert.strictEqual(tornado.in_stock, 0);
  });

  test('3. Helper parsers (normalizeJumiaUrl, extractJumiaSku, parseDiscountPct, parseInStock)', () => {
    assert.strictEqual(
      normalizeJumiaUrl('/samsung-tv-123.html?ref=abc'),
      'https://www.jumia.com.eg/samsung-tv-123.html'
    );
    assert.strictEqual(extractJumiaSku('', '/product-name-XYZ123.html'), 'XYZ123');
    assert.strictEqual(parseDiscountPct('-25%', 75, 100), 25);
    assert.strictEqual(parseInStock('نفد من المخزون', false, 100), false);
    assert.strictEqual(parseInStock('', false, 100), true);
  });

  test('4. Database & Pricing Engine isolate source (amazon vs jumia) without breaking Amazon data', () => {
    repo.upsertCategory({
      id: 'jumia-supermarket',
      store: 'jumia',
      name: 'Jumia Supermarket',
      name_ar: 'السوبرماركت والبقالة - جوميا',
      node_id: 'jumia-node-supermarket',
      url: 'https://www.jumia.com.eg/groceries/'
    });

    repo.saveDepartmentBatch({
      runId: 'test-run-jumia-1',
      categoryId: 'jumia-supermarket',
      categoryName: 'السوبرماركت والبقالة - جوميا',
      pageIdentifier: 'jumia-supermarket',
      isSuccess: true,
      items: [
        {
          asin: 'jumia:JUM100',
          store: 'jumia',
          source: 'jumia',
          store_sku: 'JUM100',
          title: 'زيت عباد الشمس كريستال 2.2 لتر',
          currentPriceNum: 195,
          oldPriceNum: 260,
          discount: '-25%',
          inStock: true,
          imgSrc: 'https://eg.jumia.is/product/crystal.jpg',
          productUrl: 'https://www.jumia.com.eg/crystal-oil-JUM100.html'
        }
      ]
    });

    const prod = db.prepare(`SELECT asin, store, source FROM products WHERE asin = 'jumia:JUM100'`).get();
    assert.strictEqual(prod.store, 'jumia');
    assert.strictEqual(prod.source, 'jumia');

    const snap = db.prepare(`SELECT store, source, price FROM price_snapshots WHERE asin = 'jumia:JUM100'`).get();
    assert.strictEqual(snap.store, 'jumia');
    assert.strictEqual(snap.source, 'jumia');
    assert.strictEqual(snap.price, 195);

    const jumiaStats = pricing.getPriceStats('jumia:JUM100', null, db, 'jumia');
    assert.strictEqual(jumiaStats.count, 1);
    assert.strictEqual(jumiaStats.min, 195);

    const amzStats = pricing.getPriceStats('jumia:JUM100', null, db, 'amazon');
    assert.strictEqual(amzStats.count, 0);
  });

  test('5. Jumia Affiliate supports config.json toggle, KOL/ArabClicks/Admitad templates, and JForce fallback', () => {
    const rawJumiaUrl = 'https://www.jumia.com.eg/ariel-detergent-4kg-AR-9901.html';

    // Disabled -> returns original URL unchanged
    const disabledResult = withAffiliate(rawJumiaUrl, 'slot_12', null, {
      jumiaConfig: { enabled: false }
    });
    assert.strictEqual(disabledResult, rawJumiaUrl);

    // Admitad / ArabClicks / KOL template with {url}
    const admitadResult = withAffiliate(rawJumiaUrl, 'slot_12', null, {
      jumiaConfig: {
        enabled: true,
        network: 'admitad',
        tracking_url: 'https://ad.admitad.com/g/abc123/?ulp={url}'
      }
    });
    assert.strictEqual(
      admitadResult,
      `https://ad.admitad.com/g/abc123/?ulp=${encodeURIComponent(rawJumiaUrl)}`
    );

    // ArabClicks base URL without {url}
    const arabClicksResult = withAffiliate(rawJumiaUrl, 'slot_12', null, {
      jumiaConfig: {
        enabled: true,
        network: 'arabclicks',
        tracking_url: 'https://go.arabclicks.com/SH123',
        affiliate_code: 'ac_radar'
      }
    });
    const acParsed = new URL(arabClicksResult);
    assert.strictEqual(acParsed.origin, 'https://go.arabclicks.com');
    assert.strictEqual(acParsed.searchParams.get('url'), rawJumiaUrl);
    assert.strictEqual(acParsed.searchParams.get('subid'), 'ac_radar');

    // config.json default section exists
    const cfg = getJumiaConfig();
    assert.strictEqual(typeof cfg.enabled, 'boolean');
  });

  test('6. Jumia Screenshot Card HTML uses Jumia orange, red border on price/discount, and purchase badge', () => {
    const jumiaProd = {
      asin: 'jumia:AR-9901',
      source: 'jumia',
      title: 'مسحوق غسيل أريال أوتوماتيك 4 كجم',
      current_price: 299,
      old_price: 450,
      advertised_discount_pct: 34,
      image_url: 'https://eg.jumia.is/product/ariel.jpg',
      product_url: 'https://www.jumia.com.eg/ariel-AR-9901.html'
    };

    assert.strictEqual(isJumiaProduct(jumiaProd), true);
    const html = buildCardHtml(jumiaProd);
    assert.ok(html.includes('jumia-desktop-card'));
    assert.ok(html.includes('#f68b1e'), 'Must include Jumia signature orange');
    assert.ok(html.includes('price-box-red'), 'Must include red border around price & discount');
    assert.ok(html.includes('seller-box-red') && html.includes('شارة الشراء المضمون'), 'Must include red purchase badge');
    assert.ok(html.includes('-34%'));
  });

  test('7. Jumia Telegram Post uses clean HTML hyperlinks, no spammy hashtags, and distributes with Amazon', () => {
    const jumiaProd = {
      asin: 'jumia:AR-9901',
      source: 'jumia',
      title: 'مسحوق غسيل أريال أوتوماتيك 4 كجم',
      category_name: 'المنظفات',
      current_price: 299,
      old_price: 450,
      typical_price: 440,
      historical_discount_pct: 32,
      product_url: 'https://www.jumia.com.eg/ariel-AR-9901.html',
      all_time_low: 1
    };

    assert.strictEqual(detectProductSource(jumiaProd), 'jumia');
    const post = buildPostContent(jumiaProd, '2026-11-30_14:00');
    assert.ok(post.includes('<a href="'));
    assert.ok(post.includes('اضغط هنا للشراء من جوميا مصر</a>'));
    assert.ok(post.includes('جوميا إكسبريس'));
    assert.ok(post.includes('#المنظفات #عروض_النهاردة #إعلان'));

    const kb = buildInlineKeyboard(jumiaProd, '2026-11-30_14:00');
    assert.strictEqual(kb.inline_keyboard[0][0].text, '🛒 شوفه على جوميا');

    // Verify daily distribution interleaves Amazon and Jumia candidates
    repo.upsertCategory({
      id: 'amz-groceries',
      store: 'amazon',
      name: 'Amazon Groceries',
      name_ar: 'سوبرماركت أمازون'
    });
    repo.upsertProduct({
      asin: 'B0AMZDEAL1',
      store: 'amazon',
      source: 'amazon',
      title: 'شاي ليبتون 250 جم',
      category_id: 'amz-groceries',
      product_url: 'https://www.amazon.eg/dp/B0AMZDEAL1'
    });
    repo.insertSnapshot({
      asin: 'B0AMZDEAL1',
      store: 'amazon',
      source: 'amazon',
      scraped_at: new Date().toISOString(),
      price: 60,
      list_price: 100
    });
    db.prepare(`
      INSERT INTO deals_scores (asin, fair_price, typical_price, historical_discount_pct, advertised_discount_pct, is_real_deal, confidence, all_time_low, source, computed_at)
      VALUES
        ('B0AMZDEAL1', 70, 100, 40, 40, 1, 'high', 1, 'amazon', datetime('now')),
        ('jumia:JUM100', 210, 260, 25, 25, 1, 'high', 1, 'jumia', datetime('now'))
    `).run();

    const selected = selectCandidateDeals({ limit: 4, minDiscountPct: 25, maxPerCategory: 2 });
    const sources = selected.map(s => detectProductSource(s));
    assert.ok(sources.includes('amazon'), 'Daily schedule must include Amazon');
    assert.ok(sources.includes('jumia'), 'Daily schedule must include Jumia');
  });
});
