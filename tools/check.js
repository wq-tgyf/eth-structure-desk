'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
for (const file of ['server.js', 'lib/ta.js', 'lib/market-review.js', 'lib/background-feed.js', 'public/risk.js', 'public/workspace.js', 'public/market-chart.js', 'public/box-theory.js', 'public/quote-state.js', 'public/review-ui.js', 'public/app.js', 'tools/backtest.js', 'tools/check.js', 'test/smoke.test.js', 'test/risk.test.js', 'test/review.test.js', 'test/snapshot.test.js', 'test/workspace.test.js', 'test/feeds.test.js', 'test/chart-theme.test.js', 'test/box-theory.test.js', 'test/chart-switch.test.js']) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  console.log(`Syntax OK: ${file}`);
}
