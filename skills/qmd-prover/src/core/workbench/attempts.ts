import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { hostname, homedir } from 'node:os';
import path from 'node:path';
import { atomicJson, readJson, sha256, stableJson } from '../infrastructure/files.js';
import { hasErrorCode } from '../shared/core.js';
import type { JsonObject } from '../shared/types.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AGY_SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const SEALED_ARTIFACTS = ['input.json', 'execution.json', 'report.json', 'adapter-execution.json', 'codex-events.jsonl', 'agy-acp-events.jsonl'] as const;
const OBSERVED_FIELDS = ['session_id', 'trace_kind', 'usage', 'confirmed_model', 'confirmed_effort', 'reported_model', 'reported_effort', 'cli_version', 'rpc_error_code', 'event_error'] as const;
export const workbenchRoot = (root: string): string => path.join(root, '.qmd-prover', 'workbench', 'v1');
export const codexHome = (): string => path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'));

export interface Attempt {
  id: string;
  directory: string;
  started: number;
  execution: JsonObject;
}

export async function beginAttempt(root: string, input: JsonObject, metadata: JsonObject): Promise<Attempt> {
  const id = randomUUID();
  const directory = path.join(workbenchRoot(root), 'attempts', id);
  await mkdir(directory, { recursive: true });
  const backend = typeof metadata.backend === 'string' ? metadata.backend : null;
  const execution: JsonObject = {
    ...metadata, schema_version: 1, attempt_id: id, host_id: hostname(), platform: process.platform,
    cwd: path.resolve(root), codex_home: backend && backend !== 'codex' ? null : codexHome(), started_at: new Date().toISOString(),
    state: 'running', session_id: null, trace_kind: 'unavailable'
  };
  await atomicJson(path.join(directory, 'input.json'), input);
  await atomicJson(path.join(directory, 'execution.json'), execution);
  return { id, directory, execution, started: performance.now() };
}

export async function finishAttempt(attempt: Attempt, report: JsonObject, state: 'completed' | 'failed' | 'cancelled'): Promise<void> {
  try {
    await readFile(path.join(attempt.directory, 'seal.json'));
    throw new Error('A sealed attempt cannot be rewritten');
  } catch (error) { if (!hasErrorCode(error, 'ENOENT')) throw error; }
  let adapter: JsonObject = {};
  try { adapter = await readJson<JsonObject>(path.join(attempt.directory, 'adapter-execution.json')); }
  catch (error) { if (!hasErrorCode(error, 'ENOENT')) throw error; }
  // Only backend-observed fields may cross this side channel. Identity and ownership stay local.
  const observed: JsonObject = {};
  for (const field of OBSERVED_FIELDS) {
    if (Object.hasOwn(adapter, field)) observed[field] = adapter[field];
  }
  const agySession = attempt.execution.backend === 'agy'
    && typeof observed.session_id === 'string'
    && AGY_SESSION_ID.test(observed.session_id);
  if (!agySession && (typeof observed.session_id !== 'string' || !UUID.test(observed.session_id))) {
    observed.session_id = null;
  }
  const execution = { ...attempt.execution, ...observed, state, finished_at: new Date().toISOString(), duration_ms: performance.now() - attempt.started };
  await atomicJson(path.join(attempt.directory, 'report.json'), report);
  await atomicJson(path.join(attempt.directory, 'execution.json'), execution);
  const hashes: Record<string, string> = {};
  for (const name of SEALED_ARTIFACTS) {
    try { hashes[name] = sha256(await readFile(path.join(attempt.directory, name))); }
    catch (error) { if (!hasErrorCode(error, 'ENOENT')) throw error; }
  }
  await atomicJson(path.join(attempt.directory, 'seal.json'), { schema_version: 1, attempt_id: attempt.id, hashes });
}

