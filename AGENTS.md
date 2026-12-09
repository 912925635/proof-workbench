# ProofWorkbench repository instructions

This repository implements ProofWorkbench (derived from `qmd-prover`). It ships as two halves under `skills/proof-workbench/`: the engine (`src/` → compiled `scripts/`, exposed as the `proof-workbench` command with `qmd-prover` preserved as a compatibility alias via `package.json` `bin`) and the docs-only skill (`SKILL.md`, `references/`, `agents/`). Keep the engine dependency-free, keep the skill free of executable code, use Pandoc JSON as the semantic parser, and run `npm test` after changes.

- Keep agent-facing workflow instructions concise in `skills/proof-workbench/SKILL.md`.
- Keep the canonical mathematical-project contract in `skills/proof-workbench/references/AGENTS.md`; do not duplicate it in this repository instruction file.
- Keep every user-facing example project's managed `AGENTS.md` block byte-for-byte synchronized with the canonical contract, and put example-specific rules outside that block.
- Keep maintainer architecture and design documentation under `docs/`, outside the installed skill.
- Preserve stable JSON output, existing `.qmd-prover/` / `QMD_PROVER_*` / `qmd-prover` compatibility, and the specified top-level dispatcher commands.
- Never weaken statement protection, independent verification, stale-submission checks, rejection safety, or atomic canonical writes.
- Add or update tests for every behavioral change.
