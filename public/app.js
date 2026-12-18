'use strict';

const $ = (s) => document.querySelector(s);
const NF2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const NF1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const NF0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const NF4 = new Intl.NumberFormat('en-US', {minimumFractionDigits: 4, maximumFractionDigits: 4});
const nf = (v, d = deskMarket.digits) => (v == null || !Number.isFinite(Number(v)) ? '—' : (d === 0 ? NF0 : d === 1 ? NF1 : d === 4 ? NF4 : NF2).format(Number(v)));
const signed = (v, d = 2) => {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '—';
  return (n > 0 ? '+' : '') + nf(n, d);
};
const cls = (v) => (v == null ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
const esc = (s) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

const FNG_ZH = { extreme_fear: '极度恐惧', fear: '恐惧', neutral: '中性', greed: '贪婪', extreme_greed: '极度贪婪' };

let data = null;
let latestQuote = null;
let lastPrice = null;
let flashTimer = null;
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* 读屏只播“变化”，不播每 5 秒一次的轮询。视觉上的告警条已 aria-hidden，
   真正的播报统一走这个隐藏状态区，避免同一句话被重复读。 */
let announceTimer = null;
let verdictKey = null;

function announce(msg) {
  const el = $('#live');
  if (!el || !msg) return;
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    el.textContent = '';
    requestAnimationFrame(() => {
      el.textContent = msg;
    });
  }, 60);
}

/** 同一段文字不重写 DOM：每 5 秒重建一遍会让读屏器和文本选区都失稳 */
function setText(el, val) {
  if (el && el.textContent !== String(val)) el.textContent = val;
}

function renderPrice(v) {
  const el = $('#px');
    el.textContent = nf(v);
    if (lastPrice != null && v !== lastPrice && !reduceMotion) {
      const cls = v > lastPrice ? 'flash-up' : 'flash-down';
      el.classList.remove('flash-up', 'flash-down');
      el.classList.add(cls);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 520);
    }
  lastPrice = v;
}

function applyQuote(quote, latency) {
  const accepted = QuoteState.accept(latestQuote, quote);
  if (!accepted) return false;
  latestQuote = accepted;
  renderPrice(quote.price.last);
  setText($('#chg'), signed(quote.price.changePct) + '%');
  $('#chg').className = 'tape__chg ' + cls(quote.price.changePct);
  setText($('#stamp'), new Date(quote.source.quoteAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }));
  $('#dot').className = 'dot on';
  setText($('#feedLabel'), '报价在线');
  if (latency !== undefined) setText($('#latency'), `${Math.round(latency)} ms`);
  setText($('#dayHigh'), nf(quote.price.high24h));
  setText($('#dayLow'), nf(quote.price.low24h));
  setText($('#dayVolume'), `${nf(quote.price.volUsd24h, 1)} M`);
  document.title = `${nf(quote.price.last)} · ${deskMarket.symbol} 结构台`;
  if (window.MarketChart) MarketChart.quote(quote);
  if (data && latency !== undefined) renderLadder(data);
  return true;
}

let quoting = false;
async function pollQuote() {
  if (quoting || document.hidden) return;
  quoting = true;
  const started = performance.now();
  try {
    const response = await fetch(`/api/quote?symbol=${deskMarket.symbol}`, { cache: 'no-store', signal: AbortSignal.timeout(6500) });
    const quote = await response.json();
    if (quote.source?.instrument !== deskMarket.instrument) throw new Error('报价交易对不符');
    if (!applyQuote(quote, performance.now() - started)) throw new Error('报价时间或内容无效');
  } catch {
    setText($('#feedLabel'), '报价重连中');
    $('#dot').className = 'dot off';
  } finally { quoting = false; }
}

/* ────────────────────────── 轮询 ────────────────────────── */
let lastOkAt = null;
let polling = false;

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const res = await fetch(`/api/snapshot?symbol=${deskMarket.symbol}`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const d = await res.json();
    if (d.ok && d.source?.instrument !== deskMarket.instrument) throw new Error('行情交易对不符');
    if (!d.ok) {
      banner(d.errors || ['上游不可用'], true);
      live(false);
      setStale(true);
      return;
    }
    if (data && d.source && data.source && d.source.quoteAt < data.source.quoteAt) return;
    data = d;
    lastOkAt = d.source && Number.isFinite(d.source.quoteAt) ? d.source.quoteAt : null;
    hideSkeleton();
    const coreReady = isFreshReview(d);
    setStale(!coreReady);
    render(d);
    live(coreReady, lastOkAt, coreReady ? '' : '数据待核验');
    banner(d.errors, false);
  } catch (err) {
    // 不要把 "Failed to fetch" 丢给用户；细节留在控制台
    console.warn('[eth-dashboard] snapshot failed:', err && err.message);
    live(false, null, '连接中断');
    setStale(true);
  } finally {
    polling = false;
  }
}

/**
 * 断线降级：保留屏幕上的数字（用户还在读），但整页变哑并挂出「已过期 · 暂停判读」。
 * 只是变灰不够——交易场景需要一句明确的话。
 */
function setStale(on) {
  const main = $('#main');
  if (main) main.classList.toggle('is-stale', on);
  MarketChart.setStale(on);
  if (on && outlookSource === 'live') renderOutlook();
  if (on) {
    $('#v-checks').replaceChildren();
    setText($('#v-headline'), '暂停判读');
    setText($('#v-label'), '数据待核验');
    setText($('#v-sub'), '等待报价和已收盘 K 线恢复');
    setText($('#v-todo'), data?.review?.quality?.issues?.join('，') || '');
  }
  const bar = $('#stale');
  if (!bar) return;
  bar.hidden = !on;
  const meta = $('#staleMeta');
  if (meta) {
    meta.innerHTML = lastOkAt
      ? `最后更新 <b>${new Date(lastOkAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</b> · 暂停判读，等待重连`
      : '还没有成功拉取过数据 · 暂停判读，等待重连';
    meta.title = meta.textContent;
  }
  document.body.classList.toggle('is-stale', on);
  syncNoticeStack();
}

function live(on, ts, msg) {
  setText($('#structureStamp'), on && ts ? new Date(ts).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : msg || '连接中断');
  $('#structureStatus').classList.toggle('is-pending', !on);
}

let bannerMsg = '';

function banner(errors, fatal) {
  const el = $('#banner');
  const msg = !errors || !errors.length
    ? ''
    : fatal
      ? `实时数据暂不可用：${errors.join(' / ')}${data ? '　当前显示上次成功的数据' : '　正在等待重试'}`
      : `${errors.length} 项背景数据待更新，详情见「多空证据与数据完整性」`;
  el.title = fatal ? msg : (errors || []).join(' / ');
  if (msg === bannerMsg) {
    syncNoticeStack();
    return;
  }
  bannerMsg = msg;
  el.hidden = !msg;
  el.textContent = msg;
  if (fatal) el.dataset.fatal = '1';
  else delete el.dataset.fatal;
  syncNoticeStack();
}

function syncNoticeStack() {
  const stack = $('#noticeStack');
  const stale = $('#stale');
  const background = $('#banner');
  if (stack && stale && background) {
    stack.classList.toggle('notice-stack--combined', !stale.hidden && !background.hidden);
  }
}

/* ────────────────────────── 图表颜色（暖色石墨主题） ────────────────────────── */
const CHART_FALLBACK = Object.freeze({
  ink: '#f5f5f7',
  ink2: '#c7c7cc',
  ink3: '#a8a8b0',
  line: 'rgba(255,255,255,0.09)',
  grid: 'rgba(255,255,255,0.06)',
  bull: '#5fc39b',
  bear: '#e8837b',
  wait: '#e0b264',
  onLight: '#241a0c',
  surface: '#1a1a1d',
});

/* 每次重绘读取 CSS 变量；主题或涨跌偏好变化后无需重建图表。 */
function chartTheme() {
  const css = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
  const readVar = (name, fallback) => {
    const value = css ? css.getPropertyValue(name).trim() : '';
    return value || fallback;
  };
  return {
    ink: readVar('--ink', CHART_FALLBACK.ink),
    ink2: readVar('--ink-2', CHART_FALLBACK.ink2),
    ink3: readVar('--ink-3', CHART_FALLBACK.ink3),
    line: readVar('--line', CHART_FALLBACK.line),
    grid: readVar('--chart-grid', CHART_FALLBACK.grid),
    bull: readVar('--bull', CHART_FALLBACK.bull),
    bear: readVar('--bear', CHART_FALLBACK.bear),
    wait: readVar('--wait', CHART_FALLBACK.wait),
    onLight: readVar('--accent-ink', CHART_FALLBACK.onLight),
    surface: readVar('--surface', CHART_FALLBACK.surface),
  };
}

/* 关键位与成交量需要低透明度；把主题色统一转成 rgba，无法解析时退回原色。 */
function chartAlpha(color, alpha) {
  const value = String(color).trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgb) {
    const parts = rgb[1].replace(/[\/,]/g, ' ').split(/\s+/).filter(Boolean);
    if (parts.length >= 3) {
      const [r, g, b] = parts.map(Number);
      if ([r, g, b].every(Number.isFinite)) return `rgba(${r},${g},${b},${alpha})`;
    }
  }
  return value;
}

