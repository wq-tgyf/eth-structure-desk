'use strict';
const ta = require('./ta');
const Risk = require('../public/risk');
const DURATIONS = { m15: 15 * 60000, h1: 3600000, h4: 4 * 3600000, d1: 86400000 };

function toBars(rows) {
  return (Array.isArray(rows) ? rows : []).filter(Array.isArray).map(r => ({
    t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5], confirmed: r[8] === '1',
  })).filter(b => [b.t, b.o, b.h, b.l, b.c, b.v].every(Number.isFinite) && b.t > 0 &&
    Math.min(b.o, b.h, b.l, b.c) > 0 && b.v >= 0 && b.h >= Math.max(b.o, b.c, b.l) && b.l <= Math.min(b.o, b.c))
    .sort((a, b) => a.t - b.t);
}
const closed = (bars, key, now) => bars.filter(b => b.confirmed === true && b.t + DURATIONS[key] <= now);

function metrics(bars) {
  const c = bars.map(b => b.c);
  const a = ta.adx(bars);
  const m = ta.macd(c);
  const prev = ta.macd(c.slice(0, -1));
  const prev2 = ta.macd(c.slice(0, -2));
  const direction = a && Number.isFinite(a.pdi) && Number.isFinite(a.ndi) && Math.abs(a.pdi - a.ndi) > 2
    ? a.pdi > a.ndi ? 'up' : 'down' : 'unclear';
  const bb = ta.bollinger(c);
  const before = ta.bollinger(c.slice(0, -5));
  return { direction, adx: a && Number.isFinite(a.adx) ? a.adx : null, macd: m, prev, prev2,
    contracting: !!(bb && before && before.width > 0 && bb.width < before.width * 0.8),
    closedAt: bars.length ? bars[bars.length - 1].t : null, count: bars.length };
}

