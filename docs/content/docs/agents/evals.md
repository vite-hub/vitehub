---
title: Evals
description: Send the same inputs to an Agent every time and score its answers and tool calls.
navigation.order: 52
navigation.group: Inspect and evaluate
icon: i-lucide-clipboard-check
navigation.kind: Guides
---

An Agent Eval sends fixed input to a real Agent Definition and scores the
result. Use Evals to keep key behavior working: grounded answers, expected tool
use, and refusals when evidence is missing.

An Eval keeps the Agent's Driver, Capabilities, and Workspace, so it tests more
than a prompt. Evals run the Agent inline. Test Workflow scheduling,
durability, and the provider lifecycle separately on your host.

Do not score Evals on the [AI emulator](/docs/agents/no-ai-key). It returns the answers of your rules, so the Eval scores the rules, not a model.

## Add one behavior check

Install the Eval runner:

```bash [Terminal]
pnpm add -D evalite@1.0.0-beta.16 vitest@5.1.0
```

Create the Eval next to its Agent:

```ts [server/agents/support.eval.ts] fragment
import { defineEval } from 'vite-hub/agent/eval'
import support from './support'

export default defineEval({
  agent: support,
  async test(t) {
    await t.send('How do I configure billing retries?')
    t.completed()
    t.textContains('billing')
  },
})
```

Run it:

```bash [Terminal]
pnpm vitehub agent eval server/agents/support.eval.ts
```

The Eval passes, with exit code `0`, when the Invocation completes and the
reply contains `billing`. A failed Invocation or missing text fails it, with a
non-zero exit code.

You can omit `agent`. `support.eval.ts` uses the sibling `support.ts`, and a
folder `eval.ts` uses the sibling `agent.ts`. Keep the import if it makes the
link clearer.

## Test several scenarios

Use `scenarios` when separate inputs share scorers:

```ts [server/agents/support.eval.ts] fragment
import {
  callsTool,
  defineEval,
  doesNotCallTool,
  textContains,
} from 'vite-hub/agent/eval'
import support from './support'

export default defineEval({
  agent: support,
  scenarios: [
    {
      name: 'inspects workspace before answering',
      input: { prompt: 'Where is the billing retry policy documented?' },
      scorers: [
        callsTool('shell'),
        doesNotCallTool('refund'),
        textContains('billing'),
      ],
    },
  ],
})
```

A scenario takes normal Invocation input: `prompt`, `messages`, `context`,
call options, timeout, and abort signal. Put unrelated behavior in separate
scenarios, so a failure shows what changed. Scorers on the Eval apply to every
scenario.

| Scorer | Passes when |
| --- | --- |
| `textContains(value)` | The response text contains a string or matches a regular expression. |
| `callsTool(name)` / `doesNotCallTool(name)` | The tool steps include or exclude the tool. |
| `hasCapabilityExtension(id, key?)` | The Capability reported a finish extension. |
| `staysUnderTokenBudget(limit)` | Total tokens stay at or below `limit`. |
| `doesNotLeakSource()` | The response does not appear to contain source code. |

A custom scorer is `{ name, score(observation) }`, where `score` returns
`{ score, passed?, reason?, metadata? }`. The observation has the input
`messages`, the reply `text`, the `toolSteps`, `usage`, and the `trace`.

## Grade with a judge model

Use `checklistJudge()` when a string or a tool call cannot show that a reply
is correct. A judge model reads the input, the reply, the tool calls, and your
context. It marks each check `pass`, `fail`, or `n/a` with evidence. The judge
does not choose the score:

```ts [server/agents/support.eval.ts] fragment
import { checklistJudge, defineEval } from 'vite-hub/agent/eval'
import support from './support'

export default defineEval({
  agent: support,
  scenarios: [
    {
      name: 'explains billing retries',
      input: { prompt: 'How many times do you retry a failed payment?' },
      scorers: [
        checklistJudge({
          name: 'correctness',
          model: 'anthropic/claude-sonnet-4.5',
          context: 'Reference: three retries, one each day.',
          checks: [
            { id: 'C1', text: 'States three retries, as the reference does.' },
            { id: 'C2', text: 'Invents no retry rule that the reference does not state.' },
          ],
        }),
      ],
    },
  ],
})
```

The score is passed checks divided by applicable checks. A `n/a` check is
not applicable. A check fails if the judge omits it, gives an unknown outcome,
or does not give evidence as text. When every check is `n/a`, the score is `0`,
so write at least one check that applies to every reply. The scorer metadata
has each check's `outcome` and `evidence`.

