# Session provenance and TeX source binding

The P0 workbench adds execution provenance and manuscript alignment to the existing
mathematical verifier. Run these commands from the mathematical project, not the engine checkout.

## Sessions

New verifier invocations retain immutable attempts under
`.qmd-prover/workbench/v1/attempts/<UUID>/`. Codex uses JSONL events and a stdin prompt.
Records contain the packet, requested model/effort, reported usage, session ID, execution
state and artifact hashes. Unreported model resolution, CLI version or usage stays unknown.

```powershell
proof-workbench workbench sessions list --fact @lem-example
proof-workbench workbench sessions show ATTEMPT_ID
proof-workbench workbench sessions show ATTEMPT_ID --source rollout
proof-workbench workbench sessions resume ATTEMPT_ID
```

These commands invoke no model. `show` defaults to self-retained execution events, not a
complete native conversation. `--source rollout` reads the matching native session under
the original host's selected CODEX_HOME/sessions and checks its session metadata.
Missing, ambiguous or unsupported records fail explicitly. No authentication file is read.

`resume` prints a launch descriptor. Add `--launch` explicitly to open a read-only Codex
discussion; it may incur model usage but cannot import discussion answers into mathematical
caches. The original host, CODEX_HOME and working directory must be available.
Ordinary inspection still prefers valid caches: a hit creates no attempt or session.
Old records remain legacy/unavailable; missing IDs are not invented.

Windows supports native executables and Node entrypoints. Standard global npm Codex
wrappers are resolved to the adjacent Node launcher without shell evaluation. Other
installations can set verification.executable to their actual .exe, .js or .mjs entrypoint.

## Bind a manuscript

Create a manifest. source_root is relative to the manifest file; all source paths are
relative to that authorized root. coverage_map is optional and defaults to the target fact.

```json
{
  "schema_version": 1,
  "source_root": "./paper",
  "statement": { "file": "main.tex", "label": "thm:example" },
  "proof_spans": [{ "file": "main.tex", "label": "proof:example" }],
  "context_files": ["definitions.tex"],
  "context_resolutions": {},
  "coverage_map": [{ "source_index": 0, "qmd_ids": ["lem-example"] }]
}
```

```powershell
proof-workbench workbench sources bind @lem-example --manifest binding.json
proof-workbench workbench sources status @lem-example
```

The first command returns a binding ID and alignment_input_hash. A binding is not an
alignment conclusion. Status performs read-only compilation and never invokes a verifier.
When the current input can be captured, `baseline_matches_input` reports
whether it matches the binding baseline, including when unresolved context
keeps `binding_status` unavailable.
Selectors may instead use start_byte/end_byte: a half-open range in original UTF-8 bytes,
including the BOM. Line numbers are one-based. Invalid UTF-8 boundaries, ambiguous labels
and unbalanced environments are rejected. Comments and common verbatim regions are masked;
the scanner does not execute TeX or expand arbitrary macros.

Literal input/include files, local packages/classes, and explicit context files are
fingerprinted. Unresolved content dependencies, conditional source, and unknown controls
in bound spans make a binding unavailable. Use `context_resolutions` to map dependencies
to UTF-8 files inside `source_root`, for example
`"usepackage:local-math": "vendor/local-math.sty"` or
`"documentclass:paper-class": "vendor/paper-class.cls"`.

An audited interface rule covers optionless stock `amsmath`, `amssymb`,
`amsfonts`, `amsthm`, and `bm`. Stock `hyperref` can be omitted from recursive
inspection for the default or supported color-only options when bound spans
do not use its commands and the source has no relevant setup hooks. The
stock `microtype` configuration with `protrusion=true,expansion=false` also has
an audited interface when the bound spans have no page-number references and
the source has no custom setup or nearby local configuration. An explicit
minimum package release disables the stock interface shortcut. Other packages and classes
need resolved context. A same-directory package file or
explicit resolution takes precedence over these rules. If an older manifest
mapped a stock package only to satisfy v0.3.0's scanner, remove that mapping
to request the audited interface rule. Inspect the `dependency_policy` and
`unresolved` fields before requesting a review.

