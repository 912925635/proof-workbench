import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, appendFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bindSource, sourceStatus, reviewSource } from '../skills/proof-workbench/src/core/workbench/bindings.js';
import { resolveSpan } from '../skills/proof-workbench/src/core/workbench/tex.js';
import { inspectProject } from '../skills/proof-workbench/src/commands/inspect/index.js';
import { renderWorkbench } from '../skills/proof-workbench/src/commands/workbench/index.js';
import { readAttempt } from '../skills/proof-workbench/src/core/workbench/attempts.js';
import { options, result, verifier } from './support.js';
import { workbenchProject, fakeCodex, alignment, sessionId } from './workbench-support.js';
import type { JsonObject } from '../skills/proof-workbench/src/core/shared/types.js';

async function fixture(t: test.TestContext, extra = '') {
  const { root } = await workbenchProject(t);
  const paper = path.join(root, 'paper');
  await mkdir(paper);
  const source = '\uFEFF% 中文 source; a comment \\label{ignored}\r\n' + extra + String.raw`
\begin{theorem}\label{thm:test}
A test claim, with $\alpha\in\mathbb{R}$.
\end{theorem}
\begin{proof}\label{proof:test}
A test argument.
\end{proof}
`.replace(/\n/g, '\r\n');
  const file = path.join(paper, 'main.tex');
  await writeFile(file, source, 'utf8');
  const manifest = path.join(root, 'binding.json');
  await writeFile(manifest, JSON.stringify({ schema_version: 1, source_root: paper,
    statement: { file: 'main.tex', label: 'thm:test' }, proof_spans: [{ file: 'main.tex', label: 'proof:test' }] }));
  return { root, paper, file, manifest };
}

async function attest(root: string, binding: JsonObject, report: JsonObject = alignment) {
  const file = path.join(root, 'human-evidence.json');
  await writeFile(file, JSON.stringify({ schema_version: 1, binding_id: binding.binding_id, alignment_input_hash: binding.alignment_input_hash, reviewer: 'Synthetic human reviewer', ...report }));
  return file;
}

test('UTF-8 label spans preserve BOM/Chinese/CRLF byte offsets and reject ambiguity or split characters', async (t) => {
  const f = await fixture(t);
  const span = await resolveSpan(f.paper, { file: 'main.tex', label: 'thm:test' });
  const bytes = await readFile(f.file);
  assert.equal(bytes.subarray(span.start_byte, span.end_byte).toString('utf8'), span.text);
  assert.match(span.text, /^\\begin\{theorem\}/);
  assert.equal(span.start_line, 3);
  await assert.rejects(resolveSpan(f.paper, { file: 'main.tex', label: 'ignored' }), /Missing label/);
  await assert.rejects(resolveSpan(f.paper, { file: 'main.tex', start_byte: 1, end_byte: 6 }), /UTF-8/);
  await appendFile(f.file, '\\begin{lemma}\\label{thm:test}Duplicate.\\end{lemma}');
  await assert.rejects(resolveSpan(f.paper, { file: 'main.tex', label: 'thm:test' }), /Ambiguous/);
});

test('binding starts needs-review; attestation aligns; TeX edits stale the binding without touching mathematical results', async (t) => {
  const f = await fixture(t);
  process.env.QMD_PROVER_VERIFIER = verifier;
  const math = await inspectProject(f.root, options);
  assert.equal(math.verification.global_verified, 1);
  const graphFile = path.join(f.root, '.qmd-prover', 'graph.json');
  const graph = await readFile(graphFile, 'utf8');
  const qmd = await readFile(path.join(f.root, 'work.qmd'), 'utf8');
  const binding = await bindSource(f.root, '@lem-trace', f.manifest, options);
  assert.equal(binding.binding_status, 'needs-review');
  const saved = await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);
  assert.equal(saved.binding_status, 'aligned');
  const current = (await sourceStatus(f.root, '@lem-trace', options)).bindings as JsonObject[];
  assert.equal(current[0].binding_status, 'aligned');
  await appendFile(f.file, '\r\n% unrelated source change\r\n');
  const stale = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(stale[0].binding_status, 'stale');
  assert.equal(await readFile(graphFile, 'utf8'), graph);
  assert.equal(await readFile(path.join(f.root, 'work.qmd'), 'utf8'), qmd);
  const reused = await inspectProject(f.root, options);
  assert.equal(reused.verification.cache_hits, 1);
  assert.equal(reused.verification.verifier_calls, 0);
  assert.equal(reused.verification.global_verified, 1);
  const refreshed = await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, stale[0]) }, options);
  assert.equal(refreshed.binding_status, 'aligned');
});