`model` takes the same values as an Agent model: an AI Gateway model id or an
AI SDK model. Use a model that is stronger than the Agent's model.
`context` can be a function of the observation, for example to read a
reference answer from the scenario `metadata`. To score two lists apart, such
as correctness and tone, add two judges with different names.

## Test a conversation

Use `test(t)` for a conversation. Each `t.send()` keeps the test's Chat
History. The helpers check the latest observation:

| Helper | Check |
| --- | --- |
| `completed()` | The latest Invocation completed. |
| `textContains(value)` | The response text contains a string or matches a regular expression. |
| `calledTool(name)` / `doesNotCallTool(name)` | The tool steps include or exclude a tool. |
| `hasCapabilityExtension(id, key?)` | A Capability finish extension exists. |
| `capabilityExtension(id, key?)` | Returns the Capability finish extension value. |
| `expect(scorer)` | A scorer passes. |
| `observation` / `reply` | The latest normalized observation or response text. |

## Compare model variants

Variants run the same cases with another model or other instructions:

```ts [server/agents/support.eval.ts] fragment
export default defineEval({
  agent: support,
  scenarios,
  variants: [
    { name: 'baseline' },
    {
      name: 'strict',
      instructions: 'Answer only from inspected evidence.',
    },
  ],
})
```

A variant can replace the model or instructions of a model-backed, Codex, or
Claude Code Driver. A provider Driver variant needs a string model id.

## Compare setups

A variant can also change the Capabilities and the reasoning effort. Use this
to compare one Agent with and without an MCP server, or with added skills:

```ts [server/agents/support.eval.ts] fragment
import { skills } from 'vite-hub/agent/capabilities'

export default defineEval({
  agent: support,
  scenarios,
  variants: [
    { name: 'baseline' },
    {
      name: 'no-mcp',
      capabilities: base => base.filter(capability => capability.id !== 'mcp'),
    },
    {
      name: 'skills',
      capabilities: base => [...base, skills({ path: 'skills' })],
    },
    { name: 'high-effort', reasoningEffort: 'high' },
  ],
})
```

`capabilities` gets the Capabilities of the Agent and returns the list for the
variant. When the Agent resolves its Capabilities for each Invocation, the
function gets the resolved list. `reasoningEffort` sets the AI SDK `reasoning`
call setting of a model-backed Driver, and `reasoningEffort` of a Codex Driver.
If the model-backed Driver sets a native reasoning option that can take
precedence, such as `providerOptions.openai.reasoningEffort`, the variant fails
with `AGENT_EVAL_VARIANT_REASONING_CONFLICT`. Remove the named option from
`driver.execution.callSettings` to compare efforts with `reasoningEffort`.
Other provider Drivers fail with `AGENT_EVAL_VARIANT_REASONING_UNSUPPORTED`.
Each result shows the variant name.

To change Workspace context, custom `driver.run`, or host configuration, use a
separate Agent Definition.

## Evaluate a coding agent without an app

You can evaluate a Codex Driver in a folder that has no app: no
`vite.config.ts` and no `nuxt.config.ts`. This is like a script that runs
`codex exec` in a temporary folder, but the Eval keeps the Driver, the
Workspace, the Skills, and the MCP servers of a real Agent Definition.

```txt
codex-eval/
  package.json
  agent.ts
  eval.ts
  mcp-server.mjs
  workspace/
    notes.md
    .agents/
      skills/
        codewords/
          SKILL.md
```

Install ViteHub and its optional Agent, Gateways, and Workspace packages at
matching versions. Use Node.js 24.15 or newer and a compatible Evalite release;
Evalite 0.x does not provide the setup entry used by the runner.

```bash [Terminal]
pnpm add -D vite-hub @vite-hub/agent @vite-hub/gateways @vite-hub/workspace \
  evalite@1.0.0-beta.16 vitest@5.1.0 @ai-sdk/mcp@2.0.103
```

Define the Agent next to the Eval:

```ts [agent.ts]
import { fileURLToPath } from 'node:url'
import { Experimental_StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { mcp, skills } from 'vite-hub/agent/capabilities'
import { cliproxy } from 'vite-hub/gateways'
import { glob } from 'vite-hub/workspace'

export default defineAgent({
  driver: codexDriver({
    gateway: cliproxy(),
    isolated: true,
    model: 'gpt-5.5',
    permissions: 'allow-edits-unattended',
  }),
  workspace: {
    sources: {
      files: { mount: '', source: glob({ include: ['**/*', '.agents/**/*'] }) },
    },
  },
  capabilities: [
    skills({ path: '.agents/skills/codewords' }),
    mcp({
      servers: {
        fixture: () => ({
          transport: new Experimental_StdioMCPTransport({
            command: process.execPath,
            args: [fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))],
          }),
        }),
      },
    }),
  ],
})
```