The importer records statically recognizable paper macros and previews expansion of
unambiguous same-file, top-level preamble `\newcommand` definitions. Parameter uses
must be grouped as `{#1}` etc. and invocations must supply braced arguments. Standard
math commands retain their spelling. Optional arguments, redefinitions,
recursive definitions, unproved cross-file scope, and dynamic TeX are unsupported.
The output keeps the original statement and proof spans and only includes a preview
when the context and all selected spans resolve.

`bind` and `review` retain source audits and content-addressed macro maps under the
ignored `.qmd-prover/workbench/v1/` directory. The definition map records source
files and hashes, UTF-8 byte ranges, line numbers, signatures, parsed replacement
text or unsupported reasons, and fingerprints. The same paper snapshot reuses its
map. Editing a definition changes the source hash and invalidates affected receipts.
`status` recomputes against live sources and can report a new map hash before a
write command has saved that map. The audit preserves source text and can contain
private manuscript material. Alignment evidence still compares the original text
to the QMD, and a mathematical verdict remains a separate decision.

Bindings are authored inputs in .qmd-prover/source-bindings.json. New project scaffolds
whitelist this file. Existing custom gitignore files and AGENTS contracts are preserved;
track the binding registry explicitly in existing projects when desired.
The stored source root is relative to the QMD project when the filesystem permits it,
so moving the QMD project together with its paper preserves bindings. A source on a
different Windows drive keeps an absolute path; update that authored root explicitly
when moving to another host. The source-root location is not part of alignment's content hash.

## Record alignment evidence

Use the current hash from sources status in a human attestation:

```json
{
  "schema_version": 1,
  "binding_id": "REPLACE_WITH_BINDING_UUID",
  "alignment_input_hash": "sha256:REPLACE_WITH_CURRENT_HASH",
  "reviewer": "Reviewer name",
  "statement_alignment": "consistent",
  "proof_coverage": "complete",
  "explanation": "Describe the assumptions, quantifiers, definitions and proof mapping checked.",
  "issues": []
}
```

```powershell
proof-workbench workbench sources review BINDING_ID --evidence alignment.json
```

This is a user-supplied attestation, not a formal proof. Statement status accepts
consistent/mismatch/inconclusive; coverage accepts complete/partial/mismatch/inconclusive.
Partial coverage never becomes aligned. Receipt hashes and frozen inputs are retained.
An assertion of complete alignment cannot simultaneously retain unresolved issues,
blocking structured findings, silent repairs, or unmarked additions.

Optional structured attribution fields may accompany `issues`:
- `findings`: array of `{ kind, attribution, blocking, summary, source_ref?, qmd_ref? }` where `kind` is one of `conversion_error`, `silent_repair`, `omission`, `added_assumption`, `added_derivation`, `quantifier_or_condition_drift`, `equivalence_normalization`, or `other`, and `attribution` is `conversion`, `manuscript`, or `addition`.
- `conversion_error`, `silent_repair`, `omission`, `added_assumption`, and `quantifier_or_condition_drift` must set `blocking: true` and force `mismatch`. `equivalence_normalization` must set `blocking: false`.
- `silent_repair_detected: true` or `unmarked_additions: true` forces `mismatch` and cannot coexist with `consistent` + `complete`.

An explicit AI alignment audit is separate from mathematical verification:

```powershell
proof-workbench workbench sources review BINDING_ID --backend codex --model MODEL --effort high
```

Optional --executable PATH selects a Codex entrypoint. This command invokes the selected
model to compare the source and QMD corpus, saves an alignment attempt and receipt, and
never grants mathematical verified/rejected status. Failure or source drift cannot produce
aligned. Automated tests use fake CLIs, not live-model accuracy measurements.

After source edits, get the new hash and provide new evidence or explicitly run another
audit. Successful review updates the baseline and retains previous receipts. Non-semantic
QMD edits outside compiled fact ASTs (and unrelated QMD facts outside the bound closure),
display `status` attributes, or changing only the mathematical model/effort do not change
`alignment_input_hash`, whereas TeX source/context file changes (including raw-byte edits)
invalidate the baseline as `stale`.

