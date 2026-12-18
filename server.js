'use strict';

// Node reads proxy settings at startup. Keep direct startup on older runtimes.
if (require.main === module && process.env.HTTPS_PROXY &&
    process.allowedNodeEnvironmentFlags.has('--use-env-proxy') &&
    !process.execArgv.includes('--use-env-proxy') && process.env.NODE_USE_ENV_PROXY == null) {
  const child = require('node:child_process').spawn(process.execPath,
    ['--use-env-proxy', __filename, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
  process.on('SIGTERM', () => child.kill());
  process.on('SIGINT', () => child.kill());
  child.once('exit', code => process.exit(code ?? 1));
  return;
}

const http = require('http');
const fs = require('fs');
const path = require('path');
const ta = require('./lib/ta');
const reviewEngine = require('./lib/market-review');
const { createBackgroundFeed } = require('./lib/background-feed');

const PORT = Number(process.env.PORT || 8770);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const VALIDATION_FILE = path.join(__dirname, 'data', 'validation.json');
const OKX = 'https://www.okx.com/api/v5';

/** 回测结果由 tools/backtest.js 落盘，页面只读不写 */
function readValidation() {
  try {
    return JSON.parse(fs.readFileSync(VALIDATION_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 带缓存的上游请求
 * ------------------------------------------------------------------ */
const cache = new Map();
const inflight = new Map(); // 同一 URL 的并发请求合并，避免 1s 轮询把上游打爆

async function get(url, ttl, asText = false, options = {}) {
  const now = Date.now();
  const hit = cache.get(url);
  if (hit) {
    const age = now - hit.t;
    const limit = hit.err ? Math.min(ttl, 8000) : ttl; // 失败快速重试，不污染长缓存
    if (age < limit) {
      if (hit.err) throw hit.err;
      return hit.v;
    }
  }
  if (inflight.has(url)) return inflight.get(url);

  const task = (async () => {
    let lastErr = null;
    const attempts = options.attempts || 2;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            accept: '*/*',
            'user-agent': 'Mozilla/5.0 (compatible; eth-structure-desk/1.0)',
          },
          signal: AbortSignal.timeout(options.timeout || 15000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const v = asText ? await res.text() : await res.json();
        cache.set(url, { t: Date.now(), v });
        return v;
      } catch (err) {
        lastErr = new Error(`${err.message} · ${short(url)}`);
        if (attempt + 1 < attempts) await new Promise((r) => setTimeout(r, 400));
      }
    }
    cache.set(url, { t: Date.now(), err: lastErr });
    throw lastErr;
  })();

  inflight.set(url, task);
  try {
    return await task;
  } finally {
    inflight.delete(url);
  }
}

const short = (u) => u.replace(/^https?:\/\/[^/]+/, '').slice(0, 48);

async function okx(url, ttl, options) {
  const r = await get(OKX + url, ttl, false, options);
  if (!r || r.code !== '0' || !Array.isArray(r.data)) throw new Error(`OKX code ${r && r.code}`);
  return r.data;
}

// Each desk owns its background snapshots. The HTTP cache above is keyed by full URL.
function createMarket(asset) {
const instrument = asset + '-USDT';
const digits = asset === 'XRP' ? 4 : 2;
const api = {
  spot: () => okx(`/market/ticker?instId=${asset}-USDT`, 900, { timeout: 4500, attempts: 1 }),
  candles: (bar, limit) => okx(`/market/candles?instId=${asset}-USDT&bar=${bar}&limit=${limit}`, 15000),
  funding: () => okx(`/public/funding-rate?instId=${asset}-USDT-SWAP`, 20000),
  oi: () => okx(`/public/open-interest?instType=SWAP&instId=${asset}-USDT-SWAP`, 20000),
  lsr: () => okx(`/rubik/stat/contracts/long-short-account-ratio?ccy=${asset}&period=1H`, 60000),
  oiHist: async () => {
    const r = await get(`${OKX}/rubik/stat/contracts/open-interest-volume?ccy=${asset}&period=1H`, 60000);
    if (!r || r.code !== '0' || !Array.isArray(r.data)) throw new Error('OI history unavailable');
    return r.data.map((x) => ({ t: +x[0], oi: +x[1], vol: +x[2] })).sort((a, b) => a.t - b.t);
  },
  global: () => get('https://api.coingecko.com/api/v3/global', 45000),
  btc: () =>
    get('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true', 30000),
  fng: () => get('https://api.alternative.me/fng/?limit=2', 60000),
  // Farside 有 Cloudflare 人机校验，被拦时降级走 reader 代理
  farside: async () => {
    try {
      const html = await get('https://farside.co.uk/eth/', 25 * 60 * 1000, true);
      if (parseFarside(html).length) return html;
    } catch {
      /* fall through */
    }
    return get('https://r.jina.ai/https://farside.co.uk/eth/', 25 * 60 * 1000, true);
  },
};

const contextFeed = createBackgroundFeed({
  'okx:funding': { load: api.funding, ttl: 20000 },
  'okx:oi': { load: api.oi, ttl: 20000 },
  'okx:lsr': { load: api.lsr, ttl: 60000 },
  'okx:oiHist': { load: api.oiHist, ttl: 60000 },
  'coingecko:global': { load: api.global, ttl: 45000 },
  'coingecko:btc': { load: api.btc, ttl: 30000 },
  'alternative.me:fng': { load: api.fng, ttl: 60000 },
  ...(asset === 'ETH' ? { 'farside:eth': { load: api.farside, ttl: 25 * 60000 } } : {}),
});

function tickerPrice(s) {
  const last = +s.last, open = +s.open24h;
  return { last: round(last, digits), changePct: open > 0 ? round((last / open - 1) * 100, 2) : null,
    open24h: round(open, digits), high24h: round(+s.high24h, digits), low24h: round(+s.low24h, digits), volUsd24h: round(+s.volCcy24h / 1e6, 1) };
}
async function buildQuote() {
  const started = Date.now(), errors = [];
  const rows = await settle(errors, 'okx:spot', api.spot);
  const s = rows && rows[0];
  if (!s || !Number.isFinite(+s.last) || !(+s.last > 0)) return { ok: false, errors: [...errors, '报价不可用'], ts: Date.now() };
  const quoteAt = Number(s.ts) || null, now = Date.now();
  return { ok: true, ts: now, source: { exchange: 'OKX', instrument: instrument, quoteAt, fetchedAt: now },
    fresh: quoteAt !== null && now - quoteAt <= 30000 && now - quoteAt >= -5000,
    serverMs: now - started, price: tickerPrice(s) };
}

/* ------------------------------------------------------------------ *
 * 数据整形
 * ------------------------------------------------------------------ */
const toBars = reviewEngine.toBars;

async function settle(errors, name, fn, fallback = null) {
  try {
    return await fn();
  } catch (e) {
    errors.push(name);
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * 点位聚类：同类价格自动合并，来源≥3 标记为共振区
 * ------------------------------------------------------------------ */
function buildLevels(d1, h4, h1, px) {
  const cands = [];
  const push = (price, w, src) => {
    if (Number.isFinite(price) && price > 0) cands.push({ price, w, src });
  };

  const dc = d1.map((b) => b.c);
  const c4 = h4.map((b) => b.c);
  const c1 = h1.map((b) => b.c);

  push(ta.sma(dc, 7), 1.0, '日线 MA7');
  push(ta.sma(dc, 30), 1.0, '日线 MA30');
  push(ta.sma(dc, 60), 1.0, '日线 MA60');
  push(ta.sma(dc, 120), 1.2, '日线 MA120');
  push(ta.sma(dc, 200), 1.4, '日线 MA200');
  push(ta.vwap(d1, 10), 1.6, '10日 VWAP');
  push(ta.vwap(d1, 20), 1.8, '20日 VWAP');
  push(ta.vwap(d1, 60), 1.4, '60日 VWAP');
  push(ta.sma(c4, 20), 1.2, '4H MA20');
  push(ta.sma(c4, 42), 1.4, '4H MA42');
  push(ta.sma(c1, 20), 0.8, '1H MA20');
  push(ta.sma(c1, 48), 0.8, '1H MA48');

  const addPivots = (bars, look, tag) => {
    const p = ta.pivots(bars, look);
    p.highs.forEach((h) => push(h, 0.7, `${tag} 摆动高`));
    p.lows.forEach((l) => push(l, 0.7, `${tag} 摆动低`));
  };
  addPivots(h4, 140, '4H');
  addPivots(d1, 60, '日线');

  // 日线区间极值
  const last20 = d1.slice(-20);
  push(Math.max(...last20.map((b) => b.h)), 0.9, '20日最高');
  push(Math.min(...last20.map((b) => b.l)), 1.0, '20日最低');

  cands.sort((a, b) => a.price - b.price);

  // 0.25% 内视为同一价位
  const clusters = [];
  for (const c of cands) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(c.price - last.anchor) / last.anchor < 0.0025) {
      last.items.push(c);
    } else {
      clusters.push({ anchor: c.price, items: [c] });
    }
  }

  const all = clusters
    .map((cl) => {
      const wsum = cl.items.reduce((s, i) => s + i.w, 0);
      const price = cl.items.reduce((s, i) => s + i.price * i.w, 0) / wsum;
      const sources = [...new Set(cl.items.map((i) => i.src))];
      return {
        price: round(price, digits),
        weight: round(wsum, 1),
        sources,
        side: price >= px ? 'res' : 'sup',
        key: sources.length >= 3,
      };
    })
    .filter((l) => Math.abs(l.price / px - 1) <= 0.35);

  const near = all.filter((l) => Math.abs(l.price / px - 1) <= 0.12);
  const above = near.filter((l) => l.side === 'res').slice(0, 7).reverse();
  const below = near.filter((l) => l.side === 'sup').slice(-7);
  return { all, display: [...above, ...below], above, below };
}

const round = (v, d) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/* ------------------------------------------------------------------ *
 * ETF 流向抓取（Farside 表格）
 * ------------------------------------------------------------------ */
function parseMoney(s) {
  const raw = String(s || '').replace(/[\s,\u00a0]/g, '');
  if (!raw || raw === '-' || raw === '—') return null;
  const negative = /^\(.*\)$/.test(raw);
  const v = parseFloat(raw.replace(/[()]/g, ''));
  if (!Number.isFinite(v)) return null;
  return negative ? -v : v;
}

const DATE_RE = /^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/;

function parseFarside(text) {
  if (!text) return [];
  const rows = [];

  if (text.trimStart().startsWith('<')) {
    // 原生 HTML 表格
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRe.exec(text))) {
      const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) =>
        x[1].replace(/<[^>]+>/g, '').trim()
      );
      if (cells.length < 3 || !DATE_RE.test(cells[0])) continue;
      const total = parseMoney(cells[cells.length - 1]);
      if (total !== null) rows.push({ date: cells[0], total });
    }
    return rows;
  }

  // reader 代理返回的 markdown 表格
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t.split('|').map((s) => s.trim());
    const clean = cells.slice(1, cells.length - 1);
    if (clean.length < 3 || !DATE_RE.test(clean[0])) continue;
    const total = parseMoney(clean[clean.length - 1]);
    if (total !== null) rows.push({ date: clean[0], total });
  }
  return rows;
}

