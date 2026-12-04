'use strict';
window.MarketChart = (() => {
  const $ = s => document.querySelector(s);
  const container = $('#marketChart');
  let chart, series, priceLine, snapshot, quote, timeframe = '1H', lastData = '', lastColours = '', controller, loading = false;
  let lastFetched = 0, bars = [], levels = [], levelSignature = '';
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
  function colours() {
    const reverse = document.body.dataset.upcolor === 'red';
    const up = reverse ? '#f18e88' : '#6ac6a5', down = reverse ? '#6ac6a5' : '#f18e88';
    if (lastColours === up || !series) return;
    lastColours = up;
    series.applyOptions({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down });
  }
  function ensure() {
    if (chart) return true;
    if (!window.LightweightCharts) { container.hidden = true; $('#mini').hidden = false; return false; }
    chart = LightweightCharts.createChart(container, {
      autoSize: true,
      layout: { background: { type: 'solid', color: '#151c27' }, textColor: '#9caec8', fontFamily: 'system-ui, sans-serif', fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: '#ffffff04' }, horzLines: { color: '#ffffff0a' } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .12, bottom: .08 } },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false, rightOffset: 3 },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: '#8fb6ff88', labelBackgroundColor: '#344e78' }, horzLine: { color: '#8fb6ff88', labelBackgroundColor: '#344e78' } },
      localization: { locale: 'zh-CN', timeFormatter: t => new Date(t * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) },
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, mouseWheel: false, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    series = chart.addSeries(LightweightCharts.CandlestickSeries, { borderVisible: false, priceLineVisible: false, lastValueVisible: false });
    priceLine = series.createPriceLine({ price: 1, color: '#a8c7ff', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, lineVisible: false, title: '报价' });
    chart.subscribeCrosshairMove(event => legend(event.seriesData.get(series) || bars[bars.length - 1]));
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
    if (!d || !ensure()) return false;
    snapshot = d; colours();
    if (timeframe === '1H') {
      setBars(d.ohlc1h);
      $('#marketChartStatus').textContent = `1H 视图 · ${time(d.source.fetchedAt)} 检查`;
    } else if (!loading && Date.now() - lastFetched >= 10000) load(timeframe);
    const nearest = d.nearest || {};
    const key = JSON.stringify([nearest.sup && nearest.sup.price, nearest.res && nearest.res.price]);
    if (key !== levelSignature) {
      levels.forEach(line => series.removePriceLine(line));
      levels = [['sup','支撑','#6ac6a566'],['res','阻力','#f18e8866']].filter(([k]) => nearest[k]).map(([k,title,color]) => series.createPriceLine({ price: nearest[k].price, color, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: false, title }));
      levelSignature = key;
    }
    if (quote) quoteLine(quote);
    return true;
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
  new MutationObserver(colours).observe(document.body, { attributes: true, attributeFilter: ['data-upcolor'] });
  return { render, quote: quoteLine };
})();
