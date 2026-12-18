'use strict';

// All anchors come from completed, contiguous candles in the selected timeframe.
window.PriceStudies = (() => {
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };

  function context(rows, duration) {
    let sample = rows.slice(-120);
    for (let i = sample.length - 1; i > 0; i--) {
      if (sample[i].t - sample[i - 1].t !== duration) {
        sample = sample.slice(i);
        break;
      }
    }
    if (sample.length < 16) return null;
    const ranges = sample.slice(1).map((bar, i) =>
      Math.max(bar.h, sample[i].c) - Math.min(bar.l, sample[i].c));
    const unit = median(ranges.slice(-28));
    if (!(unit > 0)) return null;
    const pivots = [];
    const radius = 3;
    for (let i = radius; i < sample.length - radius; i++) {
      const left = sample.slice(i - radius, i);
      const right = sample.slice(i + 1, i + radius + 1);
      const bar = sample[i];
      if (left.every(b => b.h < bar.h) && right.every(b => b.h <= bar.h))
        pivots.push({ index: i, time: bar.t, price: bar.h, side: 1 });
      if (left.every(b => b.l > bar.l) && right.every(b => b.l >= bar.l))
        pivots.push({ index: i, time: bar.t, price: bar.l, side: -1 });
    }
    return { pivots, unit };
  }

  function horizontalLevels(pivots, unit) {
    const tolerance = unit * 0.55;
    const groups = [];
    for (const pivot of [...pivots].sort((a, b) => a.price - b.price)) {
      const last = groups.at(-1);
      if (last && pivot.price - last[0].price <= tolerance) last.push(pivot);
      else groups.push([pivot]);
    }
    return groups.map(group => {
      const touches = [];
      for (const pivot of [...group].sort((a, b) => a.index - b.index)) {
        if (!touches.length || pivot.index - touches.at(-1).index >= 4) touches.push(pivot);
      }
      return {
        price: median(touches.map(p => p.price)),
        start: touches[0].time,
        count: touches.length,
      };
    });
  }

  function nearestLevels(study, price) {
    if (!study || !Number.isFinite(price)) return [];
    const distance = level => Math.abs(level.price - price);
    const select = side => {
      const candidates = study.horizontal.filter(level =>
        side === 1 ? level.price > price : level.price <= price);
      candidates.sort((a, b) => distance(a) - distance(b));
      const nearby = candidates.filter(level => distance(level) <= study.unit * 12);
      const repeated = nearby.filter(level => level.count >= 2);
      // Keep individual pivots identifiable as weaker reference levels.
      const selected = repeated.length ? repeated.slice(0, 3) : candidates.slice(0, 1);
      return selected.map(level => ({ ...level, side }));
    };
    return [...select(1), ...select(-1)];
  }

  function fibonacci(pivots, unit) {
    const swings = [];
    // A candle that is both a pivot high and low has an unknown intrabar order.
    const ambiguous = new Set(pivots.filter((p, i) => pivots[i + 1]?.index === p.index).map(p => p.index));
    for (const pivot of pivots) {
      if (ambiguous.has(pivot.index)) continue;
      const previous = swings.at(-1);
      if (!previous) {
        swings.push(pivot);
      } else if (previous.side === pivot.side) {
        if (pivot.side * (pivot.price - previous.price) > 0)
          swings[swings.length - 1] = pivot;
      } else if (pivot.index - previous.index >= 4 &&
                 pivot.side * (pivot.price - previous.price) >= unit * 2.5) {
        swings.push(pivot);
      }
    }
    if (swings.length < 2) return null;
    const [start, end] = swings.slice(-2);
    const ratios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    return {
      start, end,
      direction: end.price > start.price ? 'up' : 'down',
      // Zero is the end of the impulse, 100% is its starting price.
      levels: ratios.map(ratio => ({
        ratio, price: end.price + (start.price - end.price) * ratio,
      })),
    };
  }

  function calculate(rows, duration) {
    const data = context(rows, duration);
    if (!data) return null;
    const { pivots, unit } = data;
    return {
      unit,
      horizontal: horizontalLevels(pivots, unit),
      fib: fibonacci(pivots, unit),
    };
  }

  return { calculate, nearestLevels };
})();