| Binding state | Meaning |
| --- | --- |
| unbound | No matching binding exists |
| needs-review | Resolved input lacks complete applicable evidence |
| aligned | Current input has consistent statement and complete coverage evidence |
| mismatch | Applicable evidence reports mismatch, partial coverage, silent repair, or blocking finding |
| stale | Source or QMD input changed after the stored baseline |
| unavailable | Required source, context or evidence cannot be validated |

`sources status` also derives a read-only `manuscript_review` summary combining the bound
source alignment with the current published mathematical snapshot (without running any
verifier or altering proof exploration mode). Diagnostic QMD verdicts belong only to the
QMD text unless `applies_to_manuscript` is `true`:

| `manuscript_review.status` | `applies_to_manuscript` | Meaning |
| --- | --- | --- |
| `verified-against-source` | `true` | Aligned without unapproved additions and current snapshot closure is `verified`. |
| `verified-with-additions` | `false` | Aligned and QMD is `verified`, but explicit auxiliary `added_derivation` findings require author confirmation. |
| `manuscript-math-rejected` | `true` | Source-faithful QMD representation was `rejected` or `disproved` (`attribution: manuscript`). |
| `manuscript-math-pending` | `false` | Aligned, but the published mathematical snapshot is absent, stale relative to QMD, or pending (`open`/`unverified`/`blocked`). |
| `blocked-by-silent-repair` | `false` | Alignment reported silent repair of a TeX gap (`attribution: silent-repair`); QMD acceptance does not establish the manuscript. |
| `blocked-by-conversion-mismatch` | `false` | Conversion error, drift, omission, or unmarked assumption (`attribution: conversion`). |
| `blocked-by-alignment` | `false` | Binding is `needs-review` or `unavailable`. |
| `stale` | `false` | Bound TeX or QMD changed since the baseline. |

Raw file changes, including outside the bound span or line-ending changes, make the old
evidence stale. Manuscript states do not clear mathematical caches.

## Plan and run local checks

Planning reads the current project and constructs the exact local conditional packets. It
does not call a verifier. Save a plan explicitly before running it:

```powershell
proof-workbench workbench jobs plan project --save review-plan.json
proof-workbench workbench jobs plan fact @lem-example --save review-plan.json
proof-workbench workbench jobs run review-plan.json --jobs 2
proof-workbench workbench jobs status RUN_ID
```

`--jobs` defaults to 1 and accepts at most 3. `run` checks the saved source signature,
checker contract, selected closure and every frozen packet before dispatch. It stops if
these no longer match. Direct dependency statements are conditional inputs even when an
upstream proof is unverified or rejected; dependency proofs and verification status are
not sent. The published graph still uses the ordinary deterministic global composition.
Background jobs do not write `status` attributes into QMD. Synchronous `inspect` keeps
its existing display projection and reports skipped writes in `projection_issues` when
source bytes changed or the projection write failed. Such a failure does not reverse a
published mathematical snapshot.

A valid cache makes a normal run invoke no model. For a fresh independent attempt on
the same mathematical input, explicitly request:

```powershell
proof-workbench workbench jobs run review-plan.json --recheck
```

This preserves the old attempt and mathematical key. If the fresh call fails, an
applicable cached mathematical decision remains visible with its prior source, while
the new execution failure is reported separately.

An active local run can be paused, resumed or cancelled from another terminal:

```powershell
proof-workbench workbench jobs pause RUN_ID
proof-workbench workbench jobs resume RUN_ID
proof-workbench workbench jobs cancel RUN_ID
proof-workbench workbench watch RUN_ID
```

Pause prevents new dispatch and lets active calls finish. Cancel waits for process
cleanup and returns a cleanup acknowledgement; killing the local process cannot prove
remote billing stopped. `watch` streams read-only JSON lines only when state changes.
After a controller crash, status reports `orphaned`. On the original host, first check
that the old process is gone, then recover its owner and resume the run:

```powershell
proof-workbench workbench jobs recover --reason "controller crashed"
proof-workbench workbench jobs resume RUN_ID
```

Resume rechecks the frozen plan, source, owner record and published generation. It
reuses a completed sealed attempt only when its hashes, exact packet, key and report
validate; queued tasks may then run. A dispatched task without a unique valid seal
is never automatically resent. Resolve its outcome before explicitly requesting:

```powershell
proof-workbench workbench jobs retry TASK_ID
```

