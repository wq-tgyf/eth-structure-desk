'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('图表源码不再保留旧蓝紫/霓虹色板与失效变量', () => {
  const sources = [read('public/app.js'), read('public/market-chart.js')].join('\n');
  const banned = [
    '#0a0c11', '#0a0d11', '#151c27', '#9caec8', '#8fb6ff', '#344e78', '#a8c7ff',
    '#46b892', '#e0645c', '#d4695f', '#46a882', '#f18e88', '#6ac6a5',
    '#5c6a77', '#68747f', '#eef2f6',
    '70,184,146', '224,100,92', '216,163,65', '212,105,95', '70,168,130', '127,139,153',
    'MINI_BULL', 'MINI_BEAR', 'MINI_WAIT', 'MINI_INK', 'lastColours',
  ];
  for (const token of banned) {
    assert.ok(!sources.includes(token), `残留旧图表颜色/变量：${token}`);
  }
  assert.match(sources, /--chart-grid/);
  assert.match(sources, /data-upcolor/);
});

test('market-chart 读取 CSS 变量，涨跌反转与主题变化只更新选项', () => {
  const cssVars = {
    '--surface': '#1a1a1d',
    '--surface-3': '#28282d',
    '--ink': '#f5f5f7',
    '--ink-3': '#9b9ba4',
    '--line': 'rgba(255,255,255,.09)',
    '--chart-grid': 'rgba(255,255,255,.06)',
    '--bull': '#5fc39b',
    '--bear': '#e8837b',
    '--accent-ink': '#241a0c',
    '--mono': 'Cascadia Mono, monospace',
  };
  const observers = [];
  const chartOptions = [];
  const seriesOptions = [];
  let createCount = 0;

  class FakeObserver {
    constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
    observe(target, options) { this.targets.push({ target, options }); }
    trigger() { this.callback([], this); }
  }

  const priceLineOptions = [];
  const priceLine = { applyOptions(options) { priceLineOptions.push(options); } };
  const series = {
    applyOptions(options) { seriesOptions.push(options); },
    createPriceLine(options) { priceLineOptions.push({ ...options, created: true }); return priceLine; },
    setData() {},
    removePriceLine() {},
  };
  const chart = {
    applyOptions(options) { chartOptions.push(options); },
    addSeries() { return series; },
    subscribeCrosshairMove() {},
  };
  const LightweightCharts = {
    CrosshairMode: { Normal: 0 },
    LineStyle: { Dashed: 2, Dotted: 1 },
    CandlestickSeries: 'candlestick',
    createChart() { createCount += 1; return chart; },
  };
  const body = { dataset: { upcolor: 'green' } };
  const documentElement = {};
  const elements = {
    '#chartDetail': { open: true },
    '#marketChart': { hidden: false },
    '#chartValues': { textContent: '' },
    '#marketChartStatus': { textContent: '' },
    '#chartKey': { innerHTML: '' },
    '#chartFit': { addEventListener() {} },
  };
  const document = {
    body,
    documentElement,
    querySelector(selector) { return elements[selector] || null; },
    querySelectorAll() { return []; },
  };
  const window = { LightweightCharts };
  const context = {
    window,
    document,
    LightweightCharts,
    MutationObserver: FakeObserver,
    getComputedStyle() {
      return { getPropertyValue(name) { return cssVars[name] || ''; } };
    },
    matchMedia() { return { matches: true }; },
    console,
  };
  vm.runInNewContext(read('public/market-chart.js'), context, { filename: 'public/market-chart.js' });
  const api = window.MarketChart;
  assert.ok(api && typeof api.render === 'function');

  const snapshot = {
    ohlc1h: [],
    nearest: {},
    source: { fetchedAt: Date.now() },
  };
  assert.equal(api.render(snapshot), true);
  assert.equal(createCount, 1);

  const initialCandles = seriesOptions.find((o) => o.upColor);
  assert.equal(initialCandles.upColor, '#5fc39b');
  assert.equal(initialCandles.downColor, '#e8837b');

  const observer = observers[0];
  assert.ok(observer.targets.some((t) => t.target === body && t.options.attributeFilter.includes('data-upcolor')));
  assert.ok(observer.targets.some((t) => t.target === documentElement && t.options.attributeFilter.includes('data-theme')));

  body.dataset.upcolor = 'red';
  observer.trigger();
  const reversed = [...seriesOptions].reverse().find((o) => o.upColor);
  assert.equal(reversed.upColor, '#e8837b');
  assert.equal(reversed.downColor, '#5fc39b');
  assert.equal(createCount, 1, '切换涨跌偏好不得重建图表');

  cssVars['--surface'] = '#202024';
  observer.trigger();
  const themed = chartOptions.at(-1);
  assert.equal(themed.layout.background.color, '#202024');
  assert.equal(createCount, 1, '主题变化不得重建图表');

  api.quote({ price: { last: 1330.79 } });
  api.planRange({ entryLow: 1347.32, entryHigh: 1355.95 }, null);
  const legend = elements['#chartKey'].innerHTML;
  assert.match(legend, /报价/);
  assert.match(legend, /1,330\.79/);
  assert.match(legend, /预案区间/);
  assert.match(legend, /1,347\.32 – 1,355\.95/);
  const quoteOptions = priceLineOptions.filter(o => o.price === 1330.79);
  assert.ok(quoteOptions.length > 0);
  assert.equal(quoteOptions.at(-1).axisLabelVisible, false, '报价不再使用会重叠的原生轴标签');
  const createdPlanLines = priceLineOptions.filter(o => o.created);
  assert.ok(createdPlanLines.length >= 2);
  assert.ok(createdPlanLines.every(o => o.axisLabelVisible === false), '预案区间不渲染原生轴标签');

  api.planRange({ entryLow: 1350, entryHigh: 1360.83 }, { entryLow: 1345, entryHigh: 1355 });
  const lockedLegend = elements['#chartKey'].innerHTML;
  assert.match(lockedLegend, /锁定区间/);
  assert.match(lockedLegend, /当前预案区间/);
  assert.match(lockedLegend, /1,350\.00 – 1,360\.83/);
});
