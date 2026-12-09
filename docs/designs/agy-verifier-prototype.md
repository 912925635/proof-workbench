# AGY ACP verifier prototype (experimental, not enabled)

Base: QMD-Prover 0.2.0-beta.2. This is a development-only transport foundation, not an enabled verifier. The installed backend list, source-alignment review contract, existing verifier adapters and historical evidence are unchanged. Do not use this prototype to verify a real proof until the live acceptance gates below pass.

## Observed on AGY 1.5.27

- The CLI advertises headless print, explicit model/effort, JSON and stream-JSON output. Bounded print probes using synthetic content returned no output before timeout. No real model verdict was obtained.
- With an already configured local provider environment, ACP initialize returned protocolVersion 1 and agentInfo Antigravity ACP Server 1.5.27. Session creation did not return within the bounded probe. No live session/model/turn contract has been established.
- A T3 external Neon call is not evidence of native QMD execution.

## Implemented foundation

The isolated ACP transport sends the prompt over JSON-RPC stdin (not argv), opens a fresh temporary workspace, requests no client filesystem/terminal capabilities and no MCP servers, refuses tool calls or client operations, and accepts only a complete end_turn answer with a provider-reported exact selected model ID. Its selection shape is provisional and exercised with synthetic mock fixtures only. Errors, incomplete responses, wrong model, invalid JSON and timeout fail closed; nothing grants a QMD verification status. The transport does not read or copy credentials. AGY account authentication and configuration remain the user's existing environment.

## Before registering a backend

1. Obtain real AGY ACP session/new and session/prompt results from the authorized provider; confirm model/effort selection and terminal status, including a negative model-selection test. Confirm sandbox/no-tools behavior and descendant cleanup. Adapt the selection schema to the actual protocol, not model-written self-identification.
2. Integrate with runAdapter and native verifierCommand/probe/config, using a distinct backend identity in checkerContract and attempt metadata. Preserve existing contracts and staleness behavior. Seal raw provider traces only in private attempt directories. Do not extend the Codex-only source alignment review until separately tested.
3. Test real positive and negative synthetic mathematics, provider quota/auth failure, malformed/truncated output, rejection, timeout/cancellation, replay/cache separation, and sealed provenance. Run npm test and a real isolated QMD smoke test. No existing project settings or main-branch changes before review.
