import { KINDS, ORIGINS, SETS, STATUSES } from './filters.js';
const SECTION_ORDER = [
    ['description', 'Description'],
    ['arguments', 'Arguments'],
    ['options', 'Options'],
    ['examples', 'Examples'],
    ['notes', 'Notes']
];
/** The help node for a command path, or undefined if the path is not a command. */
function node(path) {
    switch (path) {
        case '':
            return {
                usage: ['proof-workbench <command> [arguments]', 'proof-workbench help [COMMAND...]'],
                children: ['doctor', 'version', 'install', 'init', 'inspect', 'dependency', 'check', 'verification', 'render', 'workbench'],
                sections: {
                    notes: [
                        'Requirements: Node.js 20+ and Pandoc (via PATH, tools.pandoc, PROOF_WORKBENCH_PANDOC, or QMD_PROVER_PANDOC). A verifier (verification.backend claude|codex|agy) and Quarto are optional.',
                        'Run `proof-workbench doctor` to check dependencies before inspecting QMD.',
                        'Compatibility: `qmd-prover` is also installed as a command alias, `QMD_PROVER_*` environment variables still apply, and `.qmd-prover/` state remains unchanged.',
                        'JSON is the default stable output. `--print` selects a concise human report where documented.',
                        'JSON is lean by default: facts are compact references {id, kind, status, file, line}, and listings carry counts. Drill into `inspect fact @ID` for per-fact detail, the dedicated `dependency` subcommands for itemized findings, or pass `--graph` to inspect for the full graph.',
                        'Semantic IDs may be written as `@ID` or `ID`; output uses the canonical `@ID` form.',
                        'Exit 1 means CLI usage/runtime failure; exit 2 means a structured domain result with ok:false.'
                    ]
                }
            };
        case 'doctor':
            return {
                usage: ['proof-workbench doctor [--print]'],
                summary: 'Check Node, Pandoc, verifier, and Quarto availability, plus engine/project version compatibility, without changing the project.'
            };
        case 'version':
            return {
                usage: ['proof-workbench version'],
                summary: 'Print the installed tool version and the schema, verifier-protocol, and contract versions it implements.'
            };
        case 'install':
            return {
                usage: ['proof-workbench install [--global|-g] [--codex|--claude] [--dir <project>]'],
                summary: 'Install the proof-workbench skill (docs) into a host assistant so it can drive this command.',
                sections: {
                    description: [
                        'Copies the skill documentation (SKILL.md, references, agents) into the host\'s skills directory.',
                        'This is the skill half; the engine is this `proof-workbench` command itself (with `qmd-prover` as a compatibility alias), already on PATH.'
                    ],
                    options: [
                        '--global, -g   Install for every project, into the host home (~/.claude or ~/.codex).',
                        '--local        (default) Install into the current project (./.claude or ./.codex).',
                        '--claude       (default) Target Claude Code.',
                        '--codex        Target Codex.',
                        '--dir <project>   Local install target other than the current directory.'
                    ],
                    notes: [
                        'A skill installed now is not auto-activated in the running session; read the installed SKILL.md to use ProofWorkbench immediately, and start a new session for the host to discover it automatically.'
                    ]
                }
            };
        case 'init':
            return {
                usage: ['proof-workbench init [--adopt-existing|--append-contract|--sync-contract]'],
                summary: 'Initialize or safely adopt a ProofWorkbench project.',
                sections: {
                    description: [
                        'Initialize the ProofWorkbench project contract.',
                        'Before writing, inspect existing `AGENTS.md`, QMD files, Quarto configuration, and `.qmd-prover/` state.',
                        'When existing material needs approval, preserve it and return the required next action instead of changing it.'
                    ],
                    arguments: [
                        'This command accepts no positional arguments.'
                    ],
                    options: [
                        '--adopt-existing',
                        '  Authorize adoption when mathematical project material exists but `AGENTS.md` is missing or empty.',
                        '--append-contract',
                        '  Append the canonical managed contract to an existing `AGENTS.md` without one; preserve all existing policy.',
                        '--sync-contract',
                        '  Replace one differing managed contract block with the canonical block; preserve text outside that block.',
                        'help, --help, -h',
                        '  Show this help without writing project files.'
                    ],
                    notes: [
                        'Use at most one mutation option: `--adopt-existing`, `--append-contract`, or `--sync-contract`.',
                        'Without a mutation option, existing material remains unchanged when approval is needed.',
                        'A successful response includes the discovered inventory; initialization creates no theorem QMD.'
                    ]
                }
            };
        case 'inspect':
            return {
                usage: ['proof-workbench inspect <command> [arguments]'],
                summary: 'Analyze and verify facts across the whole project, one fact, or one file or folder.',
                children: ['project', 'fact', 'path']
            };
        case 'inspect project':
            return {
                usage: ['proof-workbench inspect project [--print] [--graph]'],
                summary: 'Run machine analysis, optional local conditional verification, and global composition for every fact in the project.',
                sections: {
                    options: [
                        '--print   Concise human report instead of JSON.',
                        '--graph   Include the full dependency graph (nodes and edges) inline in the JSON.'
                    ],
                    notes: [
                        'Default JSON is a lean dashboard: summary, goals, compact per-fact status, blockers, finding counts, and diagnostics.',
                        'Per-fact detail is available via `proof-workbench inspect fact @ID`; the complete graph is also written to .qmd-prover/graph.json.'
                    ]
                }
            };
        case 'inspect fact':
            return {
                usage: ['proof-workbench inspect fact @ID [--print] [--graph]'],
                summary: 'Locate a fact, locally check its dependency closure when a verifier is configured, and compute its global status.',
                positional: true,
                sections: {
                    options: [
                        '--print   Concise human report instead of JSON.',
                        '--graph   Include the fact’s dependency subgraph inline in the JSON.'
                    ],
                    notes: ['Dependency lists are compact fact references {id, kind, status, file, line}; pass --graph for the full subgraph.']
                }
            };
        case 'inspect path':
            return {
                usage: ['proof-workbench inspect path FILE_OR_FOLDER [--print] [--graph]'],
                summary: 'Run machine analysis and optional local/global verification for the facts declared under one project QMD file or folder.',
                positional: true,
                sections: {
                    options: [
                        '--print   Concise human report instead of JSON.',
                        '--graph   Include the selected closure graph inline in the JSON.'
                    ]
                }
            };
        case 'dependency':
            return {
                usage: ['proof-workbench dependency <command> [arguments]'],
                summary: 'Query the dependency graph: relationships, paths, hygiene findings, and graph-aware search.',
                children: [
                    'dependencies', 'reverse', 'impact', 'frontier', 'assumptions', 'path', 'alternative', 'cycles',
                    'findings', 'unused', 'isolated', 'unreachable', 'ready', 'reused', 'search'
                ]
            };
        case 'dependency dependencies':
            return { usage: ['proof-workbench dependency dependencies @ID [--print]'], summary: 'Show direct and transitive dependencies of one fact.', positional: true };
        case 'dependency reverse':
            return { usage: ['proof-workbench dependency reverse <command> [arguments]'], summary: 'Reverse-direction dependency queries.', children: ['dependencies'] };
        case 'dependency reverse dependencies':
            return { usage: ['proof-workbench dependency reverse dependencies @ID [--print]'], summary: 'Show facts that directly or transitively depend on one fact.', positional: true };
        case 'dependency impact':
            return { usage: ['proof-workbench dependency impact @ID [--print]'], summary: 'Show downstream facts affected by a fact change.', positional: true };
        case 'dependency frontier':
            return { usage: ['proof-workbench dependency frontier @ID [--print]'], summary: 'Show the lowest open, rejected, disproved, stale, or otherwise unusable dependencies.', positional: true };
        case 'dependency assumptions':
            return { usage: ['proof-workbench dependency assumptions @ID [--print]'], summary: 'Show the .assumed facts @ID rests on: its assumption footprint.', positional: true };
        case 'dependency path':
            return { usage: ['proof-workbench dependency path @FROM @TO [--print]'], summary: 'Show the shortest dependency path; FROM=TO returns the one-node path.', positional: true };
        case 'dependency alternative':
            return { usage: ['proof-workbench dependency alternative <command> [arguments]'], summary: 'Enumerate alternative dependency paths between two facts.', children: ['paths'] };
        case 'dependency alternative paths':
            return {
                usage: ['proof-workbench dependency alternative paths @FROM @TO [--limit N] [--max-depth N] [--print]'],
                summary: 'Enumerate bounded simple paths between two facts.',
                positional: true,
                sections: { options: ['--limit N       Number of paths, 1-25 (default 5).', '--max-depth N   Maximum edge depth, 1-100.'] }
            };
        case 'dependency cycles':
            return { usage: ['proof-workbench dependency cycles [--print]'], summary: 'List dependency cycles in the aggregate graph.' };
        case 'dependency findings':
            return {
                usage: ['proof-workbench dependency findings [--print]'],
                summary: 'Return all graph hygiene, readiness, and reuse findings.',
                sections: {
                    notes: [
                        'JSON returns per-category counts plus compact fact references. Categories: unused_imports/exports, isolated_facts (no dependency edges), unreachable (outside every goal closure), candidate_ready_for_ai, and heavily_reused.',
                        'The large itemized lists also have dedicated commands: `dependency ready`, `dependency reused`, `dependency isolated`, `dependency unreachable`.'
                    ]
                }
            };
        case 'dependency unused':
            return { usage: ['proof-workbench dependency unused <command> [arguments]'], summary: 'List imports or exports that are never used.', children: ['imports', 'exports'] };
        case 'dependency unused imports':
            return { usage: ['proof-workbench dependency unused imports [--print]'], summary: 'List imported fact IDs not referenced by their consumer file.' };
        case 'dependency unused exports':
            return { usage: ['proof-workbench dependency unused exports [--print]'], summary: 'List exported facts not imported elsewhere.' };
        case 'dependency isolated':
            return { usage: ['proof-workbench dependency isolated [--print]'], summary: 'List facts with no incoming or outgoing dependency edge.' };
        case 'dependency unreachable':
            return { usage: ['proof-workbench dependency unreachable [--print]'], summary: 'List facts outside every protected main-goal dependency closure.' };
        case 'dependency ready':
            return { usage: ['proof-workbench dependency ready [--print]'], summary: 'List candidates whose machine checks and direct dependency edges pass.' };
        case 'dependency reused':
            return {
                usage: ['proof-workbench dependency reused [--limit N] [--print]'],
                summary: 'Rank facts by transitive and direct reverse-dependency counts.',
                sections: { options: ['--limit N   Number of facts, 1-1000 (default 20).'] }
            };
        case 'dependency search':
            return {
                usage: [
                    'proof-workbench dependency search [QUERY] [--kind KIND] [--status STATUS] [--set SET] [--origin ORIGIN] [--path PATH]',
                    '    [--used-by @ID] [--depends-on @ID] [--affected-by @ID]',
                    '    [--related-to @ID] [--reverse] [--frontier-of @ID] [--cycle-participant] [--direct] [--print]'
                ],
                summary: 'Search fact IDs, titles, paths, statements, and proofs with graph-aware filters.',
                positional: true,
                sections: {
                    arguments: [
                        'QUERY   Optional case-insensitive substring. Omit it (or pass "") to match every fact and filter only.'
                    ],
                    options: [
                        `--kind ${KINDS.join('|')}`,
                        `--origin ${ORIGINS.join('|')}`,
                        `--status ${STATUSES.join('|')}`,
                        `--set ${SETS.join('|')}`,
                        '--path PATH       Match one file or directory prefix.',
                        '--used-by @ID       Facts that @ID transitively depends on (its dependencies).',
                        '--depends-on @ID    Facts that transitively depend on @ID (its dependents).',
                        '--affected-by @ID   Dependents of @ID.',
                        '--frontier-of @ID   Facts on @ID’s unresolved proof frontier.',
                        '--related-to @ID [--reverse]   Search dependencies (or reverse dependencies) of @ID.',
                        '--direct          Restrict graph relationship filters to one edge instead of the transitive closure.',
                        '--cycle-participant   Restrict matches to nodes in cycles.',
                        'Multiple filters combine with AND. QUERY and all filters are optional but at least one is usually given.'
                    ]
                }
            };
        case 'check':
            return { usage: ['proof-workbench check <command> [arguments]'], summary: 'Run read-only project audits that report without modifying QMD.', children: ['staleness', 'math'] };
        case 'check math':
            return { usage: ['proof-workbench check math'], summary: 'Audit self-contained QMD formulas for KaTeX and the shared command subset.' };
        case 'check staleness':
            return { usage: ['proof-workbench check staleness [--print]'], summary: 'Audit verification cache freshness without modifying QMD.' };
        case 'verification':
            return { usage: ['proof-workbench verification <command> [arguments]'], summary: 'List and read retained verification records.', children: ['list', 'show'] };
        case 'verification list':
            return { usage: ['proof-workbench verification list'], summary: 'List retained verification records and discover submission IDs.' };
        case 'verification show':
            return { usage: ['proof-workbench verification show SUBMISSION_ID'], summary: 'Read one retained verification record by submission ID.', positional: true };
        case 'workbench':
            return { usage: ['proof-workbench workbench <command>'], summary: 'Trace verifier sessions and bind TeX manuscripts without granting mathematical status.', children: ['sessions', 'sources', 'jobs', 'history', 'costs', 'watch', 'render'] };
        case 'workbench watch':
            return { usage: ['proof-workbench workbench watch [RUN_ID]'], summary: 'Stream read-only run status changes as JSON lines; never calls a model.', positional: true };
        case 'workbench jobs':
            return { usage: ['proof-workbench workbench jobs <command>'], children: ['plan', 'run', 'status', 'pause', 'resume', 'cancel', 'retry', 'recover'] };
        case 'workbench jobs plan':
            return { usage: ['proof-workbench workbench jobs plan project [--save FILE]', 'proof-workbench workbench jobs plan fact @ID [--save FILE]'], summary: 'Plan the selected dependency closure without invoking a model.', positional: true };
        case 'workbench jobs run':
            return { usage: ['proof-workbench workbench jobs run PLAN_FILE [--jobs 1|2|3] [--recheck]'], summary: 'Explicitly run frozen local checks and publish a current snapshot.', positional: true };
        case 'workbench jobs status':
            return { usage: ['proof-workbench workbench jobs status RUN_ID'], summary: 'Read execution, commit and mathematical states without invoking a model.', positional: true };
        case 'workbench jobs recover':
            return { usage: ['proof-workbench workbench jobs recover --reason TEXT'], summary: 'Explicitly archive a dead same-host coordinator owner; never steals a live or foreign owner.' };
        case 'workbench jobs pause':
        case 'workbench jobs resume':
        case 'workbench jobs cancel':
            return { usage: [`proof-workbench workbench jobs ${path.split(' ').at(-1)} RUN_ID`], summary: 'Control an active local run; cancel waits for process cleanup.', positional: true };
        case 'workbench jobs retry':
            return { usage: ['proof-workbench workbench jobs retry TASK_ID'], summary: 'Explicitly make a fresh attempt for a retained task.', positional: true };
        case 'workbench history':
            return { usage: ['proof-workbench workbench history <command>'], children: ['fact', 'compare'] };
        case 'workbench history fact':
            return { usage: ['proof-workbench workbench history fact @ID'], summary: 'Read retained attempts and compatible cache records without model calls.', positional: true };
        case 'workbench history compare':
            return { usage: ['proof-workbench workbench history compare ATTEMPT_A ATTEMPT_B'], summary: 'Compare frozen inputs, checker contracts and report fields without changing decisions.', positional: true };
        case 'workbench costs':
            return { usage: ['proof-workbench workbench costs [RUN_ID] [--rates FILE]'], summary: 'Show reported token usage and optionally estimate from an explicit sourced per-model rates file.', positional: true };
        case 'workbench sessions':
            return { usage: ['proof-workbench workbench sessions <command>'], children: ['list', 'show', 'resume'] };
        case 'workbench sessions list':
            return { usage: ['proof-workbench workbench sessions list [--fact @ID]'], summary: 'Read retained attempts and legacy verification references.' };
        case 'workbench sessions show':
            return { usage: ['proof-workbench workbench sessions show ATTEMPT_ID [--source events|rollout]'], summary: 'Read sealed execution events or the matching local native session.', positional: true };
        case 'workbench sessions resume':
            return { usage: ['proof-workbench workbench sessions resume ATTEMPT_ID [--launch]'], summary: 'Describe a discussion launch; only --launch starts Codex. It never updates mathematical decisions.', positional: true };
        case 'workbench sources':
            return { usage: ['proof-workbench workbench sources <command>'], children: ['import', 'bind', 'status', 'review'] };
        case 'workbench sources import':
            return { usage: ['proof-workbench workbench sources import FILE LABEL [--selection FILE]'], summary: 'Import authored TeX into a private QMD project and run configured source and proof review.', positional: true };
        case 'workbench sources bind':
            return { usage: ['proof-workbench workbench sources bind @ID --manifest FILE'], summary: 'Register explicit TeX anchors and a QMD baseline without claiming alignment.', positional: true };
        case 'workbench sources status':
            return { usage: ['proof-workbench workbench sources status [@ID]'], summary: 'Read manuscript freshness and applicable alignment evidence without invoking a model.', positional: true };
        case 'workbench sources review':
            return { usage: ['proof-workbench workbench sources review BINDING_ID --evidence FILE', 'proof-workbench workbench sources review BINDING_ID --backend codex --model MODEL [--effort LEVEL] [--executable PATH]'], summary: 'Record human evidence or explicitly call an alignment reviewer; never grants a mathematical verdict.', positional: true };
        case 'workbench render':
            return { usage: ['proof-workbench workbench render'], summary: 'Write a local read-only HTML view of sessions and source bindings; invokes no model.' };
        case 'render':
            return {
                usage: ['proof-workbench render [--allow-errors]'],
                summary: 'Prepare generated status QMD, graph SVG, and JSON report.',
                sections: {
                    options: ['--allow-errors   Explicitly generate diagnostic artifacts when project errors exist.'],
                    notes: ['Without --allow-errors, project errors block rendering and no render artifacts are written.', 'The final `quarto render` command is suggested only when Quarto is available.']
                }
            };
        default:
            return undefined;
    }
}
/** Render one command's help. `path` must be a known command path (from `resolveHelpPath`). */
export function renderHelp(path) {
    const item = node(path);
    if (!item)
        throw new Error(`No help registered for: ${path}`);
    const sections = {
        description: item.summary ? [item.summary] : [],
        arguments: [],
        options: [],
        examples: [],
        notes: [],
        ...item.sections
    };
    const lines = ['Usage:', ...item.usage.map((line) => `  ${line}`)];
    for (const [key, title] of SECTION_ORDER) {
        const content = sections[key];
        if (content.length > 0)
            lines.push('', `${title}:`, ...content.map((line) => `  ${line}`));
    }
    const children = item.children ?? [];
    if (children.length > 0) {
        lines.push('', 'Commands:');
        for (const child of children) {
            lines.push(`  ${child}`);
            const summary = node(path ? `${path} ${child}` : child)?.summary;
            if (summary)
                lines.push(`    ${summary}`);
        }
    }
    return lines.join('\n');
}
/**
 * Resolve a `help COMMAND...` (or `COMMAND... --help`) request to a known command
 * path, throwing when the requested command is unknown. `direct` is true for the
 * `help ...` spelling, which requires an exact command rather than a prefix. The
 * resolved path is the longest known command that prefixes the request.
 */
export function resolveHelpPath(pathArgs, direct) {
    let selectedPath = '';
    let item = node('');
    if (!item)
        throw new Error('Root help command is not registered');
    for (let length = 1; length <= pathArgs.length; length += 1) {
        const candidatePath = pathArgs.slice(0, length).join(' ');
        const candidate = node(candidatePath);
        if (candidate) {
            selectedPath = candidatePath;
            item = candidate;
        }
    }
    const requested = pathArgs.join(' ');
    const selectedLength = selectedPath ? selectedPath.split(' ').length : 0;
    const extra = pathArgs.slice(selectedLength);
    const isGroup = (item.children?.length ?? 0) > 0;
    const unexpectedPositional = extra.some((token) => !token.startsWith('--')) && !(item.positional ?? false);
    if (pathArgs.length && ((direct && node(requested) === undefined) || (isGroup && requested !== selectedPath) || unexpectedPositional)) {
        throw new Error(`Unknown command: ${requested}. Run proof-workbench help.`);
    }
    return selectedPath;
}
export const rootUsage = renderHelp('');