function etfSummary(html) {
  const rows = parseFarside(html);
  if (!rows.length) return null;
  const recent = rows.slice(-12);
  const last5 = recent.slice(-5).reduce((s, r) => s + r.total, 0);
  const mtd = recent.reduce((s, r) => s + r.total, 0);
  return { rows: recent, last: recent[recent.length - 1], last5: round(last5, 1), mtd: round(mtd, 1) };
}

/* ------------------------------------------------------------------ *
 * 下单方案：由实时点位推导，而不是写死
 * ------------------------------------------------------------------ */
function buildPlans(lvSet, px, b1 = []) {
  // 容差 0.2%：价格刚刚站上一个位（<0.2%）时仍把它当锚点，保持方案连续；
  // 超过 0.2% 就必须换成价格上方的下一个位，否则会把下方支撑误当成做空阻力。
  const up = lvSet.all.filter((l) => l.price >= px * 0.998).sort((a, b) => a.price - b.price);
  const dn = lvSet.all.filter((l) => l.price < px * 0.998).sort((a, b) => b.price - a.price);
  const keyUp = up[0];
  const keyDn = dn[0];
  const plans = [];

  /** 第一目标保留最近结构障碍，空间不足由净 RR 门槛拦截，不跳过近端障碍来美化赔率。 */
  const pickTargets = (cands, from, dir, max = 3) => {
    const out = [];
    let last = null;
    for (const c of cands) {
      const d = dir < 0 ? from - c.price : c.price - from;
      if (d <= 0) continue;
      // 相邻目标至少间隔 1%，避免 1,654 / 1,649 这种看起来重复的堆叠
      if (last != null && Math.abs(c.price - last) / last < 0.01) continue;
      out.push(round(c.price, digits));
      last = c.price;
      if (out.length >= max) break;
    }
    return out;
  };

  if (keyUp) {
    const lo = round(keyUp.price * 0.997, digits);
    const hi = round(keyUp.price * 1.007, digits);
    const mid = (lo + hi) / 2;
    const stop = round(keyUp.price * 1.016, digits);
    const risk = stop - mid;
    let tg = pickTargets(dn, mid, -1);
    const targetBasis = tg.length ? 'structure' : 'projection';
    if (!tg.length) tg = [round(mid - risk * 1.5, digits)];
    // 最近 6 根 1H 有没有测过这道阻力
    const win = b1.slice(-6);
    const recentHigh = win.length ? round(Math.max(...win.map((b) => b.h)), digits) : null;
    const tested = recentHigh != null && recentHigh >= lo * 0.999;
    plans.push({
      id: 'A',
      side: 'short',
      tag: '首选',
      name: '反弹做空',
      entryLow: lo,
      entryHigh: hi,
      stop,
      targets: tg,
      targetBasis,
      rr: round((mid - tg[0]) / risk, 2),
      trigger: `价格回到 ${lo}–${hi} 区间，且 1 小时出现转弱（阴包阳或 MACD 柱翻负）`,
      invalidate: `硬止损 ${stop}，触价退出；入场前若连续两根 1H 收盘高于 ${hi}，重新评估`,
      invalidatePrice: stop,
      tested,
      recentHigh,
    });
  }

  if (keyDn) {
    const entry = round(keyDn.price * 0.993, digits);
    const stop = round(keyDn.price * 1.012, digits);
    const risk = stop - entry;
    let tg = pickTargets(dn.filter((l) => l.price < keyDn.price), entry, -1);
    const targetBasis = tg.length ? 'structure' : 'projection';
    if (!tg.length) tg = [round(entry - risk * 1.5, digits)];
    plans.push({
      id: 'B',
      side: 'short',
      tag: '次选',
      name: '破位后确认',
      entryLow: entry,
      entryHigh: entry,
      stop,
      targets: tg,
      targetBasis,
      rr: round((entry - tg[0]) / risk, 2),
      trigger: `4 小时收盘跌破 ${entry}（下方关键支撑失守）`,
      invalidate: `硬止损 ${stop}，触价退出；不因等待收盘而扩大损失`,
      invalidatePrice: stop,
    });
  }

  if (keyUp) {
    const entry = round(keyUp.price * 1.006, digits);
    const stop = round(keyUp.price * 0.988, digits);
    const risk = entry - stop;
    let tg = pickTargets(up.filter((l) => l.price > keyUp.price), entry, 1);
    const targetBasis = tg.length ? 'structure' : 'projection';
    if (!tg.length) tg = [round(entry + risk * 1.5, digits)];
    plans.push({
      id: 'C',
      side: 'long',
      tag: '备选',
      name: '突破做多',
      entryLow: entry,
      entryHigh: entry,
      stop,
      targets: tg,
      targetBasis,
      rr: round((tg[0] - entry) / risk, 2),
      trigger: `4 小时收盘站上 ${entry}，且成交量高于前 4 根均量`,
      invalidate: `硬止损 ${stop}，触价退出；不因等待收盘而扩大损失`,
      invalidatePrice: stop,
    });
  }

  return plans;
}

