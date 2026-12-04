'use strict';

/** 收盘价简单移动平均，返回最后一根的值 */
function sma(values, n) {
  if (!Array.isArray(values) || values.length < n) return null;
  let s = 0;
  for (let i = values.length - n; i < values.length; i++) s += values[i];
  return s / n;
}

/** EMA 序列（长度与输入一致） */
function emaSeries(values, n) {
  const k = 2 / (n + 1);
  const out = new Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

/** Wilder RSI */
function rsi(closes, n = 14) {
  if (closes.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  let ag = gain / n;
  let al = loss / n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n;
    al = (al * (n - 1) + (d < 0 ? -d : 0)) / n;
  }
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

/** MACD(12,26,9) 最后一个值 */
function macd(closes, fast = 12, slow = 26, signal = 9) {
  if (closes.length < slow + signal) return null;
  const ef = emaSeries(closes, fast);
  const es = emaSeries(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const sig = emaSeries(line, signal);
  const i = closes.length - 1;
  return { macd: line[i], signal: sig[i], hist: line[i] - sig[i] };
}

/**
 * ADX / +DI / -DI (Wilder)，同时给出平滑后的 ATR
 * bars: [{o,h,l,c,v}] 升序
 */
function adx(bars, n = 14) {
  if (bars.length < 3 * n + 2) return null;
  const tr = [];
  const pdm = [];
  const ndm = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    tr.push(Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)));
    const up = b.h - p.h;
    const dn = p.l - b.l;
    pdm.push(up > dn && up > 0 ? up : 0);
    ndm.push(dn > up && dn > 0 ? dn : 0);
  }
  let trs = 0;
  let ps = 0;
  let ns = 0;
  for (let i = 0; i < n; i++) {
    trs += tr[i];
    ps += pdm[i];
    ns += ndm[i];
  }
  const dx = [];
  let pdi = 0;
  let ndi = 0;
  for (let i = n; i < tr.length; i++) {
    trs = trs - trs / n + tr[i];
    ps = ps - ps / n + pdm[i];
    ns = ns - ns / n + ndm[i];
    pdi = (100 * ps) / trs;
    ndi = (100 * ns) / trs;
    const sum = pdi + ndi;
    dx.push(sum === 0 ? 0 : (100 * Math.abs(pdi - ndi)) / sum);
  }
  let value = dx.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < dx.length; i++) value = (value * (n - 1) + dx[i]) / n;
  return { adx: value, pdi, ndi, atr: trs / n };
}

/** 典型价 × 成交量加权的 VWAP（取最近 n 根） */
function vwap(bars, n) {
  const w = bars.slice(-n);
  if (!w.length) return null;
  let pv = 0;
  let vv = 0;
  for (const b of w) {
    const tp = (b.h + b.l + b.c) / 3;
    pv += tp * b.v;
    vv += b.v;
  }
  return vv ? pv / vv : null;
}

/** 布林带（末端值 + 带宽，带宽用于衡量压缩程度） */
function bollinger(closes, n = 20, k = 2) {
  if (closes.length < n) return null;
  const w = closes.slice(-n);
  const mid = w.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - mid) ** 2, 0) / n);
  return { mid, upper: mid + k * sd, lower: mid - k * sd, width: (2 * k * sd) / mid };
}

/** 摆动高/低点（5 根窗口的局部极值） */
function pivots(bars, lookback = 120) {
  const w = bars.slice(-lookback);
  const highs = [];
  const lows = [];
  for (let i = 2; i < w.length - 2; i++) {
    const b = w[i];
    if (b.h > w[i - 1].h && b.h > w[i - 2].h && b.h > w[i + 1].h && b.h > w[i + 2].h) highs.push(b.h);
    if (b.l < w[i - 1].l && b.l < w[i - 2].l && b.l < w[i + 1].l && b.l < w[i + 2].l) lows.push(b.l);
  }
  return { highs, lows };
}

module.exports = { sma, emaSeries, rsi, macd, adx, vwap, bollinger, pivots };