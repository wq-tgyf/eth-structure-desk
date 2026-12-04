'use strict';

/**
 * 用历史 1H K 线检验页面里那套「反弹到阻力做空」的规则。
 * 目的不是证明它能赚，而是量化它到底有没有统计优势。
 *
 * 规则（与页面一致）：
 *   1. 上方 3% 内存在已确认的摆动高点（阻力）
 *   2. 价格进入该阻力 ±0.3%~+0.7% 区间
 *   3. 1H MACD 柱由正转负（动能转弱）
 *   4. 入场 = 当根收盘；止损 = 阻力 × 1.016
 *   5. 目标 = 入场 - 1R / 2R
 *
 * 严谨性处理：
 *   - 摆动点确认滞后 2 根，避免未来函数
 *   - 同一根 K 线同时触及止损和目标时，按「先止损」计（对策略不利的假设）
 *   - 对照组：同期每一根 K 线都无条件做空，同样的止损/目标
 */

const ta = require('../lib/ta');

const BASE = 'https://www.okx.com/api/v5';
const BAR = process.env.BAR || '1H';
const STOP_PCT = Number(process.env.STOP_PCT || 0.016);
const MAXHOLD = Number(process.env.MAXHOLD || 96);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function jget(url) {
  const res = await fetch(url, { headers: { accept: '*/*' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  if (j.code !== '0') throw new Error(`OKX code ${j.code}`);
  return j.data;
}

async function fetchAll(bar, pages) {
  const raw = [];
  let cursor = null;
  for (let p = 0; p < pages; p++) {
    const url = `${BASE}/market/history-candles?instId=ETH-USDT&bar=${bar}&limit=100${cursor ? `&after=${cursor}` : ''}`;
    let rows = [];
    for (let a = 0; a < 3; a++) {
      try {
        rows = await jget(url);
        break;
      } catch {
        await sleep(500);
      }
    }
    if (!rows || !rows.length) break;
    raw.push(...rows);
    cursor = rows[rows.length - 1][0];
    process.stdout.write('.');
    await sleep(130);
  }
  process.stdout.write('\n');
  const seen = new Set();
  return raw
    .filter((r) => {
      if (seen.has(r[0])) return false;
      seen.add(r[0]);
      return true;
    })
    .map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }))
    .sort((a, b) => a.t - b.t);
}

/* ───────────── 指标序列 ───────────── */
function macdHist(closes) {
  const ef = ta.emaSeries(closes, 12);
  const es = ta.emaSeries(closes, 26);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const sig = ta.emaSeries(line, 9);
  return line.map((m, i) => m - sig[i]);
}

/** 已确认摆动高点：第 i 根为极值，需等到 i+2 才能确认 */
function pivotHighs(bars) {
  const out = [];
  for (let i = 2; i < bars.length - 2; i++) {
    const b = bars[i];
    if (b.h > bars[i - 1].h && b.h > bars[i - 2].h && b.h > bars[i + 1].h && b.h > bars[i + 2].h) {
      out.push({ confirm: i + 2, price: b.h });
    }
  }
  return out;
}

/* ───────────── 单笔模拟 ───────────── */
function simulate(bars, i, entry, stop, targetR, maxHold) {
  const r = stop - entry;
  if (r <= 0) return null;
  const target = entry - r * targetR;
  const end = Math.min(i + maxHold, bars.length - 1);
  let mfe = 0;
  for (let k = i + 1; k <= end; k++) {
    // 对策略不利的假设：同一根内先止损、后止盈
    if (bars[k].h >= stop) return { exit: 'stop', r: -1, bars: k - i, mfe };
    if (bars[k].l <= target) return { exit: 'target', r: targetR, bars: k - i, mfe };
    mfe = Math.max(mfe, (entry - bars[k].l) / r);
  }
  const last = bars[end].c;
  return { exit: 'time', r: (entry - last) / r, bars: end - i, mfe };
}

/* ───────────── 回测 ───────────── */
function backtest(bars, cfg) {
  const closes = bars.map((b) => b.c);
  const hist = macdHist(closes);
  const piv = pivotHighs(bars);
  const trades = [];

  let pi = 0;
  for (let i = 60; i < bars.length - cfg.maxHold - 1; i++) {
    while (pi < piv.length && piv[pi].confirm <= i) pi++;
    const usable = piv.slice(0, pi).filter((p) => p.price > closes[i] && p.price < closes[i] * 1.03);
    if (!usable.length) continue;
    // 最近的阻力
    let level = Infinity;
    for (const p of usable) if (p.price < level) level = p.price;
    const c = closes[i];
    if (!(c >= level * 0.997 && c <= level * 1.007)) continue;
    if (!(hist[i] < 0 && hist[i - 1] >= 0)) continue;

    const entry = c;
    const stop = level * (1 + STOP_PCT);
    const tr = simulate(bars, i, entry, stop, 1, cfg.maxHold);
    const tr2 = simulate(bars, i, entry, stop, 2, cfg.maxHold);
    if (!tr) continue;
    trades.push({ i, t: bars[i].t, level, entry, stop, tr, tr2 });
  }
  return trades;
}