export async function readAttempt(root: string, id: string): Promise<{ execution: JsonObject; input: JsonObject; report: JsonObject; directory: string; sealed: boolean; artifacts: string[] }> {
  if (!UUID.test(id)) throw new Error('An attempt ID must be a UUID');
  const base = path.join(workbenchRoot(root), 'attempts');
  const directory = await realpath(path.join(base, id));
  if (path.dirname(directory) !== await realpath(base)) throw new Error('Attempt path escapes the workbench');
  let seal: { schema_version: number; attempt_id: string; hashes: Record<string, string> } | null = null;
  try {
    seal = await readJson<{ schema_version: number; attempt_id: string; hashes: Record<string, string> }>(path.join(directory, 'seal.json'));
  } catch (error) { if (!hasErrorCode(error, 'ENOENT')) throw error; }
  if (seal) {
    if (seal.schema_version !== 1 || seal.attempt_id !== id || !seal.hashes) throw new Error('Invalid attempt seal');
    for (const required of ['input.json', 'execution.json', 'report.json']) {
      if (!seal.hashes[required]) throw new Error(`Attempt seal omits ${required}`);
    }
    for (const [name, hash] of Object.entries(seal.hashes)) {
      if (!(SEALED_ARTIFACTS as readonly string[]).includes(name)) throw new Error('Invalid sealed artifact name');
      const file = await realpath(path.join(directory, name));
      if (path.dirname(file) !== directory || sha256(await readFile(file)) !== hash) throw new Error(`Attempt integrity check failed: ${name}`);
    }
  }
  const execution = await readJson<JsonObject>(path.join(directory, 'execution.json'));
  if (execution.attempt_id !== id) throw new Error('Attempt identity mismatch');
  return { directory, execution, input: await readJson<JsonObject>(path.join(directory, 'input.json')),
    report: seal ? await readJson<JsonObject>(path.join(directory, 'report.json')) : {}, sealed: Boolean(seal), artifacts: seal ? Object.keys(seal.hashes) : [] };
}

export async function listAttempts(root: string, factId?: string): Promise<{ attempts: JsonObject[]; diagnostics: JsonObject[] }> {
  let entries: string[];
  try { entries = await readdir(path.join(workbenchRoot(root), 'attempts')); }
  catch (error) { if (hasErrorCode(error, 'ENOENT')) return { attempts: [], diagnostics: [] }; throw error; }
  const attempts: JsonObject[] = [];
  const diagnostics: JsonObject[] = [];
  for (const id of entries.filter((entry) => UUID.test(entry)).sort()) {
    try {
      const record = await readAttempt(root, id);
      if (!factId || record.execution.fact_id === factId.replace(/^@/u, '')) attempts.push({ ...record.execution, sealed: record.sealed });
    } catch (error) { diagnostics.push({ attempt_id: id, code: 'ATTEMPT_INVALID', message: String(error) }); }
  }
  return { attempts: attempts.sort((a, b) => String(a.started_at).localeCompare(String(b.started_at))), diagnostics };
}

export async function readRollout(execution: JsonObject): Promise<{ path: string; content: string }> {
  if (execution.backend && execution.backend !== 'codex') throw new Error(`Native session rollout is only supported for Codex sessions (got ${String(execution.backend)})`);
  if (execution.host_id !== hostname()) throw new Error('The original session belongs to another host');
  if (execution.codex_home !== codexHome()) throw new Error('Select the original CODEX_HOME explicitly before reading its session');
  const id = String(execution.session_id ?? '');
  if (!UUID.test(id)) throw new Error('No unambiguous Codex session ID was recorded');
  const base = await realpath(path.join(codexHome(), 'sessions'));
  const matches: string[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && depth < 4) await visit(file, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(`${id}.jsonl`)) matches.push(file);
    }
  };
  await visit(base, 0);
  if (matches.length !== 1) throw new Error(matches.length ? 'Multiple native session records match this ID' : 'Native session record is unavailable');
  const file = await realpath(matches[0]);
  if (!file.startsWith(base + path.sep)) throw new Error('Native session path escapes CODEX_HOME/sessions');
  const content = await readFile(file, 'utf8');
  const first = JSON.parse(content.split(/\r?\n/u)[0]) as { type?: string; payload?: { id?: string } };
  if (first.type !== 'session_meta' || first.payload?.id !== id) throw new Error('Unsupported or mismatched native session metadata');
  return { path: file, content };
}

export const inputDigest = (input: unknown): string => sha256(stableJson(input, 0));