test('changing the mathematical model does not change alignment input; changing QMD proof does', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  await writeFile(path.join(f.root, '.qmd-prover', 'config.yml'), 'verification:\n  backend: codex\n  model: deliberately-not-called\n  effort: max\n');
  const same = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(same[0].alignment_input_hash, binding.alignment_input_hash);
  await appendFile(path.join(f.root, 'work.qmd'), '\n');
  const file = path.join(f.root, 'work.qmd');
  await writeFile(file, (await readFile(file, 'utf8')).replace('A test argument.', 'A changed test argument.'));
  const changed = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(changed[0].binding_status, 'stale');
});

test('context files and include resolutions are fingerprinted; unresolved external context cannot align', async (t) => {
  const f = await fixture(t, '\\input{defs}\r\n\\usepackage{example}\r\n');
  await writeFile(path.join(f.paper, 'defs.tex'), '\\newcommand{\\test}{one}');
  const unavailable = await bindSource(f.root, 'lem-trace', f.manifest, options);
  assert.equal(unavailable.binding_status, 'unavailable');
  await writeFile(path.join(f.paper, 'external.sty'), '% explicit context copy');
  const manifest = JSON.parse(await readFile(f.manifest, 'utf8'));
  manifest.context_resolutions = { 'usepackage:example': 'external.sty' };
  await writeFile(f.manifest, JSON.stringify(manifest));
  const bound = await bindSource(f.root, 'lem-trace', f.manifest, options);
  assert.equal(bound.binding_status, 'needs-review');
  await appendFile(path.join(f.paper, 'defs.tex'), '\n% changed');
  const statuses = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(statuses.find((item) => item.binding_id === bound.binding_id)?.binding_status, 'stale');
});

test('unsupported nested include syntax is unavailable rather than silently omitted', async (t) => {
  const f = await fixture(t, '\\input{\\chapter{one}}\r\n');
  const bound = await bindSource(f.root, 'lem-trace', f.manifest, options);
  assert.equal(bound.binding_status, 'unavailable');
  assert.match(JSON.stringify(bound.unresolved), /unparsed include/);
});

test('partial/mismatched evidence cannot align, wrong fingerprints are refused, and outside-root paths are rejected', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  const partial = await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding, { ...alignment, proof_coverage: 'partial', issues: ['An additional hypothesis was introduced.'] }) }, options);
  assert.equal(partial.binding_status, 'mismatch');
  const contradictory = await attest(f.root, binding, { ...alignment, issues: ['An extra hypothesis is not in the paper.'] });
  await assert.rejects(reviewSource(f.root, String(binding.binding_id), { evidence: contradictory }, options), /unresolved issues/);
  const wrong = await attest(f.root, { ...binding, alignment_input_hash: 'sha256:wrong' });
  await assert.rejects(reviewSource(f.root, String(binding.binding_id), { evidence: wrong }, options), /current binding/);
  await writeFile(path.join(f.root, 'outside.tex'), 'private');
  await assert.rejects(resolveSpan(f.paper, { file: '../outside.tex', start_byte: 0, end_byte: 2 }), /escapes/);
  await assert.rejects(resolveSpan(f.paper, { file: '../auth.json', start_byte: 0, end_byte: 2 }), /TeX source/);
});

