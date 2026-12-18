(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BoxTheory = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  /* 箱体理论（Darvas box）：横盘区间 → 箱顶 / 箱底 → 突破后按箱高做量度目标。
     这里只做几何识别与目标换算，不产生买卖信号，也不含胜率假设。 */
  const DEFAULTS = Object.freeze({
    hold: 3,            // 箱底在箱顶后要守住多少根，才算箱体成立
    minBars: 6,         // 箱体最少持续根数
    minHeightPct: 0.35, // 箱高下限（占箱顶价格），过窄的是噪音不是箱体
    maxHeightPct: 12,   // 箱高上限，超过通常说明在趋势里，不该叫箱体
    maxBoxes: 6,
  });

  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

  function normalize(bars) {
    if (!Array.isArray(bars)) return [];
    return bars
      .filter((b) => b && isNum(b.t) && isNum(b.o) && isNum(b.h) && isNum(b.l) && isNum(b.c) && b.h >= b.l)
      .slice()
      .sort((a, b) => a.t - b.t);
  }

  function pivotHigh(rows, i, hold) {
    const h = rows[i].h;
    for (let k = Math.max(0, i - hold); k <= Math.min(rows.length - 1, i + hold); k++) {
      if (k !== i && rows[k].h > h) return false;
    }
    return true;
  }

  function pivotLow(rows, i, hold) {
    const l = rows[i].l;
    for (let k = Math.max(0, i - hold); k <= Math.min(rows.length - 1, i + hold); k++) {
      if (k !== i && rows[k].l < l) return false;
    }
    return true;
  }

  /* 从箱顶开始找箱底：先记录最低点，等它连续 hold 根没被打穿，
     并且整体长度够 minBars，才认为箱体成立。中途收盘站上箱顶 = 没有箱体。 */
  function findBottom(rows, topIndex, top, o) {
    let low = Infinity;
    let lowIndex = -1;
    for (let k = topIndex + 1; k < rows.length; k++) {
      const bar = rows[k];
      if (bar.c > top) return { broke: true };
      if (bar.l < low) {
        low = bar.l;
        lowIndex = k;
      }
      const survived = lowIndex >= 0 && k - lowIndex >= o.hold;
      const longEnough = k - topIndex >= o.minBars;
      if (survived && longEnough) return { low, lowIndex, endIndex: k };
    }
    return { broke: false, incomplete: true };
  }

  function scanBreak(rows, from, top, low) {
    for (let m = from + 1; m < rows.length; m++) {
      if (rows[m].c > top) return { status: 'up', index: m };
      if (rows[m].c < low) return { status: 'down', index: m };
    }
    return { status: 'active', index: -1 };
  }

  /** 识别箱体：先找箱顶，再找箱底，最后扫描向上 / 向下突破。 */
  function detect(bars, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    const rows = normalize(bars);
    const out = { rows: rows.length, boxes: [], active: null, forming: null };
    if (rows.length < o.hold * 2 + o.minBars) return out;

    let i = Math.max(0, o.hold);
    let guard = 0;
    const limit = rows.length * 4;

    while (i < rows.length - 1 && guard++ < limit) {
      if (!pivotHigh(rows, i, o.hold)) {
        i += 1;
        continue;
      }
      const top = rows[i].h;
      const bottom = findBottom(rows, i, top, o);
      if (bottom.broke) {
        i += 1;
        continue;
      }
      if (bottom.incomplete) break;

      const height = top - bottom.low;
      const heightPct = (height / top) * 100;
      if (!(height > 0) || heightPct < o.minHeightPct || heightPct > o.maxHeightPct) {
        i += 1;
        continue;
      }

      const brk = scanBreak(rows, bottom.endIndex, top, bottom.low);
      const box = {
        top,
        low: bottom.low,
        height,
        heightPct,
        mid: bottom.low + height / 2,
        startIndex: i,
        lowIndex: bottom.lowIndex,
        endIndex: bottom.endIndex,
        startTime: rows[i].t,
        endTime: rows[bottom.endIndex].t,
        bars: bottom.endIndex - i + 1,
        status: brk.status,
        breakIndex: brk.index,
        breakTime: brk.index > 0 ? rows[brk.index].t : null,
        breakPrice: brk.index > 0 ? rows[brk.index].c : null,
        upTarget: top + height,
        downTarget: bottom.low - height,
      };
      out.boxes.push(box);
      if (out.boxes.length >= o.maxBoxes) break;
      if (brk.index > 0) i = brk.index;
      else break;
    }

    const last = out.boxes[out.boxes.length - 1] || null;
    out.active = last && last.status === 'active' ? last : null;

    // 突破之后可能已经在形成新箱体：只作“观察中”，不参与目标计算
    if (last && last.status !== 'active' && last.breakIndex > 0) {
      const tail = rows.slice(last.breakIndex);
      if (tail.length >= o.hold * 2) {
        const top = Math.max.apply(null, tail.map((b) => b.h));
        const low = Math.min.apply(null, tail.map((b) => b.l));
        const height = top - low;
        if (height > 0 && (height / top) * 100 <= o.maxHeightPct) {
          out.forming = { top, low, height, heightPct: (height / top) * 100, bars: tail.length, status: 'forming' };
        }
      }
    }

    return out;
  }

  /** 现价相对箱体的位置、量度目标与所处区域。 */
  function project(box, price) {
    if (!box || !isNum(box.top) || !isNum(box.low) || !(box.height > 0)) return null;
    const p = isNum(price) ? price : null;
    const positionPct = p == null ? null : ((p - box.low) / box.height) * 100;
    let zone = 'unknown';
    if (positionPct != null) {
      if (positionPct > 100) zone = 'above';
      else if (positionPct < 0) zone = 'below';
      else if (positionPct >= 66) zone = 'upper';
      else if (positionPct <= 33) zone = 'lower';
      else zone = 'middle';
    }
    return {
      positionPct,
      zone,
      upTarget: box.upTarget,
      downTarget: box.downTarget,
      mid: box.mid,
      height: box.height,
      heightPct: box.heightPct,
    };
  }

  const ZONE_TEXT = {
    above: '已站上箱顶',
    below: '已跌破箱底',
    upper: '箱体上沿',
    lower: '箱体下沿',
    middle: '箱体中部',
    unknown: '位置未知',
  };

  const STATUS_TEXT = {
    active: '箱内整理',
    up: '向上突破',
    down: '向下突破',
  };

  function fmt(v) {
    if (!isNum(v)) return '—';
    return v.toLocaleString('en-US', { minimumFractionDigits: v < 10 ? 4 : 2, maximumFractionDigits: v < 10 ? 4 : 2 });
  }

  /** 把箱体状态翻成人话，供页面直接渲染。 */
  function describe(box, price) {
    if (!box) {
      return {
        state: 'none',
        statusText: '未形成箱体',
        zoneText: '—',
        lines: ['当前 K 线数量不足，或价格没有走出可识别的横盘区间。箱体需要箱顶、箱底都经过确认，窄幅噪音不计。'],
      };
    }
    const info = project(box, price);
    const statusText = STATUS_TEXT[box.status] || '箱内整理';
    const zoneText = ZONE_TEXT[info.zone] || '—';
    const lines = [];
    if (box.status === 'active') {
      lines.push(`现价在箱体的 ${info.positionPct == null ? '未知' : Math.round(info.positionPct) + '%'} 位置。上破箱顶 ${fmt(box.top)} 后，量度目标 ${fmt(box.upTarget)}；跌破箱底 ${fmt(box.low)} 后，量度目标 ${fmt(box.downTarget)}。`);
      lines.push('箱内不追单：上下沿之间是噪音区，靠近箱顶追多、靠近箱底追空，止损都会被放得很远。');
      lines.push(`假突破判定：收盘回到箱内（${fmt(box.low)}–${fmt(box.top)}）视为失败突破，不按量度目标计算。`);
    } else if (box.status === 'up') {
      lines.push(`收盘 ${fmt(box.breakPrice)} 站上箱顶 ${fmt(box.top)}，按箱高 ${fmt(box.height)} 换算量度目标 ${fmt(box.upTarget)}。`);
      lines.push('量度目标是箱体高度的等距投影，不是对方向的承诺；到目标前遇到其它共振位要优先看结构位。');
      lines.push(`失效条件：收盘跌回箱内（${fmt(box.top)} 下方），本次突破按假突破处理。`);
    } else {
      lines.push(`收盘 ${fmt(box.breakPrice)} 跌破箱底 ${fmt(box.low)}，按箱高 ${fmt(box.height)} 换算量度目标 ${fmt(box.downTarget)}。`);
      lines.push('向下量度目标同样只是等距投影；若下方已有更强支撑，先以支撑位为实际目标。');
      lines.push(`失效条件：收盘回到箱内（${fmt(box.low)} 上方），本次跌破按假跌破处理。`);
    }
    return { state: box.status, statusText, zoneText, lines };
  }

  return { DEFAULTS, detect, project, describe, pivotHigh, pivotLow, normalize };
});
