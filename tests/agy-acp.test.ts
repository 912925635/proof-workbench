import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgyAcpError, runAgyAcp } from '../skills/proof-workbench/src/verifiers/agy-acp.js';

const model = 'gemini-4-neon';

async function fixture(t: test.TestContext, kind: string, extra: { pidFile?: string; argsFile?: string } = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'qmd-agy-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'fake-agy.mjs');
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const kind = ${JSON.stringify(kind)};
const pidFile = ${JSON.stringify(extra.pidFile ?? '')};
const argsFile = ${JSON.stringify(extra.argsFile ?? '')};
if (argsFile) fs.writeFileSync(argsFile, JSON.stringify(process.argv.slice(2)));
if (kind === 'auth-stderr') process.stderr.write('SECRET_BEARER_TOKEN_DO_NOT_LEAK\\n');
if (pidFile) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(pidFile, String(child.pid));
}

let selectedModel = 'default-model';
let selectedEffort = 'medium';
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
const configList = () => [
  {
    id: 'model',
    category: 'model',
    currentValue: selectedModel,
    options: [
      { group: 'Neon', options: [{ value: 'gemini-4-neon', name: 'Neon' }, { value: 'other-model', name: 'Other' }] }
    ]
  },
  {
    id: 'thought_level',
    category: 'thought_level',
    currentValue: selectedEffort,
    options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }]
  }
];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ id: req.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27-mock' } } });
    return;
  }
  if (req.method === 'session/new') {
    if (kind === 'auth-stderr' || kind === 'unauth') {
      send({ id: req.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    if (kind === 'no-config-options') {
      send({ id: req.id, result: { sessionId: 'sess-123' } });
      return;
    }
    if (kind === 'no-thought-option') {
      send({ id: req.id, result: { sessionId: 'sess-123', configOptions: [configList()[0]] } });
      return;
    }
    send({ id: req.id, result: { sessionId: 'sess-123', configOptions: configList() } });
    return;
  }
  if (req.method === 'session/set_config_option') {
    const { configId, value } = req.params;
    if (kind === 'invalid-model-rpc' && configId === 'model') {
      send({ id: req.id, error: { code: -32602, message: 'Unknown model' } });
      return;
    }
    if (configId === 'model') {
      selectedModel = kind === 'model-downgrade' ? 'other-model' : value;
    }
    if (configId === 'thought_level') {
      selectedEffort = kind === 'effort-downgrade' ? 'low' : value;
    }
    const opts = kind === 'no-thought-option' ? [configList()[0]] : configList();
    send({ id: req.id, result: { configOptions: opts } });
    return;
  }
  if (req.method === 'session/prompt') {
    if (kind === 'timeout' || kind === 'cancel') return;
    if (kind === 'permission') { send({ id: 99, method: 'session/request_permission', params: {} }); return; }
    if (kind === 'malformed') { process.stdout.write('not json\\n'); return; }
    if (kind === 'tool') { send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'tool_call' } } }); return; }
    if (kind === 'wrong-session') { send({ method: 'session/update', params: { sessionId: 'other', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'bad' } } } }); return; }
    if (kind === 'mid-turn-downgrade') {
      send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', category: 'model', currentValue: 'other-model' }, configList()[1]] } } });
      return;
    }
    if (kind === 'quota-end-turn') {
      send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Quota reached. Upgrade plan.' } } } });
      send({ id: req.id, result: { stopReason: 'end_turn' } });
      return;
    }
    send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'internal reasoning' } } } });
    send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"verdict":"correct","summary":"ok","critical_errors":[],"gaps":[],"nonblocking_comments":[],"repair_hints":"","refutation":""}' } } } });
    if (kind === 'with-usage') {
      send({ method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'usage_update', usage: { input_tokens: 15, output_tokens: 7 } } } });
    }
    send({ id: req.id, result: { stopReason: kind === 'incomplete' ? 'max_tokens' : 'end_turn' } });
    return;
  }
  if (req.method === 'session/close') {
    send({ id: req.id, result: {} });
    process.exit(0);
  }
});
`;
  await writeFile(file, script);
  await chmod(file, 0o700);
  return file;
}

async function alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') {
      try { if (/^\d+ \(.*\) Z /u.test(await readFile(`/proc/${pid}/stat`, 'utf8'))) return false; } catch { /* exited */ }
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

test('AGY ACP passes exact subcommand flags, selects model and thought_level via configOptions, and omits missing usage', async (t) => {
  const argsFile = path.join(await mkdtemp(path.join(tmpdir(), 'qmd-agy-args-')), 'args.json');
  t.after(() => rm(path.dirname(argsFile), { recursive: true, force: true }));
  const executable = await fixture(t, 'ok', { argsFile });
  const result = await runAgyAcp('Synthetic only', { executable, model, effort: 'high', timeoutMs: 3000 });
  assert.deepEqual(JSON.parse(await readFile(argsFile, 'utf8')), [
    'acp', '--sandbox', '--include-default-customizations=false', '--disable-telemetry'
  ]);
  assert.equal(result.sessionId, 'sess-123');
  assert.equal(result.confirmedModel, model);
  assert.equal(result.confirmedEffort, 'high');
  assert.equal(result.cliVersion, '1.5.27-mock');
  assert.equal(result.usage, undefined);
  assert.equal(JSON.parse(result.text).verdict, 'correct');
});

test('AGY ACP extracts backend-reported token usage without counting thought chunks into message text', async (t) => {
  const executable = await fixture(t, 'with-usage');
  const result = await runAgyAcp('Synthetic only', { executable, model, effort: 'xhigh', timeoutMs: 3000 });
  assert.deepEqual(result.usage, { input_tokens: 15, output_tokens: 7, total_tokens: 22 });
  assert.doesNotMatch(result.text, /internal reasoning/);
});

for (const [kind, expected] of [
  ['model-downgrade', /confirm requested model/],
  ['effort-downgrade', /confirm requested effort/],
  ['no-config-options', /configOptions/],
  ['no-thought-option', /thought_level/],
  ['mid-turn-downgrade', /silently changed confirmed model/],
  ['permission', /client operation/],
  ['tool', /tool use/],
  ['malformed', /JSON|Unexpected token/],
  ['wrong-session', /session update/],
  ['incomplete', /end_turn/],
  ['timeout', /timed out/]
] as const) {
  test(`AGY ACP rejects ${kind}`, async (t) => {
    const executable = await fixture(t, kind);
    await assert.rejects(
      runAgyAcp('Synthetic only', { executable, model, effort: 'high', timeoutMs: kind === 'timeout' ? 400 : 3000 }),
      expected
    );
  });
}

test('AGY ACP preserves non-sensitive RPC error codes (-32000, -32602) without leaking stderr secrets', async (t) => {
  const unauthExe = await fixture(t, 'auth-stderr');
  await assert.rejects(
    runAgyAcp('Synthetic only', { executable: unauthExe, model, effort: 'high', timeoutMs: 3000 }),
    (err: unknown) => err instanceof AgyAcpError && err.rpcErrorCode === -32000 && !/SECRET_BEARER_TOKEN/.test(err.message)
  );

  const badModelExe = await fixture(t, 'invalid-model-rpc');
  await assert.rejects(
    runAgyAcp('Synthetic only', { executable: badModelExe, model, effort: 'high', timeoutMs: 3000 }),
    (err: unknown) => err instanceof AgyAcpError && err.rpcErrorCode === -32602
  );
});

test('AGY ACP rejects unadvertised models, invalid efforts, and quota warnings ending with end_turn', async (t) => {
  const okExe = await fixture(t, 'ok');
  await assert.rejects(runAgyAcp('Synthetic only', { executable: okExe, model: 'not-in-options', effort: 'high' }), /not among advertised/);
  await assert.rejects(runAgyAcp('Synthetic only', { executable: okExe, model: '', effort: 'high' }), /explicit valid model/);

  const quotaExe = await fixture(t, 'quota-end-turn');
  await assert.rejects(
    runAgyAcp('Synthetic only', {
      executable: quotaExe,
      model,
      effort: 'high',
      validateText: (text) => {
        if (!text.includes('"verdict"')) throw new Error('Missing JSON verdict object');
      }
    }),
    /Missing JSON verdict/
  );
});

test('AGY ACP cleans up spawned descendant processes on timeout, AbortSignal cancellation, and normal exit', async (t) => {
  const pidRoot = await mkdtemp(path.join(tmpdir(), 'qmd-agy-pids-'));
  t.after(() => rm(pidRoot, { recursive: true, force: true }));

  const timeoutPidFile = path.join(pidRoot, 'timeout.pid');
  const timeoutExe = await fixture(t, 'timeout', { pidFile: timeoutPidFile });
  await assert.rejects(runAgyAcp('Synthetic only', { executable: timeoutExe, model, effort: 'high', timeoutMs: 400 }), /timed out/);
  const timeoutPid = Number(await readFile(timeoutPidFile, 'utf8'));
  assert.equal(await alive(timeoutPid), false);

  const cancelPidFile = path.join(pidRoot, 'cancel.pid');
  const cancelExe = await fixture(t, 'cancel', { pidFile: cancelPidFile });
  const controller = new AbortController();
  const pending = runAgyAcp('Synthetic only', { executable: cancelExe, model, effort: 'high', timeoutMs: 5000, signal: controller.signal });
  for (let i = 0; i < 40; i++) {
    try { await readFile(cancelPidFile, 'utf8'); break; } catch { await new Promise((r) => setTimeout(r, 25)); }
  }
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  const cancelPid = Number(await readFile(cancelPidFile, 'utf8'));
  assert.equal(await alive(cancelPid), false);

  const normalPidFile = path.join(pidRoot, 'normal.pid');
  const normalExe = await fixture(t, 'ok', { pidFile: normalPidFile });
  const ok = await runAgyAcp('Synthetic only', { executable: normalExe, model, effort: 'high', timeoutMs: 3000 });
  assert.equal(ok.sessionId, 'sess-123');
  const normalPid = Number(await readFile(normalPidFile, 'utf8'));
  assert.equal(await alive(normalPid), false);
});

test('AGY ACP supports configId and choices option schema variants and still enforces confirmation', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'qmd-agy-choices-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const makeScript = async (name: string, downgrade: boolean) => {
    const file = path.join(root, name);
    await writeFile(file, `#!/usr/bin/env node
