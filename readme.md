# ProofWorkbench

English | [简体中文](README.zh-CN.md) | [Latest Release (v0.3.0)](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) | [Release Notes](docs/releases/v0.3.0.md)

**ProofWorkbench** is an independently maintained, MIT-licensed mathematical research and proof review workbench built around Quarto Markdown (`.qmd`), Pandoc JSON, and optional independent AI verifiers. It is derived from [`powergiant/qmd-prover`](https://github.com/powergiant/qmd-prover) and retains upstream copyright notices in [LICENSE](LICENSE).

ProofWorkbench ships as two decoupled halves under `skills/proof-workbench/`:

- **The engine** (`proof-workbench` CLI on `PATH`, preserving `qmd-prover` as a compatibility alias) — a dependency-free Node.js dispatcher that parses `.qmd` files via Pandoc JSON, builds a unified dependency graph, isolates local proof checks, composes global verification states, and runs the proof review workbench.
- **The skill** (`SKILL.md`, `references/`, `agents/`) — docs-only instructions installed for coding assistants such as **Claude Code** or **Codex**.

Existing `.qmd-prover/` project directories, `qmd-prover` commands, `qmd-prover:` YAML front-matter keys, `qmd-prover-contract` v28 managed blocks, `QMD_PROVER_*` environment variables (`PROOF_WORKBENCH_*` takes precedence), `schema_version: 8`, and `verifier_protocol_version: 6` remain fully supported.

---

## What ProofWorkbench Adds

Beyond the upstream `qmd-prover` compiler and verification loop, ProofWorkbench adds:

1. **TeX–QMD Source-Faithful Manuscript Review (`workbench sources`)**
   Bind LaTeX statements and proof spans (by TeX label or exact UTF-8 byte range) to QMD facts, fingerprint literal `\input` / `\include` / local `.sty` / `.cls` context files, and record either human attestations or explicit AI alignment audits with structured findings (`conversion_error`, `silent_repair`, `omission`, `added_assumption`, `added_derivation`, `quantifier_or_condition_drift`, `equivalence_normalization`, `other`). Read-only `sources status` computes a composite `manuscript_review` status (`verified-against-source`, `verified-with-additions`, `manuscript-math-rejected`, `manuscript-math-pending`, `blocked-by-silent-repair`, `blocked-by-conversion-mismatch`, `blocked-by-alignment`, `stale`) and fails closed whenever a TeX gap was silently repaired during QMD formalization.
2. **Antigravity (`agy`) ACP Verifier Backend (`verification.backend: agy`)**
   Drives the `agy` CLI over an isolated ACP stdio lifecycle (`initialize` → `session/new` → two `session/set_config_option` calls for `model` and `thought_level` → `session/prompt` → `session/close`). Requires an explicit non-empty `verification.model` (never silently falls back or downgrades `model` or `effort`/`thought_level`), rejects server tool or permission requests, preserves non-sensitive JSON-RPC error codes, archives `agy-acp-events.jsonl`, and cleans up POSIX process groups on completion, timeout, or cancellation.
3. **Proof Review Workbench (`workbench sessions / jobs / history / costs / render`)**
   Retains immutable attempt provenance under `.qmd-prover/workbench/v1/attempts/`, executes frozen verification plans across 1–3 local workers (`workbench jobs` with `--jobs 1..3`, `--recheck`, `pause` / `resume` / `cancel` / `recover` / `retry`, plus `workbench watch`), compares retained attempts, summarizes token usage or explicit rate-table cost estimates, and builds a static traceability dashboard via `proof-workbench workbench render`.
4. **Checkout-Only Shadow Proof Review (Experimental)**
   From a source checkout, [Shadow Proof Review (`tooling/proof-review`)](docs/designs/proof-review-shadow.md) prepares proof obligations and independently audits decomposition faithfulness from existing schema-v8 / protocol-v6 proof-mode verification records while keeping mathematical `outcome: inconclusive` and leaving official verdicts, QMD sources, and caches untouched.

---

## How It Works

### The discipline

Mathematics lives in plain-text Quarto Markdown (`.qmd`) files. Every definition, lemma, proposition, theorem, corollary, and proof sits in its own `:::`-fenced block, and proofs cite every prerequisite by `@id` right where it is used:

```markdown
::: {#def-even .definition name="Even number" date="2026-07-13"}
An integer $n$ is **even** when $n = 2k$ for some integer $k$.
:::

::: {#thm-sum-even .theorem name="Sum of two even numbers" date="2026-07-13"}
If $a$ and $b$ are even, then $a + b$ is even.
:::

::: {.proof of="thm-sum-even"}
By @def-even, write $a = 2k$ and $b = 2m$. Then $a + b = 2(k + m)$,
which is even by @def-even.
:::
```

- **`:::` … `:::`** fences each semantic block. Dollar delimiters `$…$` and `$$…$$` hold mathematical notation.
- **`#def-even` / `#thm-sum-even`** are project-wide unique labels matched by kind prefix (`def-`, `lem-`, `prp-`, `thm-`, `cor-`).
- **`date="YYYY-MM-DD"`** records an ISO date on each statement block, and **`name="…"`** gives its human-readable title.
- **`.proof of="thm-sum-even"`** keeps every proof in a separate block linked to its statement; across files, producers set `export="ID"` and consumers import IDs in `qmd-prover:` YAML front matter.
- **`@def-even`** inside a proof explicitly declares a dependency edge; protected main goals carry `thm-main-*` with `.theorem .goal`, locking their statement and title against quiet weakening.

### Two-layer checking and status vocabulary

1. **Mechanical checks (no AI).** ProofWorkbench runs Pandoc JSON to check block structure, dates, IDs, import scope, citation resolution, statement locks, and dependency cycles across the entire project.
2. **Independent verifier (AI, optional).** A separate configured AI model checks one proof at a time given *only* the target statement, the submitted proof, and the direct dependency statements it cites — never dependency proofs.

Deterministic global composition assigns each fact exactly one global state:

- **`open`** — stated with no proof block yet (or an empty / `.draft` proof)
- **`unverified`** — mechanically valid and ready, with no verifier verdict yet
- **`rejected`** — verifier found the proof or refutation wrong or incomplete
- **`blocked`** — this proof passed locally, but an upstream dependency is not globally verified
- **`broken`** — mechanical or structural error (bad ID/shape, missing/out-of-scope reference, cycle, mutated goal)
- **`verified`** — proof accepted locally *and* every fact in its entire upstream dependency closure is `verified`
- **`disproved`** — `.disproof` refutation accepted and its dependency closure is globally verified
- **`abandoned`** — carries `.abandon`, excluded from verification and unusable as a premise

> [!IMPORTANT]
> **Verification Scope & Boundaries**
> - **AI review is informal review**: Independent mathematical verification and TeX alignment audits are conditional natural-language AI reviews — never formal verification (Lean/Coq/Isabelle), mathematical proof certificates, or human peer review.
> - **`backend: none` never verifies proofs**: Without an authenticated verifier CLI (`codex`, `claude`, `agy`, or custom `command`), proofs pass mechanical checks only and stay `unverified`.
> - **Source alignment never grants mathematical verdicts**: Matching hashes or alignment receipts track TeX–QMD faithfulness separately from mathematical status; `applies_to_manuscript` becomes `true` only when alignment holds (no silent repair or conversion mismatch) and the current published QMD snapshot carries a conclusive verdict (`verified` without unconfirmed `added_derivation` additions → `verified-against-source`, or `rejected` / `disproved` → `manuscript-math-rejected`).
> - **Single-host local locks**: Multi-worker queue coordination (`workbench jobs`) relies on local filesystem locks for a single host and does not provide distributed locks over network mounts.

---

## Installation

### Requirements

- **Node.js 20+** (required)
- **Pandoc** (required — Quarto bundles Pandoc inside its installation; if Quarto's bundled `pandoc` is not on `PATH`, set `tools.pandoc` or `PROOF_WORKBENCH_PANDOC` to its path)
- **Quarto** (optional — needed only to render final HTML, LaTeX, or PDF proof books)
- **Independent verifier CLI** (optional — authenticated `codex`, `claude`, or `agy` CLI, or a custom packet-protocol executable)

### Option A — Install from GitHub Release (`v0.3.0`, recommended)

Download `proof-workbench-0.3.0.tgz` and `SHA256SUMS.txt` from the [ProofWorkbench v0.3.0 Release](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0), verify the checksum, install the pruned global package, and copy the skill docs:

```bash
sha256sum -c SHA256SUMS.txt
npm install -g ./proof-workbench-0.3.0.tgz

proof-workbench version
proof-workbench doctor --print

# Install the docs-only skill for your coding assistant:
proof-workbench install                  # per-project → ./.claude/skills/proof-workbench
proof-workbench install --global         # Claude Code (all projects) → ~/.claude/skills/proof-workbench
proof-workbench install --global --codex # Codex (all projects)       → ~/.codex/skills/proof-workbench
```

### Option B — Install from a Git Checkout

```bash
git clone https://github.com/912925635/proof-workbench
cd proof-workbench
npm install

# 1. Put `proof-workbench` (and `qmd-prover` alias) on PATH:
npm install -g .

# 2. Verify CLI and environment:
proof-workbench version
proof-workbench doctor --print

# 3. Install the docs-only skill:
proof-workbench install --global --codex # or omit --codex for Claude Code
```

`npm install -g .` (and `npm link`) symlinks the local checkout into global `node_modules` rather than copying files: keep the cloned folder in place and re-run `npm run build` after editing `src/`. To install a standalone copy that does not depend on the checkout directory, use the [v0.3.0 Release tarball](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) or run `npm install -g "$(npm pack)"`.

---

## Quickstart (With an AI Coding Assistant)

You can drive an entire ProofWorkbench mathematical project by talking to Claude Code or Codex.

### 1. Create a folder and open your assistant inside it

```bash
mkdir ~/Documents/Projects/godel-completeness
cd ~/Documents/Projects/godel-completeness
claude      # or: codex
```

On Windows, run these commands in PowerShell, or open the folder directly in the Claude Code / Codex desktop app.

### 2. Install the add-on

Say to your assistant:

> **"Install the proof-workbench skill from `github.com/912925635/proof-workbench`. First read its `readme.md` carefully. Then check that Node, Pandoc, and Quarto are set up, and set it up in this folder."**

The assistant follows [For AI assistants: installing ProofWorkbench](#for-ai-assistants-installing-proofworkbench), scaffolds `AGENTS.md`, `_quarto.yml`, and `.qmd-prover/` during initialization, and writes compilation and snapshot state on first inspection (matching [`examples/godel-completeness/`](examples/godel-completeness)).

### 3. Write a rough note

Put your informal conjecture in a plain text file inside the folder, e.g. `completeness.md`:

```text
The godel completeness say that the free first order logic is complete.
```

### 4. Formulate a locked main goal

> **"Read my note `completeness.md` and formulate the main theorem it describes as a ProofWorkbench goal."**

The assistant creates `completeness.qmd` with a `.theorem .goal` block (`thm-main-godel-completeness`). Its wording is now protected so proofs cannot quietly weaken the goal.

### 5. Develop and inspect proofs

> **"Prove the main goal. Add whatever lemmas you need, then check the project and tell me what is proved and what is still blocked."**

The assistant develops definitions, lemmas, and proofs under `workspace/`, iterates with `proof-workbench inspect`, and reports verified, open, and blocked facts honestly.

### 6. Monitor or render progress

Open a second assistant session in the same folder and ask *"What is proved, what is open, and what is blocked right now?"*, or run `quarto preview` (requires Quarto) after `proof-workbench render` to browse the Quarto book and colored dependency graph.

---

## Configuring an Independent Verifier (`.qmd-prover/config.yml`)

Initialization scaffolds `.qmd-prover/config.yml` with `verification.backend: none` (safe machine-only mode). Edit `.qmd-prover/config.yml` to enable independent verification:

### Codex or Claude Code

```yaml
verification:
  backend: codex       # codex | claude | agy | command | none
  executable: ""       # optional absolute path if CLI is not on PATH
  model: ""            # "" lets codex/claude use its CLI default
  effort: high         # low | medium | high | xhigh | max
  citations: standard  # lenient | standard | strict
  rigor: standard      # lenient | standard | strict
```

### Antigravity (`agy` via ACP)

```yaml
verification:
  backend: agy
  executable: ""       # optional path to `agy` CLI if not on PATH
  model: "<model-id>"  # REQUIRED non-empty model ID; `agy` rejects "" rather than falling back silently
  effort: high         # low | medium | high | xhigh | max
```

Eight keys form the **checker contract** hashed into every cache entry (`backend`, `model`, `effort`, `fresh-context`, `citations`, `rigor`, `rigor-disprove`, `tools`). Changing any of them invalidates cached verdicts under that contract and re-verifies every fact. Environment variables take highest precedence (`PROOF_WORKBENCH_PANDOC`, `PROOF_WORKBENCH_QUARTO`, `PROOF_WORKBENCH_VERIFIER`, `PROOF_WORKBENCH_VERIFIER_DEBUG`, `PROOF_WORKBENCH_DEBUG`, falling back to legacy `QMD_PROVER_*`; see [config.md](skills/proof-workbench/references/config.md)).

---

## Core CLI & Proof Review Workbench Commands

### Project inspection, graph queries & rendering

```bash
proof-workbench version                       # print tool, schema (8), protocol (6), and contract (28) versions
proof-workbench doctor --print                # check Node, Pandoc, verifier CLI, Quarto, and version drift
proof-workbench init                          # initialize or inventory AGENTS.md contract without touching math
proof-workbench inspect project --print       # compile all QMD files, run ready checks, compose global state
proof-workbench inspect fact @ID --print      # check one fact and its transitive dependency closure
proof-workbench inspect path workspace/       # check every fact under a file or folder
proof-workbench dependency frontier @thm-main-godel-completeness --print
proof-workbench check staleness --print       # audit verification caches without calling models or editing QMD
proof-workbench check math                   # audit self-contained math formulas (optional KaTeX)
proof-workbench render                        # emit generated status QMD, JSON report, and dependency graph SVG
```

New Quarto configurations use KaTeX for HTML and retain the generated LaTeX on PDF export. The optional [formula audit](skills/proof-workbench/references/cli.md#check-math) checks the shared command subset independently of proof review.

### TeX–QMD source-faithful manuscript review

Bind a LaTeX manuscript statement and proof spans to a QMD fact, inspect freshness, and record human attestations or explicit AI alignment reviews:

```bash
proof-workbench workbench sources bind @lem-example --manifest binding.json
proof-workbench workbench sources status @lem-example
proof-workbench workbench sources review BINDING_ID --evidence alignment.json
proof-workbench workbench sources review BINDING_ID --backend codex --model MODEL --effort high  # AI alignment audit supports `codex` only
```

`sources status` computes a read-only `manuscript_review` summary combining binding state with the current published mathematical snapshot:

| `manuscript_review.status` | `applies_to_manuscript` | Meaning |
|---|---|---|
| `verified-against-source` | `true` | Aligned without unapproved additions and published snapshot closure is `verified` |
| `verified-with-additions` | `false` | Aligned and QMD is `verified`, with explicit auxiliary `added_derivation` findings awaiting author confirmation |
| `manuscript-math-rejected` | `true` | Source-faithful QMD representation was `rejected` or `disproved` (`attribution: manuscript`) |
| `manuscript-math-pending` | `false` | Aligned, but mathematical snapshot is missing, stale, or still non-conclusive (`open` / `unverified` / `blocked` / `broken` / `abandoned`) |
| `blocked-by-silent-repair` | `false` | Alignment reported silent repair of a TeX gap; QMD acceptance does not verify the manuscript |
| `blocked-by-conversion-mismatch` | `false` | Conversion error, quantifier/condition drift, omission, or unmarked assumption |
| `blocked-by-alignment` | `false` | Binding is `needs-review` or `unavailable` |
| `stale` | `false` | Bound TeX source/context or QMD input changed after the baseline |

### Sessions, frozen verification queues, history, costs & dashboard

```bash
proof-workbench workbench sessions list
proof-workbench workbench sessions show ATTEMPT_ID
proof-workbench workbench sessions resume ATTEMPT_ID   # Codex sessions only; prints launch descriptor unless --launch is passed; never edits verdicts
proof-workbench workbench jobs plan project --save review-plan.json
proof-workbench workbench jobs run review-plan.json --jobs 2
proof-workbench workbench jobs status RUN_ID
proof-workbench workbench history fact @lem-example
proof-workbench workbench costs RUN_ID --rates rates.json
proof-workbench workbench render
```

See [workbench.md](skills/proof-workbench/references/workbench.md) for all queue controls (`workbench jobs pause/resume/cancel/recover/retry` and `workbench watch`), manifest schemas, and structured alignment findings.

---

## For AI assistants: installing ProofWorkbench

> **If you are an AI assistant asked to install ProofWorkbench (`proof-workbench`, compatible with `qmd-prover`) from GitHub, follow these steps.** Do not skip the environment checks, and never pass a mutation flag (`--adopt-existing`, `--append-contract`, `--sync-contract`) or modify project policy without explicit user approval.

1. **Get the source or release package.**
   Either download `proof-workbench-0.3.0.tgz` and `SHA256SUMS.txt` from the [v0.3.0 Release](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0), or clone `https://github.com/912925635/proof-workbench`.

2. **Install the `proof-workbench` CLI once on `PATH`.**
   Check `proof-workbench version` first; if it already prints versions, skip to step 3. Otherwise confirm Node.js 20+ and install either from a checkout or from the release tarball:

   ```bash
   proof-workbench version    # already on PATH? skip to step 3
   # Either install the verified v0.3.0 release tarball (recommended):
   # npm install -g ./proof-workbench-0.3.0.tgz
   # Or build and link from a git clone:
   git clone https://github.com/912925635/proof-workbench
   cd proof-workbench
   node --version             # must be >= 20
   npm install
   npm install -g .           # links checkout onto PATH as `proof-workbench` (+ `qmd-prover` alias)
   proof-workbench version    # confirm installation (tool 0.3.0 / schema 8 / protocol 6 / contract 28)
   ```

3. **Install the docs-only skill.**
   Prefer a project-local install (`proof-workbench install`) so the skill stays matched to the workspace, or `--global` when the user asks for a shared install across projects (add `--codex` for Codex):

   ```bash
   proof-workbench install            # recommended: ./.claude/skills/proof-workbench
   proof-workbench install --global   # shared:      ~/.claude/skills/proof-workbench
   ```

   Because hosts do not auto-load newly installed skills mid-session, immediately read the printed `SKILL.md` path to follow ProofWorkbench instructions in the current session, and tell the user they can start a new session later for automatic discovery.

4. **Run `doctor --print` to check Pandoc, Quarto, and verifier CLIs.**

   ```bash
   proof-workbench doctor --print
   ```

   Pandoc is required (often bundled with Quarto, e.g. `/Applications/quarto/bin/tools/aarch64/pandoc` on Apple Silicon macOS). Quarto is optional unless rendering final output. Any missing path can be set via `PROOF_WORKBENCH_PANDOC` / `PROOF_WORKBENCH_QUARTO` (or `QMD_PROVER_*`) or in `.qmd-prover/config.yml`.

5. **Initialize or inventory the project with `init`.**

   ```bash
   proof-workbench init
   ```

   If `status` is `intent-required`, `append-required`, or `sync-required`, summarize what exists on disk and ask the user before running `--adopt-existing`, `--append-contract`, or `--sync-contract`. `init` never edits mathematics or creates theorems.

6. **Configure `.qmd-prover/config.yml` and run an initial inspection.**
   Successful `init` already scaffolds `.qmd-prover/config.yml` and `.qmd-prover/.gitignore` (which are also ensured on first compile). Before running your first inspection, update `.qmd-prover/config.yml` (or set env vars) with any missing `tools.pandoc` / `tools.quarto` path found in step 4, set `verification.backend` (`none | claude | codex | agy | command`) only as requested by the user, and ensure `verification.model` is non-empty when `backend` is `agy`. Then run:

   ```bash
   proof-workbench inspect project
   ```

7. **Re-run `proof-workbench doctor --print`** to confirm all required tools report `available`. Never declare unverified or `backend: none` work as verified.

---

## References & Project Layout

### References

- [SKILL.md](skills/proof-workbench/SKILL.md) — Agent working workflow and checking loop
- [Command reference](skills/proof-workbench/references/cli.md) — All CLI commands, filters, exit codes, and verifier packet protocol
- [Settings reference](skills/proof-workbench/references/config.md) — `.qmd-prover/config.yml`, environment variables, `.external.qmd`, and `.qmd-prover/` layout
- [Status reference](skills/proof-workbench/references/status.md) — Complete four-field fact status vocabulary
- [Workbench reference](skills/proof-workbench/references/workbench.md) — Session provenance, TeX source bindings, alignment receipts, job queues, and cost reporting
- [Project contract](skills/proof-workbench/references/AGENTS.md) — Canonical authoring and verification rules inside mathematical projects
- [Design docs](docs/designs/design.md) · [Runtime architecture](docs/designs/architecture.md) · [Shadow Proof Review](docs/designs/proof-review-shadow.md) · [v0.3.0 Release Notes](docs/releases/v0.3.0.md) · [Example Project](examples/godel-completeness)

### Repository layout

```text
readme.md                         English homepage documentation
README.zh-CN.md                   Simplified Chinese homepage documentation
skills/proof-workbench/           Engine (`src/` -> `scripts/`) + docs-only skill (`SKILL.md`, `references/`, `agents/`)
tests/                            Compiler, verification, workbench, AGY ACP, and rendering tests
tooling/                          Test runner, skill installer, build helpers, checkout-only shadow proof review
docs/designs/                     Maintainer architecture and design documentation
docs/releases/                    Release notes (e.g. v0.3.0.md)
examples/                         Worked example project (godel-completeness)
```

---

## Development

```bash
npm install
npm run typecheck
npm test        # AST-producing Pandoc test adapter + mock verifiers; no real Pandoc or API credentials needed
```

- On Windows, `npm run build` also copies `skills/proof-workbench/src/core/infrastructure/windows-job.cs` into `scripts/` (compiled on demand by the main engine into `%LOCALAPPDATA%/qmd-prover/formal-runtime/<source-sha256>/windows-job.exe`) and pre-compiles the checkout-only Shadow Review Job helper into `%LOCALAPPDATA%/qmd-prover/shadow-runtime/<source-sha256>/windows-job.exe` with the system .NET Framework 4.x C# compiler for native argv and kill-on-close Job Object process management. Linux builds do not need these Windows helpers or a C# compiler.
- Without installing the engine globally, `node --import tsx tooling/install-skill.ts [--local|--global] [--codex|--claude] [--dir <project>]` runs the same docs-only skill copy directly from a checkout.
- `npm install -g .` and `npm link` expose the working tree directly behind `proof-workbench` (so re-run `npm run build` after changing `src/`); installing the [v0.3.0 Release tarball](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) or `npm install -g "$(npm pack)"` produces the pruned, compiled-only package defined by `package.json` `files`.

---

## License

MIT — see [LICENSE](LICENSE).
