'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const ta = require('./lib/ta');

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

async function get(url, ttl, asText = false) {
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
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            accept: '*/*',
            'user-agent': 'Mozilla/5.0 (compatible; eth-structure-desk/1.0)',
          },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const v = asText ? await res.text() : await res.json();
        cache.set(url, { t: Date.now(), v });
        return v;
      } catch (err) {
        lastErr = new Error(`${err.message} · ${short(url)}`);
        if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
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

async function okx(url, ttl) {
  const r = await get(OKX + url, ttl);
  if (!r || r.code !== '0' || !Array.isArray(r.data)) throw new Error(`OKX code ${r && r.code}`);
  return r.data;
}

const api = {
  spot: () => okx('/market/ticker?instId=ETH-USDT', 900),
  candles: (bar, limit) => okx(`/market/candles?instId=ETH-USDT&bar=${bar}&limit=${limit}`, 15000),
  funding: () => okx('/public/funding-rate?instId=ETH-USDT-SWAP', 20000),
  oi: () => okx('/public/open-interest?instType=SWAP&instId=ETH-USDT-SWAP', 20000),
  lsr: () => okx('/rubik/stat/contracts/long-short-account-ratio?ccy=ETH&period=1H', 60000),
  oiHist: async () => {
    const r = await get(`${OKX}/rubik/stat/contracts/open-interest-volume?ccy=ETH&period=1H`, 60000);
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

/* ------------------------------------------------------------------ *
 * 数据整形
 * ------------------------------------------------------------------ */
function toBars(rows) {
  // OKX 返回 [ts,o,h,l,c,vol,volCcy,volCcyQuote,confirm]，且为倒序
  return rows
    .map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }))
    .reverse();
}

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
        price: round(price, 2),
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

  /** 目标必须离入场至少 1.2 倍风险，避免把「下一个相邻价位」当成目标导致盈亏比失真 */
  const pickTargets = (cands, from, dir, minStep, max = 3) => {
    const out = [];
    let last = null;
    for (const c of cands) {
      const d = dir < 0 ? from - c.price : c.price - from;
      if (d < minStep) continue;
      // 相邻目标至少间隔 1%，避免 1,654 / 1,649 这种看起来重复的堆叠
      if (last != null && Math.abs(c.price - last) / last < 0.01) continue;
      out.push(round(c.price, 2));
      last = c.price;
      if (out.length >= max) break;
    }
    return out;
  };

  if (keyUp) {
    const lo = round(keyUp.price * 0.997, 2);
    const hi = round(keyUp.price * 1.007, 2);
    const mid = (lo + hi) / 2;
    const stop = round(keyUp.price * 1.016, 2);
    const risk = stop - mid;
    let tg = pickTargets(dn, mid, -1, risk * 1.2);
    if (!tg.length) tg = [round(mid - risk * 1.5, 2)];
    // 最近 6 根 1H 有没有测过这道阻力
    const win = b1.slice(-6);
    const recentHigh = win.length ? round(Math.max(...win.map((b) => b.h)), 2) : null;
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
      rr: round((mid - tg[0]) / risk, 2),
      trigger: `价格回到 ${lo}–${hi} 区间，且 1 小时出现转弱（阴包阳或 MACD 柱翻负）`,
      invalidate: `4 小时收盘站上 ${stop}`,
      invalidatePrice: stop,
      tested,
      recentHigh,
    });
  }

  if (keyDn) {
    const entry = round(keyDn.price * 0.993, 2);
    const stop = round(keyDn.price * 1.012, 2);
    const risk = stop - entry;
    let tg = pickTargets(dn.filter((l) => l.price < keyDn.price), entry, -1, risk * 1.2);
    if (!tg.length) tg = [round(entry - risk * 1.5, 2)];
    plans.push({
      id: 'B',
      side: 'short',
      tag: '次选',
      name: '破位追空',
      entryLow: entry,
      entryHigh: entry,
      stop,
      targets: tg,
      rr: round((entry - tg[0]) / risk, 2),
      trigger: `4 小时收盘跌破 ${entry}（下方关键支撑失守）`,
      invalidate: `价格重新收回 ${stop}`,
      invalidatePrice: stop,
    });
  }

  if (keyUp) {
    const entry = round(keyUp.price * 1.006, 2);
    const stop = round(keyUp.price * 0.988, 2);
    const risk = entry - stop;
    let tg = pickTargets(up.filter((l) => l.price > keyUp.price), entry, 1, risk * 1.2);
    if (!tg.length) tg = [round(entry + risk * 1.5, 2)];
    plans.push({
      id: 'C',
      side: 'long',
      tag: '逆势',
      name: '突破做多',
      entryLow: entry,
      entryHigh: entry,
      stop,
      targets: tg,
      rr: round((tg[0] - entry) / risk, 2),
      trigger: `4 小时收盘站上 ${entry}，且成交量高于前 4 根均量`,
      invalidate: `跌回 ${stop}`,
      invalidatePrice: stop,
    });
  }

  return plans;
}