/* ------------------------------------------------------------------ *
 * 为什么：把指标翻译成大白话
 * ------------------------------------------------------------------ */
function buildReasons(ctx) {
  const { d1, h4, h1, lsr, etf, fg, keyRes, leverage } = ctx;
  const out = [];
  for (const [name, stats] of [['1H', h1], ['4H', h4]]) {
    if (stats.macd) out.push({ tone: stats.macd.macd < 0 ? 'bear' : 'bull', title: `${name} 已收盘动能`,
      text: `MACD 线 ${stats.macd.macd}，柱 ${stats.macd.hist}；柱的正负不等于价格的涨跌方向。` });
  }
  if (d1.adx) out.push({ tone: 'neutral', title: '日线背景', text: `ADX ${d1.adx.adx}，+DI ${d1.adx.pdi} / −DI ${d1.adx.ndi}；只作背景，不替代日内确认。` });
  if (keyRes) out.push({ tone: 'neutral', title: '结构位置', text: `最近上方结构位 ${keyRes.price}（${keyRes.sources.slice(0, 3).join('、')}）；触价不是入场确认。` });
  if (lsr) out.push({ tone: 'neutral', title: '合约账户比例', text: `OKX 多空账户比 ${round(lsr, 2)}；统计账户数，不代表资金量，也不能据此推断散户或下一步方向。` });
  if (etf) out.push({ tone: 'neutral', title: '低频资金背景', text: `最近 5 条已披露 ETH ETF 合计 ${etf.last5} 百万美元；不用于解释当前这根 K 线。` });
  if (leverage) out.push({ tone: leverage.tone, title: '价格与 OI', text: leverage.note });
  else if (fg) out.push({ tone: 'neutral', title: '情绪背景', text: `情绪指数 ${fg.value}；低分不等于见底，高分不等于见顶。` });
  return out.slice(0, 7);
}