/** 对照组：每根 K 线都无条件做空，同样止损/目标 */
function baseline(bars, cfg) {
  const res = { 1: { win: 0, n: 0, sum: 0 }, 2: { win: 0, n: 0, sum: 0 } };
  for (let i = 60; i < bars.length - cfg.maxHold - 1; i += 3) {
    // 每 3 小时取一次，降低自相关
    const entry = bars[i].c;
    const stop = entry * (1 + STOP_PCT);
    for (const R of [1, 2]) {
      const tr = simulate(bars, i, entry, stop, R, cfg.maxHold);
      if (!tr) continue;
      res[R].n++;
      res[R].sum += tr.r;
      if (tr.r > 0) res[R].win++;
    }
  }
  return res;
}

function stats(trades, key) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const arr = trades.map((t) => t[key].r);
  const wins = arr.filter((r) => r > 0).length;
  const sum = arr.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const sd = Math.sqrt(arr.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, n - 1));
  const se = sd / Math.sqrt(n);
  const avgBars = trades.reduce((a, t) => a + t[key].bars, 0) / n;
  return { n, winRate: (wins / n) * 100, expectancy: mean, sd, se, avgBars };
}

const pct = (v, d = 1) => (v == null ? '—' : v.toFixed(d));

(async () => {
  const cfg = { maxHold: MAXHOLD };
  const pages = Number(process.env.PAGES || 60);
  process.stdout.write(`抓取 ${BAR} K 线（${pages} 页 = 约 ${pages * 100} 根）`);
  const bars = await fetchAll(BAR, pages);
  if (bars.length < 500) {
    console.log(`数据不足：${bars.length} 根`);
    return;
  }
  const from = new Date(bars[0].t).toISOString().slice(0, 10);
  const to = new Date(bars[bars.length - 1].t).toISOString().slice(0, 10);
  console.log(`样本：${bars.length} 根 1H K 线　${from} → ${to}（约 ${((bars.length / 24) | 0)} 天）`);
  console.log(`区间涨跌：${(((bars[bars.length - 1].c / bars[0].c) - 1) * 100).toFixed(1)}%`);

  const trades = backtest(bars, cfg);
  const b = baseline(bars, cfg);

  const TRADE_KEY = { 1: 'tr', 2: 'tr2' };

  console.log('\n=== 规则组：阻力位 + MACD 转弱做空 ===');
  for (const R of [1, 2]) {
    const s = stats(trades, TRADE_KEY[R]);
    console.log(
      `止盈 ${R}R  信号 ${s.n} 次  胜率 ${pct(s.winRate)}%  期望 ${pct(s.expectancy, 2)}R  平均持仓 ${pct(s.avgBars, 1)} 根`
    );
  }

  console.log('\n=== 对照组：无条件做空（同样止损，每 3 根取一） ===');
  for (const R of [1, 2]) {
    const d = b[R];
    console.log(`止盈 ${R}R  样本 ${d.n} 次  胜率 ${pct((d.win / d.n) * 100)}%  期望 ${pct(d.sum / d.n, 2)}R`);
  }

  // 成本：开平各 0.05%，共 0.1%，按 1.6% 止损折算约 0.0625R
  const costR = 0.1 / (STOP_PCT * 100);
  console.log(`\n扣除手续费（0.1% ≈ ${pct(costR, 3)}R）后：`);
  for (const R of [1, 2]) {
    const s = stats(trades, TRADE_KEY[R]);
    const base = b[R].sum / b[R].n;
    console.log(
      `  规则组 ${R}R 净期望 ${pct(s.expectancy - costR, 2)}R　|　对照组 ${pct(base - costR, 2)}R　|　差值 ${pct(s.expectancy - base, 2)}R`
    );
  }

  const exits = trades.reduce((m, t) => ((m[t.tr.exit] = (m[t.tr.exit] || 0) + 1), m), {});
  console.log('\n出场分布(1R):', JSON.stringify(exits));

  // 落盘给页面用
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const outFile = path.join(dir, process.env.OUT || 'validation.json');
  const out = {
    generatedAt: Date.now(),
    sample: { bars: bars.length, from, to, changePct: +(((bars[bars.length - 1].c / bars[0].c) - 1) * 100).toFixed(1) },
    costR: +costR.toFixed(3),
    rule: {},
    baseline: {},
    diff: {},
  };
  for (const R of [1, 2]) {
    const s = stats(trades, TRADE_KEY[R]);
    const base = b[R].sum / b[R].n;
    out.rule[R] = {
      n: s.n,
      winRate: +s.winRate.toFixed(1),
      expectancy: +s.expectancy.toFixed(3),
      se: +s.se.toFixed(3),
      net: +(s.expectancy - costR).toFixed(3),
      avgBars: +s.avgBars.toFixed(1),
    };
    out.baseline[R] = {
      n: b[R].n,
      winRate: +((b[R].win / b[R].n) * 100).toFixed(1),
      expectancy: +base.toFixed(3),
      net: +(base - costR).toFixed(3),
    };
    out.diff[R] = +(s.expectancy - base).toFixed(3);
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(`\n已写入 ${path.basename(outFile)}`);
})();