import { cp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
/** The skills directory this install would write to, without touching the disk. */
export function skillDestination({ scope, host, projectDir = process.cwd() }) {
    const home = os.homedir();
    const base = scope === 'global'
        ? (host === 'codex'
            ? process.env.CODEX_HOME || path.join(home, '.codex')
            : process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'))
        : path.join(path.resolve(projectDir), host === 'codex' ? '.codex' : '.claude');
    return path.join(base, 'skills', 'proof-workbench');
}
/** Copy the skill docs to the resolved destination, replacing any previous copy. Returns the destination. */
export async function installSkill(options) {
    const destination = skillDestination(options);
    const source = path.resolve(options.source);
    // The engine ships as the `proof-workbench` command, not inside the skill.
    // Windows Node 20 may pass extended-length paths to cp's filter.
    // Normalize both sides before comparing so those directories remain excluded.
    const comparisonPath = (value) => {
        const normalized = path.toNamespacedPath(path.resolve(value));
        return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    };
    const engineDirs = new Set([path.join(source, 'src'), path.join(source, 'scripts')].map(comparisonPath));
    await mkdir(path.dirname(destination), { recursive: true });
    await rm(destination, { recursive: true, force: true });
    await cp(source, destination, {
        recursive: true,
        filter: (from) => !engineDirs.has(comparisonPath(from))
    });
    return destination;
}
