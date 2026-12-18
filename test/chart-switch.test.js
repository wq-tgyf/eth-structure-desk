'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'market-chart.js'), 'utf8');

function harness({ reducedMotion = false } = {}) {
  const classes = new Set();
  const clickHandlers = new Map();
  const timers = new Map();
  let timerId = 0;
  let reduced = reducedMotion;
  const pendingFetches = [];
  const state = { classes, pendingFetches, setReduced(v) { reduced = v; } };

  const dock = {
    open: true,
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
  };
  const buttons = ['15m', '1H', '4H'].map((tf) => ({
    dataset: { marketTf: tf },
    listeners: {},
    setAttribute() {},
    addEventListener(type, fn) { clickHandlers.set(tf, fn); this.listeners[type] = fn; },
  }));
  const elements = {
    '#chartDetail': dock,
    '#marketChart': { hidden: false },
    '#chartValues': { textContent: '' },
    '#marketChartStatus': { textContent: '' },
    '#chartFit': { addEventListener() {} },
  };
  class FakeObserver { observe() {} }
  class FakeAbortController { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } }
  const priceLine = { applyOptions() {} };
  const series = {
    applyOptions() {}, createPriceLine() { return priceLine; }, setData() {},
    removePriceLine() {},
  };
  const chart = {
    applyOptions() {}, addSeries() { return series; }, subscribeCrosshairMove() {},
    timeScale() { return { setVisibleLogicalRange() {} }; },
  };
  const document = {
    body: { dataset: { upcolor: 'green' } },
    documentElement: {},
    querySelector(sel) { return elements[sel] || null; },
    querySelectorAll(sel) { return sel === '[data-market-tf]' ? buttons : []; },
  };
  const window = { LightweightCharts: {
    CrosshairMode: { Normal: 0 }, LineStyle: { Dashed: 2, Dotted: 1 }, CandlestickSeries: 'candlestick',
    createChart() { return chart; },
  } };
  const context = {
    window,
    document,
    LightweightCharts: window.LightweightCharts,
    MutationObserver: FakeObserver,
    AbortController: FakeAbortController,
    console,
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
    matchMedia(query) { return { matches: query.includes('prefers-reduced-motion') ? reduced : false }; },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch(url) { return new Promise((resolve, reject) => pendingFetches.push({ url, resolve, reject })); },
  };
  vm.runInNewContext(source, context, { filename: 'public/market-chart.js' });
  const api = window.MarketChart;
  const snapshot = {
    ohlc1h: [
      { t: 1_700_000_000_000, o: 100, h: 102, l: 99, c: 101, v: 10 },
      { t: 1_700_003_600_000, o: 101, h: 104, l: 100, c: 103, v: 11 },
    ],
    nearest: {}, source: { fetchedAt: Date.now() },
  };
  assert.equal(api.render(snapshot), true);
  state.click = (tf) => clickHandlers.get(tf)();
  state.lastFetch = () => pendingFetches[pendingFetches.length - 1];
  state.runTimers = (maxMs = Infinity) => {
    for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].ms - b[1].ms)) {
      timers.delete(id);
      if (t.ms <= maxMs) t.fn();
    }
  };
  state.timers = timers;
  return state;
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const okResponse = (bars) => ({ ok: true, json: async () => ({ ok: true, bars }) });

test('chart switch adds is-switching and clears only after new bars apply', async () => {
  const h = harness();
  assert.equal(h.classes.has('is-switching'), false, 'initial render must not dim the chart');
  h.click('15m');
  assert.equal(h.classes.has('is-switching'), true, 'user switch starts fade-out');
  assert.equal(h.lastFetch().url, '/api/chart?tf=15m');
  await flush();
  assert.equal(h.classes.has('is-switching'), true, 'still dim while waiting for async bars');
  h.lastFetch().resolve(okResponse([
    { t: 1_700_000_000_000, o: 100, h: 102, l: 99, c: 101, v: 10 },
    { t: 1_700_003_600_000, o: 101, h: 104, l: 100, c: 103, v: 11 },
    { t: 1_700_007_200_000, o: 103, h: 105, l: 101, c: 104, v: 12 },
  ]));
  await flush();
  assert.equal(h.classes.has('is-switching'), true, 'class remains during brief fade-in delay');
  h.runTimers(180);
  assert.equal(h.classes.has('is-switching'), false, 'new bars are revealed after the fade');
});

test('chart switch failure and timeout clear the dim state', async () => {
  const h = harness();
  h.click('4H');
  assert.equal(h.classes.has('is-switching'), true);
  h.lastFetch().reject(new Error('network down'));
  await flush();
  assert.equal(h.classes.has('is-switching'), false, 'failed request must not leave the chart semi-transparent');
  h.click('15m');
  assert.equal(h.classes.has('is-switching'), true);
  h.runTimers(3000);
  assert.equal(h.classes.has('is-switching'), false, 'hung request is cleaned up by the fallback timeout');
});

test('chart switch skip fade when prefers-reduced-motion is set', () => {
  const h = harness({ reducedMotion: true });
  h.click('15m');
  assert.equal(h.classes.has('is-switching'), false);
  assert.equal(h.timers.size, 0);
});