test('explicit AI alignment review uses a separate attempt and never creates mathematical verification records', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  const reviewed = await reviewSource(f.root, String(binding.binding_id), { backend: 'codex', model: 'mock-only', executable: await fakeCodex(f.root, { alignment: true }) }, options);
  assert.equal(reviewed.binding_status, 'aligned');
  const attempt = await readAttempt(f.root, String((reviewed.reviewer as JsonObject).attempt_id));
  assert.equal(attempt.execution.kind, 'alignment');
  assert.equal(attempt.execution.session_id, sessionId);
  await assert.rejects(readFile(path.join(f.root, '.qmd-prover', 'graph.json')), /ENOENT/);
  const statuses = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(statuses[0].binding_status, 'aligned');
});

test('AI quota failure and mid-review source drift preserve evidence without declaring alignment', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  const failed = await reviewSource(f.root, String(binding.binding_id), { backend: 'codex', model: 'mock-only', executable: await fakeCodex(f.root, { failure: true }) }, options);
  assert.equal(failed.ok, false);
  assert.equal(failed.binding_status, 'needs-review');
  const drift = await reviewSource(f.root, String(binding.binding_id), { backend: 'codex', model: 'mock-only', executable: await fakeCodex(f.root, { alignment: true, mutate: f.file }) }, options);
  assert.equal(drift.ok, false);
  assert.equal(drift.binding_status, 'stale');
  assert.match(String(drift.execution_error), /changed during/);
});

test('alignment receipt edits are detected and status inspection leaves the binding registry untouched', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  const saved = await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);
  const registry = path.join(f.root, '.qmd-prover', 'source-bindings.json');
  const before = await readFile(registry, 'utf8');
  await sourceStatus(f.root, undefined, options);
  assert.equal(await readFile(registry, 'utf8'), before);
  const receipt = path.join(f.root, '.qmd-prover', 'workbench', 'v1', 'alignment', String(binding.binding_id), `${saved.review_id}.json`);
  const contents = JSON.parse(await readFile(receipt, 'utf8'));
  contents.report.explanation = 'edited';
  await writeFile(receipt, JSON.stringify(contents));
  const status = (await sourceStatus(f.root, undefined, options)).bindings as JsonObject[];
  assert.equal(status[0].binding_status, 'unavailable');
});

test('moving a project and its source together preserves content-bound alignment', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);
  const registry = JSON.parse(await readFile(path.join(f.root, '.qmd-prover', 'source-bindings.json'), 'utf8'));
  assert.equal(registry.bindings[0].spec.source_root, 'paper');
  const moved = `${f.root}-relocated`;
  await cp(f.root, moved, { recursive: true, errorOnExist: true, force: false });
  const rows = (await sourceStatus(moved, undefined, options)).bindings as JsonObject[];
  assert.equal(rows[0].binding_status, 'aligned');
  assert.equal(rows[0].alignment_input_hash, binding.alignment_input_hash);
});

