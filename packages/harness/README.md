# Provider harness

This private package defines the boundary between an Agent and a provider
process. It has no runtime dependencies. The Agent supplies the launch settings,
owns the Workspace and MCP server, and decides which input to admit and which
cursor and usage records to save.

Call `inspect` to check availability. Call `open` to get a Session. Register the
connection for cleanup through `onConnect` as soon as it exists, even when
startup can still fail. Each registration replaces the previous close handle.
Use `session.resumed` to decide whether to replay history.

`session.start` returns a Turn. Read its events until the terminal outcome.
An exit or a stream that ends before that outcome fails the turn. Use
`turn.respond` for a pending request and `turn.steer` for a follow-up.
Only an injection into the current turn counts as accepted. Close the Session
after the run, including on failure.

The Agent selects the adapter by Driver in
[driver-harness.ts](../agent/src/internal/driver-harness.ts). T3 is the default.
Set `codexDriver({ harness: "native" })` to use Codex app-server over stdio.
A Driver with `providerSettings.shadowHomePath` uses T3 for its auth overlay.
Set `harness: "t3"` to switch back before the next Invocation. An error never
starts a second turn on another adapter.

The native cursor is a Codex thread ID. The Agent stores it in the same SQLite
envelope as T3. The T3 JSON codec restores timestamps from saved cursors.
The Agent owns gateway arguments, credentials, the launcher and usage totals.
The harness sends image data over stdin, sets Skill roots separately from
writable roots, and reports the last response alongside the running token count.

## ACP compatibility

The probe used ACP v1 with `@agentclientprotocol/sdk` 2.15.0,
`@agentclientprotocol/codex-acp` 2.14.1 and
`@agentclientprotocol/claude-agent-acp` 0.117.1. It ran the adapters against
local stand-ins for the Codex app-server and Claude CLI.

Both adapters advertised resume support and reported 35% usage for a simulated
five-hour quota window. Both passed an inline PNG,
HTTP MCP headers and a stdio MCP command with arguments to the child process.
With `_meta.steering.idleBehavior` set to `promptRequired`,
`_session/steering` returned `promptRequired` while idle and `injected` during
a turn. Executable overrides passed launch arguments and gateway environment
variables through a local SSH stand-in. The probe did not contact a remote
host, gateway, account or model.

| Driver | Recommended transport | Evidence and remaining checks |
| --- | --- | --- |
| Codex | Native app-server | Two responses of 10 input and 4 output tokens each produced two context updates of 14 and one total of 28. Only the total carried cache and reasoning counts. Response identity was lost. Additional directories became writable roots. Keep private Skill roots and gateway headers in the native configuration. |
| Claude Code | Native Agent SDK for runs that need commentary | ACP delivered steering with `priority: "next"`, forwarded `--add-dir` and reported cache reads and writes. Two assistant messages had distinct IDs but no commentary or final phase. Verify phase handling, key rotation and history replay before switching. |
| Antigravity, Gemini, Kimi and generic ACP | Shared ACP SDK | Negotiate HTTP MCP and use the stdio bridge when needed. Preserve the Agent's Google gateway environment. These Drivers still need their own integration checks. |