/* ------------------------------------------------------------------ *
 * 决策：一句话告诉用户现在该不该动手
 * ------------------------------------------------------------------ */
function buildDecision(px, plans, stats, scenarios) {
  const A = plans.find((p) => p.id === 'A');
  const C = plans.find((p) => p.id === 'C');
  const checksA = (scenarios.find((s) => s.id === 'A') || { checks: [] }).checks.filter((c) => c.ok).length;
  const weak1h = (stats.h1.macd && stats.h1.macd.hist < 0) || (stats.h1.ma20 && px < stats.h1.ma20);
  // 区间判定留 0.15% 容差：价格贴着边界时不该在「到位」和「差 0.03%」之间来回跳
  const inZoneA = A && px >= A.entryLow * 0.9985 && px <= A.entryHigh * 1.0015;
  const brokeUp = C && px > C.entryLow;
  const gap = A ? round(((A.entryLow - px) / px) * 100, 2) : null;

  if (brokeUp) {
    return {
      state: 'act-long',
      label: '可执行',
      tone: 'long',
      headline: '突破成立，可以追多',
      sub: `价格已站上 ${C.entryLow}，4 小时级别完成突破。`,
      todo: `按方案 C 进场，止损 ${C.stop}，先看第一目标 ${C.targets[0]}。`,
      gap: null,
    };
  }
  if (inZoneA && weak1h) {
    return {
      state: 'act-short',
      label: '可执行',
      tone: 'short',
      headline: '可以做空',
      sub: `价格已进入 ${A.entryLow}–${A.entryHigh} 阻力区，短线动能已经转弱。`,
      todo: `按方案 A 分两批进，止损 ${A.stop}，第一目标 ${A.targets[0]}。`,
      gap: 0,
    };
  }
  if (inZoneA) {
    const testedNote =
      A && A.tested ? `刚才冲到 ${A.recentHigh} 被打回，说明这道位确实有卖压；` : '价格已在阻力区，';
    return {
      state: 'loaded',
      label: '等确认',
      tone: 'short',
      headline: '位置到了，等一个确认信号',
      sub: `${testedNote}但 1 小时还没转弱，现在空就是猜顶。`,
      todo: `等 1 小时收阴或 MACD 柱翻负，再按方案 A 进场，止损 ${A.stop}。`,
      gap: 0,
    };
  }
  if (A && checksA >= 3) {
    return {
      state: 'armed',
      label: '挂单等待',
      tone: 'wait',
      headline: '现在别下单，等价格自己走到位',
      sub: `方向偏空，但还差 ${Math.abs(gap)}% 才到 ${A.entryLow}。在 ${A.entryLow} 下方追空，止损容易被反复扫。`,
      todo: `在 ${A.entryLow} 设提醒。到位后看 1 小时有没有转弱，再决定。`,
      gap,
    };
  }
  return {
    state: 'wait',
    label: '观望',
    tone: 'wait',
    headline: '现在多空都没有优势',
    sub: '价格卡在中间，两个方向的下单理由都不够。',
    todo: `等 ${A ? A.entryLow : '上方阻力'} 或 ${plans.find((p) => p.id === 'B')?.entryLow || '下方支撑'} 被有效突破。`,
    gap,
  };
}

/* ------------------------------------------------------------------ *
 * 为什么：把指标翻译成大白话
 * ------------------------------------------------------------------ */