test('source-faithfulness scenarios 1-6: conversion error, silent repair, faithful flawed proof, drift, added assumption, normalization, and additions', async (t) => {
  // 1. Correct TeX -> wrong equation/symbol in QMD (conversion error)
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    await writeFile(path.join(f.root, 'work.qmd'), result('lem-trace', 'For all $x$, $(x+1)^2 = x^2 - 2x + 1$.', { proofText: 'INVALID sign.' }));
    const math = await inspectProject(f.root, options);
    assert.equal(math.verification.global_rejected, 1);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    const badFinding = await attest(f.root, binding, {
      statement_alignment: 'consistent', proof_coverage: 'complete', explanation: 'Contradictory.', issues: [],
      findings: [{ kind: 'conversion_error', attribution: 'conversion', blocking: false, summary: 'Must block.' }]
    });
    await assert.rejects(reviewSource(f.root, String(binding.binding_id), { evidence: badFinding }, options), /blocking: true/);

    const reviewed = await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, binding, {
        statement_alignment: 'mismatch', proof_coverage: 'mismatch',
        explanation: 'QMD flipped +2x to -2x during transcription.',
        issues: ['Conversion error in statement equation.'],
        findings: [{ kind: 'conversion_error', attribution: 'conversion', blocking: true, summary: 'QMD wrote -2x instead of +2x.', source_ref: 'thm:test', qmd_ref: 'lem-trace' }]
      })
    }, options);
    assert.equal(reviewed.binding_status, 'mismatch');
    const mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'blocked-by-conversion-mismatch');
    assert.equal(mr.applies_to_manuscript, false);
    assert.equal(mr.attribution, 'conversion');
    assert.equal(mr.mathematical_status, 'rejected');
  }

  // 2. Flawed TeX -> silently repaired in QMD (silent repair must never verify manuscript)
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    const math = await inspectProject(f.root, options);
    assert.equal(math.verification.global_verified, 1);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    for (const bad of [
      { statement_alignment: 'consistent', proof_coverage: 'complete', explanation: 'Bad.', issues: [], silent_repair_detected: true },
      { statement_alignment: 'mismatch', proof_coverage: 'mismatch', explanation: 'Bad.', issues: ['Silent repair.'], silent_repair_detected: false, findings: [{ kind: 'silent_repair', attribution: 'conversion', blocking: true, summary: 'Added x != 0.' }] },
      { statement_alignment: 'mismatch', proof_coverage: 'mismatch', explanation: 'Bad.', issues: ['Silent repair.'], findings: [{ kind: 'silent_repair', attribution: 'conversion', blocking: false, summary: 'Non-blocking invalid.' }] }
    ]) {
      await assert.rejects(reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding, bad) }, options));
    }
    const reviewed = await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, binding, {
        statement_alignment: 'consistent', proof_coverage: 'partial',
        explanation: 'QMD inserted a missing x != 0 side condition absent from TeX.',
        issues: ['Silent repair of manuscript gap.'],
        silent_repair_detected: true,
        findings: [{ kind: 'silent_repair', attribution: 'conversion', blocking: true, summary: 'Inserted x != 0 guard.' }]
      })
    }, options);
    assert.equal(reviewed.binding_status, 'mismatch');
    const mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'blocked-by-silent-repair');
    assert.equal(mr.applies_to_manuscript, false);
    assert.equal(mr.attribution, 'silent-repair');
    assert.equal(mr.mathematical_status, 'verified');
  }

  // 3. Flawed TeX -> faithfully preserved flawed proof (manuscript defect attribution)
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    await writeFile(path.join(f.root, 'work.qmd'), result('lem-trace', 'A test claim.', { proofText: 'INVALID gap from manuscript.' }));
    const math = await inspectProject(f.root, options);
    assert.equal(math.verification.global_rejected, 1);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    const reviewed = await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);
    assert.equal(reviewed.binding_status, 'aligned');
    const mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'manuscript-math-rejected');
    assert.equal(mr.applies_to_manuscript, true);
    assert.equal(mr.attribution, 'manuscript');
    assert.equal(mr.mathematical_status, 'rejected');
  }

  // 4 & 5. Omitted condition / quantifier drift and unmarked added assumption
  {
    const f = await fixture(t);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    for (const kind of ['quantifier_or_condition_drift', 'omission', 'added_assumption'] as const) {
      await assert.rejects(
        reviewSource(f.root, String(binding.binding_id), {
          evidence: await attest(f.root, binding, {
            statement_alignment: 'mismatch', proof_coverage: 'partial', explanation: 'Bad.', issues: ['Issue.'],
            findings: [{ kind, attribution: kind === 'added_assumption' ? 'addition' : 'conversion', blocking: false, summary: 'Invalid non-blocking.' }]
          })
        }, options),
        /blocking: true/
      );
      const reviewed = await reviewSource(f.root, String(binding.binding_id), {
        evidence: await attest(f.root, binding, {
          statement_alignment: 'mismatch', proof_coverage: 'partial',
          explanation: `Detected ${kind}.`,
          issues: [`Detected ${kind}.`],
          findings: [{ kind, attribution: kind === 'added_assumption' ? 'addition' : 'conversion', blocking: true, summary: `Blocking ${kind}.` }]
        })
      }, options);
      assert.equal(reviewed.binding_status, 'mismatch');
      const mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
      assert.equal(mr.status, 'blocked-by-conversion-mismatch');
      assert.equal(mr.applies_to_manuscript, false);
    }
  }

  // 6. Lawful equivalence normalization (verified-against-source) vs explicit added_derivation (verified-with-additions)
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    await inspectProject(f.root, options);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    await assert.rejects(
      reviewSource(f.root, String(binding.binding_id), {
        evidence: await attest(f.root, binding, {
          statement_alignment: 'mismatch', proof_coverage: 'complete', explanation: 'Bad.', issues: [],
          findings: [{ kind: 'equivalence_normalization', attribution: 'conversion', blocking: true, summary: 'Cannot block.' }]
        })
      }, options),
      /blocking: true/
    );
    const normalized = await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, binding, {
        ...alignment,
        findings: [{ kind: 'equivalence_normalization', attribution: 'conversion', blocking: false, summary: 'Reordered bounded sum equivalently.' }]
      })
    }, options);
    assert.equal(normalized.binding_status, 'aligned');
    let mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'verified-against-source');
    assert.equal(mr.applies_to_manuscript, true);
    assert.equal(mr.attribution, 'none');

    const withAddition = await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, binding, {
        ...alignment,
        findings: [{ kind: 'added_derivation', attribution: 'addition', blocking: false, summary: 'Explicitly added an auxiliary intermediate calculation.' }]
      })
    }, options);
    assert.equal(withAddition.binding_status, 'aligned');
    mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'verified-with-additions');
    assert.equal(mr.applies_to_manuscript, false);
    assert.equal(mr.attribution, 'addition');
  }
});

