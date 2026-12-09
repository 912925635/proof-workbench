// Isolated Antigravity (AGY) ACP verifier transport.
// Opens a fresh temporary workspace per call, uses explicit configOptions selection
// (model and thought_level), refuses all client tool/filesystem/permission requests,
// and fails closed on incomplete turns, downgrades, or missing verdict structure.
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { atomicJson } from '../core/infrastructure/files.js';
import { executableInvocation } from '../core/infrastructure/executables.js';
const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const SAFE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/u;
const SAFE_SESSION_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
export class AgyAcpError extends Error {
    code;
    rpcErrorCode;
    constructor(message, { code = 'AGY_ACP_ERROR', rpcErrorCode } = {}) {
        super(message);
        this.name = 'AgyAcpError';
        this.code = code;
        if (rpcErrorCode !== undefined)
            this.rpcErrorCode = rpcErrorCode;
    }
}
function record(value, label = 'Invalid ACP object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new AgyAcpError(label);
    return value;
}
function nonNegativeInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function extractOptionValues(rawOptions) {
    if (!Array.isArray(rawOptions))
        return [];
    const values = [];
    for (const entry of rawOptions) {
        if (!entry || typeof entry !== 'object')
            continue;
        const item = entry;
        if (typeof item.value === 'string' && item.value)
            values.push(item.value);
        const nested = item.options ?? item.choices;
        if (Array.isArray(nested))
            values.push(...extractOptionValues(nested));
    }
    return values;
}
function parseConfigOptions(value) {
    if (!Array.isArray(value))
        throw new AgyAcpError('AGY ACP response omitted configOptions');
    const parsed = [];
    for (const item of value) {
        const opt = record(item, 'Invalid ACP configOption entry');
        const id = typeof opt.id === 'string' && opt.id
            ? opt.id
            : typeof opt.configId === 'string' && opt.configId
                ? opt.configId
                : '';
        if (!id)
            throw new AgyAcpError('ACP configOption missing id');
        parsed.push({
            id,
            category: typeof opt.category === 'string' ? opt.category : null,
            currentValue: typeof opt.currentValue === 'string' ? opt.currentValue : null,
            allowedValues: extractOptionValues(opt.options ?? opt.choices)
        });
    }
    return parsed;
}
function findConfigOption(options, ids, categories) {
    return options.find((opt) => ids.includes(opt.id) || (opt.category !== null && categories.includes(opt.category)));
}
function extractUsage(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return undefined;
    const obj = raw;
    const input = nonNegativeInt(obj.input_tokens ?? obj.inputTokens);
    const output = nonNegativeInt(obj.output_tokens ?? obj.outputTokens);
    const cached = nonNegativeInt(obj.cached_input_tokens ?? obj.cachedInputTokens ?? obj.cached_read_tokens ?? obj.cachedReadTokens);
    const reasoning = nonNegativeInt(obj.reasoning_output_tokens ?? obj.reasoningOutputTokens ?? obj.thought_tokens ?? obj.thoughtTokens);
    let total = nonNegativeInt(obj.total_tokens ?? obj.totalTokens);
    if (total === undefined && input !== undefined && output !== undefined) {
        total = input + output;
    }
    const usage = {};
    if (input !== undefined)
        usage.input_tokens = input;
    if (output !== undefined)
        usage.output_tokens = output;
    if (cached !== undefined)
        usage.cached_input_tokens = cached;
    if (reasoning !== undefined)
        usage.reasoning_output_tokens = reasoning;
    if (total !== undefined)
        usage.total_tokens = total;
    return Object.keys(usage).length ? usage : undefined;
}
function sanitizeRpcMessage(code, raw) {
    const text = typeof raw === 'string' ? raw.replace(/\s+/gu, ' ').trim() : '';
    const sensitive = /(bearer|token|secret|password|cookie|api[_-]?key|authorization|ya29\.|AIza|sk-)/iu;
    const safe = text && !sensitive.test(text) ? text.slice(0, 120) : '';
    const suffix = code !== undefined ? ` (${code})` : '';
    return safe ? `AGY ACP error${suffix}: ${safe}` : `AGY ACP request failed${suffix}`;
}
async function groupQuiescent(pgid) {
    if (process.platform !== 'linux') {
        try {
            process.kill(-pgid, 0);
            return false;
        }
        catch {
            return true;
        }
    }
    for (const name of await readdir('/proc')) {
        if (!/^\d+$/u.test(name))
            continue;
        let statText;
        try {
            statText = await readFile(`/proc/${name}/stat`, 'utf8');
        }
        catch {
            continue;
        }
        const fields = statText.slice(statText.lastIndexOf(') ') + 2).split(' ');
        if (Number(fields[2]) === pgid && fields[0] !== 'Z' && fields[0] !== 'X')
            return false;
    }
    return true;
}
async function waitForGroupCleanup(pgid) {
    const deadline = Date.now() + 1500;
    while (!(await groupQuiescent(pgid))) {
        if (Date.now() >= deadline)
            throw new AgyAcpError('AGY ACP process group cleanup could not be confirmed');
        await new Promise((resolve) => setTimeout(resolve, 15));
    }
}
/**
 * Open a new isolated ACP session, explicitly select model and thought_level via
 * session/set_config_option, obtain one complete text turn, and close cleanly.
 * Never resumes a session, permits tool/client calls, infers model identity from
 * model-written text, accepts silent model/effort downgrades, or fabricates usage.
 */
