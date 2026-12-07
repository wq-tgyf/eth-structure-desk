'use strict';
window.MarketChart = (() => {
  const $ = s => document.querySelector(s);
  const container = $('#marketChart');
  let chart, series, priceLine, snapshot, quote, timeframe = '1H', lastData = '', controller, loading = false;
  let lastFetched = 0, bars = [], levels = [], planLines = [], levelSignature = '', planSignature = '', themeSignature = '';
  let selectedPlan = null, lockedPlan = null;

  const FALLBACK_THEME = Object.freeze({
    surface: '#1a1a1d',
    surface3: '#2b2b30',
    ink: '#f5f5f7',
    ink3: '#a8a8b0',
    line: 'rgba(255,255,255,0.09)',
    grid: 'rgba(255,255,255,0.06)',
    bull: '#5fc39b',
    bear: '#e8837b',
    accentInk: '#241a0c',
    mono: '"Cascadia Mono", ui-monospace, Consolas, monospace',
  });

  /* 颜色只从 CSS 变量读取；变量尚未生效时使用与石墨主题一致的兜底值。 */
  function readTheme() {
    const css = getComputedStyle(document.documentElement);
    const read = (name, fallback) => {
      const value = css.getPropertyValue(name).trim();
      return value || fallback;
    };
    return {
      surface: read('--surface', FALLBACK_THEME.surface),
      surface3: read('--surface-3', FALLBACK_THEME.surface3),
      ink: read('--ink', FALLBACK_THEME.ink),
      ink3: read('--ink-3', FALLBACK_THEME.ink3),
      line: read('--line', FALLBACK_THEME.line),
      grid: read('--chart-grid', FALLBACK_THEME.grid),
      bull: read('--bull', FALLBACK_THEME.bull),
      bear: read('--bear', FALLBACK_THEME.bear),
      accentInk: read('--accent-ink', FALLBACK_THEME.accentInk),
      mono: read('--mono', FALLBACK_THEME.mono),
    };
  }

  function alpha(color, value) {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(color).trim());
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      const n = parseInt(h.slice(0, 6), 16);
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${value})`;
    }
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(String(color).trim());
    if (rgb) {
      const parts = rgb[1].replace(/[\/,]/g, ' ').split(/\s+/).filter(Boolean);
      if (parts.length >= 3) {
        const [r, g, b] = parts.map(Number);
        if ([r, g, b].every(Number.isFinite)) return `rgba(${r},${g},${b},${value})`;
      }
    }
    return color;
  }

  function levelColor(theme, side) {
    return alpha(side === 'sup' ? theme.bull : theme.bear, 0.45);
  }

  /* 主题或涨跌偏好变化时只 applyOptions，不重建图表、不重新请求行情。 */
  function colours() {
    const theme = readTheme();
    const reverse = document.body.dataset.upcolor === 'red';
    const up = reverse ? theme.bear : theme.bull;
    const down = reverse ? theme.bull : theme.bear;
    const signature = JSON.stringify([theme, up, down]);
    if (signature === themeSignature) return;
    themeSignature = signature;

    if (series) {
      series.applyOptions({
        upColor: up, downColor: down, wickUpColor: up, wickDownColor: down,
        borderUpColor: up, borderDownColor: down,
      });
    }
    if (chart) {
      chart.applyOptions({
        layout: {
          background: { type: 'solid', color: theme.surface },
          textColor: theme.ink3,
          fontFamily: theme.mono,
          panes: { separatorColor: theme.line },
        },
        grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
        crosshair: {
          vertLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 },
          horzLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 },
        },
      });
    }
    if (priceLine) {
      priceLine.applyOptions({
        color: alpha(theme.ink, 0.55),
        axisLabelColor: theme.ink,
        axisLabelTextColor: theme.accentInk,
      });
    }
    levels.forEach(item => item.line.applyOptions({ color: levelColor(theme, item.side) }));
  }
  const fmt = n => Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const time = t => new Date(t).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  function resetView() {
    if (!chart || !bars.length) return;
    const count = matchMedia('(max-width: 760px)').matches ? 48 : 90;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars.length - count), to: bars.length + 3 });
  }
  function legend(bar) {
    if (!bar) return;
    $('#chartValues').textContent = `开 ${fmt(bar.open)}  高 ${fmt(bar.high)}  低 ${fmt(bar.low)}  收 ${fmt(bar.close)}`;
  }
  function ensure() {
    if (chart) return true;
    if (!window.LightweightCharts) { container.hidden = true; $('#mini').hidden = false; return false; }
    const theme = readTheme();
    chart = LightweightCharts.createChart(container, {
      autoSize: true,
      layout: { background: { type: 'solid', color: theme.surface }, textColor: theme.ink3, fontFamily: theme.mono, fontSize: 11, attributionLogo: true, panes: { separatorColor: theme.line } },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .12, bottom: .08 } },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false, rightOffset: 3 },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 }, horzLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 } },
      localization: { locale: 'zh-CN', timeFormatter: t => new Date(t * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) },
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, mouseWheel: false, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    series = chart.addSeries(LightweightCharts.CandlestickSeries, { borderVisible: false, priceLineVisible: false, lastValueVisible: false });
    priceLine = series.createPriceLine({ price: 1, color: alpha(theme.ink, 0.55), lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, lineVisible: false, axisLabelColor: theme.ink, axisLabelTextColor: theme.accentInk, title: '报价' });
    chart.subscribeCrosshairMove(event => legend(event.seriesData.get(series) || bars[bars.length - 1]));
    themeSignature = '';
    colours();
    return true;
  }
  function setBars(rows, reset = false) {
    const cleaned = (rows || []).filter(b => [b.t,b.o,b.h,b.l,b.c].every(Number.isFinite))
      .map(b => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c }));
    const next = [...new Map(cleaned.map(bar => [bar.time, bar])).values()].sort((a,b) => a.time - b.time);
    const signature = timeframe + JSON.stringify(next);
    if (signature !== lastData) {
      const first = !lastData;
      bars = next; series.setData(next); lastData = signature;
      if (first || reset) resetView();
      legend(next[next.length - 1]);
    }
  }
  function quoteLine(q) {
    quote = q;
    if (!chart || !q || !q.price) return;
    priceLine.applyOptions({ price: q.price.last, lineVisible: true, axisLabelVisible: true });
  }
  async function load(tf) {
    if (controller) controller.abort();
    const request = new AbortController(); controller = request; loading = true;
    $('#marketChartStatus').textContent = `正在加载 ${tf} K 线…`;
    try {
      const r = await fetch(`/api/chart?tf=${encodeURIComponent(tf)}`, { cache: 'no-store', signal: request.signal });
      const data = await r.json();
      if (!r.ok || !data.ok || !Array.isArray(data.bars) || !data.bars.length) throw new Error('无 K 线');
      if (tf !== timeframe || request.signal.aborted) return;
      const reset = lastData.slice(0, timeframe.length) !== timeframe;
      setBars(data.bars, reset); lastFetched = Date.now();
      $('#marketChartStatus').textContent = `${tf} 视图 · ${time(lastFetched)} 检查`;
    } catch (error) {
      if (error.name !== 'AbortError' && tf === timeframe) $('#marketChartStatus').textContent = `${tf} 加载失败，保留上次图表；请重选周期重试`;
    } finally { if (controller === request) loading = false; }
  }
  function render(d) {
    if (!d) return false;
    snapshot = d;
    const dock = $('#chartDetail');
    if (!dock || !dock.open || !ensure()) return false;
    colours();
    if (timeframe === '1H') {
      setBars(d.ohlc1h);
      $('#marketChartStatus').textContent = `1H 视图 · ${time(d.source.fetchedAt)} 检查`;
    } else if (!loading && Date.now() - lastFetched >= 10000) load(timeframe);
    const nearest = d.nearest || {};
    const key = JSON.stringify([nearest.sup && nearest.sup.price, nearest.res && nearest.res.price]);
    if (key !== levelSignature) {
      levels.forEach(item => series.removePriceLine(item.line));
      levels = [['sup','支撑'],['res','阻力']].filter(([k]) => nearest[k]).map(([side,title]) => ({
        side,
        line: series.createPriceLine({ price: nearest[side].price, color: levelColor(readTheme(), side), lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: false, title }),
      }));
      levelSignature = key;
    }
    if (quote) quoteLine(quote);
    paintPlanRange();
    return true;
  }
  function planRange(plan, locked) {
    selectedPlan = plan || null;
    lockedPlan = locked || null;
    paintPlanRange();
  }
  function paintPlanRange() {
    if (!series) return;
    const sources = [];
    if (lockedPlan) sources.push({ plan: lockedPlan, prefix: '锁定', style: LightweightCharts.LineStyle.Dashed });
    if (selectedPlan) sources.push({ plan: selectedPlan, prefix: lockedPlan ? '当前' : '预案', style: LightweightCharts.LineStyle.Dotted });
    const spec = sources.flatMap(({ plan, prefix, style }) => [
      { price: plan.entryLow, title: `${prefix}区间下沿`, style },
      ...(plan.entryHigh !== plan.entryLow ? [{ price: plan.entryHigh, title: `${prefix}区间上沿`, style }] : []),
    ]).filter(item => Number.isFinite(item.price));
    const signature = JSON.stringify(spec);
    if (signature === planSignature) return;
    planLines.forEach(line => series.removePriceLine(line));
    const color = alpha(readTheme().ink3, 0.8);
    planLines = spec.map(item => series.createPriceLine({
      price: item.price, color, lineWidth: 1, lineStyle: item.style,
      axisLabelVisible: true, title: item.title,
    }));
    planSignature = signature;
  }
  document.querySelectorAll('[data-market-tf]').forEach(button => button.addEventListener('click', () => {
    if (!snapshot || !ensure()) return;
    const next = button.dataset.marketTf;
    const changed = next !== timeframe;
    timeframe = next;
    document.querySelectorAll('[data-market-tf]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    if (controller) controller.abort();
    if (next === '1H') {
      loading = false; setBars(snapshot.ohlc1h, changed);
      $('#marketChartStatus').textContent = `1H 视图 · ${time(snapshot.source.fetchedAt)} 检查`;
    } else load(next);
  }));
  $('#chartFit').addEventListener('click', resetView);
  const themeObserver = new MutationObserver(colours);
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-upcolor', 'data-theme'] });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return { render, quote: quoteLine, planRange };
})();
