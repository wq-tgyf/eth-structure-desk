'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundFeed } = require('../lib/background-feed');
const Quote = require('../public/quote-state');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('slow context is nonblocking, deduplicated, and expires without fabricating timestamps', async () => {
  let now = 1000, resolve, calls = 0;
  const feed = createBackgroundFeed({ etf: { ttl: 100, maxAge: 300, load: () => { calls++; return new Promise(r => { resolve = r; }); } } }, () => now);
  feed.warm(); feed.warm(); await flush();
  assert.equal(calls, 1);
  assert.equal(feed.read().values.etf, null);
  assert.equal(feed.read().feeds.etf.state, 'loading');
  resolve({ total: 20 }); await flush();
  assert.deepEqual(feed.read().values.etf, { total: 20 });
  now = 1200; feed.warm(); await flush();
  assert.equal(calls, 2);
  assert.equal(feed.read().feeds.etf.state, 'stale');
  assert.equal(feed.read().feeds.etf.updatedAt, 1000);
  now = 1400;
  assert.equal(feed.read().values.etf, null);
  resolve({ total: 21 }); await flush();
  assert.equal(feed.read().feeds.etf.updatedAt, 1400);
});
test('failed context retains its real successful fetch time and retries after cooldown', async () => {
  let now = 1000, fail = false, calls = 0;
  const feed = createBackgroundFeed({ oi: { ttl: 10000, load: async () => { calls++; if (fail) throw new Error('upstream down'); return 5; } } }, () => now);
  feed.warm(); await flush(); fail = true; now = 12000; feed.warm(); await flush();
  assert.equal(feed.read().values.oi, 5);
  assert.equal(feed.read().feeds.oi.updatedAt, 1000);
  feed.warm(); await flush(); assert.equal(calls, 2);
  now += 5001; feed.warm(); await flush(); assert.equal(calls, 3);
});
test('fast quotes reject old, future, malformed and out-of-order prices without altering a research snapshot', () => {
  const now = 100000, snapshot = { price: { last: 100 }, confirmation: { met: false } };
  const q = { ok: true, source: { quoteAt: now }, price: { last: 101 } };
  assert.equal(Quote.accept(null, q, now), q);
  for (const t of [now - 30001, now + 5001, null]) assert.equal(Quote.accept(null, { ...q, source: { quoteAt: t } }, now), null);
  assert.equal(Quote.accept(q, { ...q, source: { quoteAt: now - 1 } }, now), null);
  assert.equal(Quote.accept(null, { ...q, price: { last: NaN } }, now), null);
  assert.deepEqual(snapshot, { price: { last: 100 }, confirmation: { met: false } });
});
test('quote and core snapshot resolve while an ETF source remains blocked', async () => {
  const original = global.fetch;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const now = Date.now(), durations = { '1H': 3600000, '4H': 14400000, '1D': 86400000, '15m': 900000 };
  global.fetch = async raw => {
    if (raw.includes('farside')) { await gate; return { ok: true, text: async () => 'no table available' }; }
    const u = new URL(raw); let data = [];
    if (u.pathname.endsWith('/ticker')) data = [{ ts: String(now), last: '1550', open24h: '1600', high24h: '1650', low24h: '1500', volCcy24h: '1000000' }];
    if (u.pathname.endsWith('/candles')) {
      const dt = durations[u.searchParams.get('bar')], end = Math.floor(now / dt) * dt;
      data = Array.from({ length: 100 }, (_,i) => [String(end - (i+1)*dt),'1550','1560','1540','1550','10','0','0','1']);
    }
    return { ok: true, json: async () => ({ code: '0', data }) };
  };
  try {
    const { buildQuote, buildSnapshot } = require('../server');
    const q = await buildQuote();
    assert.equal(q.fresh, true); assert.equal(q.source.quoteAt, now);
    const s = await Promise.race([buildSnapshot(), new Promise((_,reject) => { const timer = setTimeout(() => reject(new Error('blocked on context')), 1000); timer.unref(); })]);
    assert.equal(s.ok, true); assert.equal(s.review.quality.ready, true);
    assert.equal(s.context.feeds['farside:eth'].state, 'loading');
    assert.equal(s.source.quoteAt, now);
  } finally { release(); await flush(); await flush(); global.fetch = original; }
});
