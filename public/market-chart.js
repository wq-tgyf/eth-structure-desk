'use strict';
window.MarketChart = (() => {
  const $ = s => document.querySelector(s);
  const container = $('#marketChart');
  let chart, series, priceLine, snapshot, quote, timeframe = '1H', lastData = '', controller, loading = false;
  let lastFetched = 0, bars = [], planLines = [], planSignature = '', themeSignature = '';
  let selectedPlan = null, lockedPlan = null;
  let switchPending = false, switchTimer = 0;

  const layers = {
    trend: true, extend: true, fitRails: true, levels: true,
    plan: !$('#outlook'), channel: false, box: false, horizontal: false, fib: false,
  };
  let closedBars = [], channel = [], boxes = null, stale = false;
  let priceStudies = null;
  let studiesDuration = 3600000;
  let requestDraw = () => {};
  let palette;
  try { layers.box = localStorage.getItem('ethBoxOverlay') === 'on'; } catch { /* in-memory settings */ }
  try {
    const saved = JSON.parse(localStorage.getItem('deskPriceStudiesV1') || '{}');
    layers.horizontal = saved?.horizontal === true;
    layers.fib = saved?.fib === true;
  } catch { /* in-memory settings */ }

  let outlookData = null, trendBand = null;
  const panels = { volume: true, macd: true };
  const indicators = new Map();
  let panelBars = [];
  let studyRows = new Map();
  let hoveredTime = null;

  // 与主图共用时间轴。切换周期时重新计算，换主题时只更新配色。
  function averages(values, period) {
    let value = values[0];
    return values.map(item => {
      value += 2 * (item - value) / (period + 1);
      return value;
    });
  }
  function fillPanels() {
    if (!panelBars.length || !chart || !LightweightCharts.HistogramSeries) return;
    const reverse = document.body.dataset.upcolor === 'red';
    const up = reverse ? palette.bear : palette.bull;
    const down = reverse ? palette.bull : palette.bear;
    const gold = palette.accent;
    const blue = palette.study;
    const values = panelBars.map(b => b.c);
    const fast = averages(values, 12), slow = averages(values, 26);
    const dif = fast.map((value, i) => value - slow[i]);
    const dea = averages(dif, 9);
    const hist = dif.map((value, i) => value - dea[i]);
    const volume = panelBars.map(b => b.v);
    const ma = volume.map((_, i) => i < 19 ? null : volume.slice(i - 19, i + 1).reduce((sum, v) => sum + v, 0) / 20);
    let paneIndex = 0;
    function plot(name, type, numbers, color, first = 0) {
      let plotSeries = indicators.get(name);
      if (!plotSeries) {
        plotSeries = chart.addSeries(type, {
          priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, lineWidth: 1,
          priceFormat: paneIndex === 1 && panels.volume ? { type: 'volume' } : deskMarket.priceFormat,
        }, paneIndex);
        indicators.set(name, plotSeries);
      }
      if (typeof color === 'string') plotSeries.applyOptions({ color });
      const rows = [];
      for (let i = first; i < numbers.length; i++) {
        if (!Number.isFinite(numbers[i])) continue;
        const point = { time: Math.floor(panelBars[i].t / 1000), value: numbers[i] };
        if (typeof color === 'function') point.color = color(i);
        rows.push(point);
      }
      plotSeries.setData(rows);
    }
    if (panels.volume) {
      paneIndex++;
      plot('volume', LightweightCharts.HistogramSeries, volume, i => alpha(panelBars[i].c >= panelBars[i].o ? up : down, .78));
      plot('vol20', LightweightCharts.LineSeries, ma, gold, 19);
    }
    if (panels.macd) {
      paneIndex++;
      plot('hist', LightweightCharts.HistogramSeries, hist, i => alpha(hist[i] >= 0 ? up : down, .8), 33);
      plot('dif', LightweightCharts.LineSeries, dif, blue, 25);
      plot('dea', LightweightCharts.LineSeries, dea, gold, 33);
    }
    studyRows = new Map(panelBars.map((bar, i) => [
      Math.floor(bar.t / 1000), { volume: bar.v, ma: ma[i], dif: i >= 25 ? dif[i] : null,
        dea: i >= 33 ? dea[i] : null, hist: i >= 33 ? hist[i] : null },
    ]));
    updateReadout(hoveredTime);
    const panes = chart.panes();
    if (container.dataset.paneCount !== String(panes.length)) {
      panes.forEach((pane, i) => pane.setStretchFactor?.(i === 0 ? 4 : 1));
      container.dataset.paneCount = String(panes.length);
    }
  }

  function updateReadout(t) {
    const row = studyRows.get(t) || studyRows.get(bars.at(-1)?.time);
    if (!row) return;
    const labels = [];
    if (panels.volume) labels.push(`成交量 ${fmt(row.volume)}　MA20 ${fmt(row.ma)}`);
    if (panels.macd) labels.push(`DIF ${fmt(row.dif)}　DEA ${fmt(row.dea)}　柱 ${fmt(row.hist)}`);
    $('#studyValues').textContent = labels.join('　');
  }

  document.querySelectorAll('[data-panel]').forEach(button => {
    button.addEventListener('click', () => {
      const name = button.dataset.panel;
      panels[name] = !panels[name];
      button.setAttribute('aria-pressed', String(panels[name]));
      const range = chart?.timeScale().getVisibleLogicalRange();
      for (const item of [...indicators.values()].reverse()) chart.removeSeries(item);
      indicators.clear();
      fillPanels();
      if (range) chart.timeScale().setVisibleLogicalRange(range);
      container.dataset.panels = Object.values(panels).filter(Boolean).length;
    });
  });

  // 已收盘分形，两端各等两根。触点为独立的摆动，单根影线不能决定轨宽。
  function fitBand(rows, duration) {
    let sample = rows.slice(-120);
    for (let i = sample.length - 1; i > 0; i--) {
      if (sample[i].t - sample[i - 1].t !== duration) {
        sample = sample.slice(i);
        break;
      }
    }
    const last = sample.length - 1;
    if (last < 16) return null;
    const median = values => values.sort((a,b) => a-b)[Math.floor(values.length / 2)];
    const ranges = sample.slice(1).map((b,i) => Math.max(b.h,sample[i].c)-Math.min(b.l,sample[i].c));
    const unit = median(ranges.slice(-28));
    if (!(unit > 0)) return null;
    const tolerance = unit * .38;
    const pivots = [];
    for (let i=2; i<=last-2; i++) {
      for (const side of [-1,1]) {
        const key = side === 1 ? 'h' : 'l';
        const price = sample[i][key];
        if ([-2,-1,1,2].every(k => side*(price-sample[i+k][key]) >= 0) &&
            price !== sample[i-1][key]) pivots.push({i,price,side});
      }
    }
    let best = null;
    for (const a of pivots) for (const b of pivots) {
      if (a.side !== b.side || b.i-a.i<7 || last-b.i>36 || last-a.i<15) continue;
      const slope = (b.price-a.price)/(b.i-a.i);
      const base = i => a.price+slope*(i-a.i);
      const offset = pivot => (pivot.price-base(pivot.i))*-a.side;
      const other = pivots.filter(v => v.i>a.i && v.side!==a.side);
      for (const seed of other) {
        const cluster = other.filter(v => Math.abs(offset(v)-offset(seed)) <= tolerance);
        if (cluster.length<2 || cluster.at(-1).i-cluster[0].i<5) continue;
        const width = median(cluster.map(offset));
        if (width < 1.6*unit || width > 9*unit) continue;
        const low = i => base(i)-(a.side===1 ? width : 0);
        let end = last, prior = 0, outside = 0, breach = 0;
        for (let i=a.i;i<=last;i++) {
          const price = sample[i].c;
          const side = price < low(i)-tolerance ? -1 : price > low(i)+width+tolerance ? 1 : 0;
          if (side && side===prior) { end=i-2; breach=side; break; }
          if (side) outside++;
          prior=side;
        }
        const span=end-a.i;
        if (end<b.i+2 || span<14 || last-end>9 || outside>span*.12) continue;
        const touches=[];
        for (const v of pivots) {
          if (v.i<a.i || v.i>end-2) continue;
          const price=low(v.i)+(v.side===1 ? width : 0);
          if (Math.abs(price-v.price)>tolerance) continue;
          if (touches.some(t=>t.side===v.side && v.i-t.i<4)) continue;
          touches.push({...v,t:sample[v.i].t,price});
        }
        const upper=touches.filter(t=>t.side===1).length;
        const lower=touches.length-upper;
        const turns=touches.filter((t,i)=>i && t.side!==touches[i-1].side).length;
        if (Math.min(upper,lower)<2 || turns<3 || last-touches.at(-1).i>22) continue;
        const score=4*turns+2*Math.min(upper,lower)+Math.min(span,48)/8
          -outside*2-(last-touches.at(-1).i)*.6-(last-end)*1.5-(breach?10:0);
        if (best && best.score>=score) continue;
        best={score,slope,width,sign:1,span,start:sample[a.i].t,end:sample[end].t,
          first:low(a.i),upper,lower,touches,breach,
          flat:Math.abs(slope*span)<width*.25,
          broken:breach ? sample[end+2] : null, testing:!breach && prior!==0};
      }
    }
    return best;
  }

  function drawTrend(ctx, mediaSize, x, y, stroke) {
    const band = trendBand;
    if (!layers.trend || !band) return;
    const left = x(band.start / 1000), right = x(band.end / 1000);
    if (left == null || right == null || right <= left || left >= mediaSize.width) return;
    const gold = document.documentElement.dataset.theme === 'dark' ? '#edbd68' : '#98600f';
    const color = alpha(gold, band.broken ? .72 : .95);
    const edge = mediaSize.width;
    const rails = [band.first, band.first + band.width * band.sign].map(price => {
      const start = [left, y(price)];
      const end = [right, y(price + band.slope * band.span)];
      const tip = [edge, end[1] + (end[1] - start[1]) * (edge - right) / (right - left)];
      return { start, end, tip };
    });
    ctx.save();
    for (const rail of rails) stroke([rail.start, rail.end], color, 1.6);
    if (layers.extend && right < edge) {
      // 延长实测斜率到绘图区右边界。破位后保留原通道作对照。
      ctx.beginPath();
      for (const point of [rails[0].end, rails[0].tip, rails[1].tip, rails[1].end]) {
        ctx.lineTo(...point);
      }
      ctx.closePath();
      ctx.fillStyle = alpha(gold, band.broken ? .035 : .065);
      ctx.fill();
      for (const rail of rails) {
        stroke([rail.end, rail.tip], alpha(gold, band.broken ? .63 : .86), 1.45, [7, 4]);
      }
    }
    const middle = key => [rails[0][key][0], (rails[0][key][1]+rails[1][key][1])/2];
    stroke([middle('start'),middle(layers.extend && right < edge ? 'tip' : 'end')],alpha(gold,.37),1,[2,5]);
    for (const {t,price} of band.touches) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x(t / 1000), y(price), 2.7, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (band.broken) {
      const bx = x(band.broken.t / 1000), by = y(band.broken.c);
      ctx.strokeStyle = gold;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(bx, by, 5, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  }

  function activeOutlook() {
    if (!outlookData || (!outlookData.post && stale)) return null;
    const expires = outlookData.selected?.validUntil;
    if (expires && expires <= Date.now()) return null;
    return outlookData;
  }

  function outlook(view) {
    outlookData = view;
    const mode = view?.mode || 'structure';
    if (container.dataset) container.dataset.mode = mode;
    document.querySelectorAll('[data-layer]').forEach(button => {
      const name = button.dataset.layer;
      const available = ['horizontal', 'fib'].includes(name) ||
        (name === 'levels' ? mode !== 'risk' : mode === 'structure');
      button.disabled = !available || (['extend','fitRails'].includes(name) && !layers.trend && !layers.channel) || (name === 'fitRails' && !layers.extend) || (name === 'plan' && !!view?.post);
      if (!button.dataset.hint) button.dataset.hint = button.title || button.textContent;
      button.title = button.disabled ? '在实时结构分析中使用' : button.dataset.hint;
    });
    paintPlanRange();
    requestDraw();
    paintLegend();
  }

  function showOutlook() {
    if (!chart || !bars.length) return;
    chart.priceScale('right').applyOptions({ autoScale: true });
    const scale = chart.timeScale();
    const visible = scale.getVisibleLogicalRange();
    const last = bars.length - 1;
    if (!visible || visible.to < last || visible.from > last) return resetView();
    const span = visible.to - visible.from;
    const to = last + span * rightFraction();
    scale.setVisibleLogicalRange({ from: to - span, to });
  }

  function rightFraction() {
    const mode = outlookData?.mode;
    if (mode === 'risk') return .27;
    if (mode === 'projection') return .25;
    return layers.extend && (layers.trend || layers.channel) ? .23 : .12;
  }

  // 价签只放在对应的价格高度。相距太近时保留高优先级价签，其余数值见图例。
  function drawOutlook(ctx, mediaSize, x, y, stroke, view, occupied) {
    const { width, height } = mediaSize;
    const start = x(bars.at(-1).time);
    if (start == null || start < 0 || start > width) return;
    const price = quote?.price?.last ?? bars.at(-1).close;
    const scene = view.selected;
    const gap = width - start;
    const risk = view.mode === 'risk';
    const projection = view.mode === 'projection';
    const tagSize = fmt(price).length * 7 + 34;
    const labelWidth = gap >= tagSize + 78 ? tagSize : 0;
    const room = Math.min(width * .31, gap - labelWidth - 8);
    const ink = palette.ink;
    ctx.save();
    ctx.font = '600 11px ' + palette.mono;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';

    function tag(value, color, text) {
      const top = y(value);
      if (!labelWidth || !Number.isFinite(top) || top < 10 || top > height - 10 ||
          occupied.some(v => Math.abs(v - top) < 20)) return;
      occupied.push(top);
      const label = text + ' ' + fmt(value);
      const w = ctx.measureText(label).width + 10;
      ctx.fillStyle = palette.surface;
      ctx.fillRect(width - w, top - 9, w, 18);
      ctx.fillStyle = alpha(color, .09);
      ctx.fillRect(width - w, top - 9, w, 18);
      ctx.fillStyle = color;
      ctx.fillText(label, width - 5, top);
    }

    function mark(value, color, title) {
      if (!Number.isFinite(value)) return;
      const top = y(value);
      stroke([[0, top], [width - 2, top]], alpha(color, .55), 1, [5, 4]);
      tag(value, color, title);
    }

    function zone(low, high, color) {
      const top = y(high), bottom = y(low);
      ctx.fillStyle = alpha(color, .09);
      ctx.fillRect(Math.max(0, start - width * .26), top, width - Math.max(0, start - width * .26), bottom - top);
    }

    function trace(values) {
      if (room < 28 || !values.length) return;
      const points = [[start, y(price)]];
      for (const value of values) {
        if (!Number.isFinite(value)) continue;
        const top = y(value);
        if (Math.abs(top - points.at(-1)[1]) < 5) continue;
        points.push([0, top]);
      }
      if (points.length < 2) return;
      const travel = points.slice(1).reduce((sum, p, i) => sum + Math.abs(p[1] - points[i][1]), 0);
      const length = Math.min(room, Math.max(room * .68, travel * 1.35));
      points.forEach((point, i) => { point[0] = start + length * i / (points.length - 1); });
      stroke(points, palette.study, 2);
      const tip = points.at(-1), prev = points.at(-2);
      const angle = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
      ctx.fillStyle = palette.study;
      ctx.beginPath();
      ctx.moveTo(...tip);
      for (const offset of [-.47, .47]) ctx.lineTo(tip[0] - 8 * Math.cos(angle + offset), tip[1] - 8 * Math.sin(angle + offset));
      ctx.closePath();
      ctx.fill();
    }

    if (risk && scene && room > 18) {
      const entry = y(scene.entry), left = start + 6, right = start + room;
      const target = scene.targets[0];
      for (const [value, color] of [[target, palette.bull], [scene.stop, palette.bear]]) {
        ctx.fillStyle = alpha(color, .17);
        ctx.fillRect(left, entry, right - left, y(value) - entry);
        stroke([[left, y(value)], [right, y(value)]], color, 1.3);
      }
      stroke([[left, entry], [right, entry]], ink, 1.4);
      tag(scene.entry, ink, '入');
      tag(scene.stop, palette.bear, '损');
      tag(target, palette.bull, '盈');
    } else if (projection && scene) {
      if (scene.band) {
        const [low, high] = scene.band;
        const pixels = Math.abs(y(low) - y(high));
        zone(low, high, palette.study);
        if (layers.levels) {
          mark(low, palette.bull, '撑');
          mark(high, palette.bear, '压');
        }
        if (!scene.tentative && pixels >= 24 && price >= low && price <= high) {
          const lowerFirst = price - low <= high - price;
          trace(lowerFirst ? [low, high, low] : [high, low, high]);
        }
      } else if (Number.isFinite(scene.via)) {
        if (layers.levels) {
          mark(view.floor, palette.bull, '撑');
          mark(view.ceiling, palette.bear, '压');
          mark(scene.id === 'falseBreak' ? scene.via : null, palette.ink3, '试');
        }
        trace([scene.via, scene.returnLevel, scene.destination]);
      } else {
        if (scene.entryHigh > scene.entryLow) zone(scene.entryLow, scene.entryHigh, palette.study);
        if (layers.levels) {
          mark(scene.entry, palette.study, '触');
          mark(scene.targets?.[0], palette.ink3, '目');
          mark(scene.stop, palette.bear, '损');
        }
        trace([scene.entry, ...(scene.targets || [])]);
      }
    } else if (layers.levels && !risk) {
      const { floor, ceiling } = view;
      if (floor && ceiling && Math.abs(y(floor) - y(ceiling)) < 20) {
        zone(floor, ceiling, palette.ink3);
      } else {
        mark(ceiling, palette.bear, '压');
        mark(floor, palette.bull, '撑');
      }
    }
    ctx.restore();
  }

  function horizontalRows() {
    const price = quote?.price?.last ?? bars.at(-1)?.close;
    return layers.horizontal && priceStudies
      ? window.PriceStudies.nearestLevels(priceStudies, price) : [];
  }

  function ratioLabel(ratio) {
    return (ratio * 100).toFixed(1).replace(/\.0$/, '') + '%';
  }

  function drawPriceStudies(ctx, mediaSize, x, y, stroke, occupied) {
    if (!priceStudies || (!layers.horizontal && !layers.fib)) return;
    const { width, height } = mediaSize;
    const fibLabels = [];
    const right = width - 2;
    ctx.save();
    ctx.font = '600 11px ' + palette.mono;
    ctx.textBaseline = 'middle';

    function priceTag(value, color, label, align, used, anchorX) {
      const top = y(value);
      if (!Number.isFinite(top) || top < 10 || top > height - 10 ||
          used.some(py => Math.abs(py - top) < 19)) return;
      const text = label + ' ' + fmt(value);
      const textWidth = ctx.measureText(text).width + 10;
      const left = align === 'right' ? width - textWidth : Math.max(0, anchorX);
      if (left < 0 || left + textWidth > (align === 'left' ? width * 0.65 : width)) return;
      used.push(top);
      ctx.fillStyle = palette.surface;
      ctx.fillRect(left, top - 9, textWidth, 18);
      ctx.fillStyle = alpha(color, .11);
      ctx.fillRect(left, top - 9, textWidth, 18);
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.fillText(text, left + 5, top);
    }

    const fib = layers.fib && priceStudies.fib;
    if (fib) {
      const startX = x(fib.start.time / 1000);
      const endX = x(fib.end.time / 1000);
      const startY = y(fib.start.price);
      const endY = y(fib.end.price);
      if ([startX, endX, startY, endY].every(Number.isFinite) && startX < right) {
        const left = Math.max(0, startX);
        const color = document.documentElement.dataset.theme === 'dark' ? '#b5a1ef' : '#7452b7';
        const zoneTop = y(fib.levels[2].price);
        const zoneBottom = y(fib.levels[4].price);
        if (Number.isFinite(zoneTop) && Number.isFinite(zoneBottom)) {
          ctx.fillStyle = alpha(color, .075);
          ctx.fillRect(left, Math.min(zoneTop, zoneBottom), right - left, Math.abs(zoneBottom - zoneTop));
        }
        stroke([[startX, startY], [endX, endY]], alpha(color, .7), 1.2, [4, 4]);
        for (const level of fib.levels) {
          const py = y(level.price);
          if (!Number.isFinite(py)) continue;
          const key = [0, .5, .618, 1].includes(level.ratio);
          if (left > 0) stroke([[0, py], [left, py]], alpha(color, .3), 1, [3, 5]);
          stroke([[left, py], [right, py]], alpha(color, key ? .75 : .42), key ? 1.2 : 1, key ? [] : [4, 3]);
          priceTag(level.price, color, ratioLabel(level.ratio), 'left', fibLabels, 4);
        }
        ctx.fillStyle = color;
        for (const [px, py] of [[startX, startY], [endX, endY]]) {
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }

    for (const level of horizontalRows()) {
      const startX = x(level.start / 1000);
      const py = y(level.price);
      if (!Number.isFinite(startX) || !Number.isFinite(py) || startX >= right) continue;
      const color = level.side > 0 ? palette.bear : palette.bull;
      const label = level.count > 1
        ? (level.side > 0 ? '压' : '撑') + '×' + level.count
        : '拐点';
      stroke([[Math.max(0, startX), py], [right, py]], alpha(color, .8), 1.25,
        level.count > 1 ? [] : [6, 4]);
      priceTag(level.price, color, label, 'right', occupied, 0);
    }
    ctx.restore();
  }

  function updateStudies() {
    channel = [];
    if (layers.channel) {
      for (let i = 19; i < closedBars.length; i++) {
        const windowBars = closedBars.slice(i - 19, i + 1);
        channel.push({
          time: closedBars[i].t / 1000,
          upper: Math.max(...windowBars.map(b => b.h)),
          lower: Math.min(...windowBars.map(b => b.l)),
        });
      }
    }
    const previous = boxes;
    boxes = layers.box && window.BoxTheory ? window.BoxTheory.detect(closedBars.slice(-140)) : null;
    if (boxes || previous) container.dispatchEvent(new Event('boxeschange'));
    requestDraw();
    paintLegend();
  }

  // Use the chart's own coordinates so overlays track pan, zoom, and price-axis changes.
  function drawStudies({ context: ctx, mediaSize }) {
    const view = activeOutlook();
    if (!bars.length || (!view && outlookData)) return;
    const scale = chart.timeScale();
    const x = time => scale.timeToCoordinate(Math.floor(time));
    const y = price => series.priceToCoordinate(price);
    const blue = palette.study;
    function stroke(points, color, width, dash = []) {
      ctx.beginPath();
      for (const [left, top] of points) ctx.lineTo(left, top);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.stroke();
    }

    const occupied = [];
    if (view && view.mode !== 'structure') {
      drawPriceStudies(ctx, mediaSize, x, y, stroke, occupied);
      drawOutlook(ctx, mediaSize, x, y, stroke, view, occupied);
      return;
    }
    if (channel.length) {
      const upper = channel.map(b => [x(b.time), y(b.upper)]);
      const lower = channel.map(b => [x(b.time), y(b.lower)]);
      ctx.beginPath();
      for (const [left, top] of upper.concat([...lower].reverse())) ctx.lineTo(left, top);
      ctx.fillStyle = alpha(blue, .055);
      ctx.fill();
      stroke(upper, blue, 1.25);
      stroke(lower, blue, 1.25);
      stroke(channel.map(b => [x(b.time), y((b.upper + b.lower) / 2)]), alpha(blue, .65), 1, [4, 4]);
    }
    if (channel.length && layers.extend) {
      const tail = channel.at(-1);
      const start = x(tail.time);
      if (start != null && start < mediaSize.width) {
        for (const value of [tail.upper, tail.lower]) {
          stroke([[start,y(value)],[mediaSize.width,y(value)]], alpha(blue,.65), 1.2, [5,4]);
        }
      }
    }
    if (boxes) {
      for (const box of boxes.boxes) {
        const left = x(box.startTime / 1000);
        const right = x(box.breakTime ? box.breakTime / 1000 : bars.at(-1).time);
        ctx.fillStyle = alpha(palette.accent, .09);
        ctx.fillRect(left, y(box.top), right - left, y(box.low) - y(box.top));
        ctx.setLineDash([5, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = palette.accent;
        ctx.strokeRect(left, y(box.top), right - left, y(box.low) - y(box.top));
      }
    }
    drawTrend(ctx, mediaSize, x, y, stroke);
    drawPriceStudies(ctx, mediaSize, x, y, stroke, occupied);
    if (view) drawOutlook(ctx, mediaSize, x, y, stroke, view, occupied);
  }

  const studyView = {
    renderer: () => ({ draw: target => target.useMediaCoordinateSpace(drawStudies) }),
  };
  const studies = {
    attached({ requestUpdate }) { requestDraw = requestUpdate; },
    paneViews: () => [studyView],
    autoscaleInfo(from, to) {
      if (from > bars.length - 1 || to < bars.length - 1) return null;
      const view = activeOutlook();
      const prices = horizontalRows().map(level => level.price);
      if (layers.fib && priceStudies?.fib)
        prices.push(priceStudies.fib.start.price, priceStudies.fib.end.price);
      const rangeFor = values => {
        const finite = values.filter(Number.isFinite);
        return finite.length
          ? { priceRange: { minValue: Math.min(...finite), maxValue: Math.max(...finite) } } : null;
      };
      // 图表传入的 to 可能被截到最后一根，实际右边界要包含空白的逻辑坐标。
      if (view?.mode === 'structure' || !outlookData) {
        if (!layers.extend || !layers.fitRails) return rangeFor(prices);
        const range = chart.timeScale().getVisibleLogicalRange();
        const last = bars.length - 1;
        if (!range || range.to < last || range.from > last) return null;
        if (layers.trend && trendBand) {
          const band = trendBand;
          const anchor = bars.findIndex(row => row.time === band.end / 1000);
          if (anchor >= 0) {
            for (const i of [Math.max(range.from,anchor-band.span),range.to + .5]) {
              const base = band.first + band.slope * (band.span + i - anchor);
              prices.push(base, base + band.sign * band.width);
            }
          }
        }
        if (layers.channel && channel.length) prices.push(channel.at(-1).upper, channel.at(-1).lower);
        return rangeFor(prices);
      }
      const scene = view?.selected;
      if (!scene || view.mode === 'structure') return rangeFor(prices);
      const scenario = view.mode === 'risk'
        ? [scene.entry, scene.stop, scene.targets[0]]
        : [scene.via, scene.returnLevel, scene.destination, scene.entry, scene.stop,
           ...(scene.band || []), ...(scene.targets || [])];
      return rangeFor([...prices, ...scenario]);
    },
  };

  function setStale(value) {
    if (stale === value) return;
    stale = value;
    requestDraw();
    paintLegend();
  }

  document.querySelectorAll('[data-layer]').forEach(button => {
    const name = button.dataset.layer;
    button.setAttribute('aria-pressed', String(layers[name]));
    button.addEventListener('click', () => {
      layers[name] = !layers[name];
      button.setAttribute('aria-pressed', String(layers[name]));
      if (name === 'box') {
        try { localStorage.setItem('ethBoxOverlay', layers.box ? 'on' : 'off'); } catch { /* session only */ }
      }
      if (['horizontal', 'fib'].includes(name)) {
        try {
          localStorage.setItem('deskPriceStudiesV1', JSON.stringify({
            horizontal: layers.horizontal, fib: layers.fib,
          }));
        } catch { /* in-memory settings */ }
        priceStudies = layers.horizontal || layers.fib
          ? window.PriceStudies?.calculate(closedBars, studiesDuration) ?? null : null;
      }
      if (['trend','extend','channel','fitRails','horizontal','fib'].includes(name)) {
        outlook(outlookData);
        if (chart) chart.priceScale('right').applyOptions({ autoScale: true });
      }
      if (series) {
        paintPlanRange();
        updateStudies();
      }
    });
  });

  const FALLBACK_THEME = Object.freeze({
    surface: '#1a1a1d',
    surface3: '#2b2b30',
    ink: '#f5f5f7',
    ink3: '#a8a8b0',
    line: 'rgba(255,255,255,0.09)',
    grid: 'rgba(255,255,255,0.06)',
    bull: '#5fc39b',
    bear: '#e8837b',
    accent: '#e8b86d',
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
      accent: read('--accent', FALLBACK_THEME.accent),
      accentInk: read('--accent-ink', FALLBACK_THEME.accentInk),
      study: read('--study', '#4f76e5'),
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

  /* 主题或涨跌偏好变化时只 applyOptions，不重建图表、不重新请求行情。 */
  function colours() {
    const theme = readTheme();
    palette = theme;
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
    if (panelBars.length) fillPanels();
    if (priceLine) {
      priceLine.applyOptions({
        color: alpha(theme.ink, 0.55),
        axisLabelColor: theme.ink,
        axisLabelTextColor: theme.accentInk,
      });
    }
    if (planLines.length) {
      /* 主题切换后预案线颜色随 --accent / --ink-3 更新；只重建价位线，不重建图表 */
      planSignature = '';
      paintPlanRange();
    }
  }
  const fmt = n => Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: deskMarket.digits, maximumFractionDigits: deskMarket.digits }) : '—';
  const time = t => new Date(t).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

  /* 报价 / 预案区间不放在原生价格轴上：Lightweight Charts 的 priceLine 轴标签
     不会避让刻度与彼此，价位接近时会叠成一团。改为图表下方的图例，轴只留价格刻度。 */
  function rangeText(plan) {
    if (!plan) return '';
    const low = Number(plan.entryLow), high = Number(plan.entryHigh);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return '';
    return low === high ? fmt(low) : `${fmt(Math.min(low, high))} – ${fmt(Math.max(low, high))}`;
  }
  function paintLegend() {
    const el = $('#chartKey');
    if (!el) return;
    const view = activeOutlook();
    const scene = view?.selected;
    const caption = $('#outlookCaption');
    const parts = [];
    if (caption) {
      const origin = view?.post ? '原帖永续 · 现货底图' : deskMarket.symbol + ' 现货';
      caption.textContent = view && view.mode !== 'structure' && scene ? `${origin} / ${scene.name}` : origin;
    }
    function item(style, title, value) {
      parts.push(`<span class="ck-item ck-${style}"><i></i>${title} <b>${value}</b></span>`);
    }
    if (Number.isFinite(quote?.price?.last)) item('quote', '现价', fmt(quote.price.last));
    if (view?.mode === 'risk' && scene) {
      const target = scene.targets[0];
      const change = value => {
        const pct = (value / scene.entry - 1) * 100;
        return fmt(value) + ' (' + (pct > 0 ? '+' : '') + pct.toFixed(2) + '%)';
      };
      item('plan', '入场', fmt(scene.entry));
      item('res', '止损', change(scene.stop));
      item('sup', '首目标', change(target));
      const rr = view.post ? Math.abs((target - scene.entry) / (scene.entry - scene.stop)) : scene.netRR;
      item('study', view.post ? '毛盈亏比' : '净盈亏比', Number.isFinite(rr) ? fmt(rr) + '∶1' : '—');
    } else if (view?.mode === 'projection' && scene) {
      if (scene.band) {
        item('study', scene.tentative ? '观察边界' : '震荡区间', scene.band.map(fmt).join(' – '));
      } else if (Number.isFinite(scene.via)) {
        item('study', '观察路径', [scene.via, scene.returnLevel, scene.destination].filter(Number.isFinite).map(fmt).join(' → '));
      } else {
        item('study', '条件位', scene.entryHigh > scene.entryLow ? rangeText(scene) : fmt(scene.entry));
        if (scene.targets?.length) item('sup', '目标', scene.targets.map(fmt).join(' → '));
        if (scene.stop) item('res', '止损', fmt(scene.stop));
      }
      parts.push('<span>情景示意 · 横轴未估算到达时间</span>');
    } else if (!view && outlookData) {
      parts.push('<span>点位已过期或数据待更新</span>');
    } else {
      if (layers.levels && view) {
        if (view.floor) item('sup', '主支撑', fmt(view.floor));
        if (view.ceiling) item('res', '主压力', fmt(view.ceiling));
      }
      if (layers.plan && !view?.post) {
        if (lockedPlan) item('locked', '锁定区间', rangeText(lockedPlan));
        if (selectedPlan) item('plan', lockedPlan ? '当前预案区间' : '预案区间', rangeText(selectedPlan));
      }
      if (layers.channel) item('study', '高低通道', channel.length ? '20 根' : '样本不足');
      if (layers.box) item('plan', '箱体', boxes?.boxes.length ? boxes.boxes.length + ' 个' : '待确认');
      if (layers.trend) {
        const band = trendBand;
        if (band) {
          const state = band.broken ? (band.breach<0?'已跌破下轨':'已突破上轨') : band.testing?'越轨待确认':'通道内';
          const name = band.flat?'横向通道':band.slope>0?'上升通道':'下降通道';
          item('plan', name, `${band.span+1} 根 · 上轨 ${band.upper} 次 / 下轨 ${band.lower} 次 · ${state}${layers.extend ? (band.broken ? ' · 虚线为失效通道' : ' · 虚线为延伸') : ''}`);
        } else parts.push('<span>未找到双侧各有两次独立触点的有效通道</span>');
      }
    }
    if (layers.horizontal) {
      const rows = horizontalRows();
      for (const side of [1, -1]) {
        const text = rows.filter(level => level.side === side)
          .map(level => fmt(level.price) + (level.count > 1 ? ' (×' + level.count + ')' : ' (拐点)')).join(' · ');
        if (text) item(side > 0 ? 'res' : 'sup', side > 0 ? '水平压力参考' : '水平支撑参考', text);
      }
      if (!rows.length) parts.push('<span>水平位等待已确认高低点</span>');
    }
    if (layers.fib) {
      const fib = priceStudies?.fib;
      if (fib) {
        item('fib', '斐波' + (fib.direction === 'up' ? '上升回撤' : '下降反弹'),
          fmt(fib.start.price) + ' → ' + fmt(fib.end.price));
        item('fib', '回撤位', fib.levels.map(level => ratioLabel(level.ratio) + ' ' + fmt(level.price)).join(' · '));
      } else parts.push('<span>斐波等待已确认的完整波段</span>');
    }
    const html = parts.join('');
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  function resetView() {
    if (!chart || !bars.length) return;
    chart.priceScale?.('right').applyOptions({ autoScale: true });
    const width = chart.timeScale().width?.() || container.clientWidth || 760;
    const count = Math.min(bars.length, Math.max(36, Math.min(110, Math.round(width / 8))));
    const fraction = rightFraction();
    const space = count * fraction / (1 - fraction);
    chart.timeScale().setVisibleLogicalRange({ from: bars.length - count, to: bars.length - 1 + space });
  }

  // 缩放焦点落在空白区时保留至少约三分之二的历史视野；回看历史时不跟随现价。
  let correctingRange = false;
  function constrainMargin(range) {
    if (!range || correctingRange || !bars.length) return;
    const span = range.to - range.from;
    const last = bars.length - 1;
    if (span <= 0 || range.to <= last + span * .34) return;
    correctingRange = true;
    const to = last + span * rightFraction();
    chart.timeScale().setVisibleLogicalRange({ from: to - span, to });
    correctingRange = false;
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
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .055, bottom: .055 } },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false, rightOffset: 0, lockVisibleTimeRangeOnResize: true },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 }, horzLine: { color: alpha(theme.ink3, 0.45), labelBackgroundColor: theme.surface3 } },
      localization: { locale: 'zh-CN', timeFormatter: t => new Date(t * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) },
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, mouseWheel: false, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    series = chart.addSeries(LightweightCharts.CandlestickSeries, { priceFormat: deskMarket.priceFormat, borderVisible: false, priceLineVisible: false, lastValueVisible: false });
    series.attachPrimitive?.(studies);
    chart.timeScale?.().subscribeVisibleLogicalRangeChange?.(constrainMargin);
    priceLine = series.createPriceLine({ price: 1, color: alpha(theme.ink, 0.55), lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, lineVisible: false, axisLabelColor: theme.ink, axisLabelTextColor: theme.accentInk, title: '报价' });
    chart.subscribeCrosshairMove(event => {
      hoveredTime = event.time ?? null;
      legend(event.seriesData.get(series) || bars.at(-1));
      updateReadout(hoveredTime);
    });
    themeSignature = '';
    colours();
    return true;
  }
  function setBars(rows, reset = false) {
    const cleaned = (rows || []).filter(b => [b.t,b.o,b.h,b.l,b.c].every(Number.isFinite));
    const ordered = [...new Map(cleaned.map(b => [Math.floor(b.t / 1000), b])).values()].sort((a,b) => a.t - b.t);
    const next = ordered.map(b => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c }));
    const duration = { '15m': 900000, '1H': 3600000, '4H': 14400000 }[timeframe];
    const now = Date.now();
    const confirmed = ordered.filter(b => b.confirmed === true && b.t + duration <= now);
    const signature = timeframe + JSON.stringify([next, confirmed.map(b => b.t), ordered.map(b => b.v)]);
    if (signature !== lastData) {
      const first = !lastData;
      bars = next;
      studiesDuration = duration;
      closedBars = confirmed;
      priceStudies = layers.horizontal || layers.fib
        ? window.PriceStudies?.calculate(confirmed, duration) ?? null : null;
      series.setData(next);
      lastData = signature;
      trendBand = fitBand(confirmed, duration);
      panelBars = ordered;
      fillPanels();
      if (first || reset) resetView();
      updateStudies();
      legend(next.find(row => row.time === hoveredTime) || next.at(-1));
    }
  }
  function quoteLine(q) {
    quote = q;
    if (!chart || !q || !q.price) return;
    priceLine.applyOptions({ price: q.price.last, lineVisible: true, axisLabelVisible: false });
    paintLegend();
  }
  /* 周期切换淡出：只在用户切换周期时标记；异步 bars 落地或失败/取消/超时后清除，绝不长期半透明。 */
  function reducedMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function setSwitching(on) {
    const dock = $('#chartDetail');
    if (dock && dock.classList) dock.classList.toggle('is-switching', !!on);
  }
  function beginSwitch() {
    if (reducedMotion()) { switchPending = false; setSwitching(false); return; }
    switchPending = true;
    setSwitching(true);
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = setTimeout(() => { switchPending = false; switchTimer = 0; setSwitching(false); }, 3000);
  }
  function endSwitch(delay = 180) {
    if (!switchPending) return;
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = setTimeout(() => { switchPending = false; switchTimer = 0; setSwitching(false); }, delay);
  }
  function cancelSwitch() {
    switchPending = false;
    if (switchTimer) { clearTimeout(switchTimer); switchTimer = 0; }
    setSwitching(false);
  }
  async function load(tf) {
    if (controller) controller.abort();
    const request = new AbortController(); controller = request; loading = true;
    $('#marketChartStatus').textContent = `正在加载 ${tf} K 线…`;
    try {
      const r = await fetch(`/api/chart?symbol=${deskMarket.symbol}&tf=${encodeURIComponent(tf)}`, { cache: 'no-store', signal: request.signal });
      const data = await r.json();
      if (data.instrument !== deskMarket.instrument) throw new Error('K 线交易对不符');
      if (!r.ok || !data.ok || !Array.isArray(data.bars) || !data.bars.length) throw new Error('无 K 线');
      if (tf !== timeframe || request.signal.aborted) return;
      const reset = lastData.slice(0, timeframe.length) !== timeframe;
      setBars(data.bars, reset); lastFetched = Date.now();
      $('#marketChartStatus').textContent = `${tf} 视图 · ${time(lastFetched)} 检查`;
      if (tf === timeframe) endSwitch();
    } catch (error) {
      if (error.name !== 'AbortError' && tf === timeframe) $('#marketChartStatus').textContent = `${tf} 加载失败，保留上次图表；请重选周期重试`;
      if (tf === timeframe) cancelSwitch();
    } finally { if (controller === request) loading = false; }
  }
  function switchInstrument() {
    lastData = '';
    hoveredTime = null;
    quote = null;
    priceStudies = null;
    if (series) series.applyOptions({ priceFormat: deskMarket.priceFormat });
    for (const [name, indicator] of indicators) {
      if (!name.toLowerCase().includes('vol')) indicator.applyOptions({ priceFormat: deskMarket.priceFormat });
    }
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
    if (quote) quoteLine(quote);
    paintPlanRange();
    return true;
  }
  function planRange(plan, locked) {
    selectedPlan = plan || null;
    lockedPlan = locked || null;
    requestDraw();
    paintLegend();
    paintPlanRange();
  }
  function paintPlanRange() {
    if (!series) return;
    const sources = [];
    const theme = readTheme();
    const show = layers.plan && !outlookData?.post && (!outlookData || outlookData.mode === 'structure');
    if (show && lockedPlan) sources.push({ plan: lockedPlan, prefix: '锁定', style: LightweightCharts.LineStyle.Dashed, color: alpha(theme.ink3, 0.8) });
    if (show && selectedPlan) sources.push({ plan: selectedPlan, prefix: lockedPlan ? '当前' : '预案', style: LightweightCharts.LineStyle.Dotted, color: alpha(theme.accent, 0.95) });
    const spec = sources.flatMap(({ plan, prefix, style, color }) => [
      { price: plan.entryLow, title: `${prefix}区间下沿`, style, color },
      ...(plan.entryHigh !== plan.entryLow ? [{ price: plan.entryHigh, title: `${prefix}区间上沿`, style, color }] : []),
    ]).filter(item => Number.isFinite(item.price));
    const signature = JSON.stringify(spec);
    if (signature === planSignature) return;
    planLines.forEach(line => series.removePriceLine(line));
    planLines = spec.map(item => series.createPriceLine({
      price: item.price, color: item.color, lineWidth: 1, lineStyle: item.style,
      axisLabelVisible: false, title: item.title,
    }));
    planSignature = signature;
    paintLegend();
  }
  document.querySelectorAll('[data-market-tf]').forEach(button => button.addEventListener('click', () => {
    if (!snapshot || !ensure()) return;
    const next = button.dataset.marketTf;
    const changed = next !== timeframe;
    timeframe = next;
    document.querySelectorAll('[data-market-tf]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    if (changed) beginSwitch();
    if (controller) controller.abort();
    if (next === '1H') {
      loading = false; setBars(snapshot.ohlc1h, changed);
      $('#marketChartStatus').textContent = `1H 视图 · ${time(snapshot.source.fetchedAt)} 检查`;
      if (changed) endSwitch();
    } else load(next);
  }));
  $('#chartFit').addEventListener('click', resetView);
  const themeObserver = new MutationObserver(colours);
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-upcolor', 'data-theme'] });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return { switchInstrument, render, quote: quoteLine, planRange, setStale, outlook, showOutlook, boxModel: () => boxes };
})();