function leverageState(pricePct, oiPct) {
  if (!Number.isFinite(pricePct) || !Number.isFinite(oiPct)) return null;
  const priceLabel = pricePct >= 0 ? '价涨' : '价跌';
  const oiLabel = oiPct > 0.15 ? '仓增' : oiPct < -0.15 ? '仓减' : '仓稳';
  return { key: oiLabel === '仓稳' ? 'flat' : 'context', label: `${priceLabel} / ${oiLabel}`, tone: 'neutral',
    note: `约 24h 价格 ${pricePct.toFixed(2)}%、OI ${oiPct.toFixed(2)}%。OI 是未平仓合约规模；不能单凭这两项确定多空开平仓或价格见底。` };
}

/* ------------------------------------------------------------------ *
 * 快照组装
 * ------------------------------------------------------------------ */
async function buildSnapshot() {
  const errors = [];
  contextFeed.warm();
  const [tick, h1, h4, d1, m15] = await Promise.all([
    settle(errors, 'okx:spot', api.spot),
    settle(errors, 'okx:1H', () => api.candles('1H', 300)),
    settle(errors, 'okx:4H', () => api.candles('4H', 300)),
    settle(errors, 'okx:1D', () => api.candles('1D', 300)),
    settle(errors, 'okx:15m', () => api.candles('15m', 200)),
  ]);
  const context = contextFeed.read();
  errors.push(...context.errors);
  const { 'okx:funding': fund, 'okx:oi': oi, 'okx:lsr': lsr, 'coingecko:global': global,
    'coingecko:btc': btc, 'alternative.me:fng': fng, 'farside:eth': ethHtml, 'okx:oiHist': oiHistory } = context.values;

  if (!Array.isArray(tick) || !tick[0] || !(+tick[0].last > 0) || !Number.isFinite(+tick[0].last)) {
    if (tick) errors.push('okx:spot:invalid');
    return { ok: false, errors, ts: Date.now() };
  }

  const s = tick[0];
  const px = +s.last;
  const B = (rows) => (rows ? toBars(rows) : []);
  const b1 = B(h1);
  const b4 = B(h4);
  const bD = B(d1);
  const b15 = B(m15);
  const now = Date.now();
  const barSet = { h1: b1, h4: b4, d1: bD, m15: b15 };
  const c1 = reviewEngine.closed(b1, 'h1', now);
  const c4 = reviewEngine.closed(b4, 'h4', now);
  const cD = reviewEngine.closed(bD, 'd1', now);

  const tf = (bars, label) => {
    const closes = bars.map((b) => b.c);
    return {
      label,
      last: bars.length ? closes[closes.length - 1] : null,
      rsi: round(ta.rsi(closes, 14), 2),
      macd: (() => {
        const m = ta.macd(closes);
        return m ? { macd: round(m.macd, digits), signal: round(m.signal, digits), hist: round(m.hist, digits) } : null;
      })(),
      adx: (() => {
        const a = ta.adx(bars, 14);
        return a ? { adx: round(a.adx, 1), pdi: round(a.pdi, 1), ndi: round(a.ndi, 1) } : null;
      })(),
      atr: (() => {
        const a = ta.adx(bars, 14);
        return a ? round(a.atr, digits) : null;
      })(),
      ma20: round(ta.sma(closes, 20), digits),
      ma42: round(ta.sma(closes, 42), digits),
      ma48: round(ta.sma(closes, 48), digits),
      bb: (() => {
        const bb = ta.bollinger(closes, 20, 2);
        return bb ? { upper: round(bb.upper, digits), mid: round(bb.mid, digits), lower: round(bb.lower, digits), width: round(bb.width * 100, 2) } : null;
      })(),
      bars: bars.length,
    };
  };

  const dStats = tf(bD, '1D');
  const h4Stats = tf(b4, '4H');
  const h1Stats = tf(b1, '1H');

  const daily = {
    ma7: round(ta.sma(bD.map((b) => b.c), 7), digits),
    ma30: round(ta.sma(bD.map((b) => b.c), 30), digits),
    ma120: round(ta.sma(bD.map((b) => b.c), 120), digits),
    ma200: round(ta.sma(bD.map((b) => b.c), 200), digits),
    vwap10: round(ta.vwap(bD, 10), digits),
    vwap20: round(ta.vwap(bD, 20), digits),
    vwap60: round(ta.vwap(bD, 60), digits),
  };

  const lvSet = buildLevels(cD, c4, c1, px);
  const levels = lvSet.display;

  const f = fund && fund[0];
  const fundingRate = f ? +f.fundingRate : null;
  const o = oi && oi[0];
  const lsrLast = lsr && lsr.length ? +lsr[0][1] : null;
  const g = global && global.data && global.data.market_cap_percentage && global.data.total_market_cap ? global.data : null;
  const btcPx = btc && btc.bitcoin;
  const fgNow = fng && fng.data && fng.data[0];
  const fgPrev = fng && fng.data && fng.data[1];

  const volAvg20 = b1.length >= 20 ? b1.slice(-20).reduce((a, b) => a + b.v, 0) / 20 : null;
  const volLast = b1.length ? b1[b1.length - 1].v : null;
  const etf = ethHtml ? etfSummary(ethHtml) : null;

  // 持仓量历史 → 判断新钱进场还是平仓离场
  const oiRows = Array.isArray(oiHistory) ? oiHistory : [];
  const oiLastH = oiRows.length ? oiRows[oiRows.length - 1].oi : null;
  const oiPrev1 = oiRows.length >= 2 ? oiRows[oiRows.length - 2].oi : null;
  const oiPrev24 = oiRows.length >= 25 ? oiRows[oiRows.length - 25].oi : null;
  const oi1Pct = oiLastH && oiPrev1 ? round((oiLastH / oiPrev1 - 1) * 100, 2) : null;
  const oi24Pct = oiLastH && oiPrev24 ? round((oiLastH / oiPrev24 - 1) * 100, 2) : null;
  const p1Pct = b1.length >= 2 ? round((b1[b1.length - 1].c / b1[b1.length - 2].c - 1) * 100, 2) : null;
  const p24Pct = b1.length >= 25 ? round((b1[b1.length - 1].c / b1[b1.length - 25].c - 1) * 100, 2) : null;
  const leverage = leverageState(p24Pct, oi24Pct);

  // 最近的关键阻力/支撑
  const res = levels.filter((l) => l.side === 'res');
  const sup = levels.filter((l) => l.side === 'sup');
  const nearestRes = res.length ? res.reduce((a, b) => (Math.abs(b.price - px) < Math.abs(a.price - px) ? b : a)) : null;
  const nearestSup = sup.length ? sup.reduce((a, b) => (Math.abs(b.price - px) < Math.abs(a.price - px) ? b : a)) : null;
  const keyRes = res.find((l) => l.key) || nearestRes;
  const keySup = [...sup].reverse().find((l) => l.key) || nearestSup;

  const distTo = (v) => (v ? round(((v - px) / px) * 100, 2) : null);

  const scenarios = [
    { id: 'up', title: '上涨条件', action: nearestRes ? `连续两根已收盘 15m 高于 ${nearestRes.price}，再检查 4H 确认与成本；跌回该位重新评估。` : '缺少上方结构位，等待数据', checks: [] },
    { id: 'down', title: '下跌条件', action: nearestSup ? `连续两根已收盘 15m 低于 ${nearestSup.price}，再检查 4H 确认；收回该位重新评估。` : '缺少下方结构位，等待数据', checks: [] },
    { id: 'range', title: '区间观察', action: nearestSup && nearestRes ? `观察 ${nearestSup.price}–${nearestRes.price} 两侧；区间中部不视为位置优势，突破后区间假设失效。` : '区间数据不全', checks: [] },
  ];

  const states = [
    {
      name: '日线背景',
      tone: dStats.adx && dStats.adx.ndi > dStats.adx.pdi ? 'bear' : 'bull',
      value: dStats.adx ? `ADX ${dStats.adx.adx} · -DI ${dStats.adx.ndi}` : '—',
      note: dStats.adx && dStats.adx.adx > 25 ? '强趋势' : '趋势偏弱',
    },
    {
      name: '位置',
      tone: nearestRes && Math.abs(distTo(nearestRes.price)) < 1 ? 'bear' : 'neutral',
      value: `距上阻 ${distTo(nearestRes && nearestRes.price)}%`,
      note: `距下撑 ${distTo(nearestSup && nearestSup.price)}%`,
    },
    {
      name: '动能',
      tone: h4Stats.macd && h4Stats.macd.hist > 0 ? 'mixed' : 'bear',
      value: `1H ${h1Stats.macd ? h1Stats.macd.hist : '—'} / 4H ${h4Stats.macd ? h4Stats.macd.hist : '—'}`,
      note: `日线 ${dStats.macd ? dStats.macd.hist : '—'}`,
    },
    {
      name: '持仓结构',
      tone: lsrLast && lsrLast > 2.5 ? 'bear' : 'neutral',
      value: lsrLast ? `多空账户 ${lsrLast}` : '—',
      note: '账户数比例，不代表资金或交易方向',
    },
    {
      name: '杠杆结构',
      tone: leverage ? leverage.tone : 'neutral',
      value: leverage ? leverage.label : '—',
      note: leverage ? leverage.note : '持仓量历史不可用',
    },
    {
      name: '资金流',
      tone: etf && etf.last5 < 0 ? 'bear' : 'neutral',
      value: etf ? `ETF 5日 ${etf.last5}M` : '—',
      note: etf ? `${etf.last.date} 单日 ${etf.last.total}M` : '抓取失败',
    },
  ];

  if (asset !== 'ETH') states.splice(states.findIndex(item => item.name === '资金流'), 1);
  const volPct = round((((+s.volCcy24h || 0) / 1e6) * 1), 1);

  const plans = buildPlans(lvSet, px, c1);
  const review = reviewEngine.buildReview({ instrument, now, px, quoteTs: Number(s.ts), bars: barSet, plans });
  for (const plan of plans) {
    plan.confirmation = review.plans[plan.id];
    plan.validUntil = review.plans[plan.id].validUntil;
    plan.trigger = plan.confirmation.checks.map(c => c.text).join('；');
    plan.preferred = review.regime.bias === 'up' ? plan.id === 'C' : review.regime.bias === 'down' && plan.id === 'A';
    plan.tag = plan.preferred ? '顺向研究' : review.regime.bias === 'unclear' ? '分歧待证' : (plan.side === 'long') !== (review.regime.bias === 'up') ? '逆向待证' : '顺向备选';
    plan.mode = 'research';
    plan.statisticalEdge = 'unverified';
  }
  const decision = reviewEngine.decision(review, plans, px);
  const reasons = buildReasons({
    px,
    daily,
    d1: tf(cD, '1D'),
    h4: tf(c4, '4H'),
    h1: tf(c1, '1H'),
    lsr: lsrLast,
    etf,
    fg: fgNow ? { value: +fgNow.value, label: fgNow.value_classification } : null,
    keyRes: nearestRes,
    keySup: nearestSup,
    leverage,
  });

  return {
    ok: true,
    ts: now,
    source: { exchange: 'OKX', instrument: instrument, quoteAt: Number(s.ts) || null, fetchedAt: now },
    review,
    context: { feeds: context.feeds },
    errors,
    price: {
      last: round(px, digits),
      changePct: round(((px - +s.open24h) / +s.open24h) * 100, 2),
      open24h: round(+s.open24h, digits),
      high24h: round(+s.high24h, digits),
      low24h: round(+s.low24h, digits),
      volUsd24h: round(+s.volCcy24h / 1e6, 1),
    },
    derivatives: {
      fundingRate,
      fundingPct: fundingRate != null ? round(fundingRate * 100, 4) : null,
      fundingAnnual: fundingRate != null ? round(fundingRate * 3 * 365 * 100, 2) : null,
      nextFundingTime: f ? +f.nextFundingTime : null,
      oiUsd: o ? round(+o.oiUsd / 1e9, 2) : null,
      oiEth: asset === 'ETH' && o ? round(+o.oiCcy / 1e3, 1) : null,
      lsr: lsrLast,
      oi1hPct: oi1Pct,
      oi24hPct: oi24Pct,
      price1hPct: p1Pct,
      price24hPct: p24Pct,
    },
    leverage,
    market: {
      btc: btcPx ? round(btcPx.usd, 0) : null,
      btcChg: btcPx ? round(btcPx.usd_24h_change, 2) : null,
      ethBtc: asset === 'ETH' && btcPx ? round(px / btcPx.usd, 5) : null,
      btcDom: g ? round(g.market_cap_percentage.btc, 2) : null,
      ethDom: g ? round(g.market_cap_percentage.eth, 2) : null,
      ethMcap: g ? round((g.total_market_cap.usd * g.market_cap_percentage.eth) / 100 / 1e9, 1) : null,
      fng: fgNow ? { value: +fgNow.value, label: fgNow.value_classification, prev: fgPrev ? +fgPrev.value : null } : null,
    },
    etf,
    stats: { d1: dStats, h4: h4Stats, h1: h1Stats, m15: tf(b15, '15m') },
    daily,
    levels,
    plans,
    decision,
    reasons,
    validation: asset === 'ETH' ? readValidation() : null,
    sparkline: b1.slice(-48).map((b) => round(b.c, digits)),
    nearest: { res: nearestRes, sup: nearestSup, keyRes, keySup },
    scenarios,
    states,
    chart: b1.slice(-160).map((b) => ({ t: b.t, c: round(b.c, digits), v: b.v })),
    ohlc1h: b1.slice(-160),
  };
}

