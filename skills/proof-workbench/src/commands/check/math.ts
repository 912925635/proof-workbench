import { createRequire } from 'node:module';
import path from 'node:path';
import { loadConfig, pandocCommand } from '../../core/infrastructure/config.js';
import { discover, discoveryExclusions } from '../../core/semantic/discovery.js';
import { readAst, walk } from '../../core/semantic/pandoc.js';
import { controlSequences, standardMathControl } from '../../core/render/math-subset.js';
import { asArray, asRecord, asString, SCHEMA_VERSION } from '../../core/shared/core.js';
import type { CompilerOptions, OperationResult } from '../../core/shared/types.js';

interface Katex {
  version: string;
  renderToString(source: string, options: Record<string, unknown>): string;
}

export async function checkMath(root: string, options: CompilerOptions = {}): Promise<OperationResult> {
  const result = { schema_version: SCHEMA_VERSION, operation: 'check-math' };
  let katex: Katex;
  try {
    // Resolve the explicitly installed checker from the engine's module path, never from QMD.
    katex = createRequire(import.meta.url)('katex') as Katex;
  } catch {
    return { ...result, ok: false, status: 'unavailable',
      message: 'KaTeX could not be loaded. Install the optional checker on the engine module path.' };
  }
  const config = await loadConfig(root);
  const files = await discover(root, root, await discoveryExclusions(root, config));
  const pandoc = pandocCommand(config, options.pandoc);
  const diagnostics = [];
  let formulas = 0;
  for (const file of files) {
    const math: Array<{ source: string; display: boolean }> = [];
    try {
      const ast = await readAst(path.resolve(file.absolute), { pandoc, selfContainedMath: true });
      walk(ast, (node) => {
        if (node.t !== 'Math') return;
        const [kind, source] = asArray(node.c);
        math.push({ source: asString(source), display: asRecord(kind).t === 'DisplayMath' });
      });
    } catch (error) {
      diagnostics.push({ file: file.relative, code: 'math-check-input-unavailable', message: String(error) });
      continue;
    }
    for (const [index, { source, display }] of math.entries()) {
      formulas += 1;
      const location = { file: file.relative, formula: index + 1, display, source };
      const unsupported = [...new Set([...controlSequences(source)].filter((token) => !standardMathControl(token)).map((token) => token[0]))];
      if (unsupported.length) {
        diagnostics.push({ ...location, code: 'math-outside-shared-subset', commands: unsupported });
        continue;
      }
      try {
        katex.renderToString(source, {
          displayMode: display, trust: false, throwOnError: true, strict: 'error', maxExpand: 100, maxSize: 20
        });
      } catch (error) {
        diagnostics.push({ ...location, code: 'math-katex-error', message: String(error) });
      }
    }
  }
  return { ...result, ok: diagnostics.length === 0, status: diagnostics.length ? 'findings' : 'compatible',
    katex_version: katex.version, files: files.length, formulas, diagnostics, latex_export: 'unchecked' };
}
