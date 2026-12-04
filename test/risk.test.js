'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Risk = require('../public/risk');
const now = 1800000000000;
const plan = { id: 'C', side: 'long', entry: 100, stop: 95, targets: [112], validUntil: now + 60000 };
const input = { equity: 1000, riskPct: 0.5, feePct: 0.1, slippagePct: 0.05, fundingPct: 0.02 };
const account = { dayLossPct: 0, weekLossPct: 0, openRiskPct: 0, consecutiveLosses: 0 };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('long loss and reward include both fills, adverse funding and correct exit price', () => {
  const r = Risk.size(plan, input);
  close(r.unitLoss, 5.3125);
  close(r.netReward, 11.662);
  close(r.netRR, 11.662 / 5.3125);
  assert.ok(r.worstLoss <= 5);
  assert.ok(r.qty > 0);
});
test('short cost uses its higher stop price and lower target price', () => {
  const r = Risk.size({ ...plan, side: 'short', stop: 105, targets: [88] }, input);
  close(r.unitLoss, 5.3275);
  close(r.netReward, 11.698);
  assert.ok(r.worstLoss <= 5);
});
test('no-leverage cap includes entry costs and reduces actual risk when cash-limited', () => {
  const r = Risk.size({ ...plan, stop: 99.99 }, { ...input, equity: 100, riskPct: 1 });
  assert.ok(r.cashLimited);
  assert.ok(r.qty * (100 + 0.15) <= 100);
  assert.ok(r.worstLoss <= 1);
});
test('cost can turn a gross 2R plan into a rejected net plan', () => {
  const r = Risk.size({ ...plan, targets: [110] }, input);
  assert.equal(r.grossRR, 2);
  assert.ok(r.netRR < 2);
  assert.equal(r.meetsRR, false);
});
test('invalid, empty, nonfinite and wrong-sided inputs cannot produce usable size', () => {
  for (const value of ['', null, Infinity, 'abc', -1, 0, 1.01]) {
    assert.equal(Risk.size(plan, { ...input, riskPct: value }).valid, false);
  }
  for (const p of [{ ...plan, stop: 101 }, { ...plan, targets: [99] }, { ...plan, side: 'other' }]) assert.equal(Risk.size(p, input).valid, false);
  assert.equal(Risk.size(plan, { ...input, feePct: '' }).valid, false);
  assert.equal(Risk.size(plan, { ...input, fundingPct: -1 }).valid, false);
  assert.equal(Risk.size(plan, { ...input, equity: 0.00000001 }).valid, false);
  assert.equal(Risk.size({ ...plan, entry: 1e-200, stop: 0.5e-200, targets: [3e-200] }, { ...input, equity: 1e308 }).valid, false);
});
test('missing account information is unknown, never assumed zero', () => {
  const r = Risk.session({});
  assert.equal(r.ready, false);
  assert.equal(r.missing.length, 4);
});
test('daily, weekly, streak and aggregate loss limits block at their boundaries', () => {
  for (const patch of [{ dayLossPct: 2 }, { weekLossPct: 5 }, { dayLossPct: 1.8 }, { weekLossPct: 4.8 }, { consecutiveLosses: 3 }, { openRiskPct: 0.6 }]) {
    const r = Risk.session({ ...account, ...patch }, 0.5);
    assert.equal(r.ready, false);
    assert.ok(r.reasons.length);
  }
  assert.equal(Risk.session({ ...account, openRiskPct: 0.5 }, 0.5).ready, true);
  assert.equal(Risk.session({ ...account, consecutiveLosses: 1.5 }).ready, false);
});
test('stale data, expired plan and missing thesis block research save; never authorize real trading', () => {
  const args = { plan, input, account, thesis: '结构条件', qualityReady: true, now };
  const good = Risk.preflight(args);
  assert.equal(good.ready, true);
  assert.equal(good.liveEligible, false);
  assert.equal(good.edge, 'unverified');
  for (const patch of [{ qualityReady: false }, { now: plan.validUntil }, { thesis: ' ' }, { account: {} }]) assert.equal(Risk.preflight({ ...args, ...patch }).ready, false);
});
test('judgment captures original plan and costs without mutating them on later changes', () => {
  const p = { ...plan, targets: [112] };
  const review = { netRR: 2.1, account: { dayLossPct: 0 } };
  const r = Risk.record({ plan: p, thesis: ' test ', review, now, price: 100 });
  p.stop = 90; p.targets[0] = 120; review.account.dayLossPct = 3;
  assert.equal(r.plan.stop, 95);
  assert.equal(r.plan.targets[0], 112);
  assert.equal(r.review.account.dayLossPct, 0);
  assert.equal(r.state, 'pending');
  assert.equal(r.realOrderSent, false);
  assert.equal(r.thesis, 'test');
});
test('projected targets without structure evidence never pass preflight', () => {
  const r = Risk.preflight({ plan: { ...plan, targets: [130], targetBasis: 'projection' }, input, account, thesis: 'test', qualityReady: true, now });
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some(x => x.includes('投影')));
});
