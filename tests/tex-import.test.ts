import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { here } from './support.js';
import { alignment, verdict } from './workbench-support.js';

const cli = path.join(here, '../skills/proof-workbench/scripts/proof-workbench.js');
const hasPandoc = spawnSync('pandoc', ['--version']).status === 0;

async function fixture(t: test.TestContext, text: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'proof-import-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, 'paper.tex'), text);
  const env = { ...process.env };
  for (const key of ['PROOF_WORKBENCH_VERIFIER', 'QMD_PROVER_VERIFIER', 'PROOF_WORKBENCH_PANDOC', 'QMD_PROVER_PANDOC']) delete env[key];
  return {
    root,
    run(label: string, extra: string[] = []) {
      const run = spawnSync(process.execPath, [cli, 'workbench', 'sources', 'import', 'paper.tex', label, ...extra], { cwd: root, encoding: 'utf8', env });
      assert.equal(run.status, 0, run.stdout + run.stderr);
      return JSON.parse(run.stdout);
    }
  };
}

async function mockReviewer(root: string, accepts: boolean, options: { sourceResponse?: unknown; mathResponse?: unknown } = {}) {
  const mock = path.join(root, 'mock-codex.js');
  const log = path.join(root, 'calls.txt');
  const comparison = options.sourceResponse ?? (accepts ? alignment : { ...alignment, statement_alignment: 'mismatch', explanation: 'Mock conversion mismatch.' });
  await writeFile(mock, `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
const comparing = prompt.includes('source-faithfulness alignment audit');
fs.appendFileSync(${JSON.stringify(log)}, comparing ? 'source\\n' : 'math\\n');
const schemaFlag = process.argv.indexOf('--output-schema');
if (comparing) {
  if (schemaFlag < 0) throw new Error('Missing native alignment output schema');
  const schema = JSON.parse(fs.readFileSync(process.argv[schemaFlag + 1], 'utf8'));
  const kinds = schema.properties.findings.items.properties.kind.enum;
  if (kinds.includes('faithful_representation') || !kinds.includes('silent_repair')) throw new Error('Wrong finding kinds');
} else if (schemaFlag >= 0) throw new Error('Alignment schema leaked into math review');
const result = comparing ? ${JSON.stringify(comparison)} : ${JSON.stringify(options.mathResponse ?? verdict)};
console.log(JSON.stringify({type:'thread.started',thread_id:'12345678-1234-1234-1234-123456789abc'}));
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}));
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:12,output_tokens:4}}));
`, { mode: 0o755 });
  await mkdir(path.join(root, '.qmd-prover'), { recursive: true });
  await writeFile(path.join(root, '.qmd-prover/config.yml'), `verification:\n  backend: codex\n  model: synthetic\n  effort: medium\n  executable: "${mock.replaceAll('\\', '/')}"\n`);
  return log;
}

const first = String.raw`\documentclass{article}
\usepackage{sideload}
\newcommand{\paperSet}{\mathbb{N}}
\begin{theorem}\label{thm:identity}
For $x\in\paperSet$, $\bm{x}=\bm{x}$.
\end{theorem}

\begin{proof}
Equality is reflexive.
\end{proof}
`;

test('public TeX import writes QMD and hands an accepted native alignment to the mathematical verifier', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, first);
  await writeFile(path.join(f.root, 'sideload.sty'), Buffer.from([0xff, 0xfe, 0xfd]));
  const log = await mockReviewer(f.root, true);
  const imported = f.run('thm:identity');
  assert.equal(imported.rendering.status, 'compatible');
  assert.equal(imported.fidelity.binding_status, 'aligned', JSON.stringify(imported.fidelity));
  assert.match(imported.fidelity.review_id, /^[a-f0-9-]+$/);
  assert.equal(imported.mathematics.status, 'verified');
  assert.equal(await readFile(log, 'utf8'), 'source\nmath\n');
  const qmd = await readFile(imported.qmd, 'utf8');
  assert.ok(qmd.includes(String.raw`\mathbb{N}`));
  assert.ok(qmd.includes(String.raw`\bm{x}=\bm{x}`));
  const map = JSON.parse(await readFile(imported.source_map, 'utf8'));
  assert.equal(map.macro_definitions[0].name, '\\paperSet');
  assert.match(map.source_sha256, /^sha256:[a-f0-9]{64}$/);
});

const second = String.raw`\begin{lemma}\label{lem:nonnegative}
For a real number $t$, $t^2\ge 0$.
\end{lemma}

A paragraph separates the lemma and proof.

\begin{proof}\label{proof:square}
The square of a real number is nonnegative.
\end{proof}
`;

