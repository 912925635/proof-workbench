#!/usr/bin/env node
// qmd-prover verifier adapter for Antigravity (AGY) via ACP.
//
// Enable with, in .qmd-prover/config.yml:
//   verification:
//     backend: agy
//     executable: ""      # path to the `agy` CLI, or leave blank if it is on PATH
//     model: "<model-id>" # explicit model id required; never silently falls back to CLI defaults
//     effort: high        # low | medium | high | xhigh | max
import { findVerdict, runAdapter } from './lib.js';
import { runAgyAcp } from './agy-acp.js';
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
await runAdapter(async (prompt, options) => {
    const model = typeof options.model === 'string' ? options.model.trim() : '';
    if (!model) {
        throw new Error('AGY verifier requires an explicit verification.model in .qmd-prover/config.yml (no silent default model)');
    }
    const rawEffort = typeof options.effort === 'string' ? options.effort.trim().toLowerCase() : 'high';
    if (!EFFORTS.has(rawEffort)) {
        throw new Error(`Unsupported AGY effort level: ${rawEffort}`);
    }
    const result = await runAgyAcp(prompt, {
        executable: typeof options.executable === 'string' && options.executable.trim() ? options.executable.trim() : 'agy',
        model,
        effort: rawEffort,
        captureDirectory: process.env.QMD_PROVER_ATTEMPT_DIR,
        managedByParent: Boolean(process.env.QMD_PROVER_VERIFIER_PROTOCOL),
        validateText: (text) => {
            const extracted = findVerdict(text);
            if (!extracted.verdict) {
                if (extracted.malformed) {
                    throw new Error(`AGY output contained malformed verdict JSON (${extracted.malformed.error})`);
                }
                throw new Error('AGY output contained no JSON verdict object (possible quota warning or incomplete provider response)');
            }
        }
    });
    return result.usage ? { text: result.text, usage: result.usage } : result.text;
});