/* 红涨绿跌是用户偏好；支撑/阻力等语义色不随它反转。 */
function chartTrend(theme) {
  const reverse = document.body && document.body.dataset.upcolor === 'red';
  return { up: reverse ? theme.bear : theme.bull, down: reverse ? theme.bull : theme.bear };
}

/* 仅重绘颜色，不重新取数；Lightweight Charts 由 market-chart.js 自行观察。 */
function watchChartTheme() {
  if (typeof MutationObserver !== 'function') return;
  const repaint = () => {
    drawSpark();
    if (!window.LightweightCharts) drawMini();
    if (data) renderBoxPanel(data);
  };
  const observer = new MutationObserver(repaint);
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-upcolor', 'data-theme'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
watchChartTheme();

/* ────────────────────────── 决策卡内紧凑 K 线 ────────────────────────── */

function drawMini() {
  if (window.MarketChart && MarketChart.render(data)) return;
  const cv = $('#mini');
  if (!cv || !data) return;
  const rect = cv.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 60 || H < 30) return;

  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const bars = (data.ohlc1h || []).slice(-44);
  if (bars.length < 2) return;
  const px = data.price.last;
  const theme = chartTheme();
  const trend = chartTrend(theme);

  const padR = 72;
  const padT = 5;
  const padB = 5;
  const hi = Math.max(...bars.map((b) => b.h), px) * 1.0015;
  const lo = Math.min(...bars.map((b) => b.l), px) * 0.9985;
  const span = hi - lo || 1;
  const y = (v) => padT + ((hi - v) / span) * (H - padT - padB);

  const plotW = W - padR - 8;
  const step = plotW / bars.length;
  const cw = Math.max(1, Math.min(step * 0.66, 4.5));
  const xc = (i) => 4 + step * (i + 0.5);

  // 关键位：只画共振位，避免 5 条虚线把 K 线压住
  for (const l of data.levels) {
    if (!l.key || l.price < lo || l.price > hi) continue;
    const yy = y(l.price);
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = chartAlpha(theme.wait, 0.42);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, yy + 0.5);
    ctx.lineTo(W - padR, yy + 0.5);
    ctx.stroke();
    ctx.restore();
  }

  // K 线
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const rising = b.c >= b.o;
    const col = rising ? trend.up : trend.down;
    const cx = xc(i);
    ctx.strokeStyle = chartAlpha(col, 0.9);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, y(b.h));
    ctx.lineTo(cx, y(b.l));
    ctx.stroke();
    const yO = y(b.o);
    const yC = y(b.c);
    ctx.fillStyle = chartAlpha(col, 0.9);
    ctx.fillRect(cx - cw / 2, Math.min(yO, yC), cw, Math.max(1, Math.abs(yC - yO)));
  }

  // 现价线 + 右轴标签
  const yy = y(px);
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = chartAlpha(theme.ink2, 0.42);
  ctx.beginPath();
  ctx.moveTo(0, yy + 0.5);
  ctx.lineTo(W - padR, yy + 0.5);
  ctx.stroke();
  ctx.restore();

  ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
  const tag = nf(px, 2);
  const tw = ctx.measureText(tag).width;
  const tagW = Math.min(tw + 12, padR - 12);
  ctx.fillStyle = theme.ink;
  ctx.fillRect(W - padR + 4, yy - 7.5, tagW, 15);
  ctx.fillStyle = theme.onLight;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(tag, W - padR + 9, yy + 0.5);
  ctx.textBaseline = 'alphabetic';

  // 区间极值：小灰字
  ctx.font = '9px "Cascadia Mono", Consolas, monospace';
  ctx.fillStyle = theme.ink3;
  ctx.fillText(nf(hi, 0), W - padR + 6, padT + 7);
  ctx.fillText(nf(lo, 0), W - padR + 6, H - padB - 1);
}

/* ────────────────────────── 总渲染 ────────────────────────── */
function render(d) {
  const p = d.price;
  applyQuote({ ok: true, source: d.source, price: p });
  const fngLabel = d.market.fng
    ? `${d.market.fng.value} · ${FNG_ZH[String(d.market.fng.label).toLowerCase().replace(/\s+/g, '_')] || d.market.fng.label}`
    : '—';
  $('#fng').textContent = fngLabel;

  renderPlans(d);
  if (!$('#chartDetail').open) drawMini();
  renderReasons(d);
  drawSpark();
  renderLadder(d);
  renderEtf(d);
  renderTf(d);
  renderStates(d);
  renderBoxPanel(d);
}

// 原帖、截图与实时预案各自保留原来的报价口径。
const postScenarios = [
  {
    id: 'range', name: '区间震荡', band: [1413, 1456],
    text: '1413 守住且反抽未过 1456，按区间震荡观察。4H 收在 1413 下方后，转看下破情景。',
  },
  {
    id: 'up', name: '放量突破', side: 'long', entry: 1437, targets: [1457, 1495],
    text: '放量突破 1437 后，等 1H 站稳，再看 1457 和 1495。收回 1437 下方失效。原帖未给固定止损价。',
  },
  {
    id: 'down', name: '放量跌破', side: 'short', entry: 1413, targets: [1350, 1300],
    text: '放量跌破 1413，等 4H 收盘确认，再看 1350 和 1300。原帖正文未给具体止损价。',
  },
  {
    id: 'test', name: '回踩支撑', side: 'long', entry: 1350, stop: 1300,
    text: '回踩 1350 后观察支撑能否守住，跌破 1300 止损。原帖未列目标。',
  },
  {
    id: 'fade', name: '冲高受阻', side: 'short', entry: 1495, stop: 1541,
    text: '反抽至 1495 附近遇阻时观察空头情景，突破 1541 止损。原帖未列目标。',
  },
  {
    id: 'wick', name: '插针回收', side: 'long', entry: 1285, stop: 1242,
    text: '原帖在 1285 预设左侧多单，跌破 1242 止损。原帖未列目标。',
  },
  {
    id: 'example', name: '图一盈亏区', side: 'short', entry: 1413.51, stop: 1459.80, targets: [1350.40],
    text: '图一的永续合约空头示例。入场 1413.51，止损 1459.80，目标 1350.40。按图中价差计算，未扣成本。',
  },
];

function postOutlook() {
  return {
    source: '历史原帖 · 永续合约点位，叠加在现货图',
    story: '原帖提到，反抽 1500 受阻后跌破 1456，重点看 1413。守住则看 1413–1456 震荡，失守再看下方支撑。',
    resistance: [1437, 1457, 1495], support: [1413, 1350, 1300], ceiling: 1437, floor: 1413,
    scenarios: postScenarios,
  };
}

// 仅用于展示分层。保留后台原始价位、预案及确认条件。
function outlookLevels(d) {
  const px = d.price.last;
  const spacing = (d.stats.h1?.atr || 0) * 0.5;
  function select(side) {
    const distance = level => Math.abs(level.price - px);
    const rows = d.levels.filter(level => level.side === side && Number.isFinite(level.price))
      .sort((a, b) => distance(a) - distance(b));
    const chosen = [];
    // 保留最近一组中的高权重点位，完整来源仍在点位阶梯中。
    while (rows.length && chosen.length < 3) {
      const near = rows.shift();
      const cluster = [near];
      while (rows.length && distance(rows[0]) - distance(near) < spacing) cluster.push(rows.shift());
      const strongest = cluster.sort((a, b) => Number(b.key) - Number(a.key) || b.weight - a.weight)[0];
      chosen.push(strongest);
    }
    const primary = chosen.find(item => item.key) || chosen[0];
    return { primary, prices: chosen.map(item => item.price) };
  }
  return { top: select('res'), bottom: select('sup') };
}

function scenarioForPlan(plan, frozen = false) {
  const entry = (plan.entryLow + plan.entryHigh) / 2;
  const range = plan.entryLow === plan.entryHigh ? nf(entry) : `${nf(plan.entryLow)}–${nf(plan.entryHigh)}`;
  const trigger = {
    A: `反弹到 ${range} 后，观察 1H 转弱和 15m 收盘确认`,
    B: `若 4H 收盘跌破 ${range}，观察下方目标`,
    C: `若 4H 放量收在 ${range} 上方，观察上方目标`,
  }[plan.id] || plan.trigger;
  const basis = plan.targetBasis === 'projection' ? '倍数投影' : '目标';
  return {
    id: frozen ? 'locked' : plan.id,
    name: frozen ? `锁定 ${plan.id}` : plan.name,
    side: plan.side, entry, entryLow: plan.entryLow, entryHigh: plan.entryHigh,
    stop: plan.stop, targets: plan.targets, netRR: plan.netRR, validUntil: plan.validUntil,
    text: `${trigger}。${basis} ${plan.targets.map(value => nf(value)).join(' → ')}。止损 ${nf(plan.stop)}。`,
  };
}

