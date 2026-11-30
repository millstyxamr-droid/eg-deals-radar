/**
 * Amazon Egypt Affiliate Link Generator
 * Appends or replaces affiliate tag and UTM analytics parameters.
 * Evaluated at display/posting time, not at storage time.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_AFFILIATE_TAG = 'egdealsradar-21';
const DEFAULT_JUMIA_AFFILIATE_TAG = '2ed19718-58e1-47a5-a5d2-c9778e6ac732';
const DEFAULT_JUMIA_ADJUST_TRACKER = '1hao9f64_1heefw7z';
const DEFAULT_NOON_AFFILIATE_TAG = 'egdealsradar-noon';
let warnedMissingTag = false;

function readAffiliateConfig() {
  try {
    const cfgPath = path.join(__dirname, '..', 'config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return (raw && raw.affiliate) || {};
    }
  } catch (e) {}
  return {};
}

/**
 * Reset warning flag (primarily for test isolation)
 */
function resetAffiliateWarning() {
  warnedMissingTag = false;
}

/**
 * Returns configured affiliate tag or fallback
 */
function getAffiliateTag(store = 'amazon') {
  const affCfg = readAffiliateConfig();
  if (store === 'jumia') {
    return (
      (process.env.JUMIA_AFFILIATE_TAG && process.env.JUMIA_AFFILIATE_TAG.trim()) ||
      (affCfg.jumia_casid && String(affCfg.jumia_casid).trim()) ||
      DEFAULT_JUMIA_AFFILIATE_TAG
    );
  }
  if (store === 'noon') {
    return (process.env.NOON_AFFILIATE_TAG && process.env.NOON_AFFILIATE_TAG.trim()) || DEFAULT_NOON_AFFILIATE_TAG;
  }
  return (process.env.AMAZON_AFFILIATE_TAG && process.env.AMAZON_AFFILIATE_TAG.trim()) || DEFAULT_AFFILIATE_TAG;
}

/**
 * Check if the URL is an Amazon Egypt or Amazon URL
 */
function isAmazonUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'amazon.eg' ||
      host.endsWith('.amazon.eg') ||
      host === 'amazon.com' ||
      host.endsWith('.amazon.com')
    );
  } catch (e) {
    return false;
  }
}

/**
 * Check if the URL is a Jumia Egypt or Jumia URL
 */
function isJumiaUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'jumia.com.eg' ||
      host.endsWith('.jumia.com.eg') ||
      host === 'jumia.com' ||
      host.endsWith('.jumia.com')
    );
  } catch (e) {
    return false;
  }
}

/**
 * Check if the URL is a Noon Egypt or Noon URL
 */
function isNoonUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'noon.com' ||
      host.endsWith('.noon.com')
    );
  } catch (e) {
    return false;
  }
}

/**
 * Detect store from URL
 */
function detectStore(urlStr) {
  if (isAmazonUrl(urlStr)) return 'amazon';
  if (isJumiaUrl(urlStr)) return 'jumia';
  if (isNoonUrl(urlStr)) return 'noon';
  return 'unknown';
}

/**
 * Returns Jumia affiliate configuration merging env vars and config.json (affiliate.jumia)
 */
function getJumiaConfig(overrideCfg = null) {
  const affCfg = readAffiliateConfig();
  const jumiaSection = (affCfg && typeof affCfg.jumia === 'object' && affCfg.jumia) ? affCfg.jumia : {};
  const merged = {
    enabled: jumiaSection.enabled !== undefined ? Boolean(jumiaSection.enabled) : true,
    network: (jumiaSection.network || 'jforce').toLowerCase(),
    tracking_url: (process.env.JUMIA_AFFILIATE_URL || jumiaSection.tracking_url || '').trim(),
    affiliate_code: (jumiaSection.affiliate_code || '').trim(),
    casid: (process.env.JUMIA_AFFILIATE_TAG || jumiaSection.casid || affCfg.jumia_casid || DEFAULT_JUMIA_AFFILIATE_TAG).trim(),
    adjust_tracker: (process.env.JUMIA_ADJUST_TRACKER || jumiaSection.adjust_tracker || affCfg.jumia_adjust_tracker || DEFAULT_JUMIA_ADJUST_TRACKER).trim()
  };

  if (process.env.JUMIA_AFFILIATE_ENABLED !== undefined) {
    merged.enabled = process.env.JUMIA_AFFILIATE_ENABLED.toLowerCase() !== 'false';
  }

  if (overrideCfg && typeof overrideCfg === 'object') {
    Object.assign(merged, overrideCfg);
  }
  return merged;
}

