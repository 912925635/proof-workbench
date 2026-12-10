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
import { verificationContext } from '../../core/verification/protocol.js';
import { workbenchRoot } from '../../core/workbench/attempts.js';
import { authoredProof, authoredEnvironmentBody, captureAuthoredTex, indexAuthoredTex, referencesIn } from '../../core/workbench/authored-tex.js';
import { alignmentInput, registerSourceBinding, reviewSource } from '../../core/workbench/bindings.js';
import { resolveSpan } from '../../core/workbench/tex.js';
const kinds = new Map([['theorem', 'thm'], ['lemma', 'lem'], ['proposition', 'prp'], ['corollary', 'cor']]);
const wrappers = new Set([...kinds.keys(), 'proof', 'IEEEproof', 'definition', 'remark', 'example', 'assumption']);
function selectedSpan(entry, index, input) {
    const row = asRecord(input);
    if (Object.keys(row).some((key) => !['file', 'label', 'start_byte', 'end_byte'].includes(key)))
        throw new Error('Unknown TeX span selector field');
    let file = entry;
    if (row.file !== undefined) {
        if (typeof row.file !== 'string' || !row.file || path.isAbsolute(row.file))
            throw new Error('Select a file relative to the supplied TeX entry');
        file = path.normalize(row.file).split(path.sep).join('/');
        if (!index.files.has(file))
            throw new Error('Select a file reachable from the supplied TeX entry');
    }
    if (typeof row.label === 'string' && row.label && row.start_byte === undefined && row.end_byte === undefined) {
        if (row.file === undefined) {
            const locations = index.labels.get(row.label) ?? [];
            if (locations.length !== 1)
                throw new Error(locations.length ? `Ambiguous label: ${row.label}` : `Missing label: ${row.label}`);
            file = locations[0].file;
        }
        return { file, label: row.label };
    }
    if (row.label === undefined && Number.isSafeInteger(row.start_byte) && Number.isSafeInteger(row.end_byte)) {
        return { file, start_byte: Number(row.start_byte), end_byte: Number(row.end_byte) };
    }
    throw new Error('A selection requires a label or half-open UTF-8 byte offsets');
}
function fileManifest(files) {
    return [...files].map(({ file, hash }) => ({ file, hash })).sort((a, b) => a.file.localeCompare(b.file));
}
/** Capture actual referenced environments, not just the names of their labels. */
async function referencedContext(root, index, statement, proofs, context) {
    const base = await Promise.all([statement, ...proofs, ...context].map((selector) => resolveSpan(root, selector)));
    const queue = [...base];
    const automatic = [];
    const visited = new Set();
    const contains = (outer, inner) => outer.file === inner.file && outer.start_byte <= inner.start_byte && inner.end_byte <= outer.end_byte;
    const overlaps = (a, b) => a.file === b.file && a.start_byte < b.end_byte && b.start_byte < a.end_byte;
    for (let i = 0; i < queue.length; i += 1) {
        for (const label of referencesIn(queue[i].text)) {
            if (visited.has(label))
                continue;
            visited.add(label);
            const locations = index.labels.get(label) ?? [];
            if (locations.length !== 1)
                continue;
            const location = locations[0];
            const selected = [...base, ...automatic.map((item) => item.span)];
            if (selected.some((span) => span.file === location.file && span.start_byte <= location.start_byte && location.start_byte < span.end_byte))
                continue;
            if (visited.size > 128)
                continue; // Omitted references remain unresolved at the fidelity gate.
            const selector = { file: location.file, label };
            let span;
            try {
                span = await resolveSpan(root, selector);
            }
            catch {
                continue;
            } // Non-environment references require explicit authored context.
            if (base.some((other) => overlaps(span, other)) ||
                automatic.some((item) => overlaps(span, item.span) && !contains(span, item.span)))
                continue;
            // A later reference may name the theorem that contains an already selected equation.
            // Keep the outer context once rather than duplicating its labels or dropping the theorem.
            for (let j = automatic.length - 1; j >= 0; j -= 1) {
                if (contains(span, automatic[j].span))
                    automatic.splice(j, 1);
            }
            automatic.push({ selector, span });
            queue.push(span);
        }
    }
    return [...context, ...automatic.map((item) => item.selector)];
}
function wrapperFor(span) {
    const name = /^\s*\\begin\s*\{([a-zA-Z]+)\}/u.exec(span.text)?.[1];
    return name && wrappers.has(name) ? name : undefined;
}
function inlineCode(text) {
    const delimiter = String.fromCharCode(96).repeat(Math.max(0, ...[...text.matchAll(/`+/gu)].map((match) => match[0].length)) + 1);
    return delimiter + ' ' + text + ' ' + delimiter;
}
export async function importTex(root, filename, target, selectionFile, options) {
    if (!target.trim())
        throw new Error('The target theorem label is required');
    const given = path.resolve(root, filename);
    const sourceRoot = path.dirname(given);
    const entry = path.basename(given);
    const index = await indexAuthoredTex(sourceRoot, entry);
    const sourceFiles = fileManifest(index.files.values());
    const inputSignature = JSON.stringify({ files: sourceFiles, issues: index.issues });
    const selection = selectionFile ? asRecord(await readJson(path.resolve(root, selectionFile))) : {};
    if (Object.keys(selection).some((key) => !['statement', 'proof_spans', 'context_spans'].includes(key)))
        throw new Error('Unknown TeX import selection field');
    const selections = (value) => {
        if (value === undefined)
            return [];
        if (!Array.isArray(value))
            throw new Error('Span lists must be arrays');
        return value.map((row) => selectedSpan(entry, index, row));
    };
    const config = await loadConfig(root);
    const pandoc = pandocCommand(config, options.pandoc);
    const projects = path.join(workbenchRoot(root), 'imports');
    await scaffoldAuxGitignore(root);
    await mkdir(projects, { recursive: true });
    const project = await mkdtemp(path.join(projects, 'tex-'));
    const frozenRoot = path.join(project, 'authored');
    for (const file of index.files.values()) {
        const frozenFile = path.join(frozenRoot, file.file);
        await mkdir(path.dirname(frozenFile), { recursive: true });
        await atomicWrite(frozenFile, file.bytes);
    }
    const statement = selectedSpan(entry, index, selection.statement ?? { label: target });
    const originalStatement = await resolveSpan(frozenRoot, statement);
    const proofSelectors = selections(selection.proof_spans);
    if (!proofSelectors.length)
        proofSelectors.push(authoredProof(index, originalStatement, target));
    const contextSelectors = await referencedContext(frozenRoot, index, statement, proofSelectors, selections(selection.context_spans));
    const captured = await captureAuthoredTex(frozenRoot, statement, proofSelectors, contextSelectors, entry);
    const env = wrapperFor(captured.statement) ?? '';
    const kind = kinds.get(env);
    if (!kind)
        throw new Error('The statement must select a theorem, lemma, proposition or corollary environment');
    const slug = target.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
    if (!slug)
        throw new Error('The target label needs an ASCII letter or digit');
    const id = `${kind}-tex-${slug}`;
    const definitions = captured.macros.definitions;
    const references = new Set(captured.resolvedReferences);
    if (definitions.some((entry) => /^\\(?:label|ref|eqref)$/u.test(entry.name)))
        references.clear();
    const projections = new Map(captured.macros.projections.map((entry) => [entry.span_hash, entry.expansion]));
    const markdown = async (span, wrapper) => {
        let text = projections.get(span.span_hash) ?? span.text;
        if (wrapper)
            text = authoredEnvironmentBody(text, wrapper);
        if (!definitions.some((entry) => entry.name === '\\label'))
            text = text.replace(/\\label\s*\{[^{}]+\}/gu, '');
        return authoredTexToMarkdown(text, pandoc, references);
    };
    const statementMd = await markdown(captured.statement, env);
    const proofMd = (await Promise.all(captured.proofs.map((span) => markdown(span, wrapperFor(span))))).join('\n\n');
    const contextMd = (await Promise.all(captured.context.map(async (span) => {
        const content = await markdown(span, wrapperFor(span));
        return span.selector.label ? `**Source label:** ${inlineCode(span.selector.label)}\n\n${content}` : content;
    }))).join('\n\n');
    if (!statementMd || !proofMd)
        throw new Error('Imported statement and proof must both contain text');
    const date = new Date().toISOString().slice(0, 10);
    const fence = ':'.repeat(Math.max(2, ...[contextMd, statementMd, proofMd].flatMap((text) => [...text.matchAll(/^\s*(:{3,})/gmu)].map((match) => match[1].length))) + 1);
    const qmd = `${fence} {#${id} .${env} name="${slug}" date="${date}"}\n${contextMd ? `**Source context**\n\n${contextMd}\n\n**Statement**\n\n` : ''}${statementMd}\n${fence}\n\n${fence} {.proof of="${id}"}\n${proofMd}\n${fence}\n`;
    const qmdFile = path.join(project, 'imported.qmd');
    const mapFile = path.join(project, 'source-map.json');
    const sourceHash = captured.original.hash;
    const qmdHash = sha256(qmd);
    const stillMatches = async (directory) => {
        const current = await indexAuthoredTex(directory, entry);
        return JSON.stringify({ files: fileManifest(current.files.values()), issues: current.issues }) === inputSignature;
    };
    if (!await stillMatches(sourceRoot))
        throw new Error('Original TeX changed before import publication');
    if (!await stillMatches(frozenRoot))
        throw new Error('Frozen TeX does not match the indexed source');
    await atomicWrite(qmdFile, qmd);
    await atomicJson(mapFile, { schema_version: 1, original_file: entry, source_sha256: sourceHash, source_files: sourceFiles, qmd_sha256: qmdHash,
        statement: captured.statement, proofs: captured.proofs, context: captured.context, references: captured.resolvedReferences,
        macro_definitions: definitions.filter((entry) => captured.macros.used_definitions.includes(entry.fingerprint)),
        macro_projections: captured.macros.projections, unresolved: captured.unresolved });
    for (const key of ['config', 'external']) {
        try {
            await atomicWrite(auxLayout(project)[key], await readFile(auxLayout(root)[key]));
        }
        catch (error) {
            if (!hasErrorCode(error, 'ENOENT'))
                throw error;
        }
    }
    const spec = { source_root: 'authored', statement, proof_spans: proofSelectors, context_files: [], context_resolutions: {},
        authored_context_spans: contextSelectors, authored_entry_file: entry, coverage_map: proofSelectors.map((_, source_index) => ({ source_index, qmd_ids: [id] })) };
    const mathCheck = await checkMath(project, options);
    const qmdOptions = { ...options, files: [qmdFile] };
    const compilation = await compileProject(project, { ...qmdOptions, write: false });
    const result = { operation: 'workbench-sources-import', ok: true, project, qmd: qmdFile, source_map: mapFile,
        fact_id: id, rendering: mathCheck, fidelity: { status: 'pending' }, mathematics: { status: 'pending', reason: 'A current positive source review and compatible rendering check are required for dispatch' } };
    if (!compilation.ok || !compilation.complete || compilation.manifest.results.length !== 1 || compilation.manifest.results[0].id !== id) {
        return { ...result, fidelity: { status: 'needs-review', reason: 'Generated QMD needs mechanical review', diagnostics: compilation.diagnostics } };
    }
    const frozen = async () => sha256(await readFile(qmdFile)) === qmdHash && await stillMatches(frozenRoot);
    if (!await frozen())
        throw new Error('Import changed before source binding');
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
    if (!await frozen())
        throw new Error('Import changed before source alignment');
    const fidelity = await reviewSource(project, bindingId, settings, qmdOptions);
    result.fidelity = fidelity;
    if (!fidelity.ok || fidelity.binding_status !== 'aligned' || !mathCheck.ok || mathCheck.files !== 1)
        return result;
    const beforeDispatch = async () => await frozen() &&
        (await alignmentInput(project, id, spec, qmdOptions)).hash === binding.alignment_input_hash;
    if (!await beforeDispatch())
        throw new Error('Import changed before mathematical review');
    const signature = projectSourceSignature(compilation, (await verificationContext(compilation)).contextHash);
    const math = await inspectProject(project, { ...qmdOptions, projectStatus: false, expectedSourceSignature: signature, beforeDispatch });
    result.mathematics = { ok: math.ok, status: math.facts[0]?.global_verification.status ?? 'pending',
        verification: math.verification, check: math.facts[0] };
    return result;
}