Retry is an explicit new attempt against a newly prepared current plan. Recovery refuses
a live or foreign host owner. The owner protocol is for one host and a local filesystem;
it does not provide a distributed lock across network mounts.

## History and usage

```powershell
proof-workbench workbench history fact @lem-example
proof-workbench workbench history compare ATTEMPT_A ATTEMPT_B
proof-workbench workbench costs RUN_ID
proof-workbench workbench costs RUN_ID --rates rates.json
```

History and comparison are read-only. Comparison names input and contract differences;
an opinion absent from a later report is not automatically resolved. Old cache records
without session provenance remain legacy records. Costs show a sum of reported token
fields and the number of attempts with unknown usage. Cache reuse adds no new call.
Amount estimates require a user supplied rate table with an explicit source, date,
currency and per-model rates. For example:

```json
{
  "source": "User supplied pricing record",
  "as_of": "2026-11-14",
  "currency": "USD",
  "models": {
    "model-id": {
      "input_per_million": 1,
      "cached_input_per_million": 0.5,
      "output_per_million": 2
    }
  }
}
```

These numbers are an illustrative file format, not current prices. An attempt with an
unpriced model or missing usage leaves the estimate incomplete.

## Read-only report

```powershell
proof-workbench workbench render
```

This writes .qmd-prover/generated/workbench.html and execution detail pages. The existing
render command also links to the workbench. The static view shows task execution, commit,
math and manuscript states separately. Mathematical status comes from a current
published snapshot. Native-session viewing and discussion commands are separate terminal
actions. Static HTML does not launch apps, run models or control jobs.

## Import authored TeX into a QMD project

```sh
proof-workbench workbench sources import paper.tex thm:example
```

The explicit command creates a private project under
`.qmd-prover/workbench/v1/imports/`. Its JSON result reports the project,
`imported.qmd`, `source-map.json`, and separate rendering, fidelity, and mathematics
results. The source map retains the authored byte spans, macro definitions,
fingerprints, and unresolved items. The current project is the source of
verification configuration and any external-basis policy for the isolated import.

Supply the main authored TeX file and a label in a `theorem`, `lemma`,
`proposition`, or `corollary` environment. The importer indexes literal
`\\input`/`\\include` paths relative to the entry file's directory, within that
directory, and preserves the original paths and byte offsets in a private
`authored/` snapshot. It does not read package or class implementations.
Only unambiguous authored source inclusions are followed; dynamic, unsafe,
missing, cyclic or unsupported-scope inclusions remain diagnostics.

An adjacent `proof` or `IEEEproof` is recognized, including optional titles.
A unique proof title with a literal reference to the target label also selects a
separated proof. When the selection is ambiguous, or the argument is elsewhere,
pass `--selection selection.json`. Selectors accept a label or half-open UTF-8
byte offsets, with an optional `file` relative to the entry directory:

```json
{
  "proof_spans": [{"file": "appendix.tex", "label": "proof:example"}],
  "context_spans": [{"file": "system.tex", "start_byte": 100, "end_byte": 251}]
}
```

An optional `statement` selector overrides the positional label lookup. A label
without a file is searched in the indexed authored files; byte offsets without a
file refer to the entry file. Unique references to closed source environments
are added as source context (not independently verified facts). Other references
or inherited assumptions may require explicit context spans. Preamble definitions
from the entry file or its literal preamble inputs can expand across files when
their order and scope are unambiguous. Standard math commands are preserved,
and simple `\\DeclareMathOperator` declarations are translated to `\\operatorname`.
Sandboxed Pandoc runs with LaTeX macro expansion disabled. Unknown or ambiguous
authored controls and unresolved references stay visible and cannot pass the
fidelity gate. The importer does not execute TeX or traverse package dependencies.

The command runs the existing KaTeX check. With `verification.backend: codex` and
an explicit `verification.model`, it uses native source alignment when the authored
evidence is sufficient. Native fidelity can consume a model call and receives
the captured authored files and selected QMD. The existing mathematical checker
runs only after a current positive alignment and a compatible rendering check.
Review results follow the normal status model. A successful command can include
pending, needs-review, or mismatch. Direct inspection of the isolated project
continues to use the ordinary project commands and policies.
