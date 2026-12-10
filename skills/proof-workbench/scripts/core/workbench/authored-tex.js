import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { sha256 } from '../infrastructure/files.js';
import { resolveSpan, sourceFile, texScanText } from './tex.js';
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
export async function captureAuthoredTex(root, statement, proofs, context = []) {
    const original = await authoredTexFile(root, statement.file);
    const selectors = [statement, ...proofs, ...context];
    if (selectors.some((selector) => selector.file !== statement.file))
        throw new Error('All import spans must belong to the supplied TeX file');
    const spans = await Promise.all(selectors.map((selector) => resolveSpan(root, selector)));
    const hash = sha256(original.bytes);
    if (spans.some((span) => span.file_hash !== hash))
        throw new Error('Authored TeX changed during capture');
    const file = { file: original.file, hash, text: original.text };
    const scan = texScanText(original.text);
    const issues = new Set();
    for (const token of scan.matchAll(/\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
        if (/^\\(?:input|include|includeonly|InputIfFileExists|IfFileExists|openin|@input|subfile|import|subimport)$/u.test(token[0])) {
            issues.add(`${file.file}:${scan.slice(0, token.index).split('\n').length}: ${token[0]} was not followed; its scope needs review`);
        }
    }
    const labels = new Map();
    const references = new Set();
    for (const span of spans) {
        const text = texScanText(span.text);
        for (const match of text.matchAll(/\\label\s*\{([^{}]+)\}/gu))
            labels.set(match[1], (labels.get(match[1]) ?? 0) + 1);
        for (const match of text.matchAll(/\\(?:eqref|ref|pageref)\s*\{([^{}]+)\}/gu))
            references.add(match[1]);
    }
    for (const label of references)
        if (labels.get(label) !== 1)
            issues.add(`Reference ${label} needs a unique target in the selected TeX spans`);
    const audit = auditSourceMacros([file], spans, false, { allowPartialProjection: true });
    const macros = { ...audit, projections: audit.projections.map((entry) => {
            if (!('proof_index' in entry) || entry.proof_index < proofs.length)
                return entry;
            const { proof_index, ...rest } = entry;
            return { ...rest, role: 'context', context_index: proof_index - proofs.length };
        }) };
    for (const issue of macros.unresolved)
        issues.add(issue);
    return {
        original: file, statement: spans[0], proofs: spans.slice(1, proofs.length + 1),
        context: spans.slice(proofs.length + 1), macros, unresolved: [...issues].sort(),
        resolvedReferences: [...references].filter((label) => labels.get(label) === 1)
    };
}
export function adjacentProof(statement, text) {
    const start = Buffer.from(text).subarray(0, statement.end_byte).toString('utf8').length;
    const remainder = texScanText(text).slice(start);
    const opening = /^\s*\\begin\{proof\}/u.exec(remainder);
    if (!opening)
        throw new Error('No immediately following proof; supply --selection with proof selectors');
    let depth = 1;
    const startByte = Buffer.byteLength(text.slice(0, start + opening[0].lastIndexOf('\\begin')));
    for (const token of remainder.slice(opening[0].length).matchAll(/\\(begin|end)\s*\{proof\}|\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
        if (token[1] === 'begin')
            depth += 1;
        if (token[1] === 'end' && --depth === 0)
            return {
                file: statement.selector.file, start_byte: startByte,
                end_byte: Buffer.byteLength(text.slice(0, start + opening[0].length + token.index + token[0].length))
            };
    }
    throw new Error('The adjacent proof is unclosed; supply --selection only for a valid explicit span');
}
