#!/usr/bin/env node
// Runs all tests:  node tests/run.js
// Needs Node.js. Installs the helper's one dependency (ws) if it isn't there yet.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const server = path.join(__dirname, '..', 'server');
if (!fs.existsSync(path.join(server, 'node_modules', 'ws'))) {
  console.log('Installing ws for the helper...');
  execSync('npm install --no-audit --no-fund --silent', { cwd: server, stdio: 'inherit' });
}
const { summary } = require('./lib');

(async () => {
  for (const [name, file] of [['Product name & version', './product.test.js'], ['Shared memory & skills', './store.test.js'], ['Extension pages start', './pages.test.js'], ['Extension (simulated browser)', './extension.test.js'], ['Uninstaller (in a throwaway folder)', './uninstall.test.js'], ['Autotest for other computers', './autotest.test.js'], ['Relay to the Antigravity app', './relay.test.js'], ['Slack control (pretend Slack)', './slack.test.js'], ['Helper (fake browsers + fake Antigravity)', './helper.test.js']]) {
    console.log(`\n${name}`);
    await require(file)();
  }
  const { passed, failed } = summary();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
