// Tiny test helpers (no test framework needed).
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail !== undefined ? '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function summary() { return { passed, failed }; }
module.exports = { check, sleep, summary };
