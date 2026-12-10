import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { sha256 } from '../infrastructure/files.js';
import { resolveSpan, sourceFile, texScanText } from './tex.js';
import { standardMathCommand } from '../render/math-subset.js';
import { auditSourceMacros } from './tex-macros.js';
export async function authoredTexFile(root, file) {
    if (path.isAbsolute(file) || !/\.(?:tex|ltx)$/iu.test(file)) {
        throw new Error('Only explicitly supplied authored .tex or .ltx files are accepted');
    }
    const canonical = await realpath(path.resolve(root, file));
    if (!/\.(?:tex|ltx)$/iu.test(canonical)) {
        throw new Error('Only explicitly supplied authored .tex or .ltx files are accepted');
    }
    return sourceFile(root, file);
}
const unsupportedInputs = /^(?:input|include|includeonly|InputIfFileExists|IfFileExists|openin|@input|subfile|import|subimport)$/u;
const conditionalControl = /^(?:if[a-zA-Z@]*|else|or|fi|unless|newif|csname|endcsname|catcode|endinput)$/u;
/** Index literal, unambiguous authored input/include edges only. Never read a package or execute TeX. */
export async function indexAuthoredTex(root, entry) {
    const files = new Map();
    const labels = new Map();
    const proofStarts = [];
    const segments = [];
    const issues = new Set();
    const active = new Set();
    const environments = [];
    let preamble = true;
    let order = 0;
    let totalBytes = 0;
    const visit = async (relative, depth) => {
        if (depth > 32 || files.size >= 256)
            throw new Error('Authored TeX inclusion limit exceeded');
        const source = await authoredTexFile(root, relative);
        if (source.file !== path.normalize(relative).split(path.sep).join('/'))
            throw new Error('Authored TeX aliases are not supported');
        if (active.has(source.file) || files.has(source.file)) {
            issues.add(`${source.file}: cyclic or repeated authored TeX inclusion`);
            return;
        }
        totalBytes += source.bytes.length;
        if (totalBytes > 16 * 1024 * 1024)
            throw new Error('Authored TeX source size limit exceeded');
        const file = { ...source, hash: sha256(source.bytes) };
        files.set(file.file, file);
        active.add(file.file);
        const scan = texScanText(file.text);
        const initialEnvironments = [...environments];
        let groups = 0;
        let optionalDepth = 0;
        let math = false;
        let uncertain = false;
        let offset = 0;
        let byteOffset = 0;
        const position = (at) => Buffer.byteLength(file.text.slice(0, at));
        const append = (end) => {
            if (end <= offset)
                return;
            const endByte = position(end);
            segments.push({ file: file.file, start: byteOffset, end: endByte, order, preamble });
            order += endByte - byteOffset;
            offset = end;
            byteOffset = endByte;
        };
        const issue = (at, message) => issues.add(`${file.file}:${scan.slice(0, at).split('\n').length}: ${message}`);
        const tokens = /\\(input|include)\b\s*(?:\{([^{}]*)\}|([^\s{}%\\]+))|\\(begin|end)\s*\{([^{}]+)\}|\\label\s*\{([^{}]+)\}|\\([a-zA-Z@]+|[^\r\n])|\$\$?|[{}\[\]]/gu;
        for (const token of scan.matchAll(tokens)) {
            const [literal, include, braced, bare, environment, name, label, control] = token;
            if (literal === '{') {
                groups += 1;
                continue;
            }
            if (literal === '}') {
                groups -= 1;
                continue;
            }
            if (literal === '$' || literal === '$$') {
                math = !math;
                continue;
            }
            if (control === '(' || control === '[') {
                math = true;
                continue;
            }
            if (control === ')' || control === ']') {
                math = false;
                continue;
            }
            if (literal === '[' && groups === 0 && !math && environments.every((env) => env === 'document')) {
                optionalDepth += 1;
                continue;
            }
            if (literal === ']' && groups === 0 && !math && environments.every((env) => env === 'document')) {
                optionalDepth = Math.max(0, optionalDepth - 1);
                continue;
            }
            if (control && conditionalControl.test(control) && !standardMathCommand(control))
                uncertain = true;
            if (control && unsupportedInputs.test(control))
                issue(token.index, `\\${control} was not followed; its scope needs review`);
            if (include) {
                const target = (braced ?? bare).trim();
                if (groups !== 0 || optionalDepth !== 0 || math || uncertain || environments.some((env) => !['document', 'figure', 'figure*', 'table', 'table*'].includes(env)) ||
                    !/^[a-zA-Z0-9_./-]+$/u.test(target) || path.isAbsolute(target) || target.split('/').includes('..') ||
                    (path.extname(target) && !/\.(?:tex|ltx)$/iu.test(target))) {
                    issue(token.index, `\\${include} was not followed; its scope or path needs review`);
                    continue;
                }
                append(token.index + literal.length);
                try {
                    await visit(path.extname(target) ? target : `${target}.tex`, depth + 1);
                }
                catch (error) {
                    if (error.code !== 'ENOENT')
                        throw error;
                    issue(token.index, `missing authored TeX input ${target}`);
                }
            }
            else if (environment && groups === 0 && optionalDepth === 0) {
                if (environment === 'begin') {
                    if (preamble) {
                        append(token.index);
                        preamble = false;
                    }
                    if (name === 'proof' || name === 'IEEEproof')
                        proofStarts.push({ file: file.file, start_byte: position(token.index) });
                    environments.push(name);
                }
                else if (environments.pop() !== name) {
                    throw new Error(`Unbalanced authored TeX environment in ${file.file}`);
                }
            }
            else if (label !== undefined && groups === 0 && optionalDepth === 0) {
                const locations = labels.get(label) ?? [];
                locations.push({ file: file.file, start_byte: position(token.index) });
                labels.set(label, locations);
            }
        }
        append(file.text.length);
        if (groups !== 0 || environments.join('\0') !== initialEnvironments.join('\0')) {
            throw new Error(`Authored TeX groups or environments cross a file boundary in ${file.file}`);
        }
        active.delete(file.file);
    };
    await visit(entry, 0);
    const definitionInScope = (definition, span) => {
        const origin = segments.find((segment) => segment.file === definition.file && segment.preamble &&
            segment.start <= definition.start_byte && definition.end_byte <= segment.end);
        const use = segments.find((segment) => segment.file === span.file && segment.start <= span.start_byte && span.start_byte < segment.end);
        return !!origin && !!use && origin.order + definition.end_byte - origin.start <= use.order + span.start_byte - use.start;
    };
    return { files, labels, proofStarts, issues: [...issues].sort(), definitionInScope };
}
export function referencesIn(text) {
    const result = [];
    for (const token of texScanText(text).matchAll(/\\(?:eqref|ref|pageref)\s*\{([^{}]+)\}|\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
        if (token[1] !== undefined)
            result.push(token[1]);
    }
    return result;
}
export async function captureAuthoredTex(root, statement, proofs, context = [], entry) {
    const original = await authoredTexFile(root, entry ?? statement.file);
    const selectors = [statement, ...proofs, ...context];
    const index = entry === undefined ? undefined : await indexAuthoredTex(root, entry);
    if (!index && selectors.some((selector) => selector.file !== statement.file))
        throw new Error('All import spans must belong to the supplied TeX file');
    const hash = sha256(original.bytes);
    const file = { file: original.file, hash, text: original.text };
    const files = index ? [...index.files.values()].map(({ file, hash, text }) => ({ file, hash, text })) : [file];
    const fileHashes = new Map(files.map((row) => [row.file, row.hash]));
    if (fileHashes.get(file.file) !== hash)
        throw new Error('Authored TeX changed during capture');
    if (selectors.some((selector) => !fileHashes.has(selector.file)))
        throw new Error('Selected TeX spans must belong to the indexed authored files');
    const spans = await Promise.all(selectors.map((selector) => resolveSpan(root, selector)));
    if (spans.some((span) => fileHashes.get(span.file) !== span.file_hash))
        throw new Error('Authored TeX changed during capture');
    const issues = new Set(index?.issues);
    if (!index) {
        const scan = texScanText(original.text);
        for (const token of scan.matchAll(/\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
            if (unsupportedInputs.test(token[0].slice(1))) {
                issues.add(`${file.file}:${scan.slice(0, token.index).split('\n').length}: ${token[0]} was not followed; its scope needs review`);
            }
        }
    }
    const labels = new Map();
    const references = new Set();
    // The target must be present in the supplied spans, not merely somewhere in the paper.
    for (const span of spans) {
        const text = texScanText(span.text);
        for (const match of text.matchAll(/\\label\s*\{([^{}]+)\}/gu))
            labels.set(match[1], (labels.get(match[1]) ?? 0) + 1);
        for (const label of referencesIn(span.text))
            references.add(label);
    }
    const resolved = (label) => labels.get(label) === 1 && (!index || index.labels.get(label)?.length === 1);
    for (const label of references)
        if (!resolved(label))
            issues.add(`Reference ${label} needs a unique target in the selected TeX spans`);
    const audit = auditSourceMacros(files, spans, false, { allowPartialProjection: true, definitionInScope: index?.definitionInScope });
    const macros = { ...audit, projections: audit.projections.map((entry) => {
            if (!('proof_index' in entry) || entry.proof_index < proofs.length)
                return entry;
            const { proof_index, ...rest } = entry;
            return { ...rest, role: 'context', context_index: proof_index - proofs.length };
        }) };
    for (const issue of macros.unresolved)
        issues.add(issue);
    return {
        original: file, files, statement: spans[0], proofs: spans.slice(1, proofs.length + 1),
        context: spans.slice(proofs.length + 1), macros, unresolved: [...issues].sort(),
        resolvedReferences: [...references].filter(resolved)
    };
}
function proofFrom(file, text, startByteOffset) {
    const start = Buffer.from(text).subarray(0, startByteOffset).toString('utf8').length;
    const remainder = texScanText(text).slice(start);
    const opening = /^\s*\\begin\s*\{(proof|IEEEproof)\}/u.exec(remainder);
    if (!opening)
        throw new Error('No immediately following proof; supply --selection with proof selectors');
    let depth = 1;
    const startByte = Buffer.byteLength(text.slice(0, start + opening[0].lastIndexOf('\\begin')));
    for (const token of remainder.slice(opening[0].length).matchAll(/\\(begin|end)\s*\{(proof|IEEEproof)\}|\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
        if (token[2] !== opening[1])
            continue;
        if (token[1] === 'begin')
            depth += 1;
        if (token[1] === 'end' && --depth === 0)
            return {
                file, start_byte: startByte,
                end_byte: Buffer.byteLength(text.slice(0, start + opening[0].length + token.index + token[0].length))
            };
    }
    throw new Error('The adjacent proof is unclosed; supply --selection only for a valid explicit span');
}
export function adjacentProof(statement, text) {
    return proofFrom(statement.file, text, statement.end_byte);
}
function optionalHeading(content) {
    const scan = texScanText(content);
    const opening = /^\s*\[/u.exec(scan);
    if (!opening)
        return { title: '', body: content };
    const start = opening[0].length;
    let groups = 0;
    for (const token of scan.slice(start).matchAll(/\\(?:[a-zA-Z@]+|[^\r\n])|[{}\]]/gu)) {
        if (token[0] === '{')
            groups += 1;
        if (token[0] === '}')
            groups -= 1;
        if (token[0] === ']' && groups === 0) {
            const end = start + token.index;
            return { title: content.slice(start, end), body: content.slice(end + 1) };
        }
    }
    throw new Error('Unclosed optional TeX environment heading');
}
/** A unique literal proof title referring to the target also supports separated proofs. */
export function authoredProof(index, statement, target) {
    const candidates = [];
    for (const start of index.proofStarts) {
        const file = index.files.get(start.file);
        const rest = file.bytes.subarray(start.start_byte).toString('utf8');
        const opening = /^\\begin\s*\{(?:proof|IEEEproof)\}/u.exec(rest);
        if (!opening)
            continue;
        const refs = referencesIn(optionalHeading(rest.slice(opening[0].length)).title);
        if (refs.length === 1 && refs[0] === target)
            candidates.push(proofFrom(start.file, file.text, start.start_byte));
    }
    if (candidates.length > 1)
        throw new Error('Multiple proof titles refer to the target; supply --selection');
    if (candidates.length === 1)
        return candidates[0];
    const adjacent = adjacentProof(statement, index.files.get(statement.file).text);
    const file = index.files.get(adjacent.file);
    const rest = file.bytes.subarray(adjacent.start_byte, adjacent.end_byte).toString('utf8');
    const opening = /^\\begin\s*\{(?:proof|IEEEproof)\}/u.exec(rest);
    const refs = opening ? referencesIn(optionalHeading(rest.slice(opening[0].length)).title) : [];
    if (refs.length && (refs.length !== 1 || refs[0] !== target))
        throw new Error('Adjacent proof title refers to a different or ambiguous target; supply --selection');
    return adjacent;
}
/** Strip a known outer environment, retaining its optional title as source text. */
export function authoredEnvironmentBody(text, wrapper) {
    const outer = new RegExp(String.raw `^\s*\\begin\s*\{${wrapper}\}([\s\S]*?)\\end\s*\{${wrapper}\}\s*$`, 'u').exec(text);
    if (!outer)
        throw new Error('Expected a complete selected TeX environment');
    const { title, body } = optionalHeading(outer[1]);
    return title ? title + '\n\n' + body : body;
}
