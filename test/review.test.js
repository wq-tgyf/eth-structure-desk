'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/market-review');
const now = 1800000000000;
function bars(key, direction = 'down') {
  const dt = M.DURATIONS[key], end = Math.floor(now / dt) * dt;
  return Array.from({ length: 100 }, (_, i) => {
    const c = direction === 'up' ? 100 + i : 200 - i;
    return { t: end - (100 - i) * dt, o: c + (direction === 'up' ? -0.5 : 0.5), h: c + 1, l: c - 1, c, v: 10, confirmed: true };
  });
}
const plan = { id: 'A', side: 'short', entryLow: 100, entryHigh: 102, stop: 105, targets: [90] };
function args() { return { now, px: 101, quoteTs: now - 1000, plans: [plan], bars: Object.fromEntries(Object.keys(M.DURATIONS).map(k => [k, bars(k)])) }; }
test('OHLC validation rejects corrupt rows, sorts time and treats absent confirm as unfinished', () => {
  const b = M.toBars([null, ['2000', '2', '3', '1', '2', '5', '', '', '1'], ['1000', '2', '3', '1', '2', '5'], ['3000', '4', '2', '1', '4', '1', '', '', '1']]);
  assert.equal(b.length, 2);
  assert.equal(b[0].t, 1000);
  assert.equal(b[0].confirmed, false);
  assert.equal(b[1].confirmed, true);
});
test('forming or future candles cannot change confirmed regime or momentum checks', () => {
  const a = args();
  const before = M.buildReview(a);
  for (const k of Object.keys(M.DURATIONS)) {
    const t = Math.floor(now / M.DURATIONS[k]) * M.DURATIONS[k];
    a.bars[k].push({ t, o: 1000, h: 2000, l: 1, c: 1999, v: 99999, confirmed: false });
    a.bars[k].push({ t: t + M.DURATIONS[k], o: 1000, h: 2000, l: 1, c: 1999, v: 99999, confirmed: true });
  }
  const after = M.buildReview(a);
  assert.deepEqual(after.regime, before.regime);
  assert.deepEqual(after.plans.A.checks, before.plans.A.checks);
});
test('daily downtrend cannot veto aligned intraday upward structure', () => {
  const a = args(); a.bars.h1 = bars('h1', 'up'); a.bars.h4 = bars('h4', 'up');
  const r = M.buildReview(a);
  assert.equal(r.regime.bias, 'up');
  assert.ok(r.evidence.conflicts.some(x => x.includes('日线')));
});
test('intraday disagreement is explicit instead of defaulting to a direction', () => {
  const a = args(); a.bars.h1 = bars('h1', 'up');
  const r = M.buildReview(a);
  assert.equal(r.regime.bias, 'unclear');
  assert.equal(r.plans.A.checks[0].ok, false);
});
test('successful fetch time cannot freshen old or missing exchange timestamps', () => {
  for (const quoteTs of [undefined, now - 31000, now + 6000]) {
    const a = { ...args(), quoteTs };
    const r = M.buildReview(a);
    assert.equal(r.quality.ready, false);
    assert.equal(M.decision(r, a.plans, a.px).state, 'wait');
  }
});
test('gapped and missing core candles block confirmation', () => {
  for (const k of ['m15', 'h1', 'h4']) {
    const a = args(); a.bars[k].splice(80, 1);
    assert.equal(M.buildReview(a).quality.ready, false);
    a.bars[k] = [];
    assert.equal(M.buildReview(a).quality.ready, false);
  }
});
test('stale closed candles block even when ticker is fresh', () => {
  const a = args(); a.bars.h1 = a.bars.h1.map(b => ({ ...b, t: b.t - 3 * M.DURATIONS.h1 }));
  assert.equal(M.buildReview(a).quality.ready, false);
});
test('live tick crossing cannot alone qualify a breakout or real order', () => {
  const a = args(); a.px = 102;
  a.plans = [{ id: 'C', side: 'long', entryLow: 100, entryHigh: 100, stop: 95, targets: [115] }];
  const r = M.buildReview(a);
  assert.equal(r.plans.C.met, false);
  assert.equal(r.liveEligible, false);
  assert.ok(!M.decision(r, a.plans, a.px).state.startsWith('act'));
  assert.ok(!('probability' in r));
});
test('plan validity ends at the next 1H close or 30 minutes, whichever comes first', () => {
  const a = args(), r = M.buildReview(a);
  assert.ok(r.plans.A.validUntil <= now + 30 * 60000);
  assert.ok(r.plans.A.validUntil > now);
});

function accelerating(key, up) {
  return bars(key).map((b, i) => {
    const c = up ? 50 + 0.01 * i * i : 250 - 0.01 * i * i;
    return { ...b, c, o: c + (up ? -0.5 : 0.5), h: c + 1, l: c - 1 };
  });
}
test('a fully confirmed short setup can reach research-ready but never live eligibility', () => {
  const a = args();
  for (const k of ['h1', 'h4']) a.bars[k] = accelerating(k, false);
  a.bars.m15 = a.bars.m15.map((b, i) => ({ ...b, c: 248 - i, o: 249 - i, h: 250 - i, l: 247 - i }));
  a.px = 151.99;
  a.plans = [{ ...plan, entryLow: 151.49, entryHigh: 154.99, stop: 160, targets: [130] }];
  const r = M.buildReview(a);
  assert.equal(r.plans.A.met, true);
  assert.equal(r.plans.A.costPass, true);
  assert.equal(M.decision(r, a.plans, a.px).state, 'research');
  assert.equal(r.liveEligible, false);
});
test('a long setup needs completed 4H volume and two completed 15m closes', () => {
  const a = args();
  for (const k of ['h1', 'h4', 'm15']) a.bars[k] = accelerating(k, true);
  a.bars.h4[a.bars.h4.length - 1].v = 30;
  a.px = 140.1;
  a.plans = [{ id: 'C', side: 'long', entryLow: 140, entryHigh: 140, stop: 135, targets: [165] }];
  assert.equal(M.buildReview(a).plans.C.met, true);
  a.bars.h4[a.bars.h4.length - 1].v = 5;
  assert.equal(M.buildReview(a).plans.C.met, false);
});