test('source-faithfulness scenarios 7-8: source drift stale gate and pure non-semantic edit reuse', async (t) => {
  const f = await fixture(t);
  process.env.QMD_PROVER_VERIFIER = verifier;
  const qmdFile = path.join(f.root, 'work.qmd');
  await inspectProject(f.root, options);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);

  // Pure non-semantic QMD edit (trailing prose outside semantic divs; inspect already projected status="verified") reuses both alignment & snapshot.
  const qmdBefore = await readFile(qmdFile, 'utf8');
  assert.match(qmdBefore, /status="verified"/);
  await writeFile(qmdFile, `${qmdBefore}\nExtra narrative prose outside semantic blocks.\n`);
  let row = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0];
  assert.equal(row.alignment_input_hash, binding.alignment_input_hash);
  assert.equal(row.binding_status, 'aligned');
  assert.equal((row.manuscript_review as JsonObject).status, 'verified-against-source');
  assert.equal((row.manuscript_review as JsonObject).applies_to_manuscript, true);

  // Line-shifting non-semantic prose or adding an unrelated lemma keeps alignment_input_hash unchanged and reuses math cache.
  await writeFile(qmdFile, `<!-- Leading prose shifting lines -->\n\n${qmdBefore}\nExtra narrative prose outside semantic blocks.\n`);
  await writeFile(path.join(f.root, 'unrelated.qmd'), result('lem-unrelated', 'An unrelated claim.', { proofText: 'Unrelated proof.' }));
  row = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0];
  assert.equal(row.alignment_input_hash, binding.alignment_input_hash);
  assert.equal(row.binding_status, 'aligned');
  assert.equal((row.manuscript_review as JsonObject).status, 'manuscript-math-pending');
  const reinspected = await inspectProject(f.root, options);
  assert.equal(reinspected.verification.cache_hits, 1);
  assert.equal(reinspected.verification.verifier_calls, 1);
  row = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0];
  assert.equal((row.manuscript_review as JsonObject).status, 'verified-against-source');

  // Switching verifier model/effort keeps alignment aligned while requiring snapshot re-verification under the new contract.
  await writeFile(path.join(f.root, '.qmd-prover', 'config.yml'), 'verification:\n  backend: codex\n  model: new-model-unverified\n  effort: max\n');
  row = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0];
  assert.equal(row.alignment_input_hash, binding.alignment_input_hash);
  assert.equal(row.binding_status, 'aligned');
  assert.equal((row.manuscript_review as JsonObject).status, 'manuscript-math-pending');
  assert.equal((row.manuscript_review as JsonObject).applies_to_manuscript, false);

  // Scenario 7: TeX edit invalidates alignment and manuscript_review while leaving mathematical cache untouched.
  await writeFile(path.join(f.root, '.qmd-prover', 'config.yml'), 'verification:\n  backend: none\n');
  await appendFile(f.file, '\r\n% source theorem updated\r\n');
  row = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0];
  assert.equal(row.binding_status, 'stale');
  assert.equal((row.manuscript_review as JsonObject).status, 'stale');
  assert.equal((row.manuscript_review as JsonObject).applies_to_manuscript, false);
  const reusedMath = await inspectProject(f.root, options);
  assert.equal(reusedMath.verification.cache_hits, 2);
  assert.equal(reusedMath.verification.verifier_calls, 0);
});

