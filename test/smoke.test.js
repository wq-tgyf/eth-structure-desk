'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');

test('local HTTP serves the dashboard and health without exposing project files', { timeout: 15000 }, async () => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(e => e ? reject(e) : resolve()));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), NO_PROXY: '127.0.0.1,localhost,::1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', b => { output += b; });
  child.stderr.on('data', b => { output += b; });
  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => { cleanup(); reject(new Error('Server startup timed out: ' + output)); }, 5000);
      function cleanup() { clearTimeout(deadline); child.stdout.off('data', ready); child.off('exit', failed); child.off('error', error); }
      function ready() { if (output.includes('http://')) { cleanup(); resolve(); } }
      function failed(code) { cleanup(); reject(new Error(`Server exit ${code}: ${output}`)); }
      function error(e) { cleanup(); reject(e); }
      child.stdout.on('data', ready);
      child.once('exit', failed);
      child.once('error', error);
    });
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(base + '/api/health', { signal: AbortSignal.timeout(3000) });
    assert.equal(health.status, 200);
    assert.match(health.headers.get('content-type'), /application\/json/);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    const data = await health.json();
    assert.equal(data.ok, true);
    assert.equal(data.cache, 0);
    assert.ok(Number.isFinite(data.ts));
    for (const [url, type, fragment] of [
      ['/', /text\/html/, '<html lang="zh-CN">'],
      ['/app.js', /javascript/, 'function render('],
      ['/styles.css', /text\/css/, ':root'],
      ['/risk.js', /javascript/, 'TradeRisk'],
      ['/review-ui.js', /javascript/, 'PlanReview'],
      ['/workspace.js', /javascript/, 'springStep'],
      ['/workspace.css', /text\/css/, '.sidebar'],
      ['/index.html', /text\/html/, 'data-theme-choice'],
      ['/quote-state.js', /javascript/, 'QuoteState'],
      ['/market-chart.js', /javascript/, 'MarketChart'],
      ['/vendor/lightweight-charts-5.3.0.js', /javascript/, 'LightweightCharts'],
      ['/vendor/lucide.svg', /image\/svg/, '<symbol'],
    ]) {
      const response = await fetch(base + url, { signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200, url);
      assert.match(response.headers.get('content-type'), type);
      assert.ok((await response.text()).includes(fragment), url);
    }
    for (const url of ['/does-not-exist', '/server.js', '/HANDOFF.md', '/.git/config']) {
      const response = await fetch(base + url, { signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 404, url);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  }
});
