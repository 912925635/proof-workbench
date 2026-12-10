import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectProject } from '../inspect/index.js';
import { checkMath } from '../check/math.js';
import { auxLayout, scaffoldAuxGitignore } from '../../core/infrastructure/auxiliary.js';
import { loadConfig, pandocCommand } from '../../core/infrastructure/config.js';
import { atomicJson, atomicWrite, readJson, sha256 } from '../../core/infrastructure/files.js';
import { projectSourceSignature } from '../../core/graph/snapshot.js';
import { compileProject } from '../../core/semantic/compiler.js';
import { authoredTexToMarkdown } from '../../core/semantic/pandoc.js';
import { asRecord, hasErrorCode } from '../../core/shared/core.js';
import type { CompilerOptions, JsonObject, OperationResult } from '../../core/shared/types.js';
import { verificationContext } from '../../core/verification/protocol.js';
import { workbenchRoot } from '../../core/workbench/attempts.js';
import { adjacentProof, authoredTexFile, captureAuthoredTex } from '../../core/workbench/authored-tex.js';
import { alignmentInput, registerSourceBinding, reviewSource } from '../../core/workbench/bindings.js';
import type { BindingSpec } from '../../core/workbench/bindings.js';
import { resolveSpan } from '../../core/workbench/tex.js';
import type { SourceSelector, SourceSpan } from '../../core/workbench/tex.js';

const kinds = new Map([['theorem', 'thm'], ['lemma', 'lem'], ['proposition', 'prp'], ['corollary', 'cor']]);

function selectedSpan(file: string, input: unknown): SourceSelector {
  const row = asRecord(input);
  if (Object.keys(row).some((key) => !['label', 'start_byte', 'end_byte'].includes(key))) throw new Error('Select spans within the supplied TeX file');
  if (typeof row.label === 'string' && row.label && row.start_byte === undefined && row.end_byte === undefined) return { file, label: row.label };
  if (row.label === undefined && Number.isSafeInteger(row.start_byte) && Number.isSafeInteger(row.end_byte)) {
    return { file, start_byte: Number(row.start_byte), end_byte: Number(row.end_byte) };
  }
  throw new Error('A selection requires a label or half-open UTF-8 byte offsets');
}