function liveOutlook(d) {
  const px = d.price.last;
  const { top, bottom } = outlookLevels(d);
  renderMarketLevels(top, bottom);
  const closed = d.ohlc1h.filter(bar => bar.confirmed && bar.t + 3600000 <= Date.now());
  const last = closed.at(-1);
  const previous = closed.slice(-5, -1);
  const avg = previous.length === 4 ? previous.reduce((sum, bar) => sum + bar.v, 0) / 4 : 0;
  const volume = avg > 0 && Number.isFinite(last?.v) ? `，量为前 4 根均量的 ${nf(last.v / avg)} 倍` : '';
  const movement = last ? `上一小时${last.c > last.o ? '收涨' : last.c < last.o ? '收跌' : '收平'}至 ${nf(last.c)}${volume}。` : '';
  const recent = closed.slice(-24);
  const high = Math.max(...recent.map(bar => bar.h));
  const low = Math.min(...recent.map(bar => bar.l));
  let context = '';
  if (recent.length === 24 && last) {
    const highIndex = recent.findIndex(bar => bar.h === high);
    const lowIndex = recent.findIndex(bar => bar.l === low);
    context = highIndex > lowIndex
      ? `过去 24 小时，${deskMarket.symbol} 从 ${nf(low)} 反弹至 ${nf(high)}，${px < high ? '随后回落' : '现价已越过前高'}。`
      : `过去 24 小时，${deskMarket.symbol} 从 ${nf(high)} 下探至 ${nf(low)}，${px > low ? '随后回升' : '现价已低于前低'}。`;
    if (highIndex === lowIndex) context = `过去 24 小时，${deskMarket.symbol} 波动区间为 ${nf(low)}–${nf(high)}。`;
  }
  const floor = bottom.primary?.price, ceiling = top.primary?.price;
  const scenarios = [];
  const active = window.BoxTheory?.detect(closed.slice(-140)).active;
  const inBox = active && px >= active.low && px <= active.top;
  if (inBox) {
    scenarios.push({
      id: 'range', name: '箱内震荡', band: [active.low, active.top],
      text: `1H 箱体下沿 ${nf(active.low)}，上沿 ${nf(active.top)}。收盘离开箱体后，重新评估震荡情景。`,
    });
  } else if (floor && ceiling) {
    scenarios.push({
      id: 'range', name: '区间观察', band: [floor, ceiling], tentative: true,
      text: `关注 ${nf(floor)} 和 ${nf(ceiling)}。1H 尚无覆盖现价的已确认箱体，先观察边界反应。`,
    });
  }
  const livePlans = currentPlans.map(plan => scenarioForPlan(plan));
  scenarios.push(...livePlans);
  if (floor && ceiling) {
    scenarios.push({
      id: 'rebound', name: '支撑反弹', via: floor, destination: ceiling,
      text: `若回踩 ${nf(floor)} 后收回支撑上方，观察能否反弹至 ${nf(ceiling)}。收盘失守支撑则取消该情景。`,
    }, {
      id: 'reject', name: '压力回落', via: ceiling, destination: floor,
      text: `若反抽 ${nf(ceiling)} 受阻，观察下方 ${nf(floor)}。收盘站上压力则取消该情景。`,
    });
    const outer = d.levels.map(item => item.price).filter(v => v > ceiling).sort((a,b) => a-b)[0];
    if (outer) scenarios.push({
      id: 'falseBreak', name: '假突破', via: outer, returnLevel: ceiling, destination: floor,
      text: `若上试 ${nf(outer)} 后重新收回 ${nf(ceiling)} 下方，观察回落至 ${nf(floor)} 的可能。站稳压力上方则取消。`,
    });
  }
  const locked = deskPlanState.locked && deskPlanState.snapshot;
  if (locked && Array.isArray(locked.targets)) scenarios.push(scenarioForPlan(locked, true));
  const position = floor && ceiling
    ? (px - floor <= ceiling - px
      ? `现价 ${nf(px)} 更靠近支撑，先看 ${nf(floor)} 能否守住。`
      : `现价 ${nf(px)} 更靠近压力，先看能否站上 ${nf(ceiling)}。`) : '';
  return {
    source: `${deskMarket.symbol} / USDT 现货 · ${clock(d.source.quoteAt)} 快照`, story: position + context + movement,
    resistance: top.prices, support: bottom.prices, floor, ceiling, scenarios,
  };
}

let outlookSource = 'live';
let chartMode = 'structure';
let outlookChoice = 'range';
const modeNames = { structure: '结构分析', projection: '行情推演', risk: '多空预案' };

function briefTitle(quoteAt) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(quoteAt);
  const part = key => parts.find(item => item.type === key).value;
  const hour = Number(part('hour'));
  const period = hour < 6 ? '凌晨' : hour < 11 ? '早间' : hour < 14 ? '午间' : hour < 18 ? '午后' : '晚间';
  return `${part('month')}.${part('day')} ${period}行情观点`;
}

// 正文独立于当前图层。止损、确认周期与目标沿用现货预案，不套用原帖数字。
function liveBrief(view) {
  const price = value => `<b>${nf(value)}</b>`;
  const lines = [];
  const line = (id, title, body) => {
    lines.push(`<button type="button" data-brief="${id}"><strong>${title}</strong>${body}</button>`);
  };
  const planLine = (id, title, condition) => {
    const plan = currentPlans.find(item => item.id === id);
    if (!plan || planStatus(plan, data) === 'expired') return;
    const targets = plan.targets.filter(Number.isFinite).map(price);
    const direction = plan.side === 'long' ? '向上看' : '向下看';
    const basis = plan.targetBasis === 'projection' ? '按风险倍数推算，目标为' : direction;
    const goal = targets.length ? `${basis} ${targets.join('、')}` : '目标待定';
    const stop = Number.isFinite(plan.stop) ? `止损 ${price(plan.stop)}` : '止损待定';
    line(id, title, `${condition(plan)}，${goal}。${stop}。`);
  };
  planLine('C', '突破看多', p => `若 4 小时收在 ${price(p.entryLow)} 上方，且成交量超过前 4 根均量`);
  planLine('B', '跌破看空', p => `若 4 小时收盘跌破 ${price(p.entryLow)}`);
  if (view.scenarios.some(item => item.id === 'rebound')) {
    line('rebound', '回踩支撑', `回踩 ${price(view.floor)} 后若收回该位上方，先看 ${price(view.ceiling)}。收盘失守支撑，反弹思路失效。`);
  }
  planLine('A', '反弹遇阻', p => `若反抽 ${price(p.entryLow)}–${price(p.entryHigh)}，1 小时转弱且 15 分钟收盘确认`);
  const trap = view.scenarios.find(item => item.id === 'falseBreak');
  if (trap) {
    line('falseBreak', '假突破', `上探 ${price(trap.via)} 后若收回 ${price(trap.returnLevel)} 下方，留意回落至 ${price(trap.destination)}。站稳压力上方则失效。`);
  }
  const range = view.scenarios.find(item => item.id === 'range');
  if (range && !range.tentative) {
    line('range', '箱体震荡', `1 小时仍在 ${price(range.band[0])}–${price(range.band[1])} 箱体内，收盘越过边界后重新判断。`);
  }
  return lines.join('');
}

function renderBrief(view, post, selected) {
  // 断线时展示明确标注的历史文字，不把历史价位传给实时图表。
  if (!view && deskMarket.symbol !== 'ETH') {
    setText($('#briefTitle'), deskMarket.symbol + ' 行情观点');
    setText($('#outlookSource'), deskMarket.symbol + ' / USDT 现货');
    setText($('#outlookStory'), '等待最新报价和已收盘 K 线。');
    for (const id of ['#outlookChoices', '#outlookLevels', '#outlookThesis']) $(id).replaceChildren();
    return;
  }
  const historical = post || !view;
  const article = historical ? postOutlook() : view;
  setText($('#briefTitle'), historical ? '12.18 午间行情观点' : briefTitle(data.source.quoteAt));
  setText($('#outlookSource'), post ? article.source :
    !view ? '实时观点暂停 · 以下为 12.18 历史原帖，非当前行情' : view.source + ' · 北京时间');
  setText($('#outlookStory'), article.story);
  $('#postBrief').hidden = !historical;
  setHtmlIf($('#outlookChoices'), historical ? '' : liveBrief(view));
  const levels = (label, prices, type, main) => {
    const cells = prices.map(p => `<b class="${p === main ? 'principal' : ''}">${historical ? p : nf(p)}</b>`);
    return `<div class="${type}"><span>${label}</span>${cells.join('') || '—'}</div>`;
  };
  setHtmlIf($('#outlookLevels'), levels('上方压力', article.resistance, 'ceiling', article.ceiling)
    + levels('下方支撑', article.support, 'floor', article.floor));
  for (const button of document.querySelectorAll('#outlook [data-brief]')) {
    const focused = chartMode !== 'structure' && selected?.id === button.dataset.brief;
    button.setAttribute('aria-pressed', String(focused));
  }
  const thesis = $('#outlookThesis');
  if (chartMode === 'risk' && selected) {
    setText(thesis, selected.validUntil <= Date.now() ? '所选点位已过期，请切换至最新预案。'
      : (selected.id === 'locked' ? '锁定快照 · ' : '盈亏图 · ') + selected.text);
  } else if (historical) {
    setText(thesis, '以上为原帖观点。点击任一条，在图上查看对应情景。');
  } else if (chartMode === 'projection' && selected && !document.querySelector('#outlookChoices [aria-pressed="true"]')) {
    setText(thesis, selected.text);
  } else {
    setText(thesis, '以上为条件推演。点击正文看图，完整确认条件和扣费后盈亏比见预案。');
  }
}