test('AI alignment review parses TeX-escaped JSON findings and workbench render surfaces escaped manuscript review state', async (t) => {
  const f = await fixture(t);
  const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
  const rawResponse = [
    'Alignment analysis follows:',
    '{"statement_alignment":"consistent","proof_coverage":"partial","explanation":"Proof added \\(\\alpha\\) silently <script>xss()</script>.","issues":["Silent repair <script>alert(1)</script>"],"silent_repair_detected":true,"findings":[{"kind":"silent_repair","attribution":"conversion","blocking":true,"summary":"Added \\alpha > 0 guard."}]}'
  ].join('\n');
  const codexExe = await fakeCodex(f.root);
  // Replace mock response line so stdout emits raw prose + TeX-escaped JSON without double-encoding backslashes.
  await writeFile(codexExe, `#!/usr/bin/env node
import readline from 'node:readline';
let input=''; process.stdin.setEncoding('utf8'); for await (const c of process.stdin) input+=c;
process.stdout.write(JSON.stringify({type:'thread.started',thread_id:${JSON.stringify(sessionId)}})+'\\n');
process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(rawResponse)}}})+'\\n');
process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}})+'\\n');
`, { mode: 0o755 });

  const reviewed = await reviewSource(f.root, String(binding.binding_id), { backend: 'codex', model: 'mock-only', executable: codexExe }, options);
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.binding_status, 'mismatch');
  assert.equal((reviewed.report as JsonObject).silent_repair_detected, true);

  const rendered = await renderWorkbench(f.root, options);
  assert.equal(rendered.ok, true);
  const html = await readFile(path.join(f.root, '.qmd-prover', 'generated', 'workbench.html'), 'utf8');
  assert.match(html, /blocked-by-silent-repair/);
  assert.match(html, /silent-repair/);
  assert.doesNotMatch(html, /<script>xss/);
});