- `isolated: true` gives each run an empty Home. The host Codex config,
  MCP servers, plugins, and Skills do not load. Read
  [Run Codex in isolation for evals](/docs/agents/agent-drivers#run-codex-in-isolation-for-evals).
- `permissions: 'allow-edits-unattended'` lets Codex edit files and call
  tools without an approval prompt. With the default `'ask'`, the run waits
  for an approval that no one gives.
- The `glob()` Source copies the `workspace/` folder next to `agent.ts`
  into the Workspace root. Codex starts in a copy of the Workspace. Without
  an app, ViteHub does not add the `workspace/` files for you.
- Codex finds the Skill in `.agents/skills/` of its working directory.
  `skills()` checks that the Skill is there before the run starts.
- `mcp()` starts the MCP server for each run and gives its tools to Codex.

Compare the Agent with and without the MCP server:

```ts [eval.ts]
import { defineEval, textContains } from 'vite-hub/agent/eval'

export default defineEval({
  scenarios: [
    {
      name: 'reports the code words',
      input: { prompt: 'What are the code words?', timeout: 300_000 },
      scorers: [textContains('ORCHID-47'), textContains('TANGO-19')],
    },
  ],
  variants: [
    { name: 'baseline' },
    {
      name: 'no-mcp',
      capabilities: base => base.filter(capability => capability.id !== 'mcp'),
    },
  ],
})
```

Run it in the folder:

```bash [Terminal]
pnpm vitehub agent eval eval.ts --test-timeout 600000
```

- The scenario `timeout` stops a Codex run that does not end.
- `--test-timeout` gives each Eval case the time to finish. The default is
  30 seconds, which is too short for most coding tasks.
- To score a variant by its name, write a custom scorer that reads
  `observation.variant`, for example `callsTool('mcp_fixture_get_code_word')`
  for `baseline` only.

Without a Vite or Nuxt config, `vitehub agent eval` uses the default runner
options and finds the Eval files in the current folder. To set other
defaults, add a config as in [Configure the runner](#configure-the-runner).

## Configure the runner

ViteHub finds `*.eval.ts`, `*.eval.mts`, `*.eval.tsx`, and folder `eval.*`
files. In an app, `vitehub agent eval` exists only when there is at least one
Eval file.
Set defaults for every run in `vitehub({ agent: { eval } })`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    agent: {
      eval: {
        cache: true,
        maxConcurrency: 2,
        scoreThreshold: 85,
        testTimeout: 60_000,
      },
    },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      agent: {
        eval: {
          cache: true,
          maxConcurrency: 2,
          scoreThreshold: 85,
          testTimeout: 60_000,
        },
      },
    }),
    nitro(),
  ],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      agent: {
        eval: {
          cache: true,
          maxConcurrency: 2,
          scoreThreshold: 85,
          testTimeout: 60_000,
        },
      },
    }),
  ],
})
```
:::
::

For one run, use `--watch`, `--threshold <score>`, `--test-timeout <ms>`,
`--output <path>`, `--hide-table`, or `--no-cache`. A flag overrides the default.

## Score product behavior

Score what matters to your product: grounded answers, expected tool use,
refusal when evidence is missing, Capability finish effects, and changes in
usage or latency. Read usage from `observation.usage` and the final trace from
`observation.trace`.

Keep provider credentials, model, permissions, and runtime in the Agent
Definition. The Eval owns only scenarios and scores. If you copy runtime setup
into the Eval, you test a different system than your app runs.

An inline Workspace uses the Eval file's directory as its Source root, also
when `agent` is an explicit definition or an async factory. If that directory
has a `workspace/` folder, ViteHub uses it. Set `workspace.sourceRootDir` when
an imported Agent needs Sources from elsewhere. A named Workspace keeps its
registered configuration.

## Next steps

Use [Test an Agent](/docs/agents/testing) for input validation and custom Driver logic. Share tested configuration with [Agent presets and inheritance](/docs/agents/agent-presets). Keep run records with [Invocation storage](/docs/agents/invocation-storage).
