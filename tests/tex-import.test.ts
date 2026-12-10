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


test('IEEEtran authored inputs resolve cross-file labels, preamble macros and proof titles', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, String.raw`\documentclass{IEEEtran}
\usepackage{mathtools}
\input{notation}
\begin{document}
\input{facts}
\begin{figure}
\input{artwork}
\end{figure}
\input{result}
\end{document}
`);
  await writeFile(path.join(f.root, 'notation.tex'), String.raw`\newcommand{\mat}[1]{\bm{#1}}
\newcommand{\CN}{\mathcal{CN}}
\DeclareMathOperator{\tr}{tr}
`);
  await writeFile(path.join(f.root, 'facts.tex'), String.raw`\begin{lemma}\label{lem:context}
\begin{equation}\label{eq:identity}
\begin{split}
x&=x,\\
y&=y.
\end{split}
\end{equation}
\end{lemma}
`);
  await writeFile(path.join(f.root, 'result.tex'), String.raw`\begin{proposition}[Identity]\label{prop:identity}
For $\mat{x}\in\CN$, $\tr(\mat{\varGamma})=\tr(\mat{\varGamma})$.
\end{proposition}
\begin{IEEEproof}[Proof of Proposition~\ref{prop:identity}]
Use \eqref{eq:identity} and Lemma~\ref{lem:context}.
\end{IEEEproof}
`);
  await writeFile(path.join(f.root, 'artwork.tex'), String.raw`\includegraphics{not-read.pdf}`);
  // A package of the same name must never be opened.
  await writeFile(path.join(f.root, 'mathtools.sty'), Buffer.from([0xff, 0xfe]));
  const log = await mockReviewer(f.root, true);
  const result = f.run('prop:identity');
  assert.equal(result.rendering.status, 'compatible', JSON.stringify(result.rendering));
  assert.equal(result.fidelity.binding_status, 'aligned', JSON.stringify(result.fidelity));
  assert.equal(result.mathematics.status, 'verified');
  assert.equal(await readFile(log, 'utf8'), 'source\nmath\n');
  const qmd = await readFile(result.qmd, 'utf8');
  assert.ok(qmd.includes(String.raw`\bm{x}`));
  assert.ok(qmd.includes(String.raw`\mathcal{CN}`));
  assert.ok(qmd.includes(String.raw`\operatorname{tr}`));
  assert.ok(qmd.includes(String.raw`\varGamma`));
  assert.match(qmd, /Proof of Proposition/);
  assert.match(qmd, /eq:identity/);
  const map = JSON.parse(await readFile(result.source_map, 'utf8'));
  assert.deepEqual(map.source_files.map((file: { file: string }) => file.file), ['artwork.tex', 'facts.tex', 'notation.tex', 'paper.tex', 'result.tex']);
  assert.equal(map.statement.file, 'result.tex');
  assert.equal(map.proofs[0].file, 'result.tex');
  assert.equal(map.context.length, 1);
  assert.equal(map.context[0].file, 'facts.tex');
  assert.equal(map.context[0].selector.label, 'lem:context');
  assert.ok(map.macro_definitions.every((definition: { file: string }) => definition.file === 'notation.tex'));
});

test('multi-file explicit proof and context selectors preserve source positions', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, String.raw`\documentclass{IEEEtran}
\begin{document}
\input{claim}
\input{appendix}
\end{document}
`);
  await writeFile(path.join(f.root, 'claim.tex'), String.raw`\begin{lemma}\label{lem:identity}
$x=x$.
\end{lemma}
`);
  await writeFile(path.join(f.root, 'appendix.tex'), String.raw`\begin{IEEEproof}[Proof of Lemma~\ref{lem:identity}]\label{proof:identity}
Equality is reflexive.
\end{IEEEproof}
`);
  await writeFile(path.join(f.root, 'selection.json'), JSON.stringify({ proof_spans: [{ file: 'appendix.tex', label: 'proof:identity' }] }));
  const auto = f.run('lem:identity');
  assert.equal(auto.fidelity.status, 'pending', JSON.stringify(auto.fidelity));
  const autoMap = JSON.parse(await readFile(auto.source_map, 'utf8'));
  assert.equal(autoMap.proofs[0].file, 'appendix.tex');
  const result = f.run('lem:identity', ['--selection', 'selection.json']);
  assert.equal(result.fidelity.status, 'pending', JSON.stringify(result.fidelity));
  const map = JSON.parse(await readFile(result.source_map, 'utf8'));
  assert.equal(map.statement.file, 'claim.tex');
  assert.equal(map.proofs[0].file, 'appendix.tex');
});

test('missing or ambiguous cross-file mathematical context cannot dispatch review', { skip: !hasPandoc }, async (t) => {
  const f = await fixture(t, String.raw`\documentclass{IEEEtran}
\begin{document}
\input{claim}
\input{duplicate}
\end{document}
`);
  await writeFile(path.join(f.root, 'claim.tex'), String.raw`\begin{equation}\label{eq:duplicate}
x=x
\end{equation}
\begin{lemma}\label{lem:identity}
$x=x$.
\end{lemma}
\begin{IEEEproof}
Use \eqref{eq:duplicate} and \eqref{eq:missing}.
\end{IEEEproof}
`);
  await writeFile(path.join(f.root, 'duplicate.tex'), String.raw`\begin{equation}\label{eq:duplicate}
y=y
\end{equation}
`);
  const log = await mockReviewer(f.root, true);
  const result = f.run('lem:identity');
  assert.equal(result.fidelity.status, 'needs-review');
  assert.match(JSON.stringify(result.fidelity.unresolved), /eq:duplicate/);
  assert.match(JSON.stringify(result.fidelity.unresolved), /eq:missing/);
  assert.equal(result.mathematics.status, 'pending');
  await assert.rejects(readFile(log, 'utf8'), { code: 'ENOENT' });
});