test('multi-fact coverage_map, assumed footprints, inconclusive alignment, disproved verdicts, and CLI sources status with real pandoc', async (t) => {
  // 1. Multi-fact coverage_map requires every mapped QMD fact to verify before verified-against-source
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    await writeFile(path.join(f.root, 'work.qmd'), [
      result('lem-step-a', 'Step A.', { proofText: 'Proof A.' }),
      result('lem-step-b', 'Step B.'),
      result('lem-trace', 'Combined claim.', { proofText: 'By @lem-step-a.' })
    ].join('\n'));
    const manifest = JSON.parse(await readFile(f.manifest, 'utf8'));
    manifest.coverage_map = [{ source_index: 0, qmd_ids: ['lem-step-a', 'lem-step-b'] }];
    await writeFile(f.manifest, JSON.stringify(manifest));

    await inspectProject(f.root, options);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);

    // lem-step-b is open -> manuscript-math-pending
    let mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'manuscript-math-pending');
    assert.equal(mr.applies_to_manuscript, false);

    // lem-step-b is rejected -> manuscript-math-rejected
    await writeFile(path.join(f.root, 'work.qmd'), [
      result('lem-step-a', 'Step A.', { proofText: 'Proof A.' }),
      result('lem-step-b', 'Step B.', { proofText: 'INVALID B.' }),
      result('lem-trace', 'Combined claim.', { proofText: 'By @lem-step-a.' })
    ].join('\n'));
    await inspectProject(f.root, options);
    await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0])
    }, options);
    mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'manuscript-math-rejected');
    assert.equal(mr.applies_to_manuscript, true);
    assert.equal(mr.attribution, 'manuscript');

    // Both verified -> verified-against-source
    await writeFile(path.join(f.root, 'work.qmd'), [
      result('lem-step-a', 'Step A.', { proofText: 'Proof A.' }),
      result('lem-step-b', 'Step B.', { proofText: 'Proof B.' }),
      result('lem-trace', 'Combined claim.', { proofText: 'By @lem-step-a.' })
    ].join('\n'));
    await inspectProject(f.root, options);
    await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0])
    }, options);
    mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'verified-against-source');
    assert.equal(mr.applies_to_manuscript, true);
  }

  // 2. Assumed dependency footprint, disproved global status, inconclusive alignment, and contradictory unmarked_additions
  {
    const f = await fixture(t);
    process.env.QMD_PROVER_VERIFIER = verifier;
    await writeFile(path.join(f.root, 'work.qmd'), [
      result('lem-helper', 'Unproved helper.', { assumed: true }),
      result('lem-trace', 'Main claim.', { proofText: 'Follows from @lem-helper.' })
    ].join('\n'));
    await inspectProject(f.root, options);
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, options);
    await assert.rejects(
      reviewSource(f.root, String(binding.binding_id), {
        evidence: await attest(f.root, binding, { ...alignment, unmarked_additions: true })
      }, options),
      /unmarked additions/
    );
    const inconclusive = await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, binding, {
        statement_alignment: 'inconclusive', proof_coverage: 'inconclusive', explanation: 'Quantifier scope unclear.', issues: []
      })
    }, options);
    assert.equal(inconclusive.binding_status, 'needs-review');
    let mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'blocked-by-alignment');
    assert.equal(mr.applies_to_manuscript, false);

    await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, options);
    mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'verified-against-source');
    assert.deepEqual(mr.assumptions, ['lem-helper']);

    // Globally disproved claim maps to manuscript-math-rejected
    await writeFile(path.join(f.root, 'work.qmd'), result('lem-trace', 'False claim.', { proofText: 'Counterexample.', disproof: true }));
    const disprovedMath = await inspectProject(f.root, options);
    assert.equal(disprovedMath.verification.global_disproved, 1);
    await reviewSource(f.root, String(binding.binding_id), {
      evidence: await attest(f.root, ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0])
    }, options);
    mr = ((await sourceStatus(f.root, 'lem-trace', options)).bindings as JsonObject[])[0].manuscript_review as JsonObject;
    assert.equal(mr.status, 'manuscript-math-rejected');
    assert.equal(mr.applies_to_manuscript, true);
    assert.equal(mr.attribution, 'manuscript');
    assert.equal(mr.mathematical_status, 'disproved');
  }

  // 3. CLI workbench sources status with real pandoc (when installed)
  {
    const f = await fixture(t);
    const cli = fileURLToPath(new URL('../skills/proof-workbench/scripts/proof-workbench.js', import.meta.url));
    const pandocCmd = existsSync('/usr/bin/pandoc') ? '/usr/bin/pandoc' : options.pandoc;
    const binding = await bindSource(f.root, 'lem-trace', f.manifest, { pandoc: pandocCmd });
    await reviewSource(f.root, String(binding.binding_id), { evidence: await attest(f.root, binding) }, { pandoc: pandocCmd });
    const cliOut = await new Promise<JsonObject>((resolve, reject) => {
      execFile(process.execPath, [cli, 'workbench', 'sources', 'status', '@lem-trace'], {
        cwd: f.root,
        env: { ...process.env, QMD_PROVER_PANDOC: pandocCmd }
      }, (error, stdout) => {
        if (error) reject(error);
        else resolve(JSON.parse(stdout) as JsonObject);
      });
    });
    assert.equal(cliOut.ok, true);
    const row = (cliOut.bindings as JsonObject[])[0];
    assert.equal(row.binding_status, 'aligned');
    assert.equal((row.manuscript_review as JsonObject).status, 'manuscript-math-pending');
  }
});
