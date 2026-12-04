'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('snapshot integrates exchange time, confirmed signals and noncausal OI context without live calls', async () => {
  const original = global.fetch;
  const now = Date.now();
  const durations = { '1H': 3600000, '4H': 14400000, '1D': 86400000, '15m': 900000 };
  global.fetch = async raw => {
    const u = new URL(raw), p = u.pathname;
    let payload = { code: '0', data: [] };
    if (p.endsWith('/ticker')) payload.data = [{ ts: String(now), last: '1550', open24h: '1600', high24h: '1650', low24h: '1500', volCcy24h: '1000000' }];
    else if (p.endsWith('/candles')) {
      const dt = durations[u.searchParams.get('bar')], end = Math.floor(now / dt) * dt;
      payload.data = Array.from({ length: 240 }, (_, i) => {
        const c = 1800 - i;
        return [String(end - (240 - i) * dt), String(c + 1), String(c + 2), String(c - 2), String(c), '10', '0', '0', '1'];
      }).reverse();
      payload.data.unshift([String(end), '1600', '1700', '1500', '1650', '20', '0', '0', '0']);
    } else if (p.endsWith('/open-interest-volume')) payload.data = Array.from({ length: 25 }, (_, i) => [String(now - i * 3600000), String(100 + i), '1']);
    else if (p.endsWith('/funding-rate')) payload.data = [{ fundingRate: '0.0001', nextFundingTime: String(now + 3600000) }];
    else if (p.endsWith('/open-interest')) payload.data = [{ oi: '1000000', oiCcy: '100000', oiUsd: '155000000' }];
    else if (p.endsWith('/long-short-account-ratio')) payload.data = [[String(now), '3']];
    else if (raw.includes('farside')) return { ok: true, text: async () => 'no table available' };
    else if (raw.includes('alternative.me')) payload = { data: [{ value: '50', value_classification: 'Neutral' }] };
    else payload = {};
    return { ok: true, json: async () => payload };
  };
  try {
    const { buildSnapshot, leverageState } = require('../server');
    const s = await buildSnapshot();
    assert.equal(s.ok, true);
    assert.equal(s.source.quoteAt, now);
    assert.equal(s.review.quality.ready, true);
    assert.equal(s.review.quality.frames.h1.forming, true);
    assert.equal(s.review.quality.frames.h1.count, 240);
    assert.equal(s.review.liveEligible, false);
    assert.ok(s.plans.every(p => p.mode === 'research' && p.validUntil));
    assert.ok(!s.decision.state.startsWith('act'));
    assert.equal(s.derivatives.oiEth, 100); // oiCcy / 1000, never contract count / 1000.
    for (const [price, oi] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const x = leverageState(price, oi);
      assert.equal(x.tone, 'neutral');
      assert.doesNotMatch(x.label, /多头|空头/);
    }
    assert.equal(leverageState(NaN, 1), null);
    assert.ok(s.scenarios.every(x => !('weight' in x)));
  } finally { global.fetch = original; }
});

test('plan keeps the nearest obstacle even when its RR is poor; fallback is labeled projection', () => {
  const { buildPlans } = require('../server');
  const levels = { all: [{ price: 100 }, { price: 99 }, { price: 90 }, { price: 101 }, { price: 120 }] };
  const plans = buildPlans(levels, 99.9, []);
  const a = plans.find(p => p.id === 'A'), c = plans.find(p => p.id === 'C');
  assert.equal(a.targets[0], 99);
  assert.equal(c.targets[0], 101);
  assert.equal(a.targetBasis, 'structure');
  assert.ok(c.rr < 1);
  const fallback = buildPlans({ all: [{ price: 100 }] }, 99.9, []).find(p => p.id === 'A');
  assert.equal(fallback.targetBasis, 'projection');
});