export async function runAgyAcp(prompt, options) {
    const model = typeof options.model === 'string' ? options.model.trim() : '';
    if (!model || !SAFE_MODEL_PATTERN.test(model)) {
        throw new AgyAcpError('AGY verifier requires an explicit valid model ID');
    }
    const effort = options.effort ?? 'high';
    if (!EFFORT_LEVELS.has(effort)) {
        throw new AgyAcpError(`Unsupported AGY effort level: ${String(options.effort)}`);
    }
    const timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
        throw new AgyAcpError('Invalid ACP timeout');
    }
    const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
        throw new AgyAcpError('Invalid ACP maxOutputBytes');
    }
    if (options.signal?.aborted) {
        throw new AgyAcpError('AGY ACP cancelled before launch', { code: 'cancelled' });
    }
    if (options.captureDirectory) {
        // Parent owns the attempt directory; require input.json to exist before recording traces.
        await readFile(join(options.captureDirectory, 'input.json'));
    }
    const cwd = await mkdtemp(join(tmpdir(), 'qmd-agy-acp-'));
    const useProcessGroup = process.platform !== 'win32' && !options.managedByParent;
    const eventLog = [];
    let seq = 0;
    const recordEvent = (entry) => {
        eventLog.push(JSON.stringify({ seq: ++seq, at: new Date().toISOString(), ...entry }));
    };
    let sessionId = '';
    let confirmedModel = '';
    let confirmedEffort = null;
    let cliVersion = null;
    let usage;
    let rpcErrorCode;
    let eventError;
    let hadExchange = false;
    let succeeded = false;
    try {
        return await new Promise((resolve, reject) => {
            const invocation = executableInvocation(options.executable || 'agy', ['acp', '--sandbox', '--include-default-customizations=false', '--disable-telemetry']);
            const child = spawn(invocation.command, invocation.args, {
                cwd,
                stdio: ['pipe', 'pipe', 'pipe'],
                detached: useProcessGroup,
                windowsHide: true,
                shell: false
            });
            let settled = false;
            let closing = false;
            let closed = false;
            let nextId = 1;
            let message = '';
            let promptStarted = false;
            let outputBytes = 0;
            const pending = new Map();
            const lines = createInterface({ input: child.stdout });
            let closeResolve = null;
            const exited = new Promise((res) => { closeResolve = res; });
            const killGroup = (signal) => {
                if (useProcessGroup && child.pid) {
                    try {
                        process.kill(-child.pid, signal);
                        return;
                    }
                    catch { /* group exited */ }
                }
                if (!closed) {
                    try {
                        child.kill(signal);
                    }
                    catch { /* exited */ }
                }
            };
            const ensureStopped = async (gracefulStdinClosed) => {
                if (!closed) {
                    if (!gracefulStdinClosed) {
                        try {
                            child.stdin.destroy();
                        }
                        catch { /* ignore */ }
                        killGroup('SIGTERM');
                    }
                    else {
                        try {
                            child.stdin.end();
                        }
                        catch { /* ignore */ }
                        await Promise.race([exited, new Promise((r) => setTimeout(r, 600))]);
                        if (!closed)
                            killGroup('SIGTERM');
                    }
                    await Promise.race([exited, new Promise((r) => setTimeout(r, 500))]);
                    if (!closed)
                        killGroup('SIGKILL');
                    await Promise.race([exited, new Promise((r) => setTimeout(r, 500))]);
                }
                if (useProcessGroup && child.pid) {
                    if (!(await groupQuiescent(child.pid))) {
                        killGroup('SIGKILL');
                    }
                    await waitForGroupCleanup(child.pid).catch(() => { });
                }
            };
            let timer;
            const onAbort = () => {
                void fail(new AgyAcpError('AGY ACP cancelled', { code: 'cancelled' }));
            };
            const onSignalExit = () => {
                killGroup('SIGKILL');
            };
            options.signal?.addEventListener('abort', onAbort, { once: true });
            if (useProcessGroup) {
                process.once('SIGINT', onSignalExit);
                process.once('SIGTERM', onSignalExit);
            }
            const cleanupListeners = () => {
                clearTimeout(timer);
                options.signal?.removeEventListener('abort', onAbort);
                if (useProcessGroup) {
                    process.off('SIGINT', onSignalExit);
                    process.off('SIGTERM', onSignalExit);
                }
            };
            async function fail(error) {
                if (settled)
                    return;
                settled = true;
                cleanupListeners();
                const err = error instanceof Error ? error : new AgyAcpError(String(error));
                if (err instanceof AgyAcpError && err.rpcErrorCode !== undefined)
                    rpcErrorCode = err.rpcErrorCode;
                eventError = err.message;
                for (const entry of pending.values())
                    entry.reject(new AgyAcpError('ACP transport closed'));
                pending.clear();
                lines.close();
                await ensureStopped(false);
                reject(err);
            }
            function send(value) {
                if (!child.stdin.writableEnded)
                    child.stdin.write(`${JSON.stringify(value)}\n`);
            }
            function request(method, params, stepTimeoutMs) {
                const id = nextId++;
                return new Promise((res, rej) => {
                    let stepTimer;
                    const wrapped = {
                        resolve: (value) => { if (stepTimer)
                            clearTimeout(stepTimer); res(value); },
                        reject: (error) => { if (stepTimer)
                            clearTimeout(stepTimer); rej(error); }
                    };
                    pending.set(id, wrapped);
                    if (stepTimeoutMs !== undefined) {
                        stepTimer = setTimeout(() => {
                            if (pending.delete(id))
                                wrapped.reject(new AgyAcpError(`AGY ACP ${method} timed out`));
                        }, stepTimeoutMs);
                    }
                    send({ jsonrpc: '2.0', id, method, params });
                });
            }
            child.once('error', (error) => {
                if (!child.pid) {
                    closed = true;
                    closeResolve?.();
                }
                void fail(error);
            });
            child.stdin.on('error', (error) => {
                if (!closing && !settled && error?.code !== 'EPIPE')
                    void fail(error);
            });
            // Never retain or propagate stderr; it may contain local auth material.
            child.stderr.resume();
            child.once('close', (code) => {
                closed = true;
                closeResolve?.();
                if (!settled && !closing) {
                    void fail(new AgyAcpError(`AGY ACP exited before a complete turn (exit ${String(code)})`));
                }
            });
            timer = setTimeout(() => {
                void fail(new AgyAcpError('AGY ACP timed out', { code: 'timeout' }));
            }, timeoutMs);
            child.stdout.on('data', (chunk) => {
                outputBytes += chunk.length;
                if (outputBytes > maxOutputBytes) {
                    void fail(new AgyAcpError('AGY ACP output limit exceeded'));
                }
            });
            lines.on('line', (line) => {
                if (settled || !line.trim())
                    return;
                try {
                    const event = record(JSON.parse(line));
                    hadExchange = true;
                    if (event.jsonrpc !== '2.0')
                        throw new AgyAcpError('Invalid ACP JSON-RPC version');
                    if (typeof event.method === 'string') {
                        // Fail closed on every server-to-client RPC request (permissions, fs, terminal).
                        if (event.id !== undefined) {
                            recordEvent({ kind: 'server_request_rejected', method: event.method });
                            throw new AgyAcpError(`AGY ACP requested a client operation: ${event.method}`);
                        }
                        if (event.method !== 'session/update') {
                            recordEvent({ kind: 'notification', method: event.method });
                            return;
                        }
                        const params = record(event.params);
                        if (!sessionId || params.sessionId !== sessionId) {
                            throw new AgyAcpError('Unexpected ACP session update');
                        }
                        const update = record(params.update);
                        const updateType = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
                        if (updateType === 'tool_call' || updateType === 'tool_call_update') {
                            recordEvent({ kind: 'session_update', session_update: updateType, rejected: true });
                            throw new AgyAcpError('AGY ACP attempted tool use');
                        }
                        if (updateType === 'config_option_update') {
                            const updatedOptions = parseConfigOptions(update.configOptions);
                            const modelOpt = findConfigOption(updatedOptions, ['model'], ['model']);
                            const effortOpt = findConfigOption(updatedOptions, ['thought_level', 'effort', 'reasoning_effort'], ['thought_level', 'reasoning_effort', 'effort']);
                            if (confirmedModel && modelOpt?.currentValue !== confirmedModel) {
                                throw new AgyAcpError('AGY ACP silently changed confirmed model mid-turn');
                            }
                            if (confirmedEffort && effortOpt?.currentValue !== confirmedEffort) {
                                throw new AgyAcpError('AGY ACP silently changed confirmed effort mid-turn');
                            }
                            recordEvent({ kind: 'session_update', session_update: updateType, confirmed_model: modelOpt?.currentValue ?? null, confirmed_effort: effortOpt?.currentValue ?? null });
                            return;
                        }
                        if (updateType === 'usage_update') {
                            const extracted = extractUsage(update.usage ?? update);
                            if (extracted)
                                usage = extracted;
                            recordEvent({ kind: 'session_update', session_update: updateType, ...(extracted ? { usage: extracted } : {}) });
                            return;
                        }
                        if (updateType === 'agent_message_chunk') {
                            if (!promptStarted)
                                throw new AgyAcpError('Unexpected message before ACP prompt');
                            const content = record(update.content);
                            if (content.type !== 'text' || typeof content.text !== 'string') {
                                throw new AgyAcpError('Non-text ACP answer');
                            }
                            message += content.text;
                            recordEvent({ kind: 'session_update', session_update: updateType, text_chars: content.text.length });
                            return;
                        }
                        recordEvent({ kind: 'session_update', session_update: updateType || 'unknown' });
                        return;
                    }
                    if (typeof event.id !== 'number' || !pending.has(event.id)) {
                        throw new AgyAcpError('Unmatched ACP response');
                    }
                    const entry = pending.get(event.id);
                    pending.delete(event.id);
                    if (event.error !== undefined) {
                        const errObj = record(event.error, 'Invalid ACP error object');
                        const code = typeof errObj.code === 'number' && Number.isSafeInteger(errObj.code) ? errObj.code : undefined;
                        recordEvent({ kind: 'error', id: event.id, ...(code !== undefined ? { rpc_error_code: code } : {}) });
                        entry.reject(new AgyAcpError(sanitizeRpcMessage(code, errObj.message), { rpcErrorCode: code }));
                        return;
                    }
                    const resObj = record(event.result);
                    entry.resolve(resObj);
                }
                catch (error) {
                    void fail(error);
                }
            });
            void (async () => {
                const init = await request('initialize', {
                    protocolVersion: 1,
                    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
                    clientInfo: { name: 'qmd-prover-agy', version: '0.2.0-beta.2' }
                });
                if (init.protocolVersion !== 1)
                    throw new AgyAcpError('Unsupported ACP protocol version');
                if (init.agentInfo && typeof record(init.agentInfo).version === 'string') {
                    cliVersion = String(record(init.agentInfo).version);
                }
                recordEvent({ kind: 'response', method: 'initialize', protocol_version: init.protocolVersion, cli_version: cliVersion });
                const session = await request('session/new', { cwd, mcpServers: [] });
                if (typeof session.sessionId !== 'string' || !SAFE_SESSION_PATTERN.test(session.sessionId)) {
                    throw new AgyAcpError('ACP did not provide a valid session ID');
                }
                sessionId = session.sessionId;
                const initialOptions = parseConfigOptions(session.configOptions);
                const initialModelOpt = findConfigOption(initialOptions, ['model'], ['model']);
                if (!initialModelOpt)
                    throw new AgyAcpError('AGY ACP session/new did not expose model configOptions');
                if (initialModelOpt.allowedValues.length > 0 && !initialModelOpt.allowedValues.includes(model)) {
                    throw new AgyAcpError(`AGY model "${model}" is not among advertised ACP models`, { rpcErrorCode: -32602 });
                }
                recordEvent({ kind: 'response', method: 'session/new', session_id: sessionId });
                const modelSet = await request('session/set_config_option', {
                    sessionId,
                    configId: initialModelOpt.id,
                    value: model
                });
                const afterModelOptions = parseConfigOptions(modelSet.configOptions);
                const updatedModelOpt = findConfigOption(afterModelOptions, [initialModelOpt.id], ['model']);
                if (!updatedModelOpt || updatedModelOpt.currentValue !== model) {
                    throw new AgyAcpError(`AGY ACP did not confirm requested model "${model}" (possible silent downgrade)`);
                }
                confirmedModel = updatedModelOpt.currentValue;
                recordEvent({ kind: 'response', method: 'session/set_config_option', config_id: initialModelOpt.id, confirmed_model: confirmedModel });
                const effortOpt = findConfigOption(afterModelOptions, ['thought_level', 'effort', 'reasoning_effort'], ['thought_level', 'reasoning_effort', 'effort']);
                if (!effortOpt) {
                    throw new AgyAcpError('AGY ACP session did not expose thought_level configOptions');
                }
                if (effortOpt.allowedValues.length > 0 && !effortOpt.allowedValues.includes(effort)) {
                    throw new AgyAcpError(`AGY effort "${effort}" is not among advertised ACP thought_level values`, { rpcErrorCode: -32602 });
                }
                const effortSet = await request('session/set_config_option', {
                    sessionId,
                    configId: effortOpt.id,
                    value: effort
                });
                const afterEffortOptions = parseConfigOptions(effortSet.configOptions);
                const updatedEffortOpt = findConfigOption(afterEffortOptions, [effortOpt.id], ['thought_level', 'reasoning_effort', 'effort']);
                const recheckedModelOpt = findConfigOption(afterEffortOptions, [initialModelOpt.id], ['model']);
                if (!recheckedModelOpt || recheckedModelOpt.currentValue !== model) {
                    throw new AgyAcpError('AGY ACP altered confirmed model while setting thought_level');
                }
                if (!updatedEffortOpt || updatedEffortOpt.currentValue !== effort) {
                    throw new AgyAcpError(`AGY ACP did not confirm requested effort "${effort}" (possible silent downgrade)`);
                }
                confirmedEffort = updatedEffortOpt.currentValue;
                recordEvent({ kind: 'response', method: 'session/set_config_option', config_id: effortOpt.id, confirmed_effort: confirmedEffort });
                promptStarted = true;
                const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
                if (result.error !== undefined || (result._meta && typeof result._meta === 'object' && !Array.isArray(result._meta) && result._meta.error !== undefined)) {
                    throw new AgyAcpError('AGY ACP turn reported a provider error');
                }
                const resultUsage = extractUsage(result.usage);
                if (resultUsage)
                    usage = resultUsage;
                const stopReason = typeof result.stopReason === 'string' ? result.stopReason : null;
                recordEvent({ kind: 'response', method: 'session/prompt', stop_reason: stopReason, text_chars: message.length, ...(usage ? { usage } : {}) });
                if (stopReason !== 'end_turn' || !message.trim()) {
                    throw new AgyAcpError('AGY ACP did not return a complete end_turn answer');
                }
                options.validateText?.(message);
                closing = true;
                try {
                    await request('session/close', { sessionId }, 1500);
                    recordEvent({ kind: 'response', method: 'session/close', session_id: sessionId });
                }
                catch {
                    // Best-effort graceful close before process teardown; turn already succeeded.
                }
                settled = true;
                succeeded = true;
                cleanupListeners();
                lines.close();
                await ensureStopped(true);
                // Do not equate provider-selected metadata with independent mathematical truth.
                resolve({
                    text: message,
                    sessionId,
                    confirmedModel,
                    confirmedEffort,
                    cliVersion,
                    ...(usage ? { usage: {
                            ...(usage.input_tokens !== undefined ? { input_tokens: usage.input_tokens } : {}),
                            ...(usage.output_tokens !== undefined ? { output_tokens: usage.output_tokens } : {}),
                            ...(usage.total_tokens !== undefined ? { total_tokens: usage.total_tokens } : {})
                        } } : {})
                });
            })().catch((error) => { void fail(error); });
        });
    }
    finally {
        if (options.captureDirectory) {
            try {
                if (eventLog.length) {
                    await writeFile(join(options.captureDirectory, 'agy-acp-events.jsonl'), `${eventLog.join('\n')}\n`, 'utf8');
                }
                const executionRecord = {
                    session_id: sessionId || null,
                    trace_kind: succeeded ? 'structured' : hadExchange ? 'partial' : 'unavailable',
                    confirmed_model: confirmedModel || null,
                    confirmed_effort: confirmedEffort,
                    reported_model: null,
                    reported_effort: null,
                    cli_version: cliVersion,
                    ...(usage ? { usage: { ...usage, source: 'backend-reported' } } : {}),
                    ...(rpcErrorCode !== undefined ? { rpc_error_code: rpcErrorCode } : {}),
                    ...(eventError ? { event_error: eventError } : {})
                };
                await atomicJson(join(options.captureDirectory, 'adapter-execution.json'), executionRecord);
            }
            catch {
                // Parent process remains authoritative if attempt directory disappeared.
            }
        }
        await rm(cwd, { recursive: true, force: true });
    }
}
