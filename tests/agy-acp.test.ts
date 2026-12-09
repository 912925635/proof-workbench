import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAgyAcp } from '../skills/qmd-prover/src/verifiers/agy-acp.js';

const model = 'gemini-4-neon-xhigh';
async function fixture(t: { after: (fn: () => Promise<void>) => void }, kind: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'qmd-agy-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'fake-agy.mjs');
  await writeFile(file, '#!/usr/bin/env node\n' + [
    'import readline from "node:readline";',
    'const kind = ' + JSON.stringify(kind) + ';',
    'const send = value => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...value})+"\\n");',
    'const rl = readline.createInterface({input:process.stdin});',
    'rl.on("line", line => { const req=JSON.parse(line);',
    'if (req.method==="initialize") send({id:req.id,result:{protocolVersion:1,agentInfo:{version:"mock"}}});',
    'if (req.method==="session/new") send({id:req.id,result:{sessionId:"fake-session",models:{currentModelId:kind==="mismatch"?"other-model":"gemini-4-neon-xhigh"}}});',
    'if (req.method==="session/prompt") {',
    'if (kind==="timeout") return;',
    'if (kind==="permission") { send({id:99,method:"session/request_permission",params:{}}); return; }',
    'if (kind==="malformed") { process.stdout.write("not json\\n"); return; }',
    'if (kind==="tool") { send({method:"session/update",params:{sessionId:"fake-session",update:{sessionUpdate:"tool_call"}}}); return; }',
    'if (kind==="wrong-session") { send({method:"session/update",params:{sessionId:"other",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"bad"}}}}); return; }',
    'send({method:"session/update",params:{sessionId:"fake-session",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"{\\"verdict\\":\\"correct\\"}"}}}});',
    'send({id:req.id,result:{stopReason:kind==="incomplete"?"max_tokens":"end_turn"}});',
    '}});'
  ].join('\n'));
  await chmod(file, 0o700);
  return file;
}

test('ACP prototype accepts only a complete selected-model response', async t => {
  const executable = await fixture(t, 'ok');
  const value = await runAgyAcp('Synthetic only', { executable, model, effort: 'xhigh', timeoutMs: 3000 });
  assert.equal(value.selectedModel, model);
  assert.equal(value.cliVersion, 'mock');
  assert.deepEqual(JSON.parse(value.text), { verdict: 'correct' });
});

for (const [kind, expected] of [['mismatch', /requested model/], ['permission', /client operation/], ['tool', /tool use/], ['malformed', /JSON|Unexpected token/], ['wrong-session', /session update/], ['incomplete', /complete answer/], ['timeout', /timed out/]] as const) {
  test('ACP prototype rejects ' + kind, async t => {
    const executable = await fixture(t, kind);
    await assert.rejects(runAgyAcp('Synthetic only', { executable, model, effort: 'xhigh', timeoutMs: kind === 'timeout' ? 500 : 3000 }), expected);
  });
}

test('ACP prototype requires an explicit effort-qualified model', async () => {
  await assert.rejects(runAgyAcp('Synthetic only', { model, effort: 'high' }), /effort-qualified/);
});
