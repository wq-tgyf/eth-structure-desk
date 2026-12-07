'use strict';

const $ = (s) => document.querySelector(s);
const NF2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const NF1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const NF0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const nf = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? '—' : (d === 0 ? NF0 : d === 1 ? NF1 : NF2).format(Number(v)));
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
let lightsSig = '';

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
  document.title = `${nf(quote.price.last)} · ETH 结构台`;
  if (window.MarketChart) MarketChart.quote(quote);
  return true;
}

let quoting = false;
async function pollQuote() {
  if (quoting || document.hidden) return;
  quoting = true;
  const started = performance.now();
  try {
    const response = await fetch('/api/quote', { cache: 'no-store', signal: AbortSignal.timeout(6500) });
    const quote = await response.json();
    if (!applyQuote(quote, performance.now() - started)) throw new Error('报价时间或内容无效');
    // Live prices update monitoring, never mutate the frozen research snapshot or its confirmation.
    if (data && data.review.quality.ready && Date.now() - data.source.quoteAt <= 30000) {
      const liveData = { ...data, price: quote.price };
      renderPosition(liveData); renderAlerts(liveData);
      checkAlerts(liveData); checkPriceAlerts(liveData);
    }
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
    const res = await fetch('/api/snapshot', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const d = await res.json();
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
    render(d);
    const coreReady = !!(d.review && d.review.quality.ready);
    live(coreReady, lastOkAt, coreReady ? '' : '数据待核验');
    setStale(!coreReady);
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
      : '部分背景数据仍在加载或暂不可用：' + errors.join(' / ') + '；行情、结构与预案不受影响。';
  if (msg === bannerMsg) {
    syncNoticeStack();
    return;
  }
  bannerMsg = msg;
  el.hidden = !msg;
  el.textContent = msg;
  el.title = msg;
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
    // 主图与折叠区大图都是 canvas；Lightweight Charts 由自己的观察器更新。
    if (!window.LightweightCharts) drawMini();
    const detail = $('#detail');
    if (detail && detail.open) drawChart();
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

  renderVerdict(d);
  drawMini();
  renderMarketLevels(d);
  const monitorData = latestQuote && QuoteState.accept(null, latestQuote) ? { ...d, price: latestQuote.price } : d;
  renderPosition(monitorData);
  renderPlans(d);
  renderValidation(d);
  renderAlerts(monitorData);
  if (d.review && d.review.quality.ready && Date.now() - d.source.quoteAt <= 30000) {
    checkAlerts(monitorData);
    checkPriceAlerts(monitorData);
  }
  renderReasons(d);
  drawSpark();
  if ($('#detail').open) {
    if (chartTf === '1H') chartBars = d.ohlc1h;
    renderLadder(d);
    renderEtf(d);
    renderTf(d);
    renderStates(d);
    renderBoxPanel(d);
    drawChart();
  }
}

function renderMarketLevels(d) {
  const nearest = d.nearest || {};
  const resistance = nearest.res;
  const support = nearest.sup;
  setText($('#marketResistance'), resistance ? `${nf(resistance.price)} · ${(resistance.sources || []).join(' / ')}` : '暂无附近阻力');
  setText($('#marketSupport'), support ? `${nf(support.price)} · ${(support.sources || []).join(' / ')}` : '暂无附近支撑');
}

/* ────────────────────────── 决策卡 ────────────────────────── */
function renderVerdict(d) {
  const v = d.decision;
  const el = $('#verdict');
  const toneClass = v.tone === 'short' ? 'verdict--short' : v.tone === 'long' ? 'verdict--long' : 'verdict--wait';
  const actClass = String(v.state || '').startsWith('act') ? ' verdict--act' : '';
  el.className = 'verdict ' + toneClass + actClass;

  setText($('#v-label'), v.label);
  setText($('#v-headline'), v.headline);
  setText($('#v-sub'), v.sub);
  setText($('#v-todo'), v.todo);

  // 只按“状态”判断是否播报：todo 里的点位每 20 秒漂移，不能拿它当变化信号
  const key = `${v.label}|${v.headline}`;
  if (key !== verdictKey) {
    const isFirst = verdictKey === null;
    verdictKey = key;
    if (!isFirst) announce(`${v.label}：${v.headline}`);
  }

  const s = d.stats;
  const bias = d.review && d.review.regime.bias;
  const dirText = bias === 'down' ? '日内偏空' : bias === 'up' ? '日内偏多' : '日内分歧';
  const dirClass = bias === 'down' ? 'light--bear' : bias === 'up' ? 'light--bull' : '';

  const gap = v.gap;
  const atLevel = gap != null && Math.abs(gap) < 0.35;
  const posText = atLevel ? '已在关键位' : gap == null ? '—' : `还差 ${nf(Math.abs(gap), 1)}%`;
  const posClass = atLevel ? 'light--on' : '';

  const confirmed = d.plans.some(p => p.confirmation && p.confirmation.met);
  const timingText = confirmed ? '研究条件满足' : '收盘待确认';
  const timingClass = confirmed ? 'light--on' : '';

  const lightsHtml = [
    `<li class="light ${dirClass}"><i></i>方向 <b>${dirText}</b></li>`,
    `<li class="light ${posClass}"><i></i>位置 <b>${posText}</b></li>`,
    `<li class="light ${timingClass}"><i></i>时机 <b>${timingText}</b></li>`,
  ].join('');
  if (lightsHtml !== lightsSig) {
    lightsSig = lightsHtml;
    $('#v-lights').innerHTML = lightsHtml;
  }
}

/* ────────────────────────── 下单清单 ────────────────────────── */
// 与卡片一一对应的可执行参数，供「采用方案」读取（每轮渲染刷新）
let currentPlans = [];
const DESK_PLAN_KEY = 'ethDeskPlanV1';
const PLAN_EVENT_KEY = 'ethDeskPlanEventsV1';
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
const PLAN_NOTIFY_KEY = 'ethDeskPlanNotifyV1';
let planNotificationsEnabled = localStorage.getItem(PLAN_NOTIFY_KEY) === 'true';
let planToastTimer = null;
// 卡片只建一次，之后按字段更新：5 秒一次 innerHTML 重建会丢选区、也会抖动布局
let cardEls = [];
let cardIds = '';

function renderPlans(d) {
  const costInput = PlanReview.costInput();

  const adoptable = [];
  const views = d.plans.map((p, i) => {
    const id = p.id || String.fromCharCode(65 + i);
    const sideCls = p.side === 'short' ? 'short' : 'long';
    const sideText = p.side === 'short' ? '做空' : '做多';
    const entryMid = (p.entryLow + p.entryHigh) / 2;
    const stopPct = ((p.stop - entryMid) / entryMid) * 100;
    const entryText = p.entryLow === p.entryHigh ? nf(p.entryLow) : `${nf(p.entryLow)} – ${nf(p.entryHigh)}`;
    const tg = p.targets || [];
    const math = TradeRisk.size(p, costInput);
    const tgText = tg.length
      ? tg
          .map((t) => {
            const targetMath = TradeRisk.size({ ...p, targets: [t] }, costInput);
            return `${nf(t)}<span class="muted"> 净 ${nf(targetMath.netRR, 1)}R</span>`;
          })
          .join('<span class="muted"> · </span>')
      : '—';

    const qty = math.valid ? math.qty : 0;
    let sizeInner = `<span class="muted">${esc(math.errors.join('；'))}</span>`;
    if (qty) {
      sizeInner = `<span>参考 <b>${qty}</b> ETH · 名义 ${nf(math.notional, 0)} USDT${math.cashLimited ? '（已按不加杠杆限制）' : ''}</span>
        <span>预计止损损失 ≈<b>${nf(math.worstLoss)}</b> USDT <em>含预计成本 ${nf(math.estimatedStopCosts)}</em></span>`;
    }

    adoptable[i] = {
      ...p,
      id,
      side: p.side,
      entry: Math.round(entryMid * 100) / 100,
      stop: Math.round(p.stop * 100) / 100,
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
      tag: p.tag,
      name: p.name,
      entryText,
      stopHtml: `${nf(p.stop)} <span class="muted">${signed(stopPct, 1)}%</span>`,
      tgText,
      rrText: `${nf(math.netRR, 2)} : 1${math.valid && !math.meetsRR ? ' · 未达 2:1' : ''}`,
      sizeInner,
      confirmationText: p.confirmation && p.confirmation.met ? '研究条件满足，未获实盘准入' : '等待已收盘条件确认',
      noteHtml: `触发：<span>${esc(p.trigger)}</span><br />失效条件：<span>${esc(p.invalidate)}</span>${p.targetBasis === 'projection' ? '<br />目标为 R 倍数投影，尚无结构位依据' : ''}`,
      takeLabel: `检查预案 ${id}`,
      canTake: true,
    };
  });

  currentPlans = adoptable;
  updatePlanStatuses(d);
  selectDashboardPlan(d, costInput);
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
    view.watchLabel = view.selected ? (view.locked ? '已锁定 · 解锁' : '当前关注 · 锁定') : `关注预案 ${view.id}`;
  });
  paintCards(views);
  $('#plans').dataset.reviewGate = views.some(view => view.selected && view.canTake) ? 'open' : 'closed';
  renderFocusState(d);
  renderDrift();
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
  try { seen = JSON.parse(localStorage.getItem('ethDeskPlanNotifiedV1') || '[]'); } catch { /* start fresh */ }
  if (seen.includes(key)) return;
  seen = [...seen, key].slice(-80);
  try { localStorage.setItem('ethDeskPlanNotifiedV1', JSON.stringify(seen)); } catch { /* show the in-page notice */ }
  const title = `预案 ${plan.id} 条件已确认`;
  const body = `${plan.name} · ${nf(plan.entryLow)}–${nf(plan.entryHigh)} · 请复核`;
  if (document.hidden) {
    try { new Notification(title, { body, tag: key }); } catch { /* browser may block notifications */ }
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
  if (saved && pointsChanged) {
    const lockedAt = saved.lockedAt ? clock(saved.lockedAt) : '—';
    const sourceAt = saved.sourceAt ? clock(saved.sourceAt) : '—';
    const compact = `锁 ${lockedAt} · 旧 ${nf(saved.entryLow)}–${nf(saved.entryHigh)} / ${nf(saved.stop)} / ${nf((saved.targets || [])[0])} / ${nf(saved.netRR, 2)}R → 新 ${nf(current.entryLow)}–${nf(current.entryHigh)} / ${nf(current.stop)} / ${nf((current.targets || [])[0])} / ${nf(current.netRR, 2)}R`;
    const full = `锁定 ${saved.name}，K 线截止 ${sourceAt}；区间 ${nf(saved.entryLow)}–${nf(saved.entryHigh)}，止损 ${nf(saved.stop)}，首目标 ${nf((saved.targets || [])[0])}，净盈亏比 ${nf(saved.netRR, 2)}:1。当前 ${current.name}：区间 ${nf(current.entryLow)}–${nf(current.entryHigh)}，止损 ${nf(current.stop)}，首目标 ${nf((current.targets || [])[0])}，净盈亏比 ${nf(current.netRR, 2)}:1。`;
    points.innerHTML = `<span title="${esc(full)}">${esc(compact)}</span>`;
  } else {
    const shown = saved || current;
    const summary = `${saved ? `锁定快照 · ${saved.lockedAt ? `锁定 ${clock(saved.lockedAt)} · ` : ''}${saved.sourceAt ? `K 线截止 ${clock(saved.sourceAt)} · ` : ''}` : ''}区间 ${nf(shown.entryLow)}–${nf(shown.entryHigh)} · 止损 ${nf(shown.stop)} · 第一目标 ${nf((shown.targets || [])[0])} · 净盈亏比 ${nf(shown.netRR, 2)}:1${livePlan ? '' : ' · 当前版本暂不可用'}`;
    points.innerHTML = `<span title="${esc(summary)}">${esc(summary)}</span>`;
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
          <div>
            <span class="card__tag" data-f="tag">${esc(v.tag)}</span>
            <span class="card__id" data-f="id">方案 ${esc(v.id)}</span>
            <h3 class="card__name" data-f="name">${esc(v.name)}</h3>
          </div>
          <span class="card__side card__side--${v.sideCls}" data-f="side">${v.sideText}</span>
        </div>
        <dl class="card__rows">
          <div class="row"><dt>区间</dt><dd data-f="entry">${v.entryText}</dd></div>
          <div class="row row--big"><dt>止损</dt><dd data-f="stop">${v.stopHtml}</dd></div>
          <div class="row"><dt>目标</dt><dd data-f="targets">${v.tgText}</dd></div>
          <div class="row"><dt>净盈亏比</dt><dd data-f="rr">${v.rrText}</dd></div>
        </dl>
        <div class="card__size" data-f="size">${v.sizeInner}</div>
        <p class="card__confirmation" data-f="confirmation">${v.confirmationText}</p>
        <details class="card__conditions"><summary>触发与失效条件</summary><p class="card__note" data-f="note">${v.noteHtml}</p></details>
        <div class="card__actions"><button type="button" class="card__watch" data-watch="${v.id}">${esc(v.watchLabel)}</button><button type="button" class="card__take" data-i="${v.i}"${v.canTake ? '' : ' hidden'}>${v.takeLabel}</button></div>
      </article>`;
}

function updateCard(el, v) {
  el.classList.toggle('card--primary', v.primary);
  setTextIf(el.querySelector('[data-f="tag"]'), v.tag);
  setTextIf(el.querySelector('[data-f="id"]'), `方案 ${v.id}`);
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

/* ── 采用方案：把判断直接落成持仓表单里的四个值 ─────────────── */

const ADOPT_KEY = 'ethAdoptedPlan';
let adopted = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(ADOPT_KEY) || 'null');
    return raw && raw.id ? raw : null;
  } catch {
    return null;
  }
})();

function saveAdopted(snap) {
  adopted = snap;
  if (!snap) driftShown = false;
  try {
    if (snap) localStorage.setItem(ADOPT_KEY, JSON.stringify(snap));
    else localStorage.removeItem(ADOPT_KEY);
  } catch {
    /* ignore */
  }
}

// 点位每轮都在抖：小于半个点的变化不值得打断用户；已显示时用更小的阈值收回
const DRIFT_ENTER = 0.5;
const DRIFT_EXIT = 0.25;
let driftShown = false;

/** 方案每 20 秒漂移一次：采用时的快照和当前值不一致，就要说出来 */
function renderDrift() {
  const box = $('#drift');
  if (!box) return;
  if (!adopted) {
    box.hidden = true;
    return;
  }
  const idx = currentPlans.findIndex((p) => p.id === adopted.id);
  if (idx < 0) {
    box.hidden = true;
    return;
  }
  const now = currentPlans[idx];
  const baseEntry = adopted.ignoredEntry ?? adopted.entry;
  const baseStop = adopted.ignoredStop ?? adopted.stop;
  const dEntry = +(now.entry - baseEntry).toFixed(2);
  const dStop = +(now.stop - baseStop).toFixed(2);
  const moved = Math.max(Math.abs(dEntry), Math.abs(dStop));
  if (driftShown ? moved < DRIFT_EXIT : moved < DRIFT_ENTER) {
    driftShown = false;
    box.hidden = true;
    return;
  }
  driftShown = true;
  const bits = [];
  if (Math.abs(dEntry) >= DRIFT_EXIT) bits.push(`入场 ${nf(baseEntry)} → ${nf(now.entry)}`);
  if (Math.abs(dStop) >= DRIFT_EXIT) bits.push(`止损 ${nf(baseStop)} → ${nf(now.stop)}`);
  box.hidden = false;
  box.innerHTML = `<span><b>方案 ${esc(adopted.id)} 已变化</b>　${bits.join(
    ' · '
  )}　<em>采用于 ${clock(adopted.at)}</em></span>
    <button type="button" class="btn btn--quiet" data-drift="apply">检查最新预案</button>
    <button type="button" class="btn btn--quiet" data-drift="ignore">忽略</button>`;
}

$('#drift').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-drift]');
  if (!btn || !adopted) return;
  const idx = currentPlans.findIndex((p) => p.id === adopted.id);
  if (idx < 0) return;
  if (btn.dataset.drift === 'apply') {
    adoptPlan(idx);
  } else {
    adopted.ignoredEntry = currentPlans[idx].entry;
    adopted.ignoredStop = currentPlans[idx].stop;
    saveAdopted(adopted);
    driftShown = false;
    $('#drift').hidden = true;
  }
});

function adoptPlan(i) {
  const plan = currentPlans[i];
  if (!plan) return;
  PlanReview.open(plan);
}

$('#cards').addEventListener('click', (e) => {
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
    renderPlans(data);
    return;
  }
  const btn = e.target.closest('.card__take');
  if (!btn) return;
  adoptPlan(Number(btn.dataset.i));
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

/* ────────────────────────── 持仓监控与告警 ────────────────────────── */
const POS_KEY = 'ethStructurePos';
const firedIds = new Set();
/** 每个告警第一次触发的时间：id → epoch ms。轮询刷新不能改它。 */
const firedAt = new Map();
/** 告警列表的渲染签名：值没变就不重写 DOM，免得读屏读到一半被冲掉 */
let alertsSig = '';

// 旧版本把一笔「示例空单」写成了默认值。精确匹配时丢弃，避免演示数据被当成真实持仓。
const SEED_POS = { side: 'short', entry: 1674, stop: 1692.5, qty: 1 };
const EMPTY_POS = { side: 'short', entry: null, stop: null, qty: null };

function isSeedPos(p) {
  return (
    p &&
    p.side === SEED_POS.side &&
    p.entry === SEED_POS.entry &&
    p.stop === SEED_POS.stop &&
    (p.qty === SEED_POS.qty || p.qty == null)
  );
}

let pos = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (raw && isSeedPos(raw)) {
      localStorage.removeItem(POS_KEY);
      return { ...EMPTY_POS };
    }
    if (raw && raw.entry > 0 && raw.stop > 0 && Number.isFinite(raw.qty) && raw.qty >= 0) return raw;
  } catch {
    /* ignore */
  }
  // 没有持仓就是没有持仓：不再替用户编一笔
  return { ...EMPTY_POS };
})();

function syncPosInputs() {
  $('#pSide').value = pos.side;
  $('#pEntry').value = pos.entry ?? '';
  $('#pStop').value = pos.stop ?? '';
  $('#pQty').value = pos.qty ?? '';
}

/** 表单自身的合法性：做空止损必须在上方、做多必须在下方，数量不能为负 */
function posValidation() {
  const { side, entry, stop, qty } = pos;
  const filled = [entry, stop, qty].filter((v) => v !== null && v !== undefined).length;
  if (!filled) return { state: 'empty' };
  if (filled < 3) return { state: 'partial' };
  if (!(entry > 0)) return { state: 'bad', msg: '入场价需要大于 0', field: 'pEntry' };
  if (!(stop > 0)) return { state: 'bad', msg: '止损价需要大于 0', field: 'pStop' };
  if (!(qty >= 0)) return { state: 'bad', msg: '数量需要 ≥ 0（ETH）', field: 'pQty' };
  if (side === 'short' && !(stop > entry)) return { state: 'bad', msg: '做空的止损要高于入场价', field: 'pStop' };
  if (side === 'long' && !(stop < entry)) return { state: 'bad', msg: '做多的止损要低于入场价', field: 'pStop' };
  if (qty === 0) return { state: 'flat' };
  return { state: 'live' };
}

/** 错误提示与 aria-invalid 只出现在真正出错的那个字段上 */
function renderPosValidation(v = posValidation()) {
  const box = $('#posErr');
  const bad = v.state === 'bad';
  if (box) {
    box.hidden = !bad;
    box.textContent = bad ? v.msg : '';
  }
  ['pEntry', 'pStop', 'pQty'].forEach((id) => {
    const el = $('#' + id);
    if (!el) return;
    if (bad && v.field === id) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  });
}

function readPosInputs() {
  const num = (id) => {
    const raw = $('#' + id).value.trim();
    return raw === '' ? null : Number(raw);
  };
  pos = {
    side: $('#pSide').value,
    entry: num('pEntry'),
    stop: num('pStop'),
    qty: num('pQty'),
  };
  const v = posValidation();
  // 只有合法持仓 / 明确平仓才落盘：半成品和非法组合不进历史
  if (v.state === 'live' || v.state === 'flat') {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  }
  return v;
}

function positionMath(d) {
  const px = d.price.last;
  const short = pos.side === 'short';
  const risk = Math.abs(pos.stop - pos.entry);
  const profitPts = short ? pos.entry - px : px - pos.entry;
  const qty = Number(pos.qty) || 0;
  const remain = short ? pos.stop - px : px - pos.stop;
  return {
    px,
    short,
    risk,
    profitPts,
    r: risk > 0 ? profitPts / risk : 0,
    pnl: profitPts * qty,
    remain,
    remainPct: (remain / px) * 100,
    valid: risk > 0 && Number.isFinite(px),
  };
}

function renderPosition(d) {
  const el = $('#position');
  if (!el) return;
  const m = positionMath(d);
  const vp = posValidation();
  if (vp.state === 'bad') {
    el.className = 'position';
    $('#posStats').innerHTML = `<div class="pos-empty pos-empty--bad">
      <b>先修正上面的字段</b>
      <span>改对之后，这里会立刻恢复浮盈亏、R 倍数和告警。</span>
    </div>`;
    return;
  }
  const live = Number.isFinite(pos.entry) && Number.isFinite(pos.stop) && pos.qty > 0;
  // 有仓位时把监控放在方案前面；空仓时放在后面。移动 DOM 节点而不是用 order，
  // 否则视觉顺序变了、Tab 顺序没变。
  const mainEl = document.getElementById('main');
  const plansEl = mainEl && mainEl.querySelector('.plans');
  if (mainEl && plansEl && mainEl.contains(el)) {
    const posFirst = el.nextElementSibling === plansEl;
    if (live && !posFirst) mainEl.insertBefore(el, plansEl);
    if (!live && posFirst) mainEl.insertBefore(el, plansEl.nextElementSibling);
  }
  el.className = 'position' + (live ? ' position--live' : '');
  if (!live) {
    const hasDraft = Number.isFinite(pos.entry) && Number.isFinite(pos.stop) && pos.entry > 0 && pos.stop > 0;
    $('#posStats').innerHTML = hasDraft
      ? `<div class="pos-empty">
          <b>已标记平仓</b>
          <span>入场 ${nf(pos.entry)} · 止损 ${nf(pos.stop)} 仍然保留；点上方“撤销”可以回到持仓监控。</span>
        </div>`
      : `<div class="pos-empty pos-empty--none">
          <b>还没有持仓记录</b>
          <span>填入方向、入场、止损、数量后，这里显示浮盈亏、R 倍数与距止损距离。页面不会替你猜一笔仓位。</span>
        </div>`;
    return;
  }
  const pc = (v) => `${v > 0 ? '+' : ''}${nf(v, 2)}`;
  const clsP = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
  $('#posStats').innerHTML = `
    <div><span>现价</span><b>${nf(m.px)}</b></div>
    <div><span>浮盈亏</span><b class="${clsP(m.pnl)}">${pc(m.pnl)} USDT</b></div>
    <div><span>盈亏（R）</span><b class="${clsP(m.r)}">${pc(m.r)}R</b></div>
    <div><span>距止损</span><b>${nf(Math.abs(m.remainPct), 2)}%</b></div>
    <div><span>距 1R</span><b>${nf(Math.abs((1 - m.r) * m.risk), 2)} 点</b></div>`;
}

/** 生成告警清单：每条带条件、当前是否触发、距离 */
function buildAlerts(d) {
  if (posValidation().state !== 'live') return [];
  const m = positionMath(d);
  if (!m.valid) return [];
  const out = [];
  const px = m.px;
  const short = m.short;
  const R = m.risk;
  const stopHit = short ? px >= pos.stop : px <= pos.stop;
  const nearStop = !stopHit && m.remain <= R * 0.35 && m.remain > 0;
  const high = d.price.high24h;
  const low = d.price.low24h;
  const backToExtreme = short ? px >= high * 0.998 : px <= low * 1.002;
  const sup = d.nearest && d.nearest.sup;
  const res = d.nearest && d.nearest.res;
  const h1ma = d.stats.h1 && d.stats.h1.ma20;

  out.push({ id: 'stop', lvl: 'danger', k: '止损', x: `价格触及 ${nf(pos.stop)}，立即平仓`, fired: stopHit });
  out.push({
    id: 'near',
    lvl: 'warn',
    k: '接近止损',
    x: `只差 ${nf(m.remain, 2)} 点（${nf(m.remainPct, 2)}%）到止损`,
    fired: nearStop,
  });
  out.push({
    id: 'extreme',
    lvl: 'warn',
    k: short ? '突破风险' : '破位风险',
    x: short ? `回到 24 小时高点 ${nf(high)}，再站上就是突破` : `回到 24 小时低点 ${nf(low)}`,
    fired: backToExtreme,
  });
  if (sup && short) {
    out.push({
      id: 'support',
      lvl: 'ok',
      k: '跌破支撑',
      x: `支撑 ${nf(sup.price)} 失守，等 1 小时收盘确认后再移止损到成本`,
      fired: px <= sup.price,
    });
  }
  if (res && !short) {
    out.push({ id: 'resist', lvl: 'ok', k: '触及阻力', x: `到达 ${nf(res.price)}，考虑减仓`, fired: px >= res.price });
  }
  if (h1ma && short) {
    out.push({ id: 'ma20', lvl: 'ok', k: '跌破 MA20', x: `1H 均线 ${nf(h1ma)} 失守，动能转弱`, fired: px <= h1ma });
  }
  out.push({ id: 't1', lvl: 'ok', k: '1R 目标', x: '到 1R，减半仓并移止损到成本', fired: m.r >= 1 });
  out.push({ id: 't2', lvl: 'ok', k: '2R 目标', x: '到 2R，再减一半', fired: m.r >= 2 });
  return out;
}

function renderAlerts(d) {
  const el = $('#posAlerts');
  if (!el) return;
  const list = buildAlerts(d);
  if (!list.length) {
    if (alertsSig) {
      alertsSig = '';
      el.innerHTML = '';
    }
    firedAt.clear();
    $('#alertbar').hidden = true;
    return;
  }
  const order = { danger: 0, warn: 1, ok: 2 };
  list.sort((a, b) => order[a.lvl] - order[b.lvl]);

  // 记录「第一次触发」的时间。轮询每 5 秒重建一次，时间戳不能跟着刷新。
  const liveIds = new Set();
  for (const a of list) {
    if (!a.fired) continue;
    liveIds.add(a.id);
    if (!firedAt.has(a.id)) firedAt.set(a.id, Date.now());
  }
  for (const id of [...firedAt.keys()]) if (!liveIds.has(id)) firedAt.delete(id);

  const rowsHtml = list
    .map((a) => {
      const mark = a.fired ? '●' : '○';
      const state = a.fired ? `已触发 · ${elapsed(firedAt.get(a.id))}` : '待触发';
      return `<div class="pa pa--${a.lvl} ${a.fired ? 'pa--fired' : ''}">
        <span class="pa__mark">${mark}</span>
        <span class="pa__k">${esc(a.k)}</span>
        <span class="pa__x">${esc(a.x)}</span>
        <span class="pa__d">${esc(state)}</span>
      </div>`;
    })
    .join('');
  // 时长按分钟变化，所以签名里带分钟：每 5 秒重写一次改成每分钟一次
  if (rowsHtml !== alertsSig) {
    alertsSig = rowsHtml;
    el.innerHTML = rowsHtml;
  }

  const active = list.filter((a) => a.fired);
  const bar = $('#alertbar');
  if (active.length) {
    // 告警条跟随最高级别上色：绿事件不该用红条 + ⚠ + 三声蜂鸣来叫。
    const top = active[0];
    const mark = top.lvl === 'ok' ? '✓' : top.lvl === 'warn' ? '!' : '⚠';
    const t = firedAt.get(top.id);
    const when = t ? `${clock(t)} 触发 · ${elapsed(t)}` : '刚刚触发';
    const more = active.length > 1 ? `另有 ${active.length - 1} 条` : '';
    bar.hidden = false;
    bar.className = `alertbar alertbar--${top.lvl}`;
    bar.innerHTML = `<span><b>${mark} ${esc(top.k)}</b>　${esc(top.x)}${
      more ? `<em class="alertbar__more">${more}</em>` : ''
    }</span><span class="alertbar__time">${esc(when)}</span>`;
    document.title = `${mark} ${top.k} · ETH 结构台`;
  } else {
    bar.hidden = true;
  }
}

const clock = (ts) =>
  new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });

function elapsed(ts) {
  if (!ts) return '刚刚';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return '刚刚';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

function checkAlerts(d) {
  const m = positionMath(d);
  if (!m.valid) return;
  const fresh = [];
  for (const a of buildAlerts(d)) {
    if (a.fired && !firedIds.has(a.id)) {
      firedIds.add(a.id);
      notify(a);
      fresh.push(a);
    } else if (!a.fired) {
      firedIds.delete(a.id);
    }
  }
  // 一轮可能同时冒出好几条：只播最高级别的一条，其余折进“另有 N 条”
  if (fresh.length) {
    const order = { danger: 0, warn: 1, ok: 2 };
    fresh.sort((a, b) => order[a.lvl] - order[b.lvl]);
    const top = fresh[0];
    const word = top.lvl === 'danger' ? '警告' : top.lvl === 'warn' ? '注意' : '提示';
    announce(`${word}：${top.k}。${top.x}${fresh.length > 1 ? `（另有 ${fresh.length - 1} 条）` : ''}`);
  }
}

let audioCtx = null;

/** 浏览器要求先有用户手势才允许出声，第一次点击/按键时把音频解锁 */
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {
    /* 静默 */
  }
}
['pointerdown', 'keydown'].forEach((ev) =>
  document.addEventListener(ev, unlockAudio, { once: true, passive: true })
);

function beep(times = 2) {
  if (!times) return; // ok 级事件不发声
  try {
    unlockAudio();
    for (let i = 0; i < times; i++) {
      const t0 = audioCtx.currentTime + i * 0.22;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      osc.start(t0);
      osc.stop(t0 + 0.18);
    }
  } catch {
    /* 音频被浏览器策略挡住时静默失败 */
  }
}

function notify(a) {
  const mark = a.lvl === 'ok' ? '✓' : a.lvl === 'warn' ? '!' : '⚠';
  document.title = `${mark} ${a.k} · ETH 结构台`;
  // 危险 3 声、警告 1 声、好消息静音：红色通知要留给真正要紧的事
  beep(a.lvl === 'danger' ? 3 : a.lvl === 'warn' ? 1 : 0);
  // 播报统一在 checkAlerts 里按级别择优说一次，避免同一轮多条互相覆盖
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(`ETH ${mark} ${a.k}`, { body: a.x, tag: a.id || a.k, silent: a.lvl === 'ok' });
    } catch {
      /* ignore */
    }
  }
}

/* ── 价格提醒（与持仓无关） ───────────────── */
const PA_KEY = 'ethPriceAlerts';
// 旧版本预置过 5 个示例提醒价；精确匹配就丢弃，改由「用当前关键位」主动生成。
const SEED_PA = [1654, 1649, 1670, 1689, 1618];

function isSeedPa(list) {
  return (
    Array.isArray(list) &&
    list.length === SEED_PA.length &&
    list.every((a, i) => a && a.p === SEED_PA[i] && a.on)
  );
}

let priceAlerts = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(PA_KEY) || 'null');
    if (isSeedPa(raw)) {
      localStorage.removeItem(PA_KEY);
      return [];
    }
    if (Array.isArray(raw) && raw.length) return raw;
  } catch {
    /* ignore */
  }
  return [];
})();
const PA_LOG_KEY = 'ethPriceAlertLog';

/** 触发的历史：只留最近 4 条，和提醒一起持久化，刷新后仍能看到 */
let paLog = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(PA_LOG_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 4) : [];
  } catch {
    return [];
  }
})();

function savePa() {
  localStorage.setItem(PA_KEY, JSON.stringify(priceAlerts));
}

function savePaLog() {
  localStorage.setItem(PA_LOG_KEY, JSON.stringify(paLog.slice(0, 4)));
}

let paHintTimer = null;
function paHint(msg) {
  const el = $('#paHint');
  if (!el) return;
  el.textContent = msg;
  el.hidden = !msg;
  clearTimeout(paHintTimer);
  if (msg) {
    paHintTimer = setTimeout(() => {
      el.hidden = true;
      el.textContent = '';
    }, 5000);
  }
}

function renderPaLog() {
  const el = $('#paLog');
  if (!el) return;
  if (!paLog.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = paLog
    .map((e) => `<span class="palog__row"><b>${clock(e.at)}</b> 触及 ${nf(e.p, 2)}</span>`)
    .join('');
}

function renderPriceChips() {
  const el = $('#priceChips');
  if (!el) return;
  if (!priceAlerts.length) {
    el.innerHTML = '<span class="pchips__empty">还没有价格提醒 · 用「用当前关键位」一键生成</span>';
    renderPaLog();
    return;
  }
  el.innerHTML = priceAlerts
    .map((a, i) => {
      const fired = a.firedAt ? ' pchip--fired' : '';
      const state = a.firedAt ? '已触发，点击重新布防' : a.on ? '已启用，点击暂停' : '已暂停，点击启用';
      return `<span class="pchip-wrap">
        <button type="button" class="pchip ${a.on ? 'pchip--on' : ''}${fired}" data-act="toggle" data-i="${i}" aria-pressed="${a.on}" aria-label="提醒 ${nf(
        a.p,
        2
      )}，${state}"><i></i>${nf(a.p, 2)}${a.firedAt ? '<em>已触发</em>' : ''}</button>
        <button type="button" class="pchip__x" data-act="del" data-i="${i}" aria-label="删除提醒 ${nf(
        a.p,
        2
      )}" title="删除">×</button>
      </span>`;
    })
    .join('');
  renderPaLog();
}

// 事件委托：chip 的 DOM 每次重绘都会换，不能逐个挂监听
$('#priceChips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const i = Number(btn.dataset.i);
  const item = priceAlerts[i];
  if (!item) return;
  if (btn.dataset.act === 'del') {
    priceAlerts.splice(i, 1);
    savePa();
    renderPriceChips();
    paHint(`已删除 ${nf(item.p, 2)}`);
    return;
  }
  if (item.firedAt) {
    delete item.firedAt;
    paHint(`${nf(item.p, 2)} 已重新布防`);
  } else {
    item.on = !item.on;
    paHint(`${nf(item.p, 2)} ${item.on ? '已启用' : '已暂停'}`);
  }
  savePa();
  renderPriceChips();
});

function checkPriceAlerts(d) {
  const px = d.price.last;
  if (!Number.isFinite(px)) return;
  for (const a of priceAlerts) {
    // 已触发过的停在“已触发”，要用户点掉才重新布防：不再随价格漂移自动复位
    if (!a.on || a.firedAt) continue;
    if (Math.abs(px - a.p) <= a.p * 0.0004) {
      a.firedAt = Date.now();
      paLog = [{ p: a.p, at: a.firedAt }, ...paLog].slice(0, 4);
      savePa();
      savePaLog();
      renderPriceChips();
      notify({ lvl: 'danger', k: `价格 ${nf(a.p, 2)}`, x: `现价 ${nf(px, 2)}，已触及提醒价` });
      announce(`警告：价格 ${nf(a.p, 2)} 已触及。现价 ${nf(px, 2)}`);
    }
  }
}

/* ────────────────────────── 实测置信度 ────────────────────────── */
function renderValidation(d) {
  const el = $('#valid');
  const v = d.validation;
  if (!v || !v.rule || !v.rule['1']) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const r1 = v.rule['1'];
  const r2 = v.rule['2'];
  const b1 = v.baseline['1'];
  const cells = [
    ['信号次数', `${r1.n}`, ''],
    ['1R 胜率', `${nf(r1.winRate, 1)}%`, ''],
    ['扣费后期望', `${r1.net > 0 ? '+' : ''}${nf(r1.net, 2)}R`, r1.net > 0 ? 'up' : 'down'],
    ['2R 扣费后期望', `${r2.net > 0 ? '+' : ''}${nf(r2.net, 2)}R`, r2.net > 0 ? 'up' : 'down'],
    ['对照：无条件做空', `${nf(b1.winRate, 1)}% / ${nf(b1.net, 2)}R`, ''],
  ];
  el.innerHTML = `
    <h3 class="valid__title">这套规则的实测表现（旧版骨架）
      <em>1H · ${esc(v.sample.from)} 至 ${esc(v.sample.to)} · ${v.sample.bars} 根 · 区间 ${v.sample.changePct}%</em>
    </h3>
    <div class="valid__grid">
      ${cells.map(([k, val, c]) => `<div><span>${esc(k)}</span><b class="${c}">${val}</b></div>`).join('')}
    </div>
    <p class="valid__note">
      1R 期望值标准误 ${nf(r1.se, 2)}R，规则与无条件做空基准的净期望差 ${nf(v.diff['1'], 2)}R；
      <b>这些摘要不足以证明统计优势</b>。样本主要为下跌区间，尚无样本外与交易重叠校正证据。
      这只是旧版做空骨架的近似验证，不覆盖本次新增的确认与风控规则。
    </p>`;
}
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
  const px = d.price.last;
  const above = d.levels.filter((l) => l.price > px).sort((a, b) => b.price - a.price);
  const below = d.levels.filter((l) => l.price <= px).sort((a, b) => b.price - a.price);
  const row = (l) => {
    const dist = ((l.price - px) / px) * 100;
    return `<div class="lv ${l.side === 'res' ? 'lv--res' : 'lv--sup'} ${l.key ? 'lv--key' : ''}" title="${esc(l.sources.join(' · '))}">
      <span class="lv__px">${nf(l.price)}</span>
      <span class="lv__pct">${signed(dist)}%</span>
      <span class="lv__src">${esc(l.sources.slice(0, 2).join(' · '))}</span>
    </div>`;
  };
  const now = `<div class="lv lv--now"><span class="lv__px">${nf(px)}</span><span class="lv__pct">现价</span><span class="lv__src">24h ${nf(d.price.low24h)} – ${nf(d.price.high24h)}</span></div>`;
  $('#ladder').innerHTML = above.map(row).join('') + now + below.map(row).join('');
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
let chartTf = '1H';
let chartBars = null;

/* 箱体是可选叠加：按钮控制，默认关闭，选择记在本机。
   关掉时既不画箱体，也不占着说明面板的高度。 */
const BOX_KEY = 'ethBoxOverlay';
let boxVisible = (() => {
  try {
    return localStorage.getItem(BOX_KEY) === 'on';
  } catch {
    return false;
  }
})();

function applyBoxVisibility() {
  const panel = $('#boxbox');
  if (panel) panel.hidden = !boxVisible;
  const btn = $('#boxToggle');
  if (btn) {
    btn.setAttribute('aria-pressed', String(boxVisible));
    btn.classList.toggle('box-toggle--on', boxVisible);
  }
  const legend = document.querySelector('.chart-legend');
  if (legend) legend.hidden = !boxVisible;
  if (data) {
    renderBoxPanel(data);
    if ($('#detail').open) drawChart();
  }
}

function setBoxVisible(next) {
  boxVisible = !!next;
  try {
    localStorage.setItem(BOX_KEY, boxVisible ? 'on' : 'off');
  } catch {
    /* 隐私模式下不持久化，本次会话仍然生效 */
  }
  applyBoxVisibility();
}

async function loadChart(tf) {
  chartTf = tf;
  document.querySelectorAll('.tfbtn').forEach((b) => {
    const active = b.dataset.tf === tf;
    b.classList.toggle('tfbtn--on', active);
    b.setAttribute('aria-pressed', String(active));
  });
  if (tf === '1H' && data) {
    chartBars = data.ohlc1h;
    renderBoxPanel(data);
    drawChart();
    return;
  }
  try {
    const r = await fetch(`/api/chart?tf=${encodeURIComponent(tf)}`, { cache: 'no-store' });
    const j = await r.json();
    if (j.ok && j.bars) {
      chartBars = j.bars;
      if (data) renderBoxPanel(data);
      drawChart();
    }
  } catch {
    /* 切换失败时保留上一张图 */
  }
}

function drawChart() {
  const cv = $('#chart');
  if (!cv || !data) return;
  const rect = cv.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 40 || H < 40) return;

  const source = chartTf === '1H' ? data.ohlc1h : chartBars || data.ohlc1h;
  const bars = (source || []).slice(-140);
  if (bars.length < 2 || !Number.isFinite(data.price.last)) return;
  const closes = bars.map((b) => b.c);
  const px = data.price.last;
  const theme = chartTheme();
  const trend = chartTrend(theme);

  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const padR = 72;
  const padT = 10;
  const padB = 18;
  const volH = Math.min(58, Math.max(34, H * 0.17));
  const gapV = 14;
  const priceTop = padT;
  const priceH = H - padT - padB - volH - gapV;
  const priceBot = priceTop + priceH;
  const volTop = priceBot + gapV;

  // 箱体先算出来，量度目标要一起纳入纵轴范围，否则目标线画到画布外
  const boxModel = boxVisible && window.BoxTheory ? window.BoxTheory.detect(bars) : null;
  const focusBox = boxModel && (boxModel.active || boxModel.boxes[boxModel.boxes.length - 1] || null);
  const targetMarks = focusBox ? [focusBox.top, focusBox.low, focusBox.upTarget, focusBox.downTarget] : [];
  const lo = Math.min(...closes, px, ...bars.map((b) => b.l), ...targetMarks) * 0.999;
  const hi = Math.max(...closes, px, ...bars.map((b) => b.h), ...targetMarks) * 1.001;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * priceH;

  const plotW = W - padR - 10;
  const stepX = plotW / bars.length;
  const cw = Math.max(1.2, Math.min(stepX * 0.6, 7));
  const xc = (i) => 4 + stepX * (i + 0.5);

  const step = niceStep(hi - lo, 6);
  ctx.font = '10px "Cascadia Mono", Consolas, monospace';
  ctx.textBaseline = 'middle';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const yy = y(v);
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, yy + 0.5);
    ctx.lineTo(W - padR + 6, yy + 0.5);
    ctx.stroke();
    ctx.fillStyle = theme.ink3;
    ctx.fillText(nf(v, 0), W - padR + 10, yy);
  }

  // K 线 + 成交量
  const UP = trend.up;
  const DOWN = trend.down;
  const maxV = Math.max(...bars.map((b) => b.v), 1);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const rising = b.c >= b.o;
    const col = rising ? UP : DOWN;
    const cx = xc(i);

    // 影线
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1, Math.min(cw * 0.22, 1.4));
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.moveTo(cx, y(b.h));
    ctx.lineTo(cx, y(b.l));
    ctx.stroke();

    // 实体
    const yO = y(b.o);
    const yC = y(b.c);
    const topY = Math.min(yO, yC);
    const bodyH = Math.max(1, Math.abs(yC - yO));
    ctx.fillStyle = col;
    ctx.fillRect(cx - cw / 2, topY, cw, bodyH);
    ctx.globalAlpha = 1;

    // 成交量
    const vh = (b.v / maxV) * (volH - 2);
    ctx.fillStyle = chartAlpha(col, 0.32);
    ctx.fillRect(cx - cw / 2, volTop + (volH - 2) - vh, cw, vh);
  }

  // 价格区与成交量区的分隔
  ctx.strokeStyle = theme.line;
  ctx.beginPath();
  ctx.moveTo(0, volTop - gapV / 2);
  ctx.lineTo(W - padR, volTop - gapV / 2);
  ctx.stroke();

  for (const l of data.levels) {
    if (l.price < lo || l.price > hi) continue;
    const yy = y(l.price);
    ctx.save();
    ctx.setLineDash(l.key ? [5, 4] : [2, 5]);
    ctx.strokeStyle = l.key ? chartAlpha(theme.wait, 0.55) : l.side === 'res' ? chartAlpha(theme.bear, 0.38) : chartAlpha(theme.bull, 0.38);
    ctx.lineWidth = l.key ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(W - padR, yy);
    ctx.stroke();
    ctx.restore();
  }

  // ── 箱体理论：横盘区间 + 突破后的量度目标 ─────────────────────
  drawBoxes(ctx, { bars, model: boxModel, box: focusBox, W, padR, y, xc, theme, px, hi, lo });

  const yy = y(px);
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = chartAlpha(theme.ink2, 0.45);
  ctx.beginPath();
  ctx.moveTo(0, yy);
  ctx.lineTo(W - padR, yy);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = theme.ink;
  ctx.beginPath();
  ctx.arc(xc(bars.length - 1), yy, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(xc(bars.length - 1), yy, 6, 0, Math.PI * 2);
  ctx.fillStyle = chartAlpha(theme.ink, 0.16);
  ctx.fill();

  // 右轴现价标签
  ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
  const tag = nf(px, 2);
  const tw = ctx.measureText(tag).width;
  const tagX = W - padR + 5;
  const tagW = Math.min(tw + 12, padR - 9);
  const tagH = 16;
  ctx.fillStyle = theme.ink;
  ctx.fillRect(tagX, yy - tagH / 2, tagW, tagH);
  ctx.fillStyle = theme.onLight;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(tag, tagX + 6, yy + 0.5);
  ctx.textBaseline = 'alphabetic';

  const tick = Math.max(1, Math.ceil(bars.length / 7));
  const spanH = (bars[bars.length - 1].t - bars[0].t) / 3600000;
  const showDate = spanH > 36;
  ctx.fillStyle = theme.ink3;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  let prevLabel = '';
  for (let i = 0; i < bars.length; i += tick) {
    const xx = xc(i);
    if (xx < 40 || xx > W - padR - 40) continue;
    const dt = new Date(bars[i].t);
    const label = showDate
      ? `${dt.getMonth() + 1}-${String(dt.getDate()).padStart(2, '0')}`
      : dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (label === prevLabel) continue;
    prevLabel = label;
    ctx.fillText(label, xx, H - 2);
  }
  ctx.textAlign = 'left';

  const note = $('#chart-note');
  if (note) {
    const spanH = Math.round((bars[bars.length - 1].t - bars[0].t) / 3600000);
    note.textContent = `近 ${spanH} 小时 · ${nf(lo, 0)}–${nf(hi, 0)}`;
  }
}

/* ────────────────────────── 细节：箱体绘制 ──────────────────────────
   实线矩形 = 已确认的箱体，虚线延伸 = 突破后的量度目标。
   箱体只做几何描述；量度目标是等距投影，不是概率预测。 */
function drawBoxes(ctx, opts) {
  const { model, box, W, padR, y, xc, theme, px } = opts;
  if (!boxVisible || !model || !box) return null;
  const plotRight = W - padR;
  const boxes = model.boxes || [];
  const focus = box;

  ctx.save();
  // 先画历史箱体，弱化；再画最近一个，强调。这样能看出横盘—突破的节奏。
  boxes.forEach((b, index) => {
    const isFocus = b === focus || index === boxes.length - 1;
    const startX = Math.max(0, xc(b.startIndex));
    const endX = Math.min(plotRight, xc(b.endIndex));
    const width = Math.max(2, endX - startX);
    const topY = y(b.top);
    const lowY = y(b.low);
    const height = Math.max(1, lowY - topY);
    if (lowY < 0 || topY > opts.hi && topY > 0) { /* 超出画布时仍画，交给裁剪 */ }

    ctx.fillStyle = chartAlpha(theme.wait, isFocus ? 0.1 : 0.045);
    ctx.fillRect(startX, topY, width, height);

    if (isFocus) {
      // 只有焦点箱体画通栏虚线；历史箱体只留矩形轮廓，避免整张图被横线切碎
      ctx.strokeStyle = chartAlpha(theme.wait, 0.62);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(startX, topY + 0.5);
      ctx.lineTo(plotRight, topY + 0.5);
      ctx.moveTo(startX, lowY + 0.5);
      ctx.lineTo(plotRight, lowY + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = chartAlpha(theme.wait, isFocus ? 0.42 : 0.2);
    ctx.lineWidth = 1;
    ctx.setLineDash(isFocus ? [] : [2, 3]);
    ctx.strokeRect(startX + 0.5, topY + 0.5, width, Math.max(1, height));
    ctx.setLineDash([]);

    // 突破点：小三角
    if (b.status !== 'active' && b.breakIndex > 0) {
      const bx = Math.min(plotRight, xc(b.breakIndex));
      const up = b.status === 'up';
      const by = y(up ? b.top : b.low);
      ctx.beginPath();
      ctx.moveTo(bx, by + (up ? -9 : 9));
      ctx.lineTo(bx - 4, by + (up ? -3 : 3));
      ctx.lineTo(bx + 4, by + (up ? -3 : 3));
      ctx.closePath();
      ctx.fillStyle = chartAlpha(up ? theme.bull : theme.bear, 0.9);
      ctx.fill();
    }
  });

  // 焦点箱体的量度目标
  const broke = focus.status === 'up' ? 'up' : focus.status === 'down' ? 'down' : null;
  const target = broke === 'up' ? focus.upTarget : broke === 'down' ? focus.downTarget : null;
  const startX = Math.max(0, xc(focus.startIndex));
  const endX = Math.min(plotRight, xc(focus.endIndex));
  const topY = y(focus.top);
  const lowY = y(focus.low);

  if (target != null) {
    const targetY = y(target);
    const tone = broke === 'up' ? theme.bull : theme.bear;
    ctx.strokeStyle = chartAlpha(tone, 0.66);
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(startX, targetY + 0.5);
    ctx.lineTo(plotRight, targetY + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);

    // 量度箭头：箱顶 → 目标（或箱底 → 目标）
    const fromY = broke === 'up' ? topY : lowY;
    const arrowX = Math.min(plotRight - 14, Math.max(startX + 14, endX));
    ctx.strokeStyle = chartAlpha(tone, 0.85);
    ctx.beginPath();
    ctx.moveTo(arrowX, fromY);
    ctx.lineTo(arrowX, targetY);
    ctx.stroke();
    const dir = broke === 'up' ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(arrowX, targetY);
    ctx.lineTo(arrowX - 3.5, targetY - dir * 6);
    ctx.lineTo(arrowX + 3.5, targetY - dir * 6);
    ctx.closePath();
    ctx.fillStyle = chartAlpha(tone, 0.95);
    ctx.fill();
  }

  ctx.font = '600 9.5px "Cascadia Mono", Consolas, monospace';
  ctx.textBaseline = 'middle';
  /* 标签做成左侧竖排 + 引线：焦点箱体常常只有几根 K 线宽，
     贴在箱体内部或右侧都会和现价标签、箱顶/量度线挤在一起。 */
  const labels = [
    { text: `箱顶 ${nf(focus.top, 2)}`, priceY: topY, color: chartAlpha(theme.wait, 0.98) },
    { text: `箱底 ${nf(focus.low, 2)}`, priceY: lowY, color: chartAlpha(theme.wait, 0.98) },
  ];
  if (target != null) {
    labels.push({ text: `量度 ${nf(target, 2)}`, priceY: y(target), color: chartAlpha(broke === 'up' ? theme.bull : theme.bear, 0.98) });
  }
  labels.sort((a, b) => a.priceY - b.priceY);

  const maxW = Math.max(...labels.map((item) => ctx.measureText(item.text).width));
  let labelX = startX - maxW - 14;
  if (labelX < 2) labelX = Math.min(plotRight - maxW - 6, startX + 6);
  let cursorY = -Infinity;
  labels.forEach((item) => {
    const rowY = Math.max(item.priceY, cursorY + 13);
    cursorY = rowY;
    // 底板：标签压在 K 线上也要能读出来
    ctx.fillStyle = chartAlpha(theme.surface || '#1a1a1d', 0.86);
    ctx.fillRect(labelX - 3, rowY - 7, maxW + 6, 14);
    ctx.fillStyle = item.color;
    ctx.textAlign = 'left';
    ctx.fillText(item.text, labelX, rowY);
    // 引线：标签右缘 → 箱体左边界对应价位
    ctx.strokeStyle = chartAlpha(item.color, 0.4);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(labelX + maxW + 3, rowY);
    ctx.lineTo(startX - 1, item.priceY);
    ctx.stroke();
  });

  // 现价在箱内时，在右边界画一个位置刻度
  if (Number.isFinite(px) && px >= focus.low && px <= focus.top) {
    ctx.fillStyle = chartAlpha(theme.ink, 0.7);
    ctx.fillRect(endX - 1, topY, 2, Math.max(1, lowY - topY));
    ctx.fillStyle = chartAlpha(theme.ink, 0.55);
    ctx.fillRect(endX - 4, y(px) - 1, 8, 2);
  }
  ctx.restore();
  return { broke, target };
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
  if (!el || !boxVisible) return;
  const api = window.BoxTheory;
  if (!api) {
    el.innerHTML = '<p class="box-empty">箱体模块未加载。</p>';
    return;
  }
  const source = chartTf === '1H' ? d.ohlc1h : chartBars || d.ohlc1h;
  const model = api.detect((source || []).slice(-140));
  const box = model.active || model.boxes[model.boxes.length - 1] || null;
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
syncPosInputs();
renderPriceChips();

$('#paForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = Number($('#paPrice').value);
  if (!Number.isFinite(v) || v <= 0) return;
  if (!priceAlerts.some((a) => Math.abs(a.p - v) < 0.01)) priceAlerts.push({ p: v, on: true });
  $('#paPrice').value = '';
  savePa();
  renderPriceChips();
});

['pSide', 'pEntry', 'pStop', 'pQty'].forEach((id) => {
  const el = $('#' + id);
  const onChange = () => {
    const v = readPosInputs();
    renderPosValidation(v);
    // 手动改过仓位就不再声称“方案漂移”：那已经不是采用的那份
    saveAdopted(null);
    $('#drift').hidden = true;
    // 手改之后旧快照不能再用，否则撤销会把用户刚输的数覆盖掉
    flatUndo = null;
    $('#posUndo').hidden = true;
    if (data) {
      renderPosition(data);
      renderAlerts(data); // 只刷新展示，不在这里触发通知（避免输入过程中误报）
    }
  };
  el.addEventListener('input', onChange);
  el.addEventListener('change', onChange);
});

$('#pNotify').addEventListener('click', async () => {
  const btn = $('#pNotify');
  if (!('Notification' in window)) {
    btn.textContent = '不支持通知';
    return;
  }
  if (Notification.permission === 'granted') {
    btn.textContent = '提醒已开启';
    btn.classList.add('btn--on');
    beep(1);
    return;
  }
  const p = await Notification.requestPermission();
  if (p === 'granted') {
    btn.textContent = '提醒已开启';
    btn.classList.add('btn--on');
    beep(1);
    new Notification('提醒已开启', { body: '触及止损、接近止损、回到关键位时会通知你。' });
  } else {
    btn.textContent = '通知被拒绝';
  }
});

let flatUndo = null;
let flatTimer = null;

$('#pFlat').addEventListener('click', () => {
  if (!flatUndo) flatUndo = { ...pos };
  pos.qty = 0;
  $('#pQty').value = '0';
  localStorage.setItem(POS_KEY, JSON.stringify(pos));
  firedIds.clear();
  firedAt.clear();
  $('#alertbar').hidden = true;
  $('#posUndo').hidden = false;
  clearTimeout(flatTimer);
  flatTimer = setTimeout(() => {
    $('#posUndo').hidden = true;
    flatUndo = null;
  }, 10000);
  if (data) {
    renderPosition(data);
    renderAlerts(data);
    document.title = `${nf(data.price.last)} · ETH 结构台`;
  }
});

$('#posUndoBtn').addEventListener('click', () => {
  if (!flatUndo) return;
  pos = { ...flatUndo };
  syncPosInputs();
  localStorage.setItem(POS_KEY, JSON.stringify(pos));
  if (data) {
    renderPosition(data);
    renderAlerts(data);
  }
  $('#posUndo').hidden = true;
  flatUndo = null;
  clearTimeout(flatTimer);
});

$('#paAuto').addEventListener('click', () => {
  if (!data) return;
  const px = data.price.last;
  const m15 = data.stats.m15 && data.stats.m15.bb;
  const cands = [
    m15 && m15.upper,
    m15 && m15.lower,
    data.nearest && data.nearest.res && data.nearest.res.price,
    data.nearest && data.nearest.sup && data.nearest.sup.price,
    data.price.high24h,
    data.price.low24h,
  ].filter((v) => Number.isFinite(v) && Math.abs(v / px - 1) <= 0.03);
  const uniq = [];
  for (const v of cands) {
    const p = Math.round(v * 100) / 100;
    if (!uniq.some((u) => Math.abs(u - p) / p < 0.0015)) uniq.push(p);
  }
  if (!uniq.length) {
    paHint('附近没有可用关键位');
    return;
  }
  // 追加而不是覆盖：以前一点就把用户自己设的提醒全冲掉了
  const fresh = uniq.filter((p) => !priceAlerts.some((a) => Math.abs(a.p - p) / p < 0.0015));
  if (!fresh.length) {
    paHint('没有新的关键位（现有提醒已覆盖）');
    return;
  }
  const room = Math.max(0, 8 - priceAlerts.length);
  const added = fresh.slice(0, room).map((p) => ({ p, on: true }));
  if (!added.length) {
    paHint(`已有 ${priceAlerts.length} 条提醒，先删几条再加`);
    return;
  }
  priceAlerts = priceAlerts.concat(added);
  savePa();
  renderPriceChips();
  const dropped = fresh.length - added.length;
  paHint(`已添加 ${added.length} 个关键位${dropped ? `（超出 8 条上限，忽略 ${dropped} 个）` : ''}`);
});

if ('Notification' in window && Notification.permission === 'granted') {
  $('#pNotify').textContent = '提醒已开启';
  $('#pNotify').classList.add('btn--on');
}

document.querySelectorAll('.tfbtn').forEach((btn) => {
  btn.addEventListener('click', () => loadChart(btn.dataset.tf));
});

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

const detail = $('#detail');
detail.addEventListener('toggle', () => {
  if (detail.open && data) {
    renderLadder(data);
    renderEtf(data);
    renderTf(data);
    renderStates(data);
    renderBoxPanel(data);
    requestAnimationFrame(drawChart);
  }
});

/* 箱体叠加开关：默认关闭，打开后同时显示图上的箱体、量度目标和下方说明。 */
$('#boxToggle').addEventListener('click', () => {
  setBoxVisible(!boxVisible);
  announce(boxVisible ? '已显示箱体与量度目标' : '已隐藏箱体');
});
applyBoxVisibility();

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
  if ($('#chartDetail').open && data) {
    drawMini();
    MarketChart.render(data);
    MarketChart.planRange(currentSelectedPlan, deskPlanState.locked ? deskPlanState.snapshot : null);
  }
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
    if (detail.open) {
      drawChart();
      if (boxVisible) renderBoxPanel(data);
    }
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
renderPosValidation();
applyUpdown();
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
