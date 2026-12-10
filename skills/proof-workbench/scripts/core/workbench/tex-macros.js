import { sha256 } from '../infrastructure/files.js';
import { controlSequences, standardMathCommand, standardMathControl } from '../render/math-subset.js';
import { texScanText } from './tex.js';
const definitionCommands = 'newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|def|gdef|edef|xdef|let|futurelet|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand';
const definitionCommand = new RegExp(`^(?:${definitionCommands})$`, 'u');
const dynamicCommands = /^(?:if[a-zA-Z@]*|else|or|fi|unless|csname|endcsname|expandafter|scantokens|catcode|mathcode|delcode|endlinechar|escapechar|globaldefs|everymath|everydisplay|directlua|lccode|uccode|lowercase|uppercase|makeatletter|makeatother|ExplSyntaxOn|ExplSyntaxOff|aftergroup|afterassignment|AtBeginDocument|AtEndPreamble|AddToHook|@if[a-zA-Z]+|@for|newenvironment|renewenvironment|NewDocumentEnvironment|RenewDocumentEnvironment|includeonly|endinput)$/u;
const sourceStructure = new Set(`
  label ref eqref pageref cite citep citet emph textup textsl textmd textsc footnote item par
  noindent smallskip medskip bigskip qedhere tag notag nonumber intertext shortintertext
`.trim().split(/\s+/u));
const sourceHeadings = new Set(['section', 'subsection', 'subsubsection']);
const sourceEnvironments = new Set(`
  theorem lemma proposition corollary definition remark example assumption proof IEEEproof
  equation equation* align align* gather gather* multline multline* alignat alignat* split
  subequations eqnarray eqnarray* enumerate itemize description
`.trim().split(/\s+/u));
function argument(text, offset) {
    const white = /^\s*/u.exec(text.slice(offset))[0];
    const start = offset + white.length;
    if (text[start] !== '{')
        return;
    const tokens = /\\(?:[a-zA-Z@]+|[^\r\n])|[{}]/gu;
    tokens.lastIndex = start;
    let depth = 0;
    for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
        if (match[0] === '{')
            depth += 1;
        if (match[0] === '}' && --depth === 0)
            return { start, end: tokens.lastIndex };
    }
}
function sourcePosition(file, start, end) {
    const preceding = file.text.slice(0, start);
    const source = file.text.slice(start, end);
    const start_byte = Buffer.byteLength(preceding);
    return { file: file.file, start_byte, end_byte: start_byte + Buffer.byteLength(source),
        line: preceding.split('\n').length, source };
}
function collectDefinitions(file, scan, unresolved) {
    const found = [];
    const authored = /\.(?:tex|ltx)$/iu.test(file.file);
    const reported = new Set();
    const tokens = new RegExp(String.raw `\\(${definitionCommands})(?![a-zA-Z@])\*?\s*(?:\{\s*(\\[a-zA-Z@]+)\s*\}|(\\[a-zA-Z@]+))|\\([a-zA-Z@]+|[^\r\n])|[{}\[\]]`, 'gu');
    let depth = 0;
    let groups = 0;
    let optionalDepth = 0;
    let inPreamble = authored;
    for (const token of scan.matchAll(tokens)) {
        const [literal, kind, braced, bare, command] = token;
        if (literal === '{')
            depth += 1;
        if (literal === '}')
            depth -= 1;
        if (literal === '[' && depth === 0)
            optionalDepth += 1;
        if (literal === ']' && depth === 0)
            optionalDepth -= 1;
        if (command === 'begin')
            inPreamble = false;
        if (command === 'begingroup' || command === 'bgroup')
            groups += 1;
        if (command === 'endgroup' || command === 'egroup')
            groups -= 1;
        if (authored && command && !reported.has(command) && ((dynamicCommands.test(command) && !standardMathCommand(command)) || definitionCommand.test(command))) {
            reported.add(command);
            const where = sourcePosition(file, token.index, token.index + literal.length);
            unresolved.add(`${file.file}:${where.line}: unsupported TeX control \\${command}`);
        }
        if (!kind)
            continue;
        const name = (braced ?? bare).slice(1);
        const afterName = token.index + literal.length;
        const arity = /^\s*\[([0-9])\]/u.exec(scan.slice(afterName));
        const body = argument(scan, afterName + (arity?.[0].length ?? 0));
        const lineBreak = file.text.indexOf('\n', afterName);
        const where = sourcePosition(file, token.index, body?.end ?? (lineBreak === -1 ? file.text.length : lineBreak));
        const parameters = arity ? Number(arity[1]) : 0;
        let expansion = body ? scan.slice(body.start + 1, body.end - 1) : null;
        let reason;
        const operator = kind === 'DeclareMathOperator';
        if (kind !== 'newcommand' && !operator)
            reason = `unsupported definition form \\${kind}`;
        else if (!inPreamble || depth !== 0 || groups !== 0 || optionalDepth !== 0)
            reason = 'definition lacks proven top-level preamble scope';
        else if (expansion === null)
            reason = 'unsupported argument signature or missing body';
        else if (scan.slice(body.start, body.end) !== file.text.slice(body.start, body.end))
            reason = 'comments or opaque text in definition body';
        else if (/[$]/u.test(expansion) || /#(?![1-9])/u.test(expansion) ||
            [...expansion.matchAll(/#([1-9])/gu)].some((param) => Number(param[1]) > parameters || expansion.slice(param.index - 1, param.index + 3) !== `{#${param[1]}}`)) {
            reason = 'body uses math delimiters or unsupported parameter substitution';
        }
        if (operator && !reason) {
            if (arity || !/^[A-Za-z]+$/u.test(expansion))
                reason = 'unsupported math operator body';
            else
                expansion = '\\operatorname' + (literal.startsWith('\\DeclareMathOperator*') ? '*' : '') + '{' + expansion + '}';
        }
        if (standardMathCommand(name) || sourceStructure.has(name) || /^(?:documentclass|LoadClass|usepackage|RequirePackage|input|include)$/u.test(name)) {
            unresolved.add(`${file.file}:${where.line}: definition changes standard or source-locating control \\${name}`);
        }
        const definition = { name: `\\${name}`, ...where, parameters: body && (kind === 'newcommand' || operator) ? parameters : null,
            expansion: reason ? null : expansion, ...(reason ? { reason } : {}) };
        found.push({ ...definition, fingerprint: sha256(JSON.stringify(definition)) });
    }
    return found;
}
function separateControlWord(left, right) {
    return /\\[a-zA-Z]+$/u.test(left) && /^[a-zA-Z]/u.test(right) ? ' ' : '';
}
export function auditSourceMacros(files, spans, contextResolved = true, { allowPartialProjection = false, definitionInScope } = {}) {
    const unresolved = new Set();
    const definitions = new Map();
    const theoremEnvironments = new Map();
    for (const file of files) {
        const scan = texScanText(file.text);
        theoremEnvironments.set(file.file, new Set([...scan.matchAll(/\\newtheorem\*?\s*\{([a-zA-Z]+)\}/gu)].map((match) => match[1])));
        for (const definition of collectDefinitions(file, scan, unresolved)) {
            const existing = definitions.get(definition.name) ?? [];
            existing.push(definition);
            definitions.set(definition.name, existing);
        }
    }
    const safeContext = contextResolved && unresolved.size === 0;
    const uses = new Set();
    const projections = [];
    for (const [source_index, span] of spans.entries()) {
        const localUses = new Set();
        const spanIssues = new Set();
        let expandedUses = 0;
        function expand(text, stack, structural) {
            if (stack.length > 12 || (stack.length > 0 && text.length > 100_000))
                throw new Error('macro expansion limit reached');
            const scan = texScanText(text);
            let offset = 0;
            let output = '';
            for (const token of controlSequences(scan)) {
                if (token.index < offset)
                    continue;
                const control = token[0];
                const end = token.index + control.length;
                const entries = definitions.get(control);
                try {
                    if (entries) {
                        localUses.add(control);
                        if (allowPartialProjection && (standardMathControl(token) || sourceStructure.has(token[3]))) {
                            throw new Error(`${control}: local definition of a standard control was kept verbatim`);
                        }
                        expandedUses += 1;
                        if (expandedUses > 512)
                            throw new Error('macro expansion limit reached');
                        const definition = entries[0];
                        if (entries.length > 1)
                            throw new Error(`ambiguous or redefined macro ${control}`);
                        if (definition.expansion === null)
                            throw new Error(`${control}: ${definition.reason}`);
                        if (definitionInScope ? !definitionInScope(definition, span) : definition.file !== span.file || definition.end_byte > span.start_byte) {
                            throw new Error(`unproven definition order or file scope for ${control}`);
                        }
                        if (stack.includes(control))
                            throw new Error(`recursive macro ${control}`);
                        let next = end;
                        const args = [];
                        for (let param = 0; param < definition.parameters; param += 1) {
                            const arg = argument(scan, next);
                            if (!arg)
                                throw new Error(`${control}: required parameter ${param + 1} must be braced`);
                            const value = text.slice(arg.start + 1, arg.end - 1);
                            args.push(expand(value, [...stack, control], false));
                            next = arg.end;
                        }
                        if (definition.parameters === 0) {
                            // TeX skips the blank after a control word, including one line ending.
                            // Preserve comments and refuse a paragraph boundary in the conversion.
                            next += /^[ \t]*(?:(?:\r\n|\r|\n)[ \t]*)?/u.exec(text.slice(next))[0].length;
                            if (/^[\r\n]/u.test(text.slice(next)))
                                throw new Error(`${control}: paragraph after macro invocation`);
                        }
                        const substituted = definition.expansion.replace(/#([1-9])/gu, (_, param) => args[Number(param) - 1]);
                        const replacement = expand(substituted, [...stack, control], false);
                        const prefix = text.slice(offset, token.index);
                        output += prefix + separateControlWord(prefix || output, replacement) + replacement + separateControlWord(replacement, text.slice(next));
                        offset = next;
                        if (output.length > 200_000)
                            throw new Error('macro expansion limit reached');
                    }
                    else if (structural && sourceHeadings.has(token[3])) {
                        if (!argument(scan, end))
                            throw new Error(`${control}: expected a braced heading`);
                    }
                    else if (!standardMathControl(token) && !(structural && ((token[1] && (sourceEnvironments.has(token[2]) || theoremEnvironments.get(span.file)?.has(token[2])))
                        || (!token[1] && (sourceStructure.has(token[3]) || /^[()[\]~^"'`=.]$/u.test(token[3])))))) {
                        throw new Error(`unresolved TeX control ${control}`);
                    }
                }
                catch (error) {
                    if (!structural)
                        throw error;
                    spanIssues.add(error.message);
                }
            }
            return output + text.slice(offset);
        }
        try {
            const expansion = expand(span.text, [], true);
            if (localUses.size && (allowPartialProjection || (safeContext && !spanIssues.size)))
                projections.push({
                    ...(source_index === 0 ? { role: 'statement' } : { role: 'proof', proof_index: source_index - 1 }),
                    span_hash: span.span_hash, expansion
                });
        }
        catch (error) {
            spanIssues.add(error.message);
        }
        for (const issue of spanIssues)
            unresolved.add(`${span.file}:${span.start_line}: ${issue}`);
        for (const name of localUses)
            uses.add(name);
    }
    return { definitions: [...definitions.values()].flat(), projections, unresolved: [...unresolved].sort(),
        used_definitions: [...uses].flatMap((name) => definitions.get(name).map((definition) => definition.fingerprint)).sort() };
}