function renderOutlook() {
  const post = outlookSource === 'post';
  const active = post || (data && isFreshReview(data) && !$('#main').classList.contains('is-stale'));
  const view = active ? (post ? postOutlook() : liveOutlook(data)) : null;
  if (post && data) {
    const { top, bottom } = outlookLevels(data);
    renderMarketLevels(top, bottom);
  }
  const scenarios = (view?.scenarios || []).filter(item => {
    if (chartMode === 'risk') return Number.isFinite(item.stop) && item.targets?.length;
    return item.id !== 'example' && item.id !== 'locked';
  });
  const selected = scenarios.find(item => item.id === outlookChoice) || scenarios[0];
  renderBrief(view, post, selected);
  const bar = $('#sceneBar');
  bar.hidden = chartMode === 'structure' || !selected;
  const key = JSON.stringify([chartMode, outlookSource, scenarios.map(item => [item.id, item.name])]);
  if (bar.dataset.key !== key) {
    bar.innerHTML = scenarios.map(item => `<button type="button" data-scene="${esc(item.id)}">${esc(item.name)}</button>`).join('');
    bar.dataset.key = key;
  }
  for (const button of bar.children) button.setAttribute('aria-pressed', String(button.dataset.scene === selected?.id));
  const verdict = $('#verdict');
  verdict.hidden = post;
  if (!post && active && currentPlans.length) {
    const plan = currentPlans.find(item => item.id === selected?.id) || currentSelectedPlan;
    renderVerdict(data, plan, planStatus(plan, data));
    if (selected?.id === 'locked') verdict.hidden = true;
  }
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === chartMode));
  }
  for (const button of document.querySelectorAll('.source-options button')) {
    button.setAttribute('aria-pressed', String(button.dataset.source === outlookSource));
  }
  MarketChart.outlook(view ? { ...view, selected, post, mode: chartMode, title: modeNames[chartMode] } : null);
}

function changeMode(mode, choice) {
  chartMode = mode;
  outlookChoice = choice || (mode === 'risk' ? (deskPlanState.locked ? 'locked' : deskPlanState.id) : 'range');
  $('#chartDetail').open = true;
  renderOutlook();
  MarketChart.showOutlook();
}

$('.market-stage').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.mode) changeMode(button.dataset.mode);
  if (button.dataset.source) {
    outlookSource = button.dataset.source;
    changeMode(chartMode);
  }
  if (button.dataset.brief) {
    if (button.closest('#postBrief')) outlookSource = 'post';
    changeMode('projection', button.dataset.brief);
    if (matchMedia('(max-width: 939px)').matches) $('#chartDetail').scrollIntoView({ block: 'start' });
    return;
  }
  if (button.dataset.scene) {
    changeMode(chartMode === 'structure' ? 'projection' : chartMode, button.dataset.scene);
    if (button.closest('#outlook') && matchMedia('(max-width: 939px)').matches) {
      $('#chartDetail').scrollIntoView({ block: 'start' });
    }
  }
});

document.addEventListener('pointerdown', event => {
  const menu = $('.chart-options');
  if (!menu.contains(event.target)) menu.open = false;
});
$('.chart-options').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary').focus();
  }
});

function renderMarketLevels(top, bottom) {
  for (const [selector, level] of [['#marketResistance', top.primary], ['#marketSupport', bottom.primary]]) {
    const node = $(selector);
    setText(node, level ? nf(level.price) : '—');
    node.title = (level?.sources || []).join(' / ');
  }
}

function renderVerdict(d, plan, status) {
  const bias = d.review.regime.bias;
  const direction = { up: '日内偏多', down: '日内偏空' }[bias] || '日内分歧';
  const ready = isFreshReview(d) && !document.body.classList.contains('is-stale');
  const checks = plan?.confirmation?.checks || [];
  const pending = checks.filter(check => !check.ok);
  const headline = ready ? direction : '暂停判读';
  const label = { observe: '进入观察区', waiting: '等待确认', confirmed: '条件已满足', expired: '点位已到期', unknown: '数据待核验' };
  const state = ready && plan ? label[status] : '数据待核验';
  setText($('#v-headline'), headline);
  setText($('#v-label'), state);
  let summary = '等待报价和已收盘 K 线恢复';
  let next = d.review.quality.issues.join('，');
  if (ready && plan) {
    summary = `${deskPlanState.locked ? "最新" : ""}预案 ${plan.id} · ${plan.name}　已满足 ${checks.length - pending.length}/${checks.length} 项`;
    const cost = !Number.isFinite(plan.netRR) ? '请检查测算参数' : plan.netRR < 2 ? '首目标净盈亏比未达 2:1' : '';
    next = pending.length ? `待确认 · ${pending[0].text}` : '收盘条件已满足，待复核账户风险';
    if (cost) next += '。' + cost;
    if (status === 'expired') next = '点位已到期，请对照最新预案。';
  }
  const structureLabel = { A: '1H 测试入场区', B: '4H 跌破', C: '4H 放量突破' };
  const labels = ['周期同向', '15m 两次收盘', '1H 动能', structureLabel[plan?.id], '现价在区间内'];
  setHtmlIf($('#v-checks'), !ready || status === 'expired' ? '' : checks.map((check, index) => {
    const state = check.ok ? '已满足' : '待确认';
    return `<li class="${check.ok ? 'met' : 'pending'}" title="${esc(check.text)}">
      <span aria-hidden="true">${check.ok ? '✓' : '○'}</span><span class="sr-only">${state}，</span>${esc(labels[index] || check.text)}
    </li>`;
  }).join(''));
  setText($('#v-sub'), summary);
  setText($('#v-todo'), next);
  const key = `${headline} · ${state}`;
  if (key !== verdictKey && verdictKey) announce(key);
  verdictKey = key;
}

let currentPlans = [];
const DESK_PLAN_KEY = deskMarket.key('ethDeskPlanV1');
const PLAN_EVENT_KEY = deskMarket.key('ethDeskPlanEventsV1');
let deskPlanState = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(DESK_PLAN_KEY) || 'null');
    if (saved && ['A', 'B', 'C'].includes(saved.id)) return saved;
  } catch { /* use the current recommendation */ }
  return { id: null, locked: false, snapshot: null };
})();
let planStates = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(PLAN_EVENT_KEY) || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch { return {}; }
})();
let planStatusBaseline = false;
let hasPlanStatusHistory = Object.keys(planStates).length > 0;
let currentSelectedPlan = null;
const PLAN_NOTIFY_KEY = deskMarket.key('ethDeskPlanNotifyV1');
let planNotificationsEnabled = localStorage.getItem(PLAN_NOTIFY_KEY) === 'true';
let planToastTimer = null;
// 卡片只建一次，之后按字段更新：5 秒一次 innerHTML 重建会丢选区、也会抖动布局
let cardEls = [];
let cardIds = '';

function renderPlans(d) {
  const costInput = PlanReview.costInput();

  const plans = [];
  const views = d.plans.map((p, i) => {
    const id = p.id || String.fromCharCode(65 + i);
    const sideCls = p.side === 'short' ? 'short' : 'long';
    const sideText = p.side === 'short' ? '做空' : '做多';
    const entryMid = (p.entryLow + p.entryHigh) / 2;
    const stopPct = ((p.stop - entryMid) / entryMid) * 100;
    const entryText = p.entryLow === p.entryHigh ? nf(p.entryLow) : `${nf(p.entryLow)} – ${nf(p.entryHigh)}`;
    const tg = p.targets || [];
    const math = TradeRisk.size(p, costInput);
    const tgText = tg.map((target, index) => {
      const targetMath = TradeRisk.size({ ...p, targets: [target] }, costInput);
      return `<div><span>目标 ${index + 1}</span><b>${nf(target)}</b><span>净 ${nf(targetMath.netRR, 1)}R</span></div>`;
    }).join('') || '暂无目标';

    const qty = math.valid ? math.qty : 0;
    let sizeInner = `<span class="muted">${esc(math.errors.join('；'))}</span>`;
    if (qty) {
      sizeInner = `<span>参考 <b>${qty}</b> ${deskMarket.symbol} · 名义 ${nf(math.notional, 0)} USDT${math.cashLimited ? '（已按不加杠杆限制）' : ''}</span>
        <span>预计止损损失 ≈<b>${nf(math.worstLoss)}</b> USDT <em>含预计成本 ${nf(math.estimatedStopCosts)}</em></span>`;
    }

    plans[i] = {
      ...p,
      id,
      side: p.side,
      entry: Number(entryMid.toFixed(deskMarket.digits)),
      stop: p.stop,
      qty,
      range: p.entryLow !== p.entryHigh,
      netRR: math.netRR,
    };

    return {
      i,
      primary: !!p.preferred,
      id,
      sideCls,
      sideText,
      name: p.name,
      entryText,
      stopHtml: `${nf(p.stop)} <span class="muted">${signed(stopPct, 1)}%</span>`,
      tgText,
      rrText: `${nf(math.netRR, 2)} : 1${math.valid && !math.meetsRR ? ' · 未达 2:1' : ''}`,
      sizeInner,
      noteHtml: `触发：<span>${esc(p.trigger)}</span><br />失效条件：<span>${esc(p.invalidate)}</span>${p.targetBasis === 'projection' ? '<br />目标为 R 倍数投影，尚无结构位依据' : ''}`,
    };
  });

  currentPlans = plans;
  updatePlanStatuses(d);
  selectDashboardPlan(d);
  renderSelectedPlanState();
  views.forEach(view => {
    const plan = currentPlans.find(item => item.id === view.id);
    view.selected = plan && plan.id === deskPlanState.id;
    view.locked = !!(view.selected && deskPlanState.locked);
    const lockedExpired = view.selected && deskPlanState.locked && deskPlanState.snapshot &&
      Number.isFinite(deskPlanState.snapshot.validUntil) && Date.now() >= deskPlanState.snapshot.validUntil;
    view.status = lockedExpired ? 'expired' : planStatus(plan, d);
    view.canTake = !!(view.selected && view.status === 'confirmed' && isFreshReview(d) && !lockedExpired);
    view.takeLabel = '复核';
    view.confirmationText = ({ waiting: '等待条件确认', observe: '已进入观察区间', confirmed: '研究条件满足，等待人工复核', expired: '点位已到期，原点位保留', unknown: '数据待核验，状态暂不更新' })[view.status];
    view.watchLabel = view.selected ? (view.locked ? '解除锁定' : '锁定点位') : '关注并锁定';
  });
  paintCards(views);
  $('#plans').dataset.reviewGate = views.some(view => view.selected && view.canTake) ? 'open' : 'closed';
  renderFocusState(d);
  renderOutlook();
  PlanReview.render(d, currentPlans);
}

