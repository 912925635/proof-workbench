import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { doctorProject } from '../skills/proof-workbench/src/commands/doctor/index.js';
import { listAttempts, readAttempt } from '../skills/proof-workbench/src/core/workbench/attempts.js';
import { showSession, resumeSession, renderWorkbench } from '../skills/proof-workbench/src/commands/workbench/index.js';
import { options, result } from './support.js';
import { fakeCodex } from './workbench-support.js';

const cli = fileURLToPath(new URL('../skills/proof-workbench/scripts/proof-workbench.js', import.meta.url));
const { inspectProject } = await import(new URL('../skills/proof-workbench/scripts/commands/inspect/index.js', import.meta.url).href) as typeof import('../skills/proof-workbench/src/commands/inspect/index.js');

async function fakeAgyCli(root: string, mode: 'ok' | 'reject' | 'quota' | 'unauth' = 'ok'): Promise<string> {
  const file = path.join(root, 'mock-agy.mjs');
  const verdict = mode === 'reject'
    ? { verdict: 'incorrect', summary: 'Mock rejected.', critical_errors: ['Missing bound.'], gaps: [], nonblocking_comments: [], repair_hints: 'Prove bound.', refutation: '' }
    : { verdict: 'correct', summary: 'Mock accepted.', critical_errors: [], gaps: [], nonblocking_comments: [], repair_hints: '', refutation: '' };
  await writeFile(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';

const mode = ${JSON.stringify(mode)};
fs.appendFileSync(${JSON.stringify(path.join(root, 'agy-calls.txt'))}, 'call\\n');
let selectedModel = 'default-model';
let selectedEffort = 'medium';
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
const configOptions = () => [
  { id: 'model', category: 'model', currentValue: selectedModel, options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-pro' }] },
  { id: 'thought_level', category: 'thought_level', currentValue: selectedEffort, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }] }
];
if (mode === 'unauth') process.stderr.write('SENSITIVE_OAUTH_CREDENTIAL_DO_NOT_LEAK\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ id: req.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27' } } });
  } else if (req.method === 'session/new') {
    if (mode === 'unauth') send({ id: req.id, error: { code: -32000, message: 'Authentication required' } });
    else send({ id: req.id, result: { sessionId: 'agy-sess-001', configOptions: configOptions() } });
  } else if (req.method === 'session/set_config_option') {
    if (req.params.configId === 'model') selectedModel = req.params.value;
    if (req.params.configId === 'thought_level') selectedEffort = req.params.value;
    send({ id: req.id, result: { configOptions: configOptions() } });
  } else if (req.method === 'session/prompt') {
    if (mode === 'quota') {
      send({ method: 'session/update', params: { sessionId: 'agy-sess-001', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Individual quota reached. Resets later.' } } } });
      send({ id: req.id, result: { stopReason: 'end_turn' } });
    } else {
      send({ method: 'session/update', params: { sessionId: 'agy-sess-001', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(${JSON.stringify(verdict)}) } } } });
      send({ id: req.id, result: { stopReason: 'end_turn', usage: { input_tokens: 21, output_tokens: 9 } } });
    }
  } else if (req.method === 'session/close') {
    send({ id: req.id, result: {} });
    process.exit(0);
  }
});
`);
  await chmod(file, 0o755);
  return file;
}

async function agyProject(t: test.TestContext, cfg: { executable?: string; model?: string; effort?: string } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'qmd-agy-backend-'));
  await mkdir(path.join(root, '.qmd-prover'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'proof.qmd'), result('lem-even', '2 + 2 = 4.', { proofText: 'Direct arithmetic.' }));
  if (cfg.executable !== undefined) {
    await writeFile(
      path.join(root, '.qmd-prover', 'config.yml'),
      `verification:\n  backend: agy\n  executable: ${JSON.stringify(cfg.executable.replaceAll('\\', '/'))}\n  model: ${JSON.stringify(cfg.model ?? 'gemini-4-neon')}\n  effort: ${cfg.effort ?? 'high'}\n`
    );
  }
  return root;
}

test('AGY backend verifies positive and negative synthetic math, seals execution metadata, and isolates cache by backend/model/effort', async (t) => {
  const root = await agyProject(t);
  const exe = await fakeAgyCli(root, 'ok');
  await writeFile(
    path.join(root, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(exe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: high\n`
  );

  const health = await doctorProject(root);
  assert.equal((health.dependencies as Record<string, { available: boolean }>).verifier.available, true);

  const first = await inspectProject(root, options);
  assert.equal(first.ok, true, JSON.stringify(first.diagnostics));
  assert.equal(first.verification.global_verified, 1);
  assert.equal(first.verification.verifier_calls, 1);
  assert.equal(first.verification.verifier_tokens, 30);

  const attempts = (await listAttempts(root)).attempts;
  assert.equal(attempts.length, 1);
  const attemptId = String(attempts[0].attempt_id);
  const sealed = await readAttempt(root, attemptId);
  assert.equal(sealed.sealed, true);
  assert.equal(sealed.execution.backend, 'agy');
  assert.equal(sealed.execution.codex_home, null);
  assert.equal(sealed.execution.session_id, 'agy-sess-001');
  assert.equal(sealed.execution.requested_model, 'gemini-4-neon');
  assert.equal(sealed.execution.confirmed_model, 'gemini-4-neon');
  assert.equal(sealed.execution.confirmed_effort, 'high');
  assert.equal(sealed.execution.reported_model, null);
  assert.equal(sealed.execution.reported_effort, null);
  assert.equal(sealed.execution.cli_version, '1.5.27');
  assert.ok(sealed.artifacts.includes('agy-acp-events.jsonl'));

  const shown = await showSession(root, attemptId);
  assert.equal(shown.source, 'agy-acp-events');
  assert.match(String(shown.content), /session\/set_config_option/);
  await assert.rejects(showSession(root, attemptId, 'rollout'), /only supported for Codex/);
  await assert.rejects(resumeSession(root, attemptId), /Codex session/);

  const rendered = await renderWorkbench(root, options);
  assert.equal(rendered.ok, true);
  const page = await readFile(path.join(root, '.qmd-prover', 'generated', 'workbench', `${attemptId}.html`), 'utf8');
  assert.match(page, /仅支持 Codex 会话/);

  // Tampering with agy-acp-events.jsonl must break seal verification.
  const eventsPath = path.join(sealed.directory, 'agy-acp-events.jsonl');
  const originalEvents = await readFile(eventsPath, 'utf8');
  await writeFile(eventsPath, 'tampered\n');
  await assert.rejects(readAttempt(root, attemptId), /integrity check failed/);
  await writeFile(eventsPath, originalEvents);

  // Cache hit when config is unchanged.
  const cached = await inspectProject(root, options);
  assert.equal(cached.verification.cache_hits, 1);
  assert.equal(cached.verification.verifier_calls, 0);

  // Switching effort invalidates cache (key includes effort).
  await writeFile(
    path.join(root, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(exe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: xhigh\n`
  );
  const newEffort = await inspectProject(root, options);
  assert.equal(newEffort.verification.verifier_calls, 1);
  assert.equal(newEffort.verification.cache_hits, 0);

  // Switching backend to codex uses an isolated cache key even for the same model/effort.
  const codexExe = await fakeCodex(root);
  await writeFile(
    path.join(root, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: codex\n  executable: ${JSON.stringify(codexExe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: xhigh\n`
  );
  const codexRun = await inspectProject(root, options);
  assert.equal(codexRun.verification.verifier_calls, 1);
  assert.equal(codexRun.verification.cache_hits, 0);

  // Negative verdict (`incorrect`) cleanly produces rejected status.
  const rejectExe = await fakeAgyCli(root, 'reject');
  await writeFile(
    path.join(root, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(rejectExe.replaceAll('\\', '/'))}\n  model: gemini-4-pro\n  effort: high\n`
  );
  const rejected = await inspectProject(root, options);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.verification.local_rejected, 1);
  assert.equal(rejected.verification.global_rejected, 1);
});

test('AGY backend fails closed on blank model, quota warning end_turn, and -32000 auth errors', async (t) => {
  // Blank model must fail closed without invoking CLI.
  const blankRoot = await agyProject(t);
  const exe = await fakeAgyCli(blankRoot, 'ok');
  await writeFile(
    path.join(blankRoot, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(exe.replaceAll('\\', '/'))}\n  model: ""\n  effort: high\n`
  );
  const blankRes = await inspectProject(blankRoot, options);
  assert.equal(blankRes.ok, false);
  assert.equal(blankRes.facts[0].local_verification.reason, 'verifier-error');
  await assert.rejects(readFile(path.join(blankRoot, 'agy-calls.txt')), /ENOENT/);

  // Quota warning ending with end_turn and no usage must fail closed and leave usage unknown.
  const quotaRoot = await agyProject(t);
  const quotaExe = await fakeAgyCli(quotaRoot, 'quota');
  await writeFile(
    path.join(quotaRoot, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(quotaExe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: high\n`
  );
  const quotaRes = await inspectProject(quotaRoot, options);
  assert.equal(quotaRes.ok, false);
  assert.equal(quotaRes.verification.local_rejected, 0);
  assert.equal(quotaRes.verification.verifier_usage_unknown_attempts, 1);
  assert.equal(quotaRes.facts[0].local_verification.reason, 'verifier-error');
  const quotaAttempt = (await listAttempts(quotaRoot)).attempts[0];
  assert.equal(quotaAttempt.state, 'failed');
  assert.equal(quotaAttempt.usage, undefined);

  // Unauthenticated -32000 error preserves non-sensitive code and never leaks stderr credentials.
  const unauthRoot = await agyProject(t);
  const unauthExe = await fakeAgyCli(unauthRoot, 'unauth');
  await writeFile(
    path.join(unauthRoot, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(unauthExe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: high\n`
  );
  const unauthRes = await inspectProject(unauthRoot, options);
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.facts[0].local_verification.reason, 'verifier-error');
  assert.doesNotMatch(JSON.stringify(unauthRes), /SENSITIVE_OAUTH_CREDENTIAL/);
  const unauthAttempt = (await listAttempts(unauthRoot)).attempts[0];
  assert.equal(unauthAttempt.state, 'failed');
  assert.equal(unauthAttempt.rpc_error_code, -32000);
});

test('AGY backend integrates with CLI workbench jobs plan/run/history/costs using compiled dispatcher', async (t) => {
  const root = await agyProject(t);
  const exe = await fakeAgyCli(root, 'ok');
  await writeFile(
    path.join(root, '.qmd-prover', 'config.yml'),
    `verification:\n  backend: agy\n  executable: ${JSON.stringify(exe.replaceAll('\\', '/'))}\n  model: gemini-4-neon\n  effort: high\n`
  );
  const pandocCmd = existsSync('/usr/bin/pandoc') ? '/usr/bin/pandoc' : options.pandoc;
  const runCli = (args: string[]) => new Promise<{ code: number; value: Record<string, any> }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, PROOF_WORKBENCH_PANDOC: pandocCmd };
    delete env.PROOF_WORKBENCH_VERIFIER;
    delete env.QMD_PROVER_PANDOC;
    delete env.QMD_PROVER_VERIFIER;
    execFile(process.execPath, [cli, ...args], { cwd: root, env }, (error, stdout) => {
      try { resolve({ code: error ? Number(error.code) : 0, value: JSON.parse(stdout) }); } catch (e) { reject(e); }
    });
  });

  const planned = await runCli(['workbench', 'jobs', 'plan', 'project', '--save', 'plan.json']);
  assert.equal(planned.code, 0);
  assert.equal(planned.value.model_calls, 0);

  const ran = await runCli(['workbench', 'jobs', 'run', 'plan.json']);
  assert.equal(ran.code, 0, JSON.stringify(ran.value));
  assert.equal(ran.value.verification.global_verified, 1);
  assert.equal(ran.value.verification.verifier_calls, 1);

  const history = await runCli(['workbench', 'history', 'fact', '@lem-even']);
  assert.equal(history.code, 0);
  assert.equal(history.value.attempts.length, 1);
  assert.equal(history.value.attempts[0].backend, 'agy');
  assert.equal(history.value.attempts[0].confirmed_model, 'gemini-4-neon');

  const costs = await runCli(['workbench', 'costs']);
  assert.equal(costs.code, 0);
  assert.equal(costs.value.attempt_count, 1);
  assert.equal(costs.value.unknown_usage_attempts, 0);
  assert.equal(costs.value.known_usage.total_tokens, 30);
});