function buildReview({ instrument = 'ETH-USDT', now = Date.now(), px, quoteTs, bars, plans }) {
  const confirmed = {}, frames = {}, issues = [];
  const ageMs = Number.isFinite(quoteTs) ? now - quoteTs : null;
  if (!(px > 0) || !Number.isFinite(px)) issues.push('行情价格无效');
  if (ageMs === null || ageMs > 30000 || ageMs < -5000) issues.push('交易所报价时间缺失、过期或异常');
  for (const key of Object.keys(DURATIONS)) {
    const all = bars[key] || [];
    const b = closed(all, key, now);
    confirmed[key] = b;
    const last = b[b.length - 1];
    const endAt = last ? last.t + DURATIONS[key] : null;
    const window = b.slice(-60);
    const gaps = window.slice(1).some((x, i) => x.t - window[i].t !== DURATIONS[key]);
    const ready = b.length >= 60 && endAt !== null && now - endAt <= DURATIONS[key] + 120000 && !gaps;
    frames[key] = { count: b.length, lastClosedAt: endAt, forming: all.some(x => !x.confirmed), ready, gaps };
    if (key !== 'd1' && !ready) issues.push(`${key === 'h1' ? '1H' : key === 'h4' ? '4H' : '15m'} 已收盘数据不足、缺根或过期`);
  }
  const h1 = metrics(confirmed.h1), h4 = metrics(confirmed.h4), d1 = metrics(confirmed.d1);
  const agree = h1.direction === h4.direction && h1.direction !== 'unclear';
  const bias = agree ? h1.direction : 'unclear';
  const strong = agree && h1.adx >= 25 && h4.adx >= 25;
  const regime = { bias, label: agree ? `${strong ? '趋势' : '方向'}偏${bias === 'up' ? '上' : '下'}` : '周期分歧 / 方向不明',
    basis: '已收盘 1H / 4H；日线只作背景', contraction: h1.contracting, heuristic: true };
  const ready = issues.length === 0;
  const reviewPlans = {};
  for (const p of plans) {
    const isLong = p.side === 'long';
    const directionOK = bias === (isLong ? 'up' : 'down');
    const a = confirmed.m15.slice(-2);
    const anchor = p.id === 'A' ? p.entryLow / 0.997 : p.entryLow;
    const twoCloses = a.length === 2 && a.every(b => isLong ? b.c > anchor : b.c < anchor);
    const h = h1.macd, prev = h1.prev, prev2 = h1.prev2;
    const momentum = !!(h && prev && prev2 && (isLong
      ? h.hist > prev.hist && prev.hist > prev2.hist
      : h.hist < prev.hist && prev.hist < prev2.hist));
    const four = confirmed.h4[confirmed.h4.length - 1];
    const avg = confirmed.h4.slice(-5, -1);
    const volume = avg.length === 4 ? avg.reduce((s, b) => s + b.v, 0) / 4 : null;
    const structure = p.id === 'A'
      ? confirmed.h1.slice(-2).some(b => b.h >= p.entryLow && b.c <= p.entryHigh)
      : !!(four && (isLong ? four.c > p.entryLow && volume > 0 && four.v > volume : four.c < p.entryLow));
    const inZone = p.id === 'A' ? px >= p.entryLow && px <= p.entryHigh
      : px > 0 && Math.abs(px / p.entryLow - 1) <= 0.003 && (isLong ? px >= p.entryLow : px <= p.entryLow);
    const cost = Risk.size(p, { equity: 10000 });
    const checks = [
      { text: '已收盘 1H / 4H 同向', ok: directionOK },
      { text: '连续两根已收盘 15m 位于触发线外', ok: twoCloses },
      { text: '已收盘 1H MACD 柱连续两次向方案方向变化', ok: momentum },
      { text: p.id === 'A' ? '近期已收盘 1H 测试过入场区' : isLong ? '已收盘 4H 突破并放量' : '已收盘 4H 跌破触发线', ok: structure },
      { text: '现价在允许入场区，未追离', ok: inZone },
    ];
    reviewPlans[p.id] = { met: ready && checks.every(c => c.ok), checks, netRR: cost.netRR,
      costPass: cost.valid && cost.meetsRR, basis: '只用已收盘 K 线确认；不代表策略有效',
      validUntil: Math.min(now + 30 * 60000, frames.h1.lastClosedAt ? frames.h1.lastClosedAt + DURATIONS.h1 : now + 30 * 60000) };
  }
  const up = [], down = [], conflicts = [];
  for (const [name, m] of [['1H', h1], ['4H', h4]]) {
    if (m.direction === 'up') up.push(`${name} +DI 高于 −DI`);
    if (m.direction === 'down') down.push(`${name} −DI 高于 +DI`);
    if (m.macd) (m.macd.macd >= 0 ? up : down).push(`${name} MACD 线在零轴${m.macd.macd >= 0 ? '上' : '下'}方`);
  }
  if (!agree) conflicts.push('1H 与 4H 尚未形成一致方向');
  if (h1.macd && h1.prev && h1.macd.hist > h1.prev.hist && h1.macd.macd < 0) conflicts.push('1H 下跌动能缓和，但 MACD 线仍在零轴下方');
  if (bias !== 'unclear' && d1.direction !== 'unclear' && d1.direction !== bias) conflicts.push('日线背景与日内方向不同，不能用日线替代入场确认');
  return {
    mode: 'research', liveEligible: false, edge: 'unverified',
    quality: { ready, issues, quoteAt: quoteTs || null, ageMs, frames, source: `OKX ${instrument} 现货；合约数据仅作背景` },
    regime, plans: reviewPlans, evidence: { up, down, conflicts,
      missing: ['未接入 CVD / 逐笔订单流', '未接入清算与盘口热力图', '未接入宏观事件日历', '未接入账户实盘风险与交易所下单规格'] },
    policy: { ...Risk.DEFAULTS, limits: Risk.LIMITS, defaultLeverage: false, planMinutes: 30 },
  };
}

function decision(review, plans, px) {
  if (!review.quality.ready) return { state: 'wait', label: '数据待核验', tone: 'wait', headline: '核心数据不完整，暂停预案确认',
    sub: review.quality.issues.join('；'), todo: '等报价和已收盘 K 线恢复；已有持仓仍按原定止损管理。', gap: null };
  const side = review.regime.bias === 'up' ? 'long' : review.regime.bias === 'down' ? 'short' : null;
  const candidate = plans.filter(p => p.side === side).sort((a, b) => Math.abs(a.entryLow - px) - Math.abs(b.entryLow - px))[0];
  const matched = plans.find(p => review.plans[p.id].met && review.plans[p.id].costPass);
  const gap = candidate ? (candidate.entryLow / px - 1) * 100 : null;
  if (matched) return { state: 'research', label: '仅研究 / 模拟', tone: 'wait', headline: '条件已满足，仍未通过实盘优势验证',
    sub: `预案 ${matched.id} 的已收盘条件满足；新增规则尚未独立回测。`, todo: '先做成本与账户风险复核，记录模拟预案，不自动下单。', gap };
  return { state: 'armed', label: '研究预案待触发', tone: 'wait', headline: '继续等待，不把触价当作确认',
    sub: `${review.regime.label}；确认依赖已收盘 K 线与扣成本后的空间。当前没有已证实的统计优势。`,
    todo: candidate ? `观察预案 ${candidate.id} 的 ${candidate.entryLow} 附近；先看反向证据，再检查条件。` : '等待清晰结构与充分数据。', gap };
}

module.exports = { DURATIONS, toBars, closed, metrics, buildReview, decision };