export async function importTex(root: string, filename: string, target: string, selectionFile: string | undefined, options: CompilerOptions): Promise<OperationResult> {
  if (!target.trim()) throw new Error('The target theorem label is required');
  const given = path.resolve(root, filename);
  const input = await authoredTexFile(path.dirname(given), path.basename(given));
  const file = 'source.tex';
  const selection = selectionFile ? asRecord(await readJson(path.resolve(root, selectionFile))) : {};
  if (Object.keys(selection).some((key) => !['statement', 'proof_spans', 'context_spans'].includes(key))) throw new Error('Unknown TeX import selection field');
  const selections = (value: unknown): SourceSelector[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error('Span lists must be arrays');
    return value.map((row) => selectedSpan(file, row));
  };
  const config = await loadConfig(root);
  const pandoc = pandocCommand(config, options.pandoc);
  const projects = path.join(workbenchRoot(root), 'imports');
  await scaffoldAuxGitignore(root);
  await mkdir(projects, { recursive: true });
  const project = await mkdtemp(path.join(projects, 'tex-'));
  const frozenFile = path.join(project, file);
  await atomicWrite(frozenFile, input.bytes);
  const statement = selectedSpan(file, selection.statement ?? { label: target });
  const originalStatement = await resolveSpan(project, statement);
  const proofSelectors = selections(selection.proof_spans);
  if (!proofSelectors.length) proofSelectors.push(adjacentProof(originalStatement, input.text));
  const contextSelectors = selections(selection.context_spans);
  const captured = await captureAuthoredTex(project, statement, proofSelectors, contextSelectors);
  const open = /^\s*\\begin\s*\{([a-zA-Z]+)\}/u.exec(captured.statement.text);
  const env = open?.[1] ?? '';
  const kind = kinds.get(env);
  if (!kind || !open) throw new Error('The statement must select a theorem, lemma, proposition or corollary environment');
  const slug = target.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
  if (!slug) throw new Error('The target label needs an ASCII letter or digit');
  const id = `${kind}-tex-${slug}`;
  const definitions = captured.macros.definitions;
  const references = new Set(captured.resolvedReferences);
  if (definitions.some((entry) => /^\\(?:label|ref|eqref)$/u.test(entry.name))) references.clear();
  const projections = new Map(captured.macros.projections.map((entry) => [entry.span_hash, entry.expansion]));
  const markdown = async (span: SourceSpan, wrapper?: string): Promise<string> => {
    let text = projections.get(span.span_hash) ?? span.text;
    if (wrapper) {
      const outer = new RegExp(String.raw`^\s*\\begin\s*\{${wrapper}\}([\s\S]*?)\\end\s*\{${wrapper}\}\s*$`, 'u').exec(text);
      if (!outer || /^\s*\[/u.test(outer[1])) throw new Error('Optional or custom environment headings require an explicit supported body');
      text = outer[1];
    }
    if (!definitions.some((entry) => entry.name === '\\label')) text = text.replace(/\\label\s*\{[^{}]+\}/gu, '');
    return authoredTexToMarkdown(text, pandoc, references);
  };
  const statementMd = await markdown(captured.statement, env);
  const proofMd = (await Promise.all(captured.proofs.map((span) => markdown(span, /^\s*\\begin\{proof\}/u.test(span.text) ? 'proof' : undefined)))).join('\n\n');
  const contextMd = (await Promise.all(captured.context.map((span) => markdown(span)))).join('\n\n');
  if (!statementMd || !proofMd) throw new Error('Imported statement and proof must both contain text');
  const date = new Date().toISOString().slice(0, 10);
  const fence = ':'.repeat(Math.max(2, ...[contextMd, statementMd, proofMd].flatMap((text) =>
    [...text.matchAll(/^\s*(:{3,})/gmu)].map((match) => match[1].length))) + 1);
  const qmd = `${fence} {#${id} .${env} name="${slug}" date="${date}"}\n${contextMd ? `**Source context**\n\n${contextMd}\n\n**Statement**\n\n` : ''}${statementMd}\n${fence}\n\n${fence} {.proof of="${id}"}\n${proofMd}\n${fence}\n`;
  const qmdFile = path.join(project, 'imported.qmd');
  const mapFile = path.join(project, 'source-map.json');
  const sourceHash = captured.original.hash;
  const qmdHash = sha256(qmd);
  if (sha256((await authoredTexFile(path.dirname(given), path.basename(given))).bytes) !== sourceHash) throw new Error('Original TeX changed before import publication');
  await atomicWrite(qmdFile, qmd);
  await atomicJson(mapFile, { schema_version: 1, original_file: input.file, source_sha256: sourceHash, qmd_sha256: qmdHash,
    statement: captured.statement, proofs: captured.proofs, context: captured.context, references: captured.resolvedReferences,
    macro_definitions: definitions.filter((entry) => captured.macros.used_definitions.includes(entry.fingerprint)),
    macro_projections: captured.macros.projections, unresolved: captured.unresolved });
  for (const key of ['config', 'external'] as const) {
    try { await atomicWrite(auxLayout(project)[key], await readFile(auxLayout(root)[key])); }
    catch (error) { if (!hasErrorCode(error, 'ENOENT')) throw error; }
  }
  const spec: BindingSpec = { source_root: '.', statement, proof_spans: proofSelectors, context_files: [], context_resolutions: {},
    authored_context_spans: contextSelectors, coverage_map: proofSelectors.map((_, source_index) => ({ source_index, qmd_ids: [id] })) };
  const mathCheck = await checkMath(project, options);
  const qmdOptions = { ...options, files: [qmdFile] };
  const compilation = await compileProject(project, { ...qmdOptions, write: false });
  const result: OperationResult = { operation: 'workbench-sources-import', ok: true, project, qmd: qmdFile, source_map: mapFile,
    fact_id: id, rendering: mathCheck, fidelity: { status: 'pending' }, mathematics: { status: 'pending', reason: 'A current positive source review and compatible rendering check are required for dispatch' } };
  if (!compilation.ok || !compilation.complete || compilation.manifest.results.length !== 1 || compilation.manifest.results[0].id !== id) {
    return { ...result, fidelity: { status: 'needs-review', reason: 'Generated QMD needs mechanical review', diagnostics: compilation.diagnostics } };
  }
  const frozen = async () => sha256(await readFile(qmdFile)) === qmdHash && sha256(await readFile(frozenFile)) === sourceHash;
  if (!await frozen()) throw new Error('Import changed before source binding');
  const binding = await registerSourceBinding(project, id, spec, qmdOptions);
  const bindingId = String(binding.binding_id);
  result.binding_id = bindingId;
  if (binding.binding_status === 'unavailable') {
    return { ...result, fidelity: { status: 'needs-review', unresolved: binding.unresolved } };
  }
  const settings = compilation.config.verification;
  if (settings.backend !== 'codex' || !settings.model) {
    return { ...result, fidelity: { status: 'pending', reason: 'Native AI alignment requires verification.backend: codex and an explicit verification.model' } };
  }
  if (!await frozen()) throw new Error('Import changed before source alignment');
  const fidelity = await reviewSource(project, bindingId, settings, qmdOptions);
  result.fidelity = fidelity;
  if (!fidelity.ok || fidelity.binding_status !== 'aligned' || !mathCheck.ok || mathCheck.files !== 1) return result;
  const beforeDispatch = async () => await frozen() &&
    (await alignmentInput(project, id, spec, qmdOptions)).hash === binding.alignment_input_hash;
  if (!await beforeDispatch()) throw new Error('Import changed before mathematical review');
  const signature = projectSourceSignature(compilation, (await verificationContext(compilation)).contextHash);
  const math = await inspectProject(project, { ...qmdOptions, projectStatus: false, expectedSourceSignature: signature, beforeDispatch });
  result.mathematics = { ok: math.ok, status: math.facts[0]?.global_verification.status ?? 'pending',
    verification: math.verification, check: math.facts[0] } satisfies JsonObject;
  return result;
}
