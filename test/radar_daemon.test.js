const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  getRadarSettings,
  randomBetweenMs,
  pickNextFastTargets,
  buildRadarSlot,
  isWithinPublishingHours
} = require('../scripts/radar_daemon');

describe('24/7 Fast Radar Daemon (scripts/radar_daemon.js)', () => {
  it('getRadarSettings loads radar config from config.json with sane defaults', () => {
    const settings = getRadarSettings();
    assert.ok(settings.fast_scan_min_minutes >= 1);
    assert.ok(settings.fast_scan_max_minutes >= settings.fast_scan_min_minutes);
    assert.ok(settings.post_jitter_min_minutes >= 1);
    assert.ok(settings.post_jitter_max_minutes >= settings.post_jitter_min_minutes);
    assert.ok(Array.isArray(settings.fast_categories));
    assert.ok(settings.fast_categories.includes('amazon-deals'));
  });

  it('randomBetweenMs stays within [minMinutes, maxMinutes] in milliseconds', () => {
    for (let i = 0; i < 30; i++) {
      const ms = randomBetweenMs(2, 5);
      assert.ok(ms >= 2 * 60 * 1000, `Expected >= 120000ms, got ${ms}`);
      assert.ok(ms <= 5 * 60 * 1000, `Expected <= 300000ms, got ${ms}`);
    }
  });

  it('pickNextFastTargets always includes primary deals category and rotates secondary', () => {
    const cats = ['amazon-deals', 'amz-electronics', 'amz-appliances', 'amz-kitchen'];
    const seenSecondary = new Set();

    let cursor = 0;
    for (let i = 0; i < 3; i++) {
      const res = pickNextFastTargets(cats, cursor);
      assert.equal(res.targets[0], 'amazon-deals');
      assert.equal(res.targets.length, 2);
      seenSecondary.add(res.targets[1]);
      cursor = res.nextCursor;
    }

    assert.equal(seenSecondary.size, 3);
    assert.equal(cursor, 0); // wraps cleanly
  });

  it('buildRadarSlot generates radar-YYYY-MM-DD-HHmm format', () => {
    const slot = buildRadarSlot();
    assert.match(slot, /^radar-\d{4}-\d{2}-\d{2}-\d{4}$/);
  });

  it('isWithinPublishingHours returns a boolean', () => {
    const result = isWithinPublishingHours();
    assert.equal(typeof result, 'boolean');
  });

  it('isWithinPublishingHours returns false when currentHour is outside allowedHours', () => {
    assert.equal(isWithinPublishingHours({ currentHour: 3, allowedHours: [9, 12, 18] }), false);
  });

  it('isWithinPublishingHours returns true when currentHour is inside allowedHours', () => {
    assert.equal(isWithinPublishingHours({ currentHour: 12, allowedHours: [9, 12, 18] }), true);
  });
});
