'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
for (const file of ['server.js', 'lib/ta.js', 'public/app.js', 'tools/backtest.js', 'tools/check.js', 'test/smoke.test.js']) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  console.log(`Syntax OK: ${file}`);
}
