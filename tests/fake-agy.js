#!/usr/bin/env node
// Stand-in for the Antigravity CLI (agy), used by the tests. It speaks the same
// stream-json format the real agy uses (copied from real host.log output) and
// calls the auto-browser MCP relay like the real one does.
//   PROMPT CONTAINS   WHAT THE FAKE DOES
//   NETFAIL           first time: reports a retryable network error (tests auto-retry)
//   REMEMBER          also calls the remember tool
//   CALL {json}       calls this tool (name, arguments) instead of read_page
// Writes what it received to $GB_TEST_DIR (settings.log, prompts.log).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const args = process.argv.slice(2);
const dir = process.env.GB_TEST_DIR || '.';
if (args[0] === 'models') { console.log('Fetching available models...\ngemini-helium-low\tGemini Helium (Low)\ngemini-helium-medium\tGemini Helium (Medium)\ngemini-4-hydrogen-high\tGemini Hydrogen (High)'); process.exit(0); }
//   QUOTAOUT          first time: weekly limit is used up (usage shows 0% left) and agy fails like a dropped connection
if (args[0] === 'usage' && fs.existsSync(path.join(process.env.GB_TEST_DIR || '.', 'usage-hang'))) {
  // like agy stuck waiting for a sign-in: a child process keeps the output open
  require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},600000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  setInterval(() => {}, 1000);
} else if (args[0] === 'usage' && fs.existsSync(path.join(process.env.GB_TEST_DIR || '.', 'project-billing'))) {
  // what real agy says on an account billed to a Google Cloud project
  console.error('Error: no quota summary is available for this account'); process.exit(1);
} else if (args[0] === 'usage') {
  // each check shows a little less left, like real use (0.7, 0.69, ...)
  const cf = path.join(process.env.GB_TEST_DIR || '.', 'usage-count'); const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, 'utf8')) : 0;
  fs.writeFileSync(cf, String(n + 1));
  const left = fs.existsSync(path.join(process.env.GB_TEST_DIR || '.', 'quota-out')) ? 0 : 0.7 - n * 0.002;
  const group = (name, models, f) => ({ name, description: `Models within this group: ${models}`, buckets: [{ id: 'w', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: f, reset_time: '2026-12-25T20:53:16Z' }] });
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [group('Gemini Models', 'Gemini Helium, Gemini Hydrogen', left), group('Claude Models', 'Claude Sonnet', 0.5)] } } }));
  process.exit(0);
}

//   agy -p ... --conversation X   one-off answer (used for the "Continue in a new chat" handoff note)
if (args[0] === '-p') {
  fs.appendFileSync(path.join(dir, 'oneshot.log'), JSON.stringify(args) + '\n');
  console.log(JSON.stringify({ status: 'SUCCESS', response: 'Goal: file the HOA invoice\nDone so far: found it\nStill to do: pay it' }));
  process.exit(0);
}
fs.appendFileSync(path.join(dir, 'settings.log'), args[args.indexOf('--settings') + 1] + '\n');
fs.appendFileSync(path.join(dir, 'sessions.log'), (process.env.GB_SESSION || '') + '\n'); // the id our relay passes back
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const step = (o) => out({ event: 'step_update', step_update: { conversation_id: 'c9', ...o } });
out({ event: 'init', conversation_id: 'c9', init: { model: 'gemini-helium-medium' } });

const mcp = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], { env: process.env });
let buf = '';
const waiting = {};
mcp.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (waiting[m.id]) waiting[m.id](m); }
});
let nid = 1;
const call = (method, params) => new Promise((r) => { const id = nid++; waiting[id] = r; mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });

let n = 0;
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const text = JSON.parse(line).message.content;
  fs.appendFileSync(path.join(dir, 'prompts.log'), '=== ' + text + '\n');
  n++;
  if (/QUOTAOUT/.test(text)) {
    fs.writeFileSync(path.join(dir, 'quota-out'), '1');
    process.stderr.write('error: There was a network issue connecting to the server, please try again.\nAGY_ERROR: {"short_error":"connection reset","retryable":true}\n');
    setTimeout(() => process.exit(3), 100);
    return;
  }
  const flag = path.join(dir, 'netfailed');
  if (/NETFAIL/.test(text) && !fs.existsSync(flag)) {
    fs.writeFileSync(flag, '1');
    process.stderr.write('error: There was a network issue connecting to the server, please try again.\nAGY_ERROR: {"short_error":"tls: bad record MAC","retryable":true}\n');
    out({ event: 'result', result: { conversation_id: 'c9', status: 'ERROR', error: 'There was a network issue connecting to the server, please try again.' } });
    return;
  }
  await call('initialize', {});
  step({ step_index: n * 10 + 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Reading the page.' });
  step({ step_index: n * 10 + 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n' });
  step({ step_index: n * 10 + 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName: 'auto-browser', ToolName: 'read_page', Arguments: {} } } });
  const rf = (text.match(/READFILE (\S+)/) || [])[1];
  if (rf) step({ step_index: n * 10 + 5, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: rf === 'NOPATH' ? {} : { AbsolutePath: rf } } });
  const own = (text.match(/CALL (\{.*\})/) || [])[1];
  const r = await call('tools/call', own ? JSON.parse(own) : { name: 'read_page', arguments: {} });
  if (/REMEMBER/.test(text)) await call('tools/call', { name: 'remember', arguments: { text: 'Employee is EE00123', site: 'netsuite.com' } });
  const answer = r.result.isError ? 'ERR ' + r.result.content[0].text : r.result.content[0].text;
  step({ step_index: n * 10 + 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Answer: ' + answer });
  step({ step_index: n * 10 + 3, state: 'DONE', step_type: 'agent_response', text_delta: '' });
  out({ event: 'result', result: { conversation_id: 'c9', status: 'SUCCESS', usage: { total_tokens: 123 } } });
});