/**
 * Append or replace affiliate tag and UTM parameters on supported store URLs (Amazon, Jumia, Noon).
 *
 * @param {string} url - Original product URL
 * @param {string} [slot='channel'] - Publishing slot/campaign identifier
 * @param {string} [tagOverride] - Optional tag override
 * @param {Object} [options] - Optional overrides (e.g. { jumiaConfig })
 * @returns {string} - Modified URL with affiliate and UTM tags, or original URL
 */
function withAffiliate(url, slot = 'channel', tagOverride = null, options = {}) {
  if (!url || typeof url !== 'string') {
    return url;
  }

  // Validate URL
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return url;
  }

  const campaign = (slot && String(slot).trim()) ? String(slot).trim() : 'channel';

  // Handle Amazon URLs
  if (isAmazonUrl(url)) {
    const tag = (tagOverride || process.env.AMAZON_AFFILIATE_TAG || '').trim();
    if (!tag) {
      if (!warnedMissingTag) {
        console.warn('[affiliate] Warning: AMAZON_AFFILIATE_TAG is empty or not configured. Returning URL without affiliate tag.');
        warnedMissingTag = true;
      }
      return url;
    }

    parsed.searchParams.set('tag', tag);
    parsed.searchParams.set('utm_source', 'telegram');
    parsed.searchParams.set('utm_medium', 'channel');
    parsed.searchParams.set('utm_campaign', campaign);
    return parsed.toString();
  }

  // Handle Jumia URLs (supports disabled toggle, Jumia KOL / ArabClicks / Admitad tracking_url, and JForce Adjust)
  if (isJumiaUrl(url)) {
    const jumiaCfg = getJumiaConfig(options && options.jumiaConfig);
    if (!jumiaCfg.enabled) {
      return url;
    }

    // 1. Custom tracking_url template (Jumia KOL / ArabClicks / Admitad)
    if (jumiaCfg.tracking_url) {
      if (jumiaCfg.tracking_url.includes('{url}')) {
        return jumiaCfg.tracking_url.replace(/\{url\}/g, encodeURIComponent(url));
      }
      try {
        const trackObj = new URL(jumiaCfg.tracking_url);
        const targetParam = jumiaCfg.network === 'admitad' ? 'ulp' : 'url';
        trackObj.searchParams.set(targetParam, url);
        if (jumiaCfg.affiliate_code && !trackObj.searchParams.has('subid')) {
          trackObj.searchParams.set('subid', jumiaCfg.affiliate_code);
        }
        return trackObj.toString();
      } catch (e) {
        const sep = jumiaCfg.tracking_url.includes('?') ? '&' : '?';
        return `${jumiaCfg.tracking_url}${sep}url=${encodeURIComponent(url)}`;
      }
    }

    // 2. JForce / Adjust attribution (default)
    const casid = (tagOverride || jumiaCfg.casid || DEFAULT_JUMIA_AFFILIATE_TAG).trim();
    const tracker = (jumiaCfg.adjust_tracker || DEFAULT_JUMIA_ADJUST_TRACKER).trim();

    parsed.searchParams.set('utm_source', 'JFORCE');
    parsed.searchParams.set('utm_medium', 'JF_Affiliate');
    parsed.searchParams.set('utm_campaign', 'JF_Affiliate_EG');
    if (jumiaCfg.affiliate_code) {
      parsed.searchParams.set('aff_id', jumiaCfg.affiliate_code);
    }
    if (casid) {
      parsed.searchParams.set('adj_label', `casid*${casid}^type*jforce`);
    }

    const webRedirectUrl = parsed.toString();
    if (tracker && casid) {
      const adj = new URL('https://aal4.adj.st/');
      adj.searchParams.set('adjust_t', tracker);
      adj.searchParams.set('adjust_campaign', 'JF_Affiliate_EG');
      adj.searchParams.set('adjust_redirect', webRedirectUrl);
      return adj.toString();
    }
    return webRedirectUrl;
  }

  // Handle Noon URLs (supports NOON_AFFILIATE_TEMPLATE with {url} placeholder, or UTM fallback)
  if (isNoonUrl(url)) {
    const template = (process.env.NOON_AFFILIATE_TEMPLATE || '').trim();
    if (template && template.includes('{url}')) {
      return template.replace(/\{url\}/g, encodeURIComponent(url));
    }
    parsed.searchParams.set('utm_source', 'affiliate');
    parsed.searchParams.set('utm_medium', 'channel');
    parsed.searchParams.set('utm_campaign', campaign);
    return parsed.toString();
  }

  // Other URLs - return unchanged
  return url;
}

module.exports = {
  withAffiliate,
  isAmazonUrl,
  isJumiaUrl,
  isNoonUrl,
  detectStore,
  resetAffiliateWarning,
  getAffiliateTag,
  getJumiaConfig,
  DEFAULT_AFFILIATE_TAG,
  DEFAULT_JUMIA_AFFILIATE_TAG,
  DEFAULT_NOON_AFFILIATE_TAG
};