test('a second independently selected TeX proof is converted but native rejection stops math review', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, second);
  const log = await mockReviewer(f.root, false);
  await writeFile(path.join(f.root, 'selection.json'), JSON.stringify({ proof_spans: [{ label: 'proof:square' }] }));
  const imported = f.run('lem:nonnegative', ['--selection', 'selection.json']);
  assert.equal(imported.rendering.status, 'compatible');
  assert.equal(imported.fidelity.binding_status, 'mismatch', JSON.stringify(imported.fidelity));
  assert.equal(imported.mathematics.status, 'pending');
  assert.equal(await readFile(log, 'utf8'), 'source\n');
  assert.match(await readFile(imported.qmd, 'utf8'), /The square of a real number is nonnegative/);
});

const flawed = String.raw`\begin{lemma}\label{lem:flawed-square}
For every real number $x$, $x^2\ge 0$.
\end{lemma}

\begin{proof}
Since $x^2=x$, the result follows.
\end{proof}
`;

test('a faithfully imported flawed proof reaches independent math review and is rejected', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, flawed);
  const log = await mockReviewer(f.root, true, {
    sourceResponse: {
      ...alignment, explanation: 'The false identity is present in both versions.',
      findings: [], silent_repair_detected: false, unmarked_additions: false
    },
    mathResponse: {
      ...verdict, verdict: 'incorrect', summary: 'The proof uses a false identity.',
      critical_errors: ['At x = 2, x squared is 4 rather than 2.']
    }
  });
  const imported = f.run('lem:flawed-square');
  assert.equal(imported.rendering.status, 'compatible');
  assert.equal(imported.fidelity.binding_status, 'aligned');
  assert.equal(imported.mathematics.status, 'rejected', JSON.stringify(imported.mathematics));
  assert.match(await readFile(imported.qmd, 'utf8'), /x\^2=x/);
  assert.equal(await readFile(log, 'utf8'), 'source\nmath\n');
});

test('invalid native finding kinds fail closed even if a backend ignores the schema', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, flawed);
  const log = await mockReviewer(f.root, true, {
    sourceResponse: {
      ...alignment, findings: [{
        kind: 'faithful_representation', attribution: 'manuscript', blocking: false, summary: 'Preserved.',
        source_ref: null, qmd_ref: null
      }]
    }
  });
  const imported = f.run('lem:flawed-square');
  assert.equal(imported.fidelity.ok, false);
  assert.match(imported.fidelity.execution_error, /Invalid alignment finding kind/);
  assert.equal(imported.mathematics.status, 'pending');
  assert.equal(await readFile(log, 'utf8'), 'source\n');
});

test('unconfigured imports are pending; unresolved TeX remains visible without following inputs', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, first);
  const ordinary = f.run('thm:identity');
  assert.equal(ordinary.fidelity.status, 'pending');
  assert.equal(ordinary.mathematics.status, 'pending');
  assert.equal(ordinary.fidelity.review_id, undefined);

  const log = await mockReviewer(f.root, true);
  await writeFile(path.join(f.root, 'paper.tex'), first.replace('\\begin{theorem}', String.raw`\renewcommand{\frac}[2]{\mystery{#1}{#2}}` + '\n\\begin{theorem}').replace('Equality is reflexive.',
    String.raw`\input{local.tex} The expressions $\paperSet$, $\frac{1}{2}$, and $\myUnknown{x}$ appear here.`));
  await writeFile(path.join(f.root, 'local.tex'), 'FORBIDDEN_SOURCE_SENTINEL');
  const blocked = f.run('thm:identity');
  assert.equal(blocked.fidelity.status, 'needs-review');
  assert.match(JSON.stringify(blocked.fidelity.unresolved), /input was not followed/);
  assert.match(JSON.stringify(blocked.fidelity.unresolved), /myUnknown/);
  assert.equal(blocked.mathematics.status, 'pending');
  await assert.rejects(readFile(log, 'utf8'), { code: 'ENOENT' });
  const qmd = await readFile(blocked.qmd, 'utf8');
  assert.match(qmd, /input\{local\.tex\}/);
  assert.match(qmd, /myUnknown/);
  assert.ok(qmd.includes(String.raw`\frac{1}{2}`));
  assert.doesNotMatch(qmd, /mystery/);
  assert.match(qmd, /mathbb\{N\}/);
  assert.doesNotMatch(qmd, /FORBIDDEN_SOURCE_SENTINEL/);
});