function buildReasons(ctx) {
  const { px, daily, d1, h4, h1, lsr, etf, fg, keyRes, keySup, leverage } = ctx;
  const out = [];

  if (d1.adx) {
    out.push({
      tone: d1.adx.ndi > d1.adx.pdi ? 'bear' : 'bull',
      title: '大方向',
      text:
        d1.adx.ndi > d1.adx.pdi
          ? `日线是强下跌趋势（ADX ${round(d1.adx.adx, 0)}），价格比 200 日均线低 ${round((1 - px / daily.ma200) * 100, 0)}%`
          : `日线趋势偏上（ADX ${round(d1.adx.adx, 0)}），价格在 200 日均线附近`,
    });
  }
  if (keyRes) {
    const srcs = keyRes.sources.slice(0, 3).join('、');
    out.push({
      tone: 'bear',
      title: '头顶阻力',
      text: `上方 ${round(((keyRes.price - px) / px) * 100, 2)}% 就是 ${keyRes.price} 这道阻力（${srcs}）`,
    });
  }
  if (h1.macd && h4.macd) {
    out.push({
      tone: h4.macd.hist > 0 && h1.macd.hist > 0 ? 'mixed' : 'bear',
      title: '短线动能',
      text:
        h4.macd.hist > 0
          ? `1 小时和 4 小时的动能在转正，反弹是真的；但 4 小时还没越过阻力，不算突破`
          : `动能正在转弱，反弹没有延续`,
    });
  }
  if (lsr) {
    out.push({
      tone: lsr > 2.5 ? 'bear' : 'neutral',
      title: '散户站哪边',
      text: `多空账户比 ${round(lsr, 2)}，约 ${Math.round((lsr / (1 + lsr)) * 100)}% 的账户在做多，而且价格越跌他们越多`,
    });
  }
  if (etf) {
    out.push({
      tone: etf.last5 < 0 ? 'bear' : 'bull',
      title: '机构资金',
      text: `现货 ETF 近 5 日净${etf.last5 < 0 ? '流出' : '流入'} ${Math.abs(etf.last5)} 百万美元，本月累计 ${etf.mtd} 百万，每次反弹都有卖压`,
    });
  }
  if (fg) {
    out.push({
      tone: fg.value < 25 ? 'neutral' : 'neutral',
      title: '市场情绪',
      text: `恐惧贪婪指数 ${fg.value}（极度恐惧），处在底部区域，但底部区域不等于买点`,
    });
  }
  if (leverage && leverage.key !== 'flat') {
    out.push({ tone: leverage.tone, title: '资金性质', text: leverage.note });
  }
  return out.slice(0, 7);
}

/**
 * 价格 × 持仓量 的 2×2：判断这波涨跌是「新钱进场」还是「平仓离场」。
 * 这是 K 线算不出来的信息，也是唯一值得从衍生品数据里加的一项。
 */
function leverageState(pricePct, oiPct) {
  if (pricePct == null || oiPct == null) return null;
  const up = pricePct >= 0;
  const adding = oiPct > 0.15;
  const cutting = oiPct < -0.15;
  const p = `${pricePct > 0 ? '+' : ''}${pricePct.toFixed(2)}%`;
  const o = `${oiPct > 0 ? '+' : ''}${oiPct.toFixed(2)}%`;
  if (up && adding)
    return { key: 'long-add', label: '多头加仓', tone: 'bull', note: `24h 价 ${p}、持仓 ${o} —— 新钱进场，上涨有承接` };
  if (up && cutting)
    return { key: 'short-cover', label: '空头回补', tone: 'mixed', note: `24h 价 ${p}、持仓 ${o} —— 空头平仓推动，涨不远` };
  if (!up && adding)
    return { key: 'short-add', label: '空头加仓', tone: 'bear', note: `24h 价 ${p}、持仓 ${o} —— 新空头进场，下跌有燃料` };
  if (!up && cutting)
    return { key: 'long-exit', label: '多头离场', tone: 'mixed', note: `24h 价 ${p}、持仓 ${o} —— 多头平仓，跌势可能接近尾声` };
  return { key: 'flat', label: '持仓平稳', tone: 'neutral', note: `24h 价 ${p}、持仓 ${o} —— 没有明显的新钱进出` };
}

/* ------------------------------------------------------------------ *
 * 快照组装
 * ------------------------------------------------------------------ */