return { instrument, buildSnapshot, buildQuote, buildPlans, leverageState, api, toBars };
}

const markets = new Map(['ETH','BTC','SOL','XRP'].map(asset => [asset, createMarket(asset)]));
const { buildSnapshot, buildQuote, buildPlans, leverageState } = markets.get('ETH');

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(buf);
  });
}

function sendRequestError(res, status, message) {
  // Once headers are sent, changing the status is impossible. Destroy only
  // that response/socket instead of letting an exception escape the handler.
  if (res.headersSent || res.destroyed) {
    if (!res.destroyed) res.destroy();
    return;
  }
  try {
    sendJson(res, status, { ok: false, error: message });
  } catch {
    res.destroy();
  }
}

async function handleRequest(req, res) {
  let url;
  try {
    // Host is untrusted and may be malformed. It is not needed for routing;
    // use a fixed base so request-target parsing cannot depend on it.
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    sendRequestError(res, 400, 'invalid request URL');
    return;
  }

  try {
    const market = markets.get((url.searchParams.get('symbol') || 'ETH').toUpperCase());
    if (!market && url.pathname.startsWith('/api/')) return sendRequestError(res, 400, 'unsupported symbol');
    if (url.pathname === '/api/quote') {
      const quote = await market.buildQuote();
      sendJson(res, quote.ok ? 200 : 502, quote);
      return;
    }
    if (url.pathname === '/api/snapshot') {
      const snap = await market.buildSnapshot();
      sendJson(res, snap.ok ? 200 : 502, snap);
      return;
    }
    if (url.pathname === '/api/chart') {
      const tf = url.searchParams.get('tf') || '1H';
      const cfg = { '15m': ['15m', 300], '1H': ['1H', 300], '4H': ['4H', 300] }[tf] || ['1H', 300];
      const rows = await market.api.candles(cfg[0], cfg[1]);
      sendJson(res, 200, { ok: true, tf, instrument: market.instrument, bars: market.toBars(rows).slice(-160) });
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, ts: Date.now(), cache: cache.size });
      return;
    }
    serveStatic(res, url.pathname);
  } catch (err) {
    sendRequestError(res, 500, err.message);
  }
}

const server = http.createServer((req, res) => {
  // The async handler is intentionally wrapped at the connection boundary;
  // a rejected request promise must never become an unhandled rejection.
  handleRequest(req, res).catch(err => {
    sendRequestError(res, 500, err && err.message ? err.message : 'internal request error');
  });
});

server.on('clientError', (err, socket) => {
  if (socket.destroyed) return;
  try {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
      socket.destroy();
    }
  } catch {
    socket.destroy();
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`ETH 结构台 → http://${HOST}:${PORT}`);
  });
}
module.exports = { buildSnapshot, buildQuote, buildPlans, leverageState };
