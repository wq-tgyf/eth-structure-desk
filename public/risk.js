(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TradeRisk = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const DEFAULTS = Object.freeze({ riskPct: 0.5, feePct: 0.05, slippagePct: 0.02, fundingPct: 0, minNetRR: 2 });
  const LIMITS = Object.freeze({ tradePct: 1, totalPct: 1, dayPct: 2, weekPct: 5, losses: 3 });
  const number = v => v === null || v === undefined || String(v).trim() === '' ? NaN : Number(v);

  /** USDT linear exposure; costs are assumptions, not exchange account rates. No leverage. */
  function size(plan, input = {}) {
    const o = { ...DEFAULTS, ...input };
    const entry = number(plan && (plan.entry ?? ((plan.entryLow + plan.entryHigh) / 2)));
    const stop = number(plan && plan.stop);
    const target = number(plan && plan.targets && plan.targets[0]);
    const equity = number(o.equity);
    const riskPct = number(o.riskPct);
    const feePct = number(o.feePct), slippagePct = number(o.slippagePct), fundingPct = number(o.fundingPct);
    const side = plan && plan.side;
    const errors = [];
    if (![entry, stop, target, equity].every(v => Number.isFinite(v) && v > 0)) errors.push('权益、入场、止损和第一目标必须为正数');
    if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > LIMITS.tradePct) errors.push('单笔风险须大于 0 且不超过 1%');
    if (![feePct, slippagePct, fundingPct].every(v => Number.isFinite(v) && v >= 0 && v <= 5)) errors.push('成本须为 0–5% 的有限数值');
    if (side !== 'long' && side !== 'short') errors.push('方向无效');
    const sign = side === 'long' ? 1 : -1;
    if (!(sign * (entry - stop) > 0 && sign * (target - entry) > 0)) errors.push('止损或目标位于错误方向');
    if (errors.length) return { valid: false, errors, qty: 0, netRR: null };
    const rate = (feePct + slippagePct) / 100;
    const funding = entry * fundingPct / 100;
    const entryCost = entry * rate;
    const stopCost = stop * rate + entryCost + funding;
    const targetCost = target * rate + entryCost + funding;
    const unitLoss = Math.abs(entry - stop) + stopCost;
    const netReward = Math.abs(target - entry) - targetCost;
    const budget = equity * riskPct / 100;
    const cashQty = equity / (entry + entryCost);
    if (![unitLoss, netReward, budget, cashQty].every(Number.isFinite) || unitLoss <= 0 || cashQty <= 0) {
      return { valid: false, errors: ['价格或权益超出可计算范围'], qty: 0, netRR: null };
    }
    // Round down; rounding up could exceed the stated loss budget.
    const qty = Math.floor(Math.min(budget / unitLoss, cashQty) * 1e6) / 1e6;
    if (!Number.isFinite(qty) || qty <= 0) return { valid: false, errors: ['数量超出可计算范围或低于工具精度'], qty: 0, netRR: null };
    const worstLoss = qty * unitLoss;
    const netRR = netReward / unitLoss;
    return {
      valid: true, errors: [], entry, stop, target, qty, unitLoss, netReward, netRR,
      grossRR: Math.abs(target - entry) / Math.abs(entry - stop),
      estimatedStopCosts: qty * stopCost, estimatedTargetCosts: qty * targetCost,
      worstLoss, actualRiskPct: worstLoss / equity * 100, budget,
      notional: qty * entry, cashLimited: cashQty < budget / unitLoss,
      meetsRR: netRR >= DEFAULTS.minNetRR, ...{ feePct, slippagePct, fundingPct },
    };
  }

  function session(input = {}, projectedRiskPct = 0) {
    const fields = [
      ['dayLossPct', '当日亏损'], ['weekLossPct', '当周亏损'],
      ['openRiskPct', '已有持仓风险'], ['consecutiveLosses', '连续亏损笔数'],
    ];
    const missing = [], errors = [], values = {};
    for (const [key, label] of fields) {
      const v = number(input[key]);
      values[key] = v;
      if (!Number.isFinite(v)) missing.push(label);
      else if (v < 0 || (key !== 'consecutiveLosses' && v > 100) || (key === 'consecutiveLosses' && !Number.isInteger(v))) errors.push(`${label}数值无效`);
    }
    const reasons = [];
    if (values.dayLossPct >= LIMITS.dayPct || values.dayLossPct + values.openRiskPct + projectedRiskPct > LIMITS.dayPct + 1e-9) reasons.push('当日亏损含在险仓位与本计划将触及或超过 2%，暂停新增风险');
    if (values.weekLossPct >= LIMITS.weekPct || values.weekLossPct + values.openRiskPct + projectedRiskPct > LIMITS.weekPct + 1e-9) reasons.push('当周亏损含在险仓位与本计划将触及或超过 5%，暂停新增风险');
    if (values.consecutiveLosses >= LIMITS.losses) reasons.push('连续亏损已达 3 笔，先复盘');
    if (values.openRiskPct >= LIMITS.totalPct || values.openRiskPct + projectedRiskPct > LIMITS.totalPct + 1e-9) reasons.push('已有风险加本计划将超过 1% 总风险上限');
    return { ready: !missing.length && !errors.length && !reasons.length, missing, errors, reasons };
  }

  function preflight({ plan, input, account, thesis, qualityReady, now = Date.now() }) {
    const sizing = size(plan, input);
    const limits = session(account, sizing.actualRiskPct || 0);
    const reasons = [...sizing.errors, ...limits.errors, ...limits.reasons];
    if (limits.missing.length) reasons.push('手动补充：' + limits.missing.join('、'));
    if (!String(thesis || '').trim()) reasons.push('填写本次判断依据');
    if (!qualityReady) reasons.push('核心行情或已收盘 K 线不可用 / 已过期');
    if (!plan || !Number.isFinite(plan.validUntil) || now >= plan.validUntil) reasons.push('预案已到期，请重新检查');
    if (sizing.valid && !sizing.meetsRR) reasons.push('扣成本后第一目标盈亏比低于 2:1');
    if (plan && plan.targetBasis === 'projection') reasons.push('目标只有 R 倍数投影，缺少结构位依据');
    return { ready: reasons.length === 0, reasons, sizing, limits, liveEligible: false, edge: 'unverified' };
  }

  function record({ plan, thesis, review, now = Date.now(), price }) {
    return {
      version: 1, id: `${now}-${plan ? plan.id : 'watch'}`, createdAt: now,
      mode: 'research', state: plan ? 'pending' : 'watch',
      thesis: String(thesis || '').trim().slice(0, 1000), observedPrice: price,
      expiresAt: plan ? plan.validUntil : now + 30 * 60000,
      // Deep copy freezes entry/stop/targets and the original review; live ticks never edit it.
      plan: plan ? JSON.parse(JSON.stringify(plan)) : null,
      review: review ? JSON.parse(JSON.stringify(review)) : null,
      statisticalEdge: 'unverified', realOrderSent: false,
    };
  }
  return { DEFAULTS, LIMITS, number, size, session, preflight, record };
});
