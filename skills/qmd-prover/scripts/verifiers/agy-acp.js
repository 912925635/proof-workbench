// Experimental AGY ACP transport. Not registered as a production verifier backend.
// The live protocol handshake is known; session/model/prompt behavior still needs a real test.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { executableInvocation } from '../core/infrastructure/executables.js';
function record(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid ACP object');
    return value;
}
/**
 * Open a new isolated ACP session and obtain its final text. Never resume a session,
 * allow permissions, infer model identity from model-written text, or use an incomplete turn.
 * This prototype accepts only an explicitly selected, effort-qualified model ID reported
 * by session/new. A provider using a different selection schema must be integrated explicitly.
 */
export async function runAgyAcp(prompt, options) {
    const { model, effort } = options;
    if (!/^[a-z0-9][a-z0-9.-]*$/u.test(model) || !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) || !model.endsWith('-' + effort)) {
        throw new Error('AGY prototype requires an explicit effort-qualified model ID');
    }
    const timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
        throw new Error('Invalid ACP timeout');
    const cwd = await mkdtemp(join(tmpdir(), 'qmd-agy-acp-'));
    try {
        return await new Promise((resolve, reject) => {
            const invocation = executableInvocation(options.executable || 'agy', ['--model', model, '--effort', effort, '--sandbox', 'acp']);
            const child = spawn(invocation.command, invocation.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            let settled = false;
            let nextId = 1;
            let sessionId = '';
            let selectedModel = '';
            let cliVersion = null;
            let message = '';
            let promptStarted = false;
            let outputBytes = 0;
            const pending = new Map();
            const lines = createInterface({ input: child.stdout });
            let timer;
            function fail(error) {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                for (const request of pending.values())
                    request.reject(new Error('ACP transport closed'));
                pending.clear();
                lines.close();
                child.stdin.destroy();
                child.kill('SIGKILL');
                reject(error instanceof Error ? error : new Error(String(error)));
            }
            function send(value) {
                child.stdin.write(JSON.stringify(value) + '\n');
            }
            function request(method, params) {
                const id = nextId++;
                return new Promise((res, rej) => {
                    pending.set(id, { resolve: res, reject: rej });
                    send({ jsonrpc: '2.0', id, method, params });
                });
            }
            child.once('error', fail);
            child.stdin.on('error', fail);
            // Never include stderr or raw provider output in errors; they can contain credentials.
            child.stderr.resume();
            child.once('close', (code) => { if (!settled)
                fail(new Error('AGY ACP exited before a complete turn (exit ' + String(code) + ')')); });
            timer = setTimeout(() => fail(new Error('AGY ACP timed out')), timeoutMs);
            child.stdout.on('data', (chunk) => {
                outputBytes += chunk.length;
                if (outputBytes > 4 * 1024 * 1024)
                    fail(new Error('AGY ACP output limit exceeded'));
            });
            lines.on('line', (line) => {
                if (settled || !line.trim())
                    return;
                try {
                    const event = record(JSON.parse(line));
                    if (event.jsonrpc !== '2.0')
                        throw new Error('Invalid ACP JSON-RPC version');
                    if (typeof event.method === 'string') {
                        // Fail closed on every server-to-client request, including permission,
                        // filesystem, or terminal requests. No tools are authorized in this prototype.
                        if (event.id !== undefined)
                            throw new Error('AGY ACP requested a client operation: ' + event.method);
                        if (event.method !== 'session/update')
                            return;
                        const params = record(event.params);
                        if (!sessionId || params.sessionId !== sessionId)
                            throw new Error('Unexpected ACP session update');
                        const update = record(params.update);
                        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
                            throw new Error('AGY ACP attempted tool use');
                        }
                        if (update.sessionUpdate === 'agent_message_chunk') {
                            if (!promptStarted)
                                throw new Error('Unexpected message before ACP prompt');
                            const content = record(update.content);
                            if (content.type !== 'text' || typeof content.text !== 'string')
                                throw new Error('Non-text ACP answer');
                            message += content.text;
                        }
                        return;
                    }
                    if (typeof event.id !== 'number' || !pending.has(event.id))
                        throw new Error('Unmatched ACP response');
                    const entry = pending.get(event.id);
                    pending.delete(event.id);
                    if (event.error !== undefined) {
                        entry.reject(new Error('AGY ACP request failed'));
                        return;
                    }
                    entry.resolve(record(event.result));
                }
                catch (error) {
                    fail(error);
                }
            });
            void (async () => {
                const init = await request('initialize', {
                    protocolVersion: 1,
                    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
                    clientInfo: { name: 'qmd-prover-agy-prototype', version: '0.1' }
                });
                if (init.protocolVersion !== 1)
                    throw new Error('Unsupported ACP protocol version');
                if (init.agentInfo && typeof record(init.agentInfo).version === 'string')
                    cliVersion = String(record(init.agentInfo).version);
                const session = await request('session/new', { cwd, mcpServers: [] });
                if (typeof session.sessionId !== 'string' || !session.sessionId)
                    throw new Error('ACP did not provide a session ID');
                sessionId = session.sessionId;
                const models = record(session.models);
                if (models.currentModelId !== model)
                    throw new Error('AGY ACP did not confirm the requested model');
                selectedModel = model;
                promptStarted = true;
                const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
                if (result.stopReason !== 'end_turn' || !message.trim())
                    throw new Error('AGY ACP did not return a complete answer');
                // Do not equate provider-selected model metadata with independent mathematical truth.
                settled = true;
                clearTimeout(timer);
                lines.close();
                child.stdin.destroy();
                child.kill('SIGTERM');
                resolve({ text: message, sessionId, selectedModel, cliVersion });
            })().catch(fail);
        });
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
}
