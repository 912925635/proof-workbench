import { readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from '../infrastructure/files.js';
export async function sourceFile(root, relative) {
    if (!relative || path.isAbsolute(relative))
        throw new Error('Source file paths must be relative to source_root');
    if (!/\.(tex|ltx|sty|cls|def)$/iu.test(relative))
        throw new Error('Source bindings only read TeX source/context files');
    const base = await realpath(root);
    const file = await realpath(path.resolve(base, relative));
    const inside = path.relative(base, file);
    if (inside.startsWith('..' + path.sep) || inside === '..' || path.isAbsolute(inside))
        throw new Error('Source path escapes its authorized root');
    const bytes = await readFile(file);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes))
        throw new Error(`Source must use UTF-8: ${relative}`);
    return { file: inside.split(path.sep).join('/'), bytes, text };
}
/** Mask comments/opaque text without changing UTF-16 offsets used by the scanner. */
export function texScanText(text) {
    const tokens = /%[^\r\n]*|\\begin\s*\{(verbatim\*?|lstlisting|minted)\}|\\(verb\*?)(?![a-zA-Z])([^\r\n])|\\(?:[a-zA-Z@]+|[^\r\n])/gu;
    const blank = (value) => value.replace(/[^\r\n]/g, ' ');
    let masked = '';
    let offset = 0;
    for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
        const [token, environment, verb, delimiter] = match;
        if (token[0] !== '%' && !environment && !verb)
            continue;
        if (environment) {
            const end = new RegExp(String.raw `\\end\s*\{${environment.replace('*', '\\*')}\}`, 'gu');
            end.lastIndex = tokens.lastIndex;
            if (!end.exec(text))
                throw new Error(`Unclosed TeX environment ${environment}`);
            tokens.lastIndex = end.lastIndex;
        }
        if (verb) {
            const line = text.slice(tokens.lastIndex).split(/[\r\n]/u, 1)[0];
            const end = line.indexOf(delimiter);
            if (/\s/u.test(delimiter) || end < 0)
                throw new Error('Unclosed TeX verb command');
            tokens.lastIndex += end + 1;
        }
        masked += text.slice(offset, match.index) + blank(text.slice(match.index, tokens.lastIndex));
        offset = tokens.lastIndex;
    }
    return masked + text.slice(offset);
}
export async function resolveSpan(root, selector) {
    const source = await sourceFile(root, selector.file);
    const scan = texScanText(source.text);
    let start;
    let end;
    if (selector.label !== undefined) {
        if (typeof selector.label !== 'string' || !selector.label.trim() || selector.start_byte !== undefined || selector.end_byte !== undefined)
            throw new Error('Use either a label or byte offsets');
        const stack = [];
        const matches = [];
        const tokens = /\\(begin|end)\s*\{([^{}]+)\}|\\label\s*\{([^{}]+)\}|\\(?:[a-zA-Z@]+|[^\r\n])|[{}]/g;
        let groups = 0;
        for (const match of scan.matchAll(tokens)) {
            if (match[0] === '{')
                groups += 1;
            if (match[0] === '}')
                groups -= 1;
            if (groups !== 0) {
                if (match[3] === selector.label)
                    throw new Error('Label occurs inside a TeX group or command argument; use explicit byte spans');
                continue;
            }
            if (match[1] === 'begin')
                stack.push({ name: match[2], start: match.index });
            else if (match[1] === 'end') {
                const env = stack.pop();
                if (!env || env.name !== match[2])
                    throw new Error('Unbalanced TeX environments; use explicit byte spans');
                env.end = match.index + match[0].length;
            }
            else if (match[3] === selector.label)
                matches.push(stack.at(-1) ?? null);
        }
        if (matches.length !== 1)
            throw new Error(matches.length ? `Ambiguous label: ${selector.label}` : `Missing label: ${selector.label}`);
        const env = matches[0];
        if (!env || env.end === undefined || env.name === 'document')
            throw new Error('Label does not identify a closed mathematical environment; use explicit byte spans');
        start = Buffer.byteLength(source.text.slice(0, env.start), 'utf8');
        end = Buffer.byteLength(source.text.slice(0, env.end), 'utf8');
    }
    else {
        start = selector.start_byte;
        end = selector.end_byte;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.bytes.length)
            throw new Error('Invalid UTF-8 byte span');
    }
    const fragment = source.bytes.subarray(start, end);
    const text = fragment.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(fragment))
        throw new Error('Byte span splits a UTF-8 character');
    const before = source.bytes.subarray(0, start).toString('utf8');
    const endOffset = before.length + text.length;
    const visibleSpan = scan.slice(before.length, endOffset);
    if (!visibleSpan.trim())
        throw new Error('Source span has no visible TeX');
    if (visibleSpan !== texScanText(text))
        throw new Error('Source span crosses a TeX comment or opaque-region boundary');
    for (const match of scan.matchAll(/\\(?:[a-zA-Z@]+|[^\r\n])/gu)) {
        const tokenEnd = match.index + match[0].length;
        if ((match.index < before.length && before.length < tokenEnd) || (match.index < endOffset && endOffset < tokenEnd)) {
            throw new Error('Source span splits a TeX control sequence');
        }
    }
    return { file: source.file, selector, file_hash: sha256(source.bytes), span_hash: sha256(fragment), start_byte: start, end_byte: end,
        start_line: before.split('\n').length,
        end_line: source.bytes.subarray(0, end).toString('utf8').replace(/\r?\n$/u, '').split('\n').length, text };
}
const standardPackages = new Set(['amsmath', 'amssymb', 'amsfonts', 'amsthm', 'bm']);
const packageHooks = /\\(?:PassOptionsToPackage|AddToHook|AtBeginDocument|AtEndPreamble)\b/u;
const hyperlinkSetup = /\\(?:hypersetup|pdfstringdefDisableCommands)\b/u;
const hyperlinkControls = new Set([
    'hyperref', 'hypersetup', 'hyperlink', 'hypertarget', 'href', 'autoref', 'autopageref',
    'nameref', 'pdfstringdef', 'pdfstringdefDisableCommands', 'texorpdfstring', 'pdfbookmark',
    'phantomsection', 'PassOptionsToPackage', 'AddToHook', 'AtBeginDocument', 'AtEndPreamble'
]);
// These controls can provide local microtype configuration or observe changed pagination.
const microtypeSetup = /\\(?:PassOptionsToPackage\s*\{[^{}]*\}\s*\{microtype\}|(?:input@path|microtypesetup|(?:Declare|Use)Microtype[a-zA-Z]*|LoadMicrotypeFile|Set(?:Protrusion|Expansion|Tracking|ExtraKerning|ExtraSpacing)|DisableLigatures|textls|lsstyle|lslig|letterspace[a-zA-Z]*)\b)/u;
const pageControls = /\\(?:pageref|vpageref|thepage)\b/u;
const microtypeConfig = /^(?:microtype(?:-[^.]+)?|mt-[^.]+)\.(?:cfg|def|sty)$/iu;
function fixedPackagePolicy(name, options, spans, authored) {
    if (packageHooks.test(authored))
        return;
    if (standardPackages.has(name) && !options)
        return 'standard-math-interface';
    if (name === 'microtype') {
        // Stock protrusion changes placement, so page-dependent spans and custom setups are excluded.
        const flags = options.split(',').map((option) => option.trim().replace(/\s*=\s*/u, '=')).sort();
        if (flags.join(',') === 'expansion=false,protrusion=true' && !microtypeSetup.test(authored) &&
            spans.every((span) => !pageControls.test(texScanText(span.text))))
            return 'microtype-protrusion-only';
    }
    if (name !== 'hyperref')
        return;
    // Only color settings are covered by this rule. Explicit files/local overrides are read normally.
    if (options && !options.split(',').every((option) => /^(?:colorlinks\s*=\s*(?:true|false)|allcolors\s*=\s*[a-z]+)$/u.test(option.trim())))
        return;
    // A title can use \texorpdfstring harmlessly, while the same command in bound text needs review.
    if (hyperlinkSetup.test(authored))
        return;
    for (const span of spans) {
        if ([...texScanText(span.text).matchAll(/\\([a-zA-Z@]+|[^\r\n])/gu)]
            .some((match) => hyperlinkControls.has(match[1]) || /^hyper|^pdf|^Hy@/u.test(match[1])))
            return;
    }
    return 'hyperref-link-rendering-outside-bound-spans';
}
export async function sourceContext(root, files, resolutions = {}, spans = []) {
    const visited = new Map();
    const active = new Set();
    const unresolved = new Set();
    const decisions = [];
    const visit = async (relative) => {
        const source = await sourceFile(root, relative);
        if (active.has(source.file)) {
            unresolved.add(`${source.file}: cyclic TeX dependency`);
            return;
        }
        if (visited.has(source.file))
            return;
        active.add(source.file);
        visited.set(source.file, { file: source.file, hash: sha256(source.bytes), text: source.text });
        const scan = texScanText(source.text);
        const commands = /\\(input|include)\b(?:\s+|(?=\{))(?:\{([^{}]*)\}|([^\s{}%\\]+))|\\(usepackage|RequirePackage|documentclass|LoadClass)\b\s*(?:\[([^\]]*)\]\s*)?\{([^{}]+)\}(?:\s*\[([^\]]*)\])?|\\([a-zA-Z@]+|[^\r\n])/gu;
        for (const match of scan.matchAll(commands)) {
            const [, include, braced, bare, declaration, options = '', names, release, other] = match;
            if (other) {
                if (/^(?:input|include|includeonly|usepackage|RequirePackage|RequirePackageWithOptions|documentclass|LoadClass|LoadClassWithOptions|InputIfFileExists|IfFileExists|@input|subfile|import|subimport)$/u.test(other)) {
                    unresolved.add(`${source.file}: unparsed include or class/package command \\${other} at UTF-8 byte ${Buffer.byteLength(scan.slice(0, match.index))}`);
                }
                continue;
            }
            const kind = include ? 'input' : /class/iu.test(declaration) ? 'documentclass' : 'usepackage';
            for (const name of (include ? [braced ?? bare] : names.split(',')).map((item) => item.trim())) {
                const key = `${kind}:${name}`;
                const resolved = Object.hasOwn(resolutions, key) ? resolutions[key] : undefined;
                if (!resolved && (!name || /[\\#$\s]/u.test(name))) {
                    unresolved.add(`${source.file}: dynamic ${kind} ${name}`);
                    continue;
                }
                const localName = include ? (path.extname(name) ? name : `${name}.tex`) : `${name}.${kind === 'usepackage' ? 'sty' : 'cls'}`;
                const local = path.join(path.dirname(source.file), localName);
                try {
                    await visit(resolved ?? local);
                }
                catch (error) {
                    if (error.code !== 'ENOENT')
                        throw error;
                    if (!resolved && !include && local !== localName) {
                        try {
                            await visit(localName);
                            continue;
                        }
                        catch (fallbackError) {
                            if (fallbackError.code !== 'ENOENT')
                                throw fallbackError;
                        }
                    }
                    let policy = !resolved && release === undefined && kind === 'usepackage' && fixedPackagePolicy(name, options, spans, scan);
                    if (policy === 'microtype-protrusion-only') {
                        const lineStart = scan.lastIndexOf('\n', match.index - 1) + 1;
                        const nextLine = scan.indexOf('\n', match.index + match[0].length);
                        const entireLine = scan.slice(lineStart, nextLine === -1 ? scan.length : nextLine).trim();
                        if (declaration !== 'usepackage' || !/\.(?:tex|ltx)$/iu.test(source.file) || entireLine !== match[0].trim())
                            policy = undefined;
                        const directories = new Set([root, path.join(root, path.dirname(source.file))]);
                        for (const directory of directories) {
                            if ((await readdir(directory)).some((entry) => microtypeConfig.test(entry)))
                                policy = undefined;
                        }
                    }
                    if (policy)
                        decisions.push({ file: source.file, line: scan.slice(0, match.index).split('\n').length, package: name, options, policy });
                    else
                        unresolved.add(`${source.file}: ${resolved ? 'missing resolved' : 'external'} ${kind} ${name}`);
                }
            }
        }
        active.delete(source.file);
    };
    // The explicit context stays mandatory. Each dependency gets its own missing-file diagnostic.
    for (const file of files)
        await visit(file);
    for (const span of spans) {
        if (visited.get(span.file)?.hash !== span.file_hash)
            throw new Error(`Source changed while capturing ${span.file}`);
    }
    const checksMicrotype = decisions.some((decision) => decision.package === 'microtype');
    const checksHyperref = decisions.some((decision) => decision.package === 'hyperref');
    for (const file of visited.values()) {
        const authored = /\.(?:tex|ltx)$/iu.test(file.file);
        if (!decisions.length || (!authored && !checksMicrotype))
            continue;
        const scan = texScanText(file.text);
        if ((authored && (packageHooks.test(scan) || (checksHyperref && hyperlinkSetup.test(scan)))) ||
            (checksMicrotype && microtypeSetup.test(scan))) {
            unresolved.add(`${file.file}: package setup outside the fixed interface policy`);
        }
    }
    return {
        files: [...visited.values()].sort((a, b) => a.file.localeCompare(b.file)),
        unresolved: [...unresolved].sort(),
        dependency_policy: decisions
    };
}
