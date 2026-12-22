---
title: Troubleshooting
description: Find and fix common ViteHub failures, from the symptom to the check that proves the fix.
navigation.order: 37
navigation.group: Deploy and operate
icon: i-lucide-stethoscope
---

Use this page when a local check, build, or deploy fails. Find the layer that
failed, then fix code in that layer. The layers are discovery, generated files,
provider resources, Runtime Helpers, the Agent Dev Loop, Agent behavior, and
host output.

## Quick checks

| Symptom | First check | Proof path |
| --- | --- | --- |
| Definition is missing | File path and default export shape | [File conventions](/docs/reference/file-conventions) and `.vitehub/**` |
| Stable import fails | Vite plugin and generated TypeScript includes | [Generated files](/docs/development/generated-files) |
| Provider build fails | Provider Selection and required resource ids | [Provider output](/docs/reference/provider-output) |
| Agent CLI cannot inspect or invoke | A running Vite server and `agent` on in `vitehub()` | [CLI](/docs/cli) |
| Agent changed behaviour | Agent Eval result and Agent Usage Record | [Agent Evals](/docs/agents/evals) |
| Agent check times out | Dev-loop `--timeout`, `agent.eval.testTimeout`, or stuck provider/session setup | [CLI](/docs/cli) and [Agent Evals](/docs/agents/evals) |
| Runtime error lacks context | Package error family and diagnostics output | [Errors and diagnostics](/docs/reference/errors-diagnostics) |
| A build printed a warning with a code | The `fix` under it, or `.vitehub/hints.json` | The `docs` link of the code |

## Discovery failures

ViteHub names each definition from its file path. Do not add inline ids to
force a name; move the file instead. See [Definition discovery](/docs/development/definition-discovery) and [File conventions](/docs/reference/file-conventions).

Some packages need the file to default-export the `define*()` call directly.
Then avoid named aggregate exports and local indirection. A direct export lets
the build read the definition options.

## Provider failures

A provider failure is usually missing credentials, missing Provision State
(the record of created cloud resources), or bad Provider Output (the files built
for the host). Dry-run [Provisioning](/docs/development/provisioning), then
build and run `pnpm vitehub inspect output` (see
[Inspect Definitions and Provider Output](/docs/cli/inspect#inspect-definitions-and-provider-output)).

A build also fails when the host cannot give a feature you turned on. For
example, `queue: true` fails on `netlify` and `deno`, and
`rateLimit: true` fails on `netlify` and `deno`. Turn the feature off
or set a provider in its package. The
[support matrix](/docs/hosts/support-matrix) lists providers per host.

## Agent failures

Tell runtime failures apart from model behavior. Use `vitehub agent dev` to
inspect one run. Use [Agent Evals](/docs/agents/evals) (`pnpm vitehub agent eval server/agents/support.eval.ts --output .vitehub/evals/support.json`) when the bad behavior repeats. If the check
times out before it reaches the failure, raise the dev-loop inactivity
`--timeout` or `agent.eval.testTimeout` in `nuxt.config.ts` or `vite.config.ts`.

If `agent dev` reports `Agent Invocation Stream timed out after <ms> of inactivity`, ask if the run should stay silent longer than the default. If yes, rerun with `vitehub agent dev --timeout <ms>`. If not, inspect the Driver and any Workspace or provider session setup before you change prompts. For Capability CLI and `!` Workspace commands, the option is a wall-clock deadline, because they send no stream events.

## When to escalate

If the failure also happens outside your app code, report it to the ViteHub package that owns it. Include the smallest reproduction, the generated file that failed, and one command that shows the problem.

See [Verification](/docs/development/verification), [Errors and diagnostics](/docs/reference/errors-diagnostics), and [Local development](/docs/development).