async function buildSnapshot() {
  const errors = [];

  const [tick, fund, oi, lsr, h1, h4, d1, m15, global, btc, fng, ethHtml, oiHistory] = await Promise.all([
    settle(errors, 'okx:spot', api.spot),
    settle(errors, 'okx:funding', api.funding),
    settle(errors, 'okx:oi', api.oi),
    settle(errors, 'okx:lsr', api.lsr),
    settle(errors, 'okx:1H', () => api.candles('1H', 300)),
    settle(errors, 'okx:4H', () => api.candles('4H', 300)),
    settle(errors, 'okx:1D', () => api.candles('1D', 300)),
    settle(errors, 'okx:15m', () => api.candles('15m', 200)),
    settle(errors, 'coingecko:global', api.global),
    settle(errors, 'coingecko:btc', api.btc),
    settle(errors, 'alternative.me:fng', api.fng),
    settle(errors, 'farside:eth', api.farside),
    settle(errors, 'okx:oiHist', api.oiHist),
  ]);

  if (!tick) {
    return { ok: false, errors, ts: Date.now() };
  }

  const s = tick[0];
  const px = +s.last;
  const B = (rows) => (rows ? toBars(rows) : []);
  const b1 = B(h1);
  const b4 = B(h4);
  const bD = B(d1);
  const b15 = B(m15);

  const tf = (bars, label) => {
    const closes = bars.map((b) => b.c);
    return {
      label,
      last: bars.length ? closes[closes.length - 1] : null,
      rsi: round(ta.rsi(closes, 14), 2),
      macd: (() => {
        const m = ta.macd(closes);
        return m ? { macd: round(m.macd, 2), signal: round(m.signal, 2), hist: round(m.hist, 2) } : null;
      })(),
      adx: (() => {
        const a = ta.adx(bars, 14);
        return a ? { adx: round(a.adx, 1), pdi: round(a.pdi, 1), ndi: round(a.ndi, 1) } : null;
      })(),
      atr: (() => {
        const a = ta.adx(bars, 14);
        return a ? round(a.atr, 2) : null;
      })(),
      ma20: round(ta.sma(closes, 20), 2),
      ma42: round(ta.sma(closes, 42), 2),
      ma48: round(ta.sma(closes, 48), 2),
      bb: (() => {
        const bb = ta.bollinger(closes, 20, 2);
        return bb ? { upper: round(bb.upper, 2), mid: round(bb.mid, 2), lower: round(bb.lower, 2), width: round(bb.width * 100, 2) } : null;
      })(),
      bars: bars.length,
    };
  };

  const dStats = tf(bD, '1D');
  const h4Stats = tf(b4, '4H');
  const h1Stats = tf(b1, '1H');

  const daily = {
    ma7: round(ta.sma(bD.map((b) => b.c), 7), 2),
    ma30: round(ta.sma(bD.map((b) => b.c), 30), 2),
    ma120: round(ta.sma(bD.map((b) => b.c), 120), 2),
    ma200: round(ta.sma(bD.map((b) => b.c), 200), 2),
    vwap10: round(ta.vwap(bD, 10), 2),
    vwap20: round(ta.vwap(bD, 20), 2),
    vwap60: round(ta.vwap(bD, 60), 2),
  };

  const lvSet = buildLevels(bD, b4, b1, px);
  const levels = lvSet.display;

  const f = fund && fund[0];
  const fundingRate = f ? +f.fundingRate : null;
  const o = oi && oi[0];
  const lsrLast = lsr && lsr.length ? +lsr[0][1] : null;
  const g = global && global.data;
  const btcPx = btc && btc.bitcoin;
  const fgNow = fng && fng.data && fng.data[0];
  const fgPrev = fng && fng.data && fng.data[1];

  const volAvg20 = b1.length >= 20 ? b1.slice(-20).reduce((a, b) => a + b.v, 0) / 20 : null;
  const volLast = b1.length ? b1[b1.length - 1].v : null;
  const etf = etfSummary(ethHtml);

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
    {
      id: 'A',
      title: '冲高受阻 · 做空',
      weight: 45,
      action: '1H 阴包阳或 4H 长上影后入场，止损 1,706',
      checks: [
        { text: '现价距最近强阻 < 1%', ok: nearestRes ? Math.abs(distTo(nearestRes.price)) < 1 : false },
        { text: '4H ADX < 25（整理而非加速）', ok: h4Stats.adx ? h4Stats.adx.adx < 25 : false },
        { text: '日线 -DI 领先 +DI（主趋势向下）', ok: dStats.adx ? dStats.adx.ndi > dStats.adx.pdi : false },
        { text: 'ETF 近 5 日净流出为负', ok: etf ? etf.last5 < 0 : false },
      ],
    },
    {
      id: 'B',
      title: '破位下行 · 加速',
      weight: 30,
      action: '失守 1,650 且持仓量上升，目标 1,602 / 1,536',
      checks: [
        { text: '现价低于 1H MA20', ok: h1Stats.ma20 ? px < h1Stats.ma20 : false },
        { text: '4H MACD 柱为负', ok: h4Stats.macd ? h4Stats.macd.hist < 0 : false },
        { text: '资金费率 < 0.005%/8h', ok: fundingRate != null ? fundingRate < 0.00005 : false },
        { text: '距下方关键支撑 < 1.5%', ok: nearestSup ? Math.abs(distTo(nearestSup.price)) < 1.5 : false },
      ],
    },
    {
      id: 'C',
      title: '突破延续 · 做多',
      weight: 25,
      action: '4H 收于 1,692 上方且放量，目标 1,730 / 1,755',
      checks: [
        { text: '现价站上 4H MA42', ok: h4Stats.ma42 ? px > h4Stats.ma42 : false },
        { text: '4H MACD 柱为正', ok: h4Stats.macd ? h4Stats.macd.hist > 0 : false },
        { text: '日线 MACD 柱为正（下行动能衰减）', ok: dStats.macd ? dStats.macd.hist > 0 : false },
        { text: '当前 1H 成交量 > 20 小时均量', ok: volAvg20 ? volLast > volAvg20 : false },
      ],
    },
  ];

  const states = [
    {
      name: '主趋势',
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
      note: '散户偏多为反向信号',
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

  const volPct = round((((+s.volCcy24h || 0) / 1e6) * 1), 1);

  const plans = buildPlans(lvSet, px, b1);
  const decision = buildDecision(px, plans, { h1: h1Stats, h4: h4Stats, d1: dStats }, scenarios);
  const reasons = buildReasons({
    px,
    daily,
    d1: dStats,
    h4: h4Stats,
    h1: h1Stats,
    lsr: lsrLast,
    etf,
    fg: fgNow ? { value: +fgNow.value, label: fgNow.value_classification } : null,
    keyRes: nearestRes,
    keySup: nearestSup,
    leverage,
  });

  return {
    ok: true,
    ts: Date.now(),
    errors,
    price: {
      last: round(px, 2),
      changePct: round(((px - +s.open24h) / +s.open24h) * 100, 2),
      open24h: round(+s.open24h, 2),
      high24h: round(+s.high24h, 2),
      low24h: round(+s.low24h, 2),
      volUsd24h: round(+s.volCcy24h / 1e6, 1),
    },
    derivatives: {
      fundingRate,
      fundingPct: fundingRate != null ? round(fundingRate * 100, 4) : null,
      fundingAnnual: fundingRate != null ? round(fundingRate * 3 * 365 * 100, 2) : null,
      nextFundingTime: f ? +f.nextFundingTime : null,
      oiUsd: o ? round(+o.oiUsd / 1e9, 2) : null,
      oiEth: o ? round(+o.oi / 1e3, 1) : null,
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
      ethBtc: btcPx ? round(px / btcPx.usd, 5) : null,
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
    validation: readValidation(),
    sparkline: b1.slice(-48).map((b) => round(b.c, 2)),
    nearest: { res: nearestRes, sup: nearestSup, keyRes, keySup },
    scenarios,
    states,
    chart: b1.slice(-160).map((b) => ({ t: b.t, c: round(b.c, 2), v: b.v })),
    ohlc1h: b1.slice(-160),
  };
}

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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/snapshot') {
      const snap = await buildSnapshot();
      sendJson(res, snap.ok ? 200 : 502, snap);
      return;
    }
    if (url.pathname === '/api/chart') {
      const tf = url.searchParams.get('tf') || '1H';
      const cfg = { '15m': ['15m', 300], '1H': ['1H', 300], '4H': ['4H', 300] }[tf] || ['1H', 300];
      const rows = await api.candles(cfg[0], cfg[1]);
      sendJson(res, 200, { ok: true, tf, bars: toBars(rows).slice(-160) });
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, ts: Date.now(), cache: cache.size });
      return;
    }
    serveStatic(res, url.pathname);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`ETH 结构台 → http://${HOST}:${PORT}`);
});