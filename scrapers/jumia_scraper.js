#!/usr/bin/env node
/**
 * Jumia Egypt (jumia.com.eg) Playwright Scraper
 * Scrapes real deals, Flash Sales, Supermarket, Home Appliances, and Cleaning categories.
 * Extracts: SKU, title, current price, old price, discount %, image, stock status, and product URL.
 */

const { chromium } = require('playwright');
const { LOW_MEMORY_ARGS, blockHeavyResources } = require('../src/low_memory_browser');
const path = require('path');
require('../src/config');
const db = require('../src/db');
const repo = require('../src/repo');
const { cleanNumber } = require('../src/scrapers/universal_extractor');

const JUMIA_BASE_URL = 'https://www.jumia.com.eg';

const JUMIA_TARGETS = [
  {
    id: 'jumia-flash-sales',
    name: 'Jumia Flash Sales',
    name_ar: 'عروض الفلاش - جوميا',
    url: 'https://www.jumia.com.eg/flash-sales/',
    type: 'flash_sales'
  },
  {
    id: 'jumia-deals',
    name: 'Jumia Real Deals',
    name_ar: 'عروض جوميا الحقيقية',
    url: 'https://www.jumia.com.eg/mlp-deals/',
    type: 'deals'
  },
  {
    id: 'jumia-supermarket',
    name: 'Jumia Supermarket & Groceries',
    name_ar: 'السوبرماركت والبقالة - جوميا',
    url: 'https://www.jumia.com.eg/groceries/',
    type: 'supermarket'
  },
  {
    id: 'jumia-appliances',
    name: 'Jumia Home Appliances',
    name_ar: 'الأجهزة المنزلية - جوميا',
    url: 'https://www.jumia.com.eg/appliances/',
    type: 'appliances'
  },
  {
    id: 'jumia-cleaning',
    name: 'Jumia Household Cleaning & Detergents',
    name_ar: 'المنظفات والعناية بالمنزل - جوميا',
    url: 'https://www.jumia.com.eg/household-cleaning/',
    type: 'cleaning'
  }
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomDelay(minMs = 1500, maxMs = 3500) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

/**
 * Normalize Jumia product URL to canonical https://www.jumia.com.eg/... form
 */
function normalizeJumiaUrl(href) {
  if (!href || typeof href !== 'string') return '';
  const trimmed = href.trim();
  if (!trimmed) return '';
  try {
    const urlObj = trimmed.startsWith('http')
      ? new URL(trimmed)
      : new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, JUMIA_BASE_URL);
    return `${urlObj.origin}${urlObj.pathname}`;
  } catch (e) {
    return trimmed.startsWith('http') ? trimmed : `${JUMIA_BASE_URL}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
  }
}

/**
 * Extract SKU from data attribute or Jumia product URL
 * e.g. /samsung-galaxy-a15-123456.html -> 123456 or SAM-123
 */
function extractJumiaSku(dataSku, href) {
  if (dataSku && String(dataSku).trim()) {
    return String(dataSku).trim();
  }
  if (href && typeof href === 'string') {
    const cleanPath = href.split('?')[0];
    const match = cleanPath.match(/-([a-zA-Z0-9]+)\.html$/i);
    if (match && match[1]) {
      return match[1];
    }
  }
  return '';
}

/**
 * Parse discount percentage as an integer (0-99)
 */
function parseDiscountPct(discountText, currentPriceNum, oldPriceNum) {
  if (currentPriceNum && oldPriceNum && oldPriceNum > currentPriceNum) {
    return Math.round(((oldPriceNum - currentPriceNum) / oldPriceNum) * 100);
  }
  if (discountText && typeof discountText === 'string') {
    const m = discountText.match(/(\d{1,2})\s*%/);
    if (m) {
      const pct = parseInt(m[1], 10);
      if (pct > 0 && pct < 100) return pct;
    }
  }
  return 0;
}

/**
 * Determine stock availability from card text/badges
 */
function parseInStock(oosText = '', hasOutOfStockBadge = false, currentPriceNum = null) {
  if (hasOutOfStockBadge) return false;
  const lower = String(oosText || '').toLowerCase();
  if (
    lower.includes('out of stock') ||
    lower.includes('sold out') ||
    lower.includes('نفد') ||
    lower.includes('غير متوفر')
  ) {
    return false;
  }
  return Number.isFinite(currentPriceNum) && currentPriceNum > 0;
}

/**
 * Pure extraction function for a DOM-like document (compatible with both browser DOM and unit-test mocks)
 */
function extractJumiaProductsFromDocument(doc, options = {}) {
  const { categoryName = 'Jumia', categoryId = 'jumia-general' } = options;
  const items = [];
  const seenSkus = new Set();

  const cards = doc.querySelectorAll('article.prd, article[data-id], .c-prd, a.core');
  cards.forEach(card => {
    const link = card.tagName === 'A' ? card : card.querySelector('a.core, a[href*=".html"]');
    if (!link) return;

    const href = link.getAttribute('href') || '';
    if (!href || !href.includes('.html')) return;

    const dataId =
      (typeof card.getAttribute === 'function' && (card.getAttribute('data-id') || card.getAttribute('data-sku'))) ||
      (typeof link.getAttribute === 'function' && (link.getAttribute('data-id') || link.getAttribute('data-sku'))) ||
      '';
    const sku = extractJumiaSku(dataId, href);
    if (!sku || seenSkus.has(sku)) return;
    seenSkus.add(sku);

    const titleEl = card.querySelector('.name, h3.name, .info h3');
    const title = titleEl ? (titleEl.innerText || titleEl.textContent || '').trim() : '';
    if (!title) return;

    const img = card.querySelector('img.img, img[data-src], img');
    let imgSrc = '';
    if (img) {
      const dataSrc = img.getAttribute('data-src') || '';
      const src = img.getAttribute('src') || '';
      imgSrc = dataSrc && !dataSrc.startsWith('data:image') ? dataSrc : (!src.startsWith('data:image') ? src : '');
    }

    const prcEl = card.querySelector('.prc, [data-price]');
    const currentPriceText = prcEl ? (prcEl.innerText || prcEl.textContent || '').trim() : '';
    const currentPriceNum = cleanNumber(currentPriceText);

    const oldPrcEl = card.querySelector('.old');
    const oldPriceText = oldPrcEl ? (oldPrcEl.innerText || oldPrcEl.textContent || '').trim() : '';
    const oldPriceNum = cleanNumber(oldPriceText);

    const bdgEl = card.querySelector('.bdg._dsct, .tag._dsct');
    const discountBadge = bdgEl ? (bdgEl.innerText || bdgEl.textContent || '').trim() : '';
    const discountPct = parseDiscountPct(discountBadge, currentPriceNum, oldPriceNum);
    const discount = discountBadge || (discountPct > 0 ? `-${discountPct}%` : null);

    const oosEl = card.querySelector('.bdg._oos, .out-of-stock, .-oos');
    const oosText = oosEl ? (oosEl.innerText || oosEl.textContent || '').trim() : '';
    const inStock = parseInStock(oosText, Boolean(oosEl), currentPriceNum);

    const productUrl = normalizeJumiaUrl(href);
    const asin = `jumia:${sku}`;

    items.push({
      asin,
      sku,
      store_sku: sku,
      store: 'jumia',
      source: 'jumia',
      title,
      currentPrice: currentPriceText || (currentPriceNum ? `EGP ${currentPriceNum}` : ''),
      currentPriceNum,
      oldPrice: oldPriceText || (oldPriceNum ? `EGP ${oldPriceNum}` : null),
      oldPriceNum: (oldPriceNum && currentPriceNum && oldPriceNum > currentPriceNum) ? oldPriceNum : null,
      discountPct,
      discount,
      imgSrc,
      image_url: imgSrc,
      inStock,
      in_stock: inStock ? 1 : 0,
      category: categoryName,
      categoryId,
      productUrl,
      product_url: productUrl
    });
  });

  return items;
}

/**
 * Dismiss Jumia cookie banner / newsletter popup if visible
 */
async function dismissJumiaPopups(page) {
  const selectors = [
    'button[aria-label="newsletter_popup_close-cta"]',
    'section.cw button.cls',
    'button[data-close]',
    '#pop .cls'
  ];
  for (const sel of selectors) {
    try {
      const btn = await page.$(sel);
      if (btn && await btn.isVisible()) {
        await btn.click({ timeout: 1500 });
      }
    } catch (e) {}
  }
}

/**
 * Scroll page incrementally so lazy-loaded product images populate data-src / src
 */
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => {
      let totalHeight = 0;
      const distance = 500;
      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;
        if (totalHeight >= scrollHeight || totalHeight > 8000) {
          clearInterval(timer);
          resolve();
        }
      }, 150);
    });
  });
}

/**
 * Scrape a single Jumia target (with optional pagination)
 */
async function scrapeJumiaTarget(page, target, options = {}) {
  const maxPages = options.maxPages || 2;
  const allItems = [];
  const seenAsins = new Set();

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const pageUrl = pageNum === 1 ? target.url : `${target.url}${target.url.includes('?') ? '&' : '?'}page=${pageNum}`;
    console.log(`[jumia] Scraping ${target.id} (page ${pageNum}/${maxPages}): ${pageUrl}`);

    try {
      const response = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const status = response ? response.status() : 0;
      if (status >= 400) {
        console.warn(`[jumia] HTTP ${status} on ${pageUrl}, stopping pagination for ${target.id}`);
        break;
      }

      await dismissJumiaPopups(page);
      await page.waitForSelector('article.prd, .c-prd, a.core', { timeout: 12000 }).catch(() => null);
      await autoScroll(page);

      const rawItems = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('article.prd, article[data-id], .c-prd, a.core'));
        return cards.map(card => {
          const link = card.tagName === 'A' ? card : card.querySelector('a.core, a[href*=".html"]');
          if (!link) return null;
          const href = link.getAttribute('href') || '';
          const dataId = card.getAttribute('data-id') || card.getAttribute('data-sku') || link.getAttribute('data-id') || '';
          const titleEl = card.querySelector('.name, h3.name, .info h3');
          const title = titleEl ? titleEl.innerText.trim() : '';
          const img = card.querySelector('img.img, img[data-src], img');
          const imgDataSrc = img ? (img.getAttribute('data-src') || '') : '';
          const imgSrcAttr = img ? (img.getAttribute('src') || '') : '';
          const prcEl = card.querySelector('.prc, [data-price]');
          const currentPriceText = prcEl ? prcEl.innerText.trim() : '';
          const oldPrcEl = card.querySelector('.old');
          const oldPriceText = oldPrcEl ? oldPrcEl.innerText.trim() : '';
          const bdgEl = card.querySelector('.bdg._dsct, .tag._dsct');
          const discountBadge = bdgEl ? bdgEl.innerText.trim() : '';
          const oosEl = card.querySelector('.bdg._oos, .out-of-stock, .-oos');
          const oosText = oosEl ? oosEl.innerText.trim() : '';

          return {
            href,
            dataId,
            title,
            imgDataSrc,
            imgSrcAttr,
            currentPriceText,
            oldPriceText,
            discountBadge,
            hasOosBadge: Boolean(oosEl),
            oosText
          };
        }).filter(Boolean);
      });

      if (rawItems.length === 0) {
        console.log(`[jumia] No items found on page ${pageNum} for ${target.id}.`);
        break;
      }

      for (const raw of rawItems) {
        if (!raw.href || !raw.href.includes('.html') || !raw.title) continue;
        const sku = extractJumiaSku(raw.dataId, raw.href);
        if (!sku) continue;
        const asin = `jumia:${sku}`;
        if (seenAsins.has(asin)) continue;
        seenAsins.add(asin);

        const currentPriceNum = cleanNumber(raw.currentPriceText);
        const oldPriceNum = cleanNumber(raw.oldPriceText);
        const discountPct = parseDiscountPct(raw.discountBadge, currentPriceNum, oldPriceNum);
        const discount = raw.discountBadge || (discountPct > 0 ? `-${discountPct}%` : null);
        const inStock = parseInStock(raw.oosText, raw.hasOosBadge, currentPriceNum);
        const imgSrc = (raw.imgDataSrc && !raw.imgDataSrc.startsWith('data:image'))
          ? raw.imgDataSrc
          : (!raw.imgSrcAttr.startsWith('data:image') ? raw.imgSrcAttr : '');
        const productUrl = normalizeJumiaUrl(raw.href);

        allItems.push({
          asin,
          sku,
          store_sku: sku,
          store: 'jumia',
          source: 'jumia',
          title: raw.title,
          currentPrice: raw.currentPriceText || (currentPriceNum ? `EGP ${currentPriceNum}` : ''),
          currentPriceNum,
          oldPrice: raw.oldPriceText || (oldPriceNum ? `EGP ${oldPriceNum}` : null),
          oldPriceNum: (oldPriceNum && currentPriceNum && oldPriceNum > currentPriceNum) ? oldPriceNum : null,
          discountPct,
          discount,
          imgSrc,
          image_url: imgSrc,
          inStock,
          in_stock: inStock ? 1 : 0,
          category: target.name_ar || target.name,
          categoryId: target.id,
          productUrl,
          product_url: productUrl
        });
      }

      await sleep(randomDelay(1500, 3000));
    } catch (err) {
      console.error(`[jumia] Error scraping ${pageUrl}: ${err.message}`);
      break;
    }
  }

  return allItems;
}

/**
 * Main runner for Jumia Egypt Scraper
 */
async function runJumiaScraper(options = {}) {
  const maxPages = options.maxPages || 2;
  const limit = options.limit || null;
  const targetFilter = options.target || null;

  let targets = JUMIA_TARGETS.slice();
  if (targetFilter) {
    targets = targets.filter(t => t.id.includes(targetFilter) || t.type === targetFilter);
  }
  if (limit && limit > 0) {
    targets = targets.slice(0, limit);
  }

  const runId = `jumia-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  repo.recordRun({
    id: runId,
    started_at: new Date().toISOString(),
    status: 'running',
    pages_total: targets.length,
    pages_ok: 0,
    pages_failed: 0,
    items_upserted: 0
  });

  const browser = await chromium.launch({
    headless: true,
    args: LOW_MEMORY_ARGS
  });

  let totalUpserted = 0;

  try {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      locale: 'en-EG',
      viewport: { width: 1366, height: 900 }
    });
    await blockHeavyResources(context);
    const page = await context.newPage();

    for (const target of targets) {
      repo.upsertCategory({
        id: target.id,
        store: 'jumia',
        name: target.name,
        name_ar: target.name_ar,
        node_id: `jumia-node-${target.type}`,
        url: target.url,
        depth: 0,
        is_active: 1
      });

      const items = await scrapeJumiaTarget(page, target, { maxPages });
      const upserted = repo.saveDepartmentBatch({
        items,
        runId,
        categoryId: target.id,
        categoryName: target.name_ar || target.name,
        pageIdentifier: target.id,
        isSuccess: items.length > 0
      });

      totalUpserted += upserted;
      console.log(`[jumia] Saved ${items.length} products for ${target.id} (upserted: ${upserted}).`);
    }

    repo.updateRun(runId, {
      finished_at: new Date().toISOString(),
      status: 'completed'
    });
  } catch (err) {
    repo.updateRun(runId, {
      finished_at: new Date().toISOString(),
      status: 'failed',
      error: err.message
    });
    throw err;
  } finally {
    await browser.close();
  }

  return { runId, totalUpserted, targetsCount: targets.length };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
  };
  const limitArg = getArg('--limit');
  const pagesArg = getArg('--pages');
  const targetArg = getArg('--target');

  runJumiaScraper({
    limit: limitArg ? parseInt(limitArg, 10) : null,
    maxPages: pagesArg ? parseInt(pagesArg, 10) : 2,
    target: targetArg
  })
    .then(res => {
      console.log(`[jumia] Finished run ${res.runId}: ${res.totalUpserted} products upserted across ${res.targetsCount} targets.`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`[jumia] Fatal error: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  JUMIA_BASE_URL,
  JUMIA_TARGETS,
  normalizeJumiaUrl,
  extractJumiaSku,
  parseDiscountPct,
  parseInStock,
  extractJumiaProductsFromDocument,
  scrapeJumiaTarget,
  runJumiaScraper
};