function planStatus(plan, snapshot) {
  if (!plan || !isFreshReview(snapshot)) return 'unknown';
  if (!Number.isFinite(plan.validUntil) || Date.now() >= plan.validUntil) return 'expired';
  if (plan.confirmation && plan.confirmation.met) return 'confirmed';
  const inside = snapshot.price.last >= plan.entryLow && snapshot.price.last <= plan.entryHigh;
  return inside ? 'observe' : 'waiting';
}

function isFreshReview(snapshot) {
  const quoteAt = snapshot && snapshot.review && snapshot.review.quality && snapshot.review.quality.quoteAt;
  const age = Number.isFinite(quoteAt) ? Date.now() - quoteAt : Infinity;
  return !!(snapshot && snapshot.review && snapshot.review.quality && snapshot.review.quality.ready && age <= 30000 && age >= -5000);
}

function planSnapshot(plan, now = Date.now()) {
  const frames = data && data.review && data.review.quality && data.review.quality.frames || {};
  const sourceTimes = Object.values(frames).map(frame => frame && frame.lastClosedAt).filter(Number.isFinite);
  return {
    id: plan.id,
    name: plan.name,
    tag: plan.tag,
    side: plan.side,
    entryLow: plan.entryLow,
    entryHigh: plan.entryHigh,
    stop: plan.stop,
    targets: [...(plan.targets || [])],
    netRR: plan.netRR,
    validUntil: plan.validUntil,
    status: data ? planStatus(plan, data) : 'unknown',
    lockedAt: now,
    sourceAt: sourceTimes.length ? Math.max(...sourceTimes) : data && data.review && data.review.quality.quoteAt,
  };
}

function persistDeskPlanState() {
  try { localStorage.setItem(DESK_PLAN_KEY, JSON.stringify(deskPlanState)); } catch { /* keep current-page selection */ }
}

function updatePlanStatuses(snapshot) {
  if (!isFreshReview(snapshot) || (document.hidden && !planNotificationsEnabled)) return;
  let changed = false;
  const changedPlanIds = [];
  for (const plan of currentPlans) {
    const status = planStatus(plan, snapshot);
    const previous = planStates[plan.id];
    if (!previous || previous.status !== status) {
      const candleAt = snapshot.review.quality.frames && snapshot.review.quality.frames.m15 && snapshot.review.quality.frames.m15.lastClosedAt;
      const frameTimes = Object.values(snapshot.review.quality.frames || {}).map(frame => frame && frame.lastClosedAt).filter(Number.isFinite);
      const eventAt = frameTimes.length ? Math.max(...frameTimes) : Number.isFinite(candleAt) ? candleAt : snapshot.review.quality.quoteAt;
      planStates[plan.id] = { status, changedAt: planStatusBaseline || hasPlanStatusHistory ? Date.now() : 0, eventAt };
      changed = true;
      if (planStatusBaseline) {
        changedPlanIds.push(plan.id);
        if (status === 'confirmed' && previous) notifyPlanTransition(plan, status, eventAt);
      }
    }
  }
  if (!planStatusBaseline) {
    planStatusBaseline = true;
    hasPlanStatusHistory = true;
    try { localStorage.setItem(PLAN_EVENT_KEY, JSON.stringify(planStates)); } catch { /* status remains visible in this tab */ }
    return;
  }
  if (changed) {
    try { localStorage.setItem(PLAN_EVENT_KEY, JSON.stringify(planStates)); } catch { /* status remains visible in this tab */ }
    for (const id of changedPlanIds) {
      const card = document.querySelector(`.card[data-plan="${id}"]`);
      if (!card || reduceMotion) continue;
      card.classList.remove('card--status-change');
      void card.offsetWidth;
      card.classList.add('card--status-change');
      setTimeout(() => card.classList.remove('card--status-change'), 950);
    }
  }
}

function notifyPlanTransition(plan, status, eventAt) {
  if (status !== 'confirmed' || plan.id !== deskPlanState.id) return;
  if (document.hidden && (!planNotificationsEnabled || !('Notification' in window) || Notification.permission !== 'granted')) return;
  const key = `${plan.id}|${status}|${eventAt}`;
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(deskMarket.key('ethDeskPlanNotifiedV1')) || '[]'); } catch { /* start fresh */ }
  if (seen.includes(key)) return;
  seen = [...seen, key].slice(-80);
  try { localStorage.setItem(deskMarket.key('ethDeskPlanNotifiedV1'), JSON.stringify(seen)); } catch { /* show the in-page notice */ }
  const title = `预案 ${plan.id} 条件已确认`;
  const body = `${plan.name} · ${nf(plan.entryLow)}–${nf(plan.entryHigh)} · 请复核`;
  if (document.hidden) {
    try { new Notification(deskMarket.symbol + " · " + title, { body, tag: deskMarket.key(key) }); } catch { /* browser may block notifications */ }
  } else {
    const toast = $('#planToast');
    toast.textContent = `${title}：${body}`;
    toast.hidden = false;
    clearTimeout(planToastTimer);
    planToastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
  }
}

function renderFocusState(snapshot) {
  const livePlan = currentSelectedPlan;
  const saved = deskPlanState.locked && deskPlanState.snapshot;
  const plan = livePlan || saved;
  const freshState = livePlan ? planStatus(livePlan, snapshot) : 'unknown';
  const lockedExpired = !!(saved && Number.isFinite(saved.validUntil) && Date.now() >= saved.validUntil);
  const rememberedState = plan && planStates[plan.id] && planStates[plan.id].status;
  const state = lockedExpired ? 'expired' : !livePlan ? 'unknown' : freshState === 'unknown' ? (rememberedState || 'unknown') : freshState;
  const labels = { waiting: '等待条件', observe: '进入观察区间', confirmed: '条件已确认', expired: '点位已到期', unknown: '状态暂不可用' };
  const focus = $('#focusState');
  if (!plan) {
    focus.textContent = '等待结构数据';
    focus.dataset.state = 'unknown';
    $('#planPoints').textContent = '';
    return;
  }
  focus.dataset.state = state;
  const lockLabel = deskPlanState.locked ? '已锁定' : '当前关注';
  const expiry = state === 'expired' ? ' · 保留原点位，查看新区间后再切换' : '';
  if (!livePlan) {
    focus.textContent = `已锁定：预案 ${plan.id} · 当前版本暂不可用 · ${lockedExpired ? '点位已到期，保留原点位' : '保留锁定快照'}`;
  } else {
    const stalePrefix = freshState === 'unknown' ? '数据待核验 · 状态保持 · ' : '';
    focus.textContent = `${stalePrefix}${lockLabel}：预案 ${plan.id} · ${labels[state]}${expiry}`;
  }
  const current = livePlan ? planSnapshot(livePlan) : null;
  const points = $('#planPoints');
  const pointsChanged = saved && current && (saved.name !== current.name || saved.tag !== current.tag || saved.side !== current.side ||
    saved.entryLow !== current.entryLow || saved.entryHigh !== current.entryHigh || saved.stop !== current.stop ||
    saved.targets[0] !== current.targets[0] || saved.netRR !== current.netRR);
  if (saved) {
    const row = (title, item) => {
      const range = item.entryLow === item.entryHigh ? nf(item.entryLow) : `${nf(item.entryLow)}–${nf(item.entryHigh)}`;
      return `<div class="point-row"><b>${title}</b><span>区间 ${range}</span><span>止损 ${nf(item.stop)}</span><span>首目标 ${nf(item.targets[0])}</span><span>净盈亏比 ${nf(item.netRR)}:1</span></div>`;
    };
    const lockedAt = saved.lockedAt ? clock(saved.lockedAt) : '';
    const sourceAt = saved.sourceAt ? ` · K 线截止 ${clock(saved.sourceAt)}` : '';
    points.innerHTML = row(`锁定 ${lockedAt}${sourceAt}`, saved) + (pointsChanged ? row('最新点位', current) : '');
  } else {
    points.textContent = '';
  }
  const other = livePlan && currentPlans
    .filter(item => item.id !== plan.id && planStatus(item, snapshot) !== 'expired')
    .filter(item => planStates[item.id] && planStates[item.id].changedAt > (planStates[plan.id] && planStates[plan.id].changedAt || 0))
    .sort((a, b) => planStates[b.id].changedAt - planStates[a.id].changedAt)[0];
  if (other) {
    const statusText = ({ waiting: '等待条件', observe: '进入观察区间', confirmed: '条件已确认', unknown: '数据待核验' })[planStatus(other, snapshot)];
    points.insertAdjacentHTML('beforeend', `<button type="button" class="plan-hint" data-plan-hint="${other.id}">预案 ${other.id} ${statusText} · 查看</button>`);
  }
  const notifyButton = $('#planNotify');
  notifyButton.textContent = planNotificationsEnabled ? '桌面通知已开启' : '开启桌面通知';
  notifyButton.setAttribute('aria-pressed', String(planNotificationsEnabled));
  notifyButton.classList.toggle('btn--on', planNotificationsEnabled);
}

