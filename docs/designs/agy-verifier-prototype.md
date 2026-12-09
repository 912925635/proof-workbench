# AGY ACP verifier backend

Base: QMD-Prover 0.2.0-beta.2 (`feature/agy-verifier-20261209`).

## Observed on AGY 1.5.27

- In the original prototype probe (`6ab18ef`), headless print returned no output before timeout and `session/new` timed out; a later authorized environment test (documented in `docs/independent-project-roadmap.md` §9.1) established the actual ACP lifecycle: `agy acp --sandbox --include-default-customizations=false --disable-telemetry`, followed by `initialize` → `session/new` → `session/set_config_option` (`model`, `thought_level`) → `session/prompt` → `session/close`.
- On WSL (2026-12-09), a bounded zero-token ACP handshake against `/home/yang/.local/bin/agy` (`Antigravity ACP Server 1.5.27`) succeeded on `initialize` (`protocolVersion: 1`) and returned JSON-RPC `-32000: Authentication required` on `session/new`. Because the local WSL standalone AGY CLI is unauthenticated, no live `session/prompt` or Neon mathematical verdict was executed in WSL; all live-environment authentication remains external to this repository and T3 credentials are never accessed or migrated.
- A T3 external Neon call is not evidence of native QMD execution.

## Implemented backend (`backend: agy`)

- **Transport (`skills/qmd-prover/src/verifiers/agy-acp.ts`)**:
  - Spawns `agy acp --sandbox --include-default-customizations=false --disable-telemetry` in a fresh temporary workspace with `mcpServers: []` and `clientCapabilities` denying filesystem and terminal access.
  - Sends the prompt over JSON-RPC stdin (never argv), rejects all server-to-client requests and `tool_call` / `tool_call_update` notifications, rejects mid-turn `config_option_update` changes, and requires `stopReason === 'end_turn'` with non-empty answer text.
  - Explicitly selects both `model` and `thought_level` via `session/set_config_option` against `configOptions` (supporting flat and grouped option entries) and rejects any missing option or silent model/effort downgrade. No model-name suffix convention is hardcoded.
  - Preserves non-sensitive JSON-RPC error codes (`-32000`, `-32602`, etc.) without leaking `stderr` or credentials.
  - Leaves missing token usage `undefined` (never `0`) and rejects non-verdict responses (including quota warnings ending in `end_turn`) via strict JSON verdict parsing before finalizing execution provenance.
  - Sends `session/close`, closes stdin cleanly, and terminates the child (and detached POSIX process group when standalone, or cooperates with `runManaged`'s POSIX process group / Windows Job Object when invoked via `protocol.ts`).
- **Adapter & engine integration**:
  - `skills/qmd-prover/src/verifiers/agy.ts` wraps `runAgyAcp` with `runAdapter`, enforcing an explicit non-empty `--model` (fail-closed if `verification.model` is blank).
  - Registered alongside `claude` and `codex` in `config.ts`, `protocol.ts`, `doctor/index.ts`, `attempts.ts`, and `commands/workbench/index.ts`.
  - `backend`, `model`, and `effort` participate in `checkerContract` and `verificationKey`, keeping `agy`, `codex`, and `claude` verification caches isolated.
  - Sealed attempt directories store sanitized `agy-acp-events.jsonl` and `adapter-execution.json`, separating `requested_model`/`requested_effort`, ACP `confirmed_model`/`confirmed_effort`, and `reported_model`/`reported_effort` (kept `null` when unavailable). Codex `UUID` session validation, `readRollout`, and `resumeSession` remain Codex-only.
  - Codex (`codex.ts`, `codex-events.ts`), Claude (`claude.ts`), and `workbench sources review` (`bindings.ts`) remain unchanged.

## Verification status

- **Mock / synthetic unit & integration suite**: verified via `tests/agy-acp.test.ts` and `tests/agy-backend.test.ts` using mock ACP executables (protocol lifecycle, configOptions selection, downgrade rejection, `-32000`/`-32602` error preservation, quota warning `end_turn` rejection, tool/permission rejection, process-group cleanup on timeout/abort, cache isolation, sealed provenance, and `workbench` session/render handling).
- **Live WSL end-to-end AGY smoke test**: **blocked** by `-32000 Authentication required` on standalone WSL `agy 1.5.27` (`session/new`), and therefore unverified against a live Neon backend on this machine.