import readline from 'node:readline';
let selectedModel = 'default-model';
let selectedEffort = 'medium';
const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
const opts = () => [
  { configId: 'model', currentValue: selectedModel, choices: [{ value: 'gemini-4-neon', name: 'Neon' }] },
  { configId: 'thought_level', currentValue: selectedEffort, choices: [{ value: 'low' }, { value: 'high' }] }
];
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') send({ id: req.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.27' } } });
  else if (req.method === 'session/new') send({ id: req.id, result: { sessionId: 'sess-choices', configOptions: opts() } });
  else if (req.method === 'session/set_config_option') {
    if (req.params.configId === 'model') selectedModel = ${downgrade ? "'other-model'" : 'req.params.value'};
    if (req.params.configId === 'thought_level') selectedEffort = req.params.value;
    send({ id: req.id, result: { configOptions: opts() } });
  } else if (req.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 'sess-choices', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"verdict":"correct"}' } } } });
    send({ id: req.id, result: { stopReason: 'end_turn' } });
  } else if (req.method === 'session/close') {
    send({ id: req.id, result: {} });
    process.exit(0);
  }
});`);
    await chmod(file, 0o700);
    return file;
  };
  const okExe = await makeScript('ok-choices.mjs', false);
  const res = await runAgyAcp('Synthetic only', { executable: okExe, model, effort: 'high', timeoutMs: 3000 });
  assert.equal(res.confirmedModel, model);
  assert.equal(res.confirmedEffort, 'high');

  const downgradeExe = await makeScript('bad-choices.mjs', true);
  await assert.rejects(runAgyAcp('Synthetic only', { executable: downgradeExe, model, effort: 'high', timeoutMs: 3000 }), /confirm requested model/);
});