function latestChangedPlan(snapshot) {
  return currentPlans
    .filter(plan => planStatus(plan, snapshot) !== 'expired' && planStates[plan.id] && planStates[plan.id].changedAt > 0)
    .sort((a, b) => (planStates[b.id] && planStates[b.id].changedAt || 0) - (planStates[a.id] && planStates[a.id].changedAt || 0))[0];
}

function selectDashboardPlan(snapshot) {
  const selected = currentPlans.find(plan => plan.id === deskPlanState.id);
  if (deskPlanState.locked && deskPlanState.snapshot) return;
  if (selected && planStatus(selected, snapshot) !== 'expired') return;
  const fallback = latestChangedPlan(snapshot) || currentPlans.find(plan => plan.preferred) || currentPlans[0];
  if (!fallback) return;
  deskPlanState = { id: fallback.id, locked: false, snapshot: null };
  persistDeskPlanState();
}

function renderSelectedPlanState() {
  currentSelectedPlan = currentPlans.find(plan => plan.id === deskPlanState.id) || null;
  if (window.MarketChart) {
    MarketChart.planRange(currentSelectedPlan, deskPlanState.locked ? deskPlanState.snapshot : null);
  }
  if ($('#chartDetail').open) drawMini();
}

const setTextIf = (el, text) => {
  if (el && el.textContent !== text) el.textContent = text;
};
const setHtmlIf = (el, html) => {
  if (el && el.innerHTML !== html) el.innerHTML = html;
};

function cardHtml(v) {
  return `<article class="card ${v.primary ? 'card--primary' : ''}" data-plan="${esc(v.id)}">
        <div class="card__top">
          <h3 class="card__name"><span class="card__id" data-f="id">${esc(v.id)}</span><span data-f="name">${esc(v.name)}</span></h3>
          <span class="card__side card__side--${v.sideCls}" data-f="side">${v.sideText}</span>
        </div>
        <p class="card__confirmation" data-f="confirmation">${v.confirmationText}</p>
        <dl class="card__rows">
          <div class="row"><dt>入场区间</dt><dd data-f="entry">${v.entryText}</dd></div>
          <div class="row"><dt>止损</dt><dd data-f="stop">${v.stopHtml}</dd></div>
          <div class="row"><dt>首目标净盈亏比</dt><dd data-f="rr">${v.rrText}</dd></div>
        </dl>
        <div class="plan-targets" data-f="targets">${v.tgText}</div>
        <details class="card__conditions"><summary>触发、失效与仓位测算</summary>
          <p class="card__note" data-f="note">${v.noteHtml}</p>
          <div class="card__size" data-f="size">${v.sizeInner}</div>
        </details>
        <div class="card__actions"><button type="button" class="card__preview" data-preview="${v.id}">查看盈亏图</button><button type="button" class="card__watch" data-watch="${v.id}">${esc(v.watchLabel)}</button><button type="button" class="card__take" data-i="${v.i}"${v.canTake ? '' : ' hidden'}>${v.takeLabel}</button></div>
      </article>`;
}

function updateCard(el, v) {
  el.classList.toggle('card--primary', v.primary);
  setTextIf(el.querySelector('[data-f="id"]'), v.id);
  setTextIf(el.querySelector('[data-f="name"]'), v.name);
  const side = el.querySelector('[data-f="side"]');
  if (side) {
    const cls = `card__side card__side--${v.sideCls}`;
    if (side.className !== cls) side.className = cls;
    setTextIf(side, v.sideText);
  }
  setTextIf(el.querySelector('[data-f="entry"]'), v.entryText);
  setHtmlIf(el.querySelector('[data-f="stop"]'), v.stopHtml);
  setHtmlIf(el.querySelector('[data-f="targets"]'), v.tgText);
  setTextIf(el.querySelector('[data-f="rr"]'), v.rrText);
  setHtmlIf(el.querySelector('[data-f="size"]'), v.sizeInner);
  setTextIf(el.querySelector('[data-f="confirmation"]'), v.confirmationText);
  setHtmlIf(el.querySelector('[data-f="note"]'), v.noteHtml);
  const take = el.querySelector('.card__take');
  if (take) {
    take.dataset.i = String(v.i);
    take.hidden = !v.canTake;
    setTextIf(take, v.takeLabel);
  }
  const watch = el.querySelector('.card__watch');
  if (watch) {
    watch.dataset.watch = v.id;
    watch.setAttribute('aria-pressed', String(v.selected));
    setTextIf(watch, v.watchLabel);
  }
  el.classList.toggle('card--selected', !!v.selected);
  el.classList.toggle('card--locked', !!v.locked);
}

function paintCards(views) {
  const box = $('#cards');
  const ids = views.map((v) => v.id).join('|');
  if (ids !== cardIds || cardEls.length !== views.length || !cardEls.every((el) => el.isConnected)) {
    box.innerHTML = views.map(cardHtml).join('');
    cardEls = Array.from(box.children);
    cardIds = ids;
  }
  views.forEach((v, i) => updateCard(cardEls[i], v));
}

$('#cards').addEventListener('click', (e) => {
  const preview = e.target.closest('[data-preview]');
  if (preview) {
    outlookSource = 'live';
    changeMode('risk', preview.dataset.preview);
    $('#chartDetail').scrollIntoView({ block: 'start' });
    return;
  }
  const watch = e.target.closest('.card__watch');
  if (watch) {
    const plan = currentPlans.find(item => item.id === watch.dataset.watch);
    if (!plan) return;
    if (plan.id === deskPlanState.id && deskPlanState.locked) {
      deskPlanState = { id: plan.id, locked: false, snapshot: null };
    } else {
      deskPlanState = { id: plan.id, locked: true, snapshot: planSnapshot(plan) };
    }
    persistDeskPlanState();
    outlookSource = 'live';
    chartMode = 'risk';
    outlookChoice = deskPlanState.locked ? 'locked' : plan.id;
    renderPlans(data);
    return;
  }
  const btn = e.target.closest('.card__take');
  if (!btn) return;
  const plan = currentPlans[Number(btn.dataset.i)];
  if (plan) PlanReview.open(plan);
});

$('#plans').addEventListener('click', (e) => {
  const hint = e.target.closest('[data-plan-hint]');
  if (!hint) return;
  const plan = currentPlans.find(item => item.id === hint.dataset.planHint);
  if (!plan) return;
  deskPlanState = { id: plan.id, locked: true, snapshot: planSnapshot(plan) };
  persistDeskPlanState();
  renderPlans(data);
});

const clock = (ts) =>
  new Date(ts).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' });

function renderReasons(d) {
  const chipText = { bear: '偏空', bull: '偏多', mixed: '分歧', neutral: '中性' };
  $('#reasons').innerHTML = (d.reasons || [])
    .map(
      (r) => `<li class="reason">
        <span class="chip chip--${r.tone}">${chipText[r.tone] || '中性'}</span>
        <b class="reason__t">${esc(r.title)}</b>
        <span class="reason__x">${esc(r.text)}</span>
      </li>`
    )
    .join('');
}

