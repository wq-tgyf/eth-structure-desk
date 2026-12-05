'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { springStep, resolveTheme } = require('../public/workspace');

test('sheet spring settles without overshoot at varied frame rates', () => {
  for (const dt of [1/30,1/60,1/120]) {
    let value = 0, velocity = 0;
    for (let t = 0; t < 1; t += dt) {
      const next = springStep(value, velocity, 1, dt);
      assert.ok(next.value >= value && next.value <= 1);
      ({ value, velocity } = next);
    }
    assert.ok(Math.abs(value - 1) < .001);
  }
});
test('retargeting preserves the on-screen position and velocity at the seam', () => {
  const opening = springStep(0,0,1,.08);
  assert.deepEqual(springStep(opening.value,opening.velocity,0,0),opening);
  const closing = springStep(opening.value,opening.velocity,0,.2);
  assert.ok(closing.value < opening.value);
  const reopened = springStep(closing.value,closing.velocity,1,1);
  assert.ok(Math.abs(reopened.value - 1) < .001);
});

test('theme resolution follows auto, explicit choice, and safe fallback', () => {
  assert.equal(resolveTheme('auto', false), 'dark');
  assert.equal(resolveTheme('auto', true), 'light');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme(undefined, true), 'light');
  assert.equal(resolveTheme('sepia', false), 'dark');
});
