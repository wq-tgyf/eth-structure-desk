'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Box = require('../public/box-theory');

function bars(spec) {
  let t = 1_700_000_000_000;
  return spec.map(([o, h, l, c]) => {
    const bar = { t, o, h, l, c, v: 10 };
    t += 3600_000;
    return bar;
  });
}

/* 箱体样本：0–2 上行到 110，3–7 在 99–110 之间来回，之后可选突破 */
const RANGE = [
  [100, 102, 99, 101],
  [101, 104, 100, 103],
  [103, 110, 102, 108],
  [108, 109, 101, 102],
  [102, 105, 100, 104],
  [104, 106, 99, 100],
  [100, 104, 99, 103],
  [103, 105, 100, 104],
  [104, 106, 101, 103],
  [103, 105, 102, 104],
  [104, 105, 103, 104],
];
const OPTIONS = { hold: 2, minBars: 5 };

test('a sideways range becomes one confirmed box with equal-height targets', () => {
  const out = Box.detect(bars(RANGE), OPTIONS);
  assert.equal(out.boxes.length, 1);
  const box = out.boxes[0];
  assert.equal(box.top, 110);
  assert.equal(box.low, 99);
  assert.equal(box.height, 11);
  assert.equal(box.upTarget, 121);
  assert.equal(box.downTarget, 88);
  assert.equal(box.status, 'active');
  assert.equal(out.active.top, 110);
});

test('a close above the box top marks an upward break and keeps the measured target', () => {
  const rows = bars([...RANGE, [104, 112, 103, 111], [111, 115, 110, 114]]);
  const out = Box.detect(rows, OPTIONS);
  assert.equal(out.boxes.length, 1);
  const box = out.boxes[0];
  assert.equal(box.status, 'up');
  assert.equal(box.breakPrice, 111);
  assert.equal(box.upTarget, 121);
  assert.equal(out.active, null);
});

test('a close below the box low marks a downward break', () => {
  const rows = bars([...RANGE, [103, 104, 96, 97], [97, 98, 95, 96]]);
  const out = Box.detect(rows, OPTIONS);
  assert.equal(out.boxes.length, 1);
  const box = out.boxes[0];
  assert.equal(box.status, 'down');
  assert.equal(box.breakPrice, 97);
  assert.equal(box.downTarget, 88);
});

test('too narrow or too tall ranges are rejected as boxes', () => {
  const narrow = bars(Array.from({ length: 12 }, (_, i) => [100, 100.2, 99.9, 100 + (i % 2 ? 0.1 : -0.1)]));
  assert.equal(Box.detect(narrow, OPTIONS).boxes.length, 0);
  const tall = bars(Array.from({ length: 12 }, (_, i) => [100, 100 + i * 10, 99 - i * 10, 100]));
  assert.equal(Box.detect(tall, OPTIONS).boxes.length, 0);
});

test('projection reports zone and percentage inside the box', () => {
  const box = { top: 120, low: 100, height: 20, heightPct: 16.6, mid: 110, upTarget: 140, downTarget: 80, status: 'active' };
  assert.equal(Box.project(box, 120).zone, 'upper');
  assert.equal(Box.project(box, 110).zone, 'middle');
  assert.equal(Box.project(box, 100).zone, 'lower');
  assert.equal(Box.project(box, 130).zone, 'above');
  assert.equal(Box.project(box, 90).zone, 'below');
  assert.equal(Box.project(box, 110).positionPct, 50);
  assert.equal(Box.project(box, 110).upTarget, 140);
  assert.equal(Box.project(null, 110), null);
});

test('describe names a measured target and an invalidation without claiming win rate', () => {
  const box = { top: 120, low: 100, height: 20, heightPct: 16.6, mid: 110, upTarget: 140, downTarget: 80, status: 'up', breakPrice: 122 };
  const text = Box.describe(box, 125);
  assert.equal(text.state, 'up');
  const joined = text.lines.join(' ');
  assert.ok(joined.includes('失效'));
  assert.ok(joined.includes('量度'));
  assert.ok(!/胜率|必涨|必跌|保证盈利/.test(joined));
  const none = Box.describe(null, 100);
  assert.equal(none.state, 'none');
  assert.ok(none.lines[0].length > 0);
});

test('detect tolerates empty, malformed and unsorted input', () => {
  assert.deepEqual(Box.detect(null).boxes, []);
  assert.deepEqual(Box.detect([]).boxes, []);
  const messy = [{ t: 3, o: 1, h: 2, l: 0.5, c: 1.5 }, null, { t: 1, o: 1, h: 1, l: 1, c: 1 }];
  const out = Box.detect(messy);
  assert.equal(out.rows, 2);
  assert.deepEqual(out.boxes, []);
});
