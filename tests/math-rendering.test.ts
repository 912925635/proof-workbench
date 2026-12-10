import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { bareProject, here } from './support.js';

const cli = path.join(here, '../skills/proof-workbench/scripts/proof-workbench.js');

test('check math audits real Pandoc formula nodes without applying document macros or changing state', async (t) => {
  if (spawnSync('pandoc', ['--version']).error) return t.skip('Pandoc unavailable');
  const root = await bareProject();
  t.after(() => rm(root, { recursive: true, force: true }));
  const qmd = path.join(root, 'index.qmd');
  const good = String.raw`Inline $\bm{x} \in \mathbb{R}$ and a display.

$$
\boldsymbol{\alpha} = \frac{1}{2}
$$

Escaped dollars: \$\noSuchCommand\$.
` + '\nInline code: `$\\noSuchCommand$`.\n\n```text\n$\\noSuchCommand$\n```\n';
  await writeFile(qmd, good);
  const run = () => spawnSync(process.execPath, [cli, 'check', 'math'], { cwd: root, encoding: 'utf8' });
  const compatible = run();
  assert.equal(compatible.status, 0, compatible.stdout + compatible.stderr);
  const accepted = JSON.parse(compatible.stdout);
  assert.equal(accepted.formulas, 2);
  assert.equal(accepted.latex_export, 'unchecked');

  const bad = good + String.raw`
\newcommand{\custommath}{x}

A macro $\custommath$, an invalid formula $\frac{1}$, and a trusted-only command $\href{https://example.org}{x}$.
`;
  await writeFile(qmd, bad);
  const findings = run();
  assert.equal(findings.status, 2, findings.stdout + findings.stderr);
  const checked = JSON.parse(findings.stdout);
  assert.equal(checked.formulas, 5);
  assert.deepEqual(checked.diagnostics.map((diagnostic: { code: string }) => diagnostic.code), [
    'math-outside-shared-subset', 'math-katex-error', 'math-outside-shared-subset'
  ]);
  assert.deepEqual(checked.diagnostics[0].commands, ['\\custommath']);
  assert.deepEqual(checked.diagnostics[2].commands, ['\\href']);
  assert.equal(await readFile(qmd, 'utf8'), bad);
  assert.deepEqual(await readdir(root), ['index.qmd']);
});