/* ────────────────────────── 迷你走势 ────────────────────────── */
function drawSpark() {
  const cv = $('#spark');
  if (!cv || !data || !data.sparkline || data.sparkline.length < 2) return;
  const pts = data.sparkline;
  const w = 140;
  const h = 34;
  const dpr = window.devicePixelRatio || 1;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const x = (i) => (i / (pts.length - 1)) * w;
  const y = (v) => h - 3 - ((v - min) / (max - min || 1)) * (h - 6);

  ctx.beginPath();
  pts.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  const rising = pts[pts.length - 1] >= pts[0];
  const trend = chartTrend(chartTheme());
  ctx.strokeStyle = rising ? trend.up : trend.down;
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/* ────────────────────────── 细节：阶梯 ────────────────────────── */
function renderLadder(d) {
  const px = latestQuote?.price.last ?? d.price.last;
  // 列与百分比均按当前报价分组，防止跨过结构价后颜色仍停在旧快照一侧。
  const levels = d.levels.filter(level => Number.isFinite(level.price));
  function column(selector, side, rows) {
    const html = rows.map(l => {
      const dist = ((l.price - px) / px) * 100;
      const sources = esc(l.sources.join(' · '));
      return `<div class="lv lv--${side}${l.key ? ' lv--key' : ''}">
        <span class="lv__px">${nf(l.price)}</span>
        <span class="lv__pct">${signed(dist)}%</span>
        <span class="lv__src" title="${sources}">${sources}</span>
      </div>`;
    }).join('');
    setHtmlIf($(selector), html || '<p class="level-empty">暂无结构位</p>');
  }
  column('#ladderAbove', 'res', levels.filter(l => l.price > px).sort((a,b) => a.price - b.price));
  column('#ladderBelow', 'sup', levels.filter(l => l.price <= px).sort((a,b) => b.price - a.price));
}

/* ────────────────────────── 细节：ETF ────────────────────────── */
function renderEtf(d) {
  const el = $('#etf');
  const sum = $('#etf-sum');
  if (!d.etf || !d.etf.rows.length) {
    el.innerHTML = '<div class="etf__empty">ETF 流向暂不可用</div>';
    sum.textContent = '';
    return;
  }
  const rows = d.etf.rows.slice().reverse();
  const max = Math.max(...rows.map((r) => Math.abs(r.total)), 1);
  el.innerHTML = rows
    .map((r) => {
      const pos = r.total > 0;
      return `<div class="etf__row">
        <span class="etf__date">${esc(r.date.replace(/\s+\d{4}$/, ''))}</span>
        <span class="etf__track"><i class="${pos ? 'pos' : ''}" style="width:${(Math.abs(r.total) / max) * 100}%"></i></span>
        <span class="etf__val ${pos ? 'pos' : 'neg'}">${r.total > 0 ? '+' : ''}${nf(r.total, 1)}</span>
      </div>`;
    })
    .join('');
  sum.textContent = `5日 ${nf(d.etf.last5, 1)}M · 近12日 ${nf(d.etf.mtd, 1)}M`;
}

/* ────────────────────────── 细节：指标 ────────────────────────── */
function renderTf(d) {
  const rows = [
    ['15m', d.stats.m15],
    ['1H', d.stats.h1],
    ['4H', d.stats.h4],
    ['1D', d.stats.d1],
  ];
  const head = '<tr><th>周期</th><th>RSI</th><th>MACD柱</th><th>ADX</th><th>ATR</th></tr>';
  const body = rows
    .map(([label, s]) => {
      const hist = s.macd ? s.macd.hist : null;
      return `<tr><td>${label}</td><td>${nf(s.rsi, 1)}</td><td class="${cls(hist)}">${signed(hist)}</td><td>${s.adx ? nf(s.adx.adx, 1) : '—'}</td><td>${nf(s.atr, 1)}</td></tr>`;
    })
    .join('');
  $('#tf').innerHTML = head + body;
}

function renderStates(d) {
  const chip = { bear: '偏空', bull: '偏多', mixed: '分歧', neutral: '中性' };
  const chipCls = { bear: 'chip--bear', bull: 'chip--bull', mixed: 'chip--mixed', neutral: 'chip--neutral' };
  $('#states').innerHTML = (d.states || [])
    .map(
      (s) => `<div class="st">
        <span class="st__k">${esc(s.name)}</span>
        <span class="st__v" title="${esc(s.note)}">${esc(s.value)}</span>
        <span class="chip ${chipCls[s.tone] || 'chip--neutral'}">${chip[s.tone] || '—'}</span>
      </div>`
    )
    .join('');
}

/* ────────────────────────── 细节：K 线 ────────────────────────── */
const technicalButtons = document.querySelectorAll('.technical-switch button');
for (const button of technicalButtons) {
  button.addEventListener('click', () => {
    for (const item of technicalButtons) {
      item.setAttribute('aria-pressed', String(item === button));
      document.getElementById(item.getAttribute('aria-controls')).hidden = item !== button;
    }
  });
}

/* 预测图：把「箱体 + 上下两条等距量度」画成一张独立示意图。
   画的是几何投影，不是方向判断；两条路径同时给出，避免暗示必涨或必跌。 */
function drawBoxForecast(model, box, px) {
  const cv = $('#boxForecast');
  if (!cv || !box) return;
  const rect = cv.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 40 || H < 40) return;
  const theme = chartTheme();
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const padL = 8;
  const padR = 78;
  const padT = 12;
  const padB = 16;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const values = [box.low, box.top, box.upTarget, box.downTarget, px].filter(Number.isFinite);
  const lo = Math.min(...values) * 0.998;
  const hi = Math.max(...values) * 1.002;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * plotH;

  const boxLeft = padL + plotW * 0.1;
  const boxRight = padL + plotW * 0.56;
  const endX = padL + plotW;

  // 背景网格：轴标签只标没有被箱顶 / 目标占用的价位，避免叠字
  const reserved = [box.top, box.low, box.upTarget, box.downTarget];
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  const step = niceStep(hi - lo, 5);
  ctx.font = '9.5px "Cascadia Mono", Consolas, monospace';
  ctx.textBaseline = 'middle';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const yy = y(v);
    ctx.beginPath();
    ctx.moveTo(padL, yy + 0.5);
    ctx.lineTo(endX, yy + 0.5);
    ctx.stroke();
    if (reserved.some((r) => Math.abs(y(r) - yy) < 11)) continue;
    ctx.fillStyle = theme.ink3;
    ctx.fillText(nf(v, 0), endX + 6, yy);
  }

  // 箱体
  const topY = y(box.top);
  const lowY = y(box.low);
  ctx.fillStyle = chartAlpha(theme.wait, 0.1);
  ctx.fillRect(boxLeft, topY, boxRight - boxLeft, lowY - topY);
  ctx.strokeStyle = chartAlpha(theme.wait, 0.65);
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(boxLeft, topY + 0.5);
  ctx.lineTo(endX, topY + 0.5);
  ctx.moveTo(boxLeft, lowY + 0.5);
  ctx.lineTo(endX, lowY + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = chartAlpha(theme.wait, 0.45);
  ctx.beginPath();
  ctx.moveTo(boxLeft + 0.5, topY);
  ctx.lineTo(boxLeft + 0.5, lowY);
  ctx.moveTo(boxRight - 0.5, topY);
  ctx.lineTo(boxRight - 0.5, lowY);
  ctx.stroke();

  ctx.fillStyle = chartAlpha(theme.wait, 0.95);
  ctx.textAlign = 'left';
  ctx.font = '600 9.5px "Cascadia Mono", Consolas, monospace';
  const boxMidY = (topY + lowY) / 2;
  ctx.fillText(`箱体 ${nf(box.low, 2)}–${nf(box.top, 2)}`, boxLeft + 6, boxMidY);

  // 两条等距路径：从箱顶向上、从箱底向下
  const path = (fromV, toV, color, label) => {
    const fromY = y(fromV);
    const toY = y(toV);
    ctx.strokeStyle = chartAlpha(color, 0.8);
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(boxRight, fromY);
    ctx.lineTo(endX - 34, toY);
    ctx.stroke();
    ctx.setLineDash([]);
    // 箭头
    ctx.beginPath();
    const dir = toV > fromV ? -1 : 1;
    ctx.moveTo(endX - 34, toY);
    ctx.lineTo(endX - 40, toY - dir * 5);
    ctx.lineTo(endX - 40, toY + dir * 5);
    ctx.closePath();
    ctx.fillStyle = chartAlpha(color, 0.9);
    ctx.fill();
    ctx.fillStyle = chartAlpha(color, 0.95);
    ctx.fillText(label, endX - 30, toY);
    ctx.strokeStyle = chartAlpha(color, 0.42);
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(boxRight, toY + 0.5);
    ctx.lineTo(endX, toY + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  path(box.top, box.upTarget, theme.bull, nf(box.upTarget, 2));
  path(box.low, box.downTarget, theme.bear, nf(box.downTarget, 2));

  // 现价
  if (Number.isFinite(px)) {
    const py = y(px);
    ctx.strokeStyle = chartAlpha(theme.ink, 0.55);
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(endX, py);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.ink;
    ctx.beginPath();
    ctx.arc(boxRight, py, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '600 9.5px "Cascadia Mono", Consolas, monospace';
    const tag = nf(px, 2);
    const tw = ctx.measureText(tag).width;
    ctx.fillRect(endX + 2, py - 7, Math.min(tw + 8, padR - 4), 14);
    ctx.fillStyle = theme.onLight;
    ctx.fillText(tag, endX + 6, py + 0.5);
  }
}

/* 情景与失效条件：把“上破 / 下破 / 箱内”三种走法写成可核对的条目。 */
function renderBoxScenarios(model, box, px) {
  const el = $('#boxScenarios');
  if (!el) return;
  if (!box) {
    el.innerHTML = '';
    return;
  }
  const info = window.BoxTheory.project(box, px);
  const inBox = info.positionPct != null && info.positionPct >= 0 && info.positionPct <= 100;
  const items = [
    {
      tone: 'bull',
      title: `上破情景 · 收盘站上 ${nf(box.top)}`,
      body: `触发：已收盘 K 线收在箱顶上方。量度目标 ${nf(box.upTarget)}（箱高 ${nf(box.height)}）。失效：收盘回到 ${nf(box.top)} 下方，按假突破处理。`,
      on: box.status === 'up',
    },
    {
      tone: 'bear',
      title: `下破情景 · 收盘跌破 ${nf(box.low)}`,
      body: `触发：已收盘 K 线收在箱底下方。量度目标 ${nf(box.downTarget)}（箱高 ${nf(box.height)}）。失效：收盘回到 ${nf(box.low)} 上方，按假跌破处理。`,
      on: box.status === 'down',
    },
    {
      tone: 'wait',
      title: `箱内情景 · ${nf(box.low)}–${nf(box.top)}`,
      body: '箱内上下沿之间不追单；等收盘突破或跌破再评估，量度目标只在突破成立后使用。',
      on: inBox && box.status === 'active',
    },
  ];
  el.innerHTML = items
    .map(
      (item) => `<article class="box-scenario box-scenario--${item.tone}${item.on ? ' box-scenario--on' : ''}">
        <h4>${esc(item.title)}<em>${item.on ? '当前' : '待触发'}</em></h4>
        <p>${esc(item.body)}</p>
      </article>`
    )
    .join('');
}

/* 把箱体结论写进技术细节的文字区：状态、位置、量度目标与失效条件。 */
function renderBoxPanel(d) {
  const el = $('#boxPanel');
  const model = MarketChart.boxModel();
  $('#boxbox').hidden = !model;
  if (!model || !d) return;
  const api = window.BoxTheory;
  const box = model.active || model.boxes.at(-1) || null;
  $('.box-forecast').hidden = !box;
  const info = api.describe(box, d.price.last);
  const projected = box ? api.project(box, d.price.last) : null;

  const rows = box
    ? [
        ['状态', info.statusText, 'status-' + info.state],
        ['箱顶', nf(box.top), 'res'],
        ['箱底', nf(box.low), 'sup'],
        ['箱高', `${nf(box.height)} · ${nf(box.heightPct, 2)}%`, ''],
        ['位置', `${projected.positionPct == null ? '—' : nf(projected.positionPct, 0) + '%'} · ${info.zoneText}`, ''],
        ['量度目标', `上 ${nf(box.upTarget)} / 下 ${nf(box.downTarget)}`, ''],
        ['箱体跨度', `${box.bars} 根 · 自 ${new Date(box.startTime).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`, ''],
      ]
    : [];

  el.innerHTML = `<div class="box-head">
      <span class="box-chip box-chip--${esc(info.state)}">${esc(info.statusText)}</span>
      <span class="box-zone">${esc(info.zoneText)}</span>
    </div>
    ${rows.length ? `<dl class="box-rows">${rows.map(([k, v, cls]) => `<div><dt>${esc(k)}</dt><dd class="${cls}">${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    <div class="box-lines">${info.lines.map((line) => `<p>${esc(line)}</p>`).join('')}</div>
    <p class="box-note">箱体由已收盘 K 线的摆动高低点识别（顶/底各需 ${api.DEFAULTS.hold} 根守住，持续至少 ${api.DEFAULTS.minBars} 根，箱高 ${api.DEFAULTS.minHeightPct}%–${api.DEFAULTS.maxHeightPct}%）。量度目标是箱高等距投影，不是概率或收益承诺；当前策略优势仍未验证。</p>`;

  renderBoxScenarios(model, box, d.price.last);
  requestAnimationFrame(() => drawBoxForecast(model, box, d.price.last));
}

function niceStep(range, target) {
  const raw = range / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * mag;
}

/* ────────────────────────── 启动 ────────────────────────── */
/* 涨跌配色：A 股习惯红涨绿跌，国际习惯绿涨红跌 —— 让人自己选，并记住 */
const UPDOWN_KEY = 'ethUpDown';
let updownPref = localStorage.getItem(UPDOWN_KEY) === 'red' ? 'red' : 'green';

function applyUpdown() {
  document.body.dataset.upcolor = updownPref;
  const b = $('#updown');
  if (b) {
    const label = updownPref === 'red' ? '红涨绿跌' : '绿涨红跌';
    b.textContent = label;
    b.setAttribute('aria-label', `涨跌配色：当前${label}，点击切换`);
  }
  if (data) drawSpark();
}

$('#updown').addEventListener('click', () => {
  updownPref = updownPref === 'red' ? 'green' : 'red';
  localStorage.setItem(UPDOWN_KEY, updownPref);
  applyUpdown();
});

$('#refresh').addEventListener('change', (e) => {
  startPolling(Number(e.target.value));
  pollQuote();
});

$('#staleRetry').addEventListener('click', () => { poll(); pollQuote(); });

$('#marketChart').addEventListener('boxeschange', () => renderBoxPanel(data));

$('#eq').addEventListener('input', () => data && renderPlans(data));
$('#risk').addEventListener('input', () => data && renderPlans(data));

$('#planNotify').addEventListener('click', async () => {
  if (planNotificationsEnabled) {
    planNotificationsEnabled = false;
  } else {
    if (!('Notification' in window)) {
      $('#planNotify').textContent = '此浏览器不支持桌面通知';
      return;
    }
    if (Notification.permission === 'denied') {
      $('#planNotify').textContent = '通知权限已关闭，请在浏览器设置中开启';
      return;
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') {
      $('#planNotify').textContent = '未获得桌面通知权限';
      return;
    }
    planNotificationsEnabled = true;
  }
  localStorage.setItem(PLAN_NOTIFY_KEY, String(planNotificationsEnabled));
  if (data) renderPlans(data);
});

$('#chartDetail').addEventListener('toggle', () => {
  if (!data) return;
  drawMini();
  if ($('#chartDetail').open) renderBoxPanel(data);
});

/* 头部会随视口换行变高；sticky 元素要踩在它下面，不能写死像素 */
function syncTapeHeight() {
  const tape = document.querySelector('header.tape');
  if (tape) document.documentElement.style.setProperty('--tape-h', `${Math.round(tape.offsetHeight)}px`);
}
syncTapeHeight();
window.addEventListener('load', syncTapeHeight);

let rt;
window.addEventListener('resize', () => {
  clearTimeout(rt);
  rt = setTimeout(() => {
    syncTapeHeight();
    drawSpark();
    drawMini();
    if (data) renderBoxPanel(data);
  }, 140);
});

const POLL_KEY = 'ethQuotePollMsV1';

function startPolling(ms) {
  if (pollTimer) clearInterval(pollTimer);
  pollMs = [1000, 3000, 5000].includes(ms) ? ms : 1000;
  localStorage.setItem(POLL_KEY, String(pollMs));
  const sel = $('#refresh');
  if (sel) sel.value = String(pollMs);
  setText($('#pollLabel'), `${pollMs / 1000} 秒报价`);
  pollTimer = setInterval(pollQuote, pollMs);
}

let pollMs = Number(localStorage.getItem(POLL_KEY)) || 1000;
let pollTimer = null;

/* 首屏骨架：第一次成功拉取之前，别让卡片区空着 */
function showSkeleton() {
  const cards = $('#cards');
  if (cards && !data) {
    cards.innerHTML = Array.from(
      { length: 3 },
      () => `<article class="card card--skeleton" aria-hidden="true">
        <div class="sk sk--tag"></div>
        <div class="sk sk--title"></div>
        <div class="sk sk--row"></div>
        <div class="sk sk--row"></div>
        <div class="sk sk--row"></div>
      </article>`
    ).join('');
  }
  const reasons = $('#reasons');
  if (reasons && !data) {
    reasons.innerHTML =
      '<li class="sk sk--line"></li><li class="sk sk--line"></li><li class="sk sk--line"></li>';
  }
  const main = $('#main');
  if (main) main.setAttribute('aria-busy', 'true');
}

function hideSkeleton() {
  const main = $('#main');
  if (main) main.setAttribute('aria-busy', 'false');
}

PlanReview.init({ getData: () => data, recalculate: () => data && renderPlans(data) });
showSkeleton();
applyUpdown();
renderBrief(null, false, null);
poll();
pollQuote();
startPolling(pollMs);
setInterval(() => { if (!document.hidden || planNotificationsEnabled) poll(); }, 10000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); pollQuote(); } });
setInterval(() => {
  if (latestQuote) {
    const age = Math.max(0, Math.floor((Date.now() - latestQuote.source.quoteAt) / 1000));
    setText($('#quoteAge'), age <= 1 ? '刚刚' : `${age} 秒前`);
    if (age > 5) { setText($('#feedLabel'), age > 30 ? '报价已过期' : '等待新报价'); $('#dot').className = 'dot off'; }
  }
  if (lastOkAt && Date.now() - lastOkAt > 30000) {
    setStale(true);
    live(false, null, '报价过期');
  }
}, 1000);
