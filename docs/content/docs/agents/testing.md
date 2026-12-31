---
title: Test an Agent
description: Check an Agent with unit tests, Evals, and a local run before you deploy.
navigation.title: Test an Agent
navigation.order: 51
navigation.group: Operate
icon: i-lucide-test-tube
navigation.kind: Guide
---

Each check below uses the same Agent Definition but answers a different
question. Use a `runAgent()` test for your own logic, an
[Eval](/docs/agents/evals) for model behavior, and `vitehub agent dev` for the
host.

| Check | What it proves | What it does not prove |
| --- | --- | --- |
| `runAgent()` test | Input validation, interception, custom `run` logic, and results. | Model quality, provider credentials, or host routes. |
| `emulateModels()` test | The model Driver sends real HTTP requests, calls tools, and reads tool results, with no AI key. | Model quality or the answers of a real provider. |
| Agent Eval | A repeatable answer, tool choice, refusal, or usage limit. | Workflow recovery, provider startup on the deployed host, or deployment wiring. |
| `agent dev` smoke test | Discovery, the route, host runtime, and one real Invocation. | Behavior across many prompts. |
| Provider status | The provider executable and authentication path (local credentials or a gateway) are ready. | A successful Agent turn or tool result. |

Test at the smallest boundary that can fail. Do not replace the Agent's
Capabilities or Workspace in an Eval, or you test a different setup than your
app runs.

## Test application-owned logic

Use a custom `run` Driver when the application owns the operation.
`runAgent()` returns `[error, result]`, which makes a small unit test
independent of a Vite server and model credentials.

```ts [server/agents/greeting.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  runtime: false,
  driver: {
    run({ prompt }) {
      const name = typeof prompt === 'string' ? prompt : 'friend'
      return { text: `Hello, ${name}!` }
    },
  },
})
```

```ts [server/agents/greeting.test.ts]
import { describe, expect, it } from 'vitest'
import { runAgent } from 'vite-hub/agent'
import greeting from './greeting'

describe('greeting Agent', () => {
  it('returns the name from the prompt', async () => {
    const [error, result] = await runAgent(greeting, { prompt: 'Ada' })

    expect(error).toBeUndefined()
    expect(result?.text).toBe('Hello, Ada!')
  })
})
```

For an input schema or an `intercept` handler, add one test for valid input
and one for rejection. A schema failure returns `AGENT_RUN_FAILED` with the
validation error as `error.cause`, and the Driver does not run. An interception result finishes the Invocation before the
Driver runs. See [Accept structured data](/docs/agents/agent-definitions#accept-structured-data)
and [Finish before the Driver](/docs/agents/agent-definitions#finish-before-the-driver).

Pass `{ runtimeContext }` as the third argument to `runAgent()` when the
behavior depends on a host Runtime Context, request metadata, or a stream's
background lifetime. Fake network and storage at your app's boundary. Do not
fake the Capability lifecycle when you test Capability setup or cleanup.

## Run the model Driver without an AI key

`emulateModels()` starts the [AI emulator](https://emulate.dev/docs/ai) in the
test process. The emulator answers model requests from rules that you write,
not from a model. Your Agent sends real OpenAI or Anthropic HTTP requests, so
the test covers the Driver, the gateway, and the tool loop.

Install the emulator packages and the OpenAI provider used by this example:

```bash pm
pnpm add -D @emulators/core@0.14.0 @emulators/ai@0.14.0 @ai-sdk/openai@^4
```

The Agent keeps its model. `emulateModels()` sets `VITEHUB_MODELS=emulate`, so
ViteHub sends the requests of a model ID or a `languageModel()` model to the
emulator, and reads no AI key. Read
[Run on the AI emulator](/docs/agents/agent-drivers#run-on-the-ai-emulator).

```ts [server/agents/weather.ts]
import { jsonSchema, tool } from 'ai'
import { defineAgent, defineCapability } from 'vite-hub/agent'

export default defineAgent({
  runtime: false,
  driver: { model: 'openai/gpt-5.1' },
  capabilities: [defineCapability({
    id: 'weather',
    tools: () => ({
      getWeather: tool({
        description: 'Get the weather of a city.',
        inputSchema: jsonSchema<{ city: string }>({ type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false }),
        execute: async ({ city }) => ({ city, celsius: 20 }),
      }),
    }),
  })],
})
```

To check only that a tool ran, use `emulateModels({ strict: false })` with no
rules and name the tool in the prompt, such as `'Use getWeather.'`. The emulator
calls the tool that the prompt names, with arguments from its input schema. See
[Call a tool](/docs/agents/no-ai-key#call-a-tool).

Write one rule for the tool call and one rule for the turn after the tool
result:

```ts [server/agents/weather.test.ts]
import { expect, it } from 'vitest'
import { runAgent } from 'vite-hub/agent'
import { emulateModels } from '@vite-hub/agent/test/emulate-models'
import weather from './weather'

it('calls the weather tool and answers from its result', async () => {
  await using ai = await emulateModels({
    rules: [
      {
        id: 'weather-call',
        match: { textContains: 'weather', hasToolResult: false },
        reply: [{ type: 'tool_call', name: 'getWeather', arguments: { city: 'Paris' } }],
      },
      {
        id: 'weather-answer',
        match: { hasToolResult: true },
        reply: [{ type: 'text', text: 'It is 20 C in Paris.' }],
      },
    ],
  })

  const [error, result] = await runAgent(weather, { prompt: 'What is the weather in Paris?' })

  expect(error).toBeUndefined()
  expect(result?.text).toBe('It is 20 C in Paris.')
  const calls = await ai.calls()
  expect(calls.map(call => call.matched?.id)).toEqual(['weather-call', 'weather-answer'])
})
```

- `await using` closes the emulator at the end of the test. It also restores
  `VITEHUB_EMULATE_URL` and `VITEHUB_MODELS`.
- Strict mode is on. A request that no rule matches fails, and
  `error.cause` contains the missing rule as YAML. Copy it into `rules`.
- `ai.calls()` lists each request and the rule that answered it.
  `ai.rules()` shows the rules and the `times` budget that each rule has left.
- `ai.setRules(rules)` replaces the rules. `ai.reset()` restores the first
  rules and clears the calls.
- Each scope gets a free loopback port. Routing uses the test worker's
  environment, so `emulateModels()` rejects overlapping scopes in one worker.

Use `MockLanguageModelV3` from `ai/test` when you only need a fast in-memory
mock for logic in your own code. Use `emulateModels()` for the HTTP request, the
gateway, and the tool loop. Use an [Eval](/docs/agents/evals) for model
quality; an Eval on the emulator scores your rules, not a model.

## Score model behavior with an Eval

An [Eval](/docs/agents/evals) runs a real Agent Definition inline from a
`*.eval.ts` file with `pnpm vitehub agent eval <file>`. Keep credentials and the
model in the Agent file, and put scenarios and scorers in the Eval.

Use a custom scorer when the rule is not a string match, and keep it to one
observation. A scenario can read the normalized `observation`, response text,
tool calls, Capability extensions, trace, and usage. Add
`staysUnderTokenBudget()` for token use regressions.

For a provider-backed Agent, the inline Eval starts the provider executable in
the Eval environment and can show local launch failures. It does not prove
provider startup on the deployed host, Workflow scheduling, durable recovery,
or Channel delivery. Test those separately.

Use `variants` to compare a model or instruction change on the same scenarios.
For changes to Capabilities, Workspace context, custom `run`, or host
settings, use a separate Agent Definition.

## Run a local smoke test

After you add or move an Agent file, start `pnpm vite dev` and run a smoke test,
inspect the resolved Definition (without running the Driver), or test a
Capability CLI directly:

```bash
pnpm vitehub agent dev --agent support --prompt 'Summarize the support policy.'
pnpm vitehub agent get support --json
pnpm vitehub agent dev --agent support --cli inventory -- items list --json
```

`agent dev` checks discovery, the dev route, input preparation, Capability
setup, the Driver, and streamed output together. To run it without an AI key,
set `agent.models.emulate` (see [Run Agents with no AI key](/docs/agents/no-ai-key)).
`--timeout <milliseconds>` sets the stream inactivity timeout between events
(not a full-Invocation deadline), or the wall-clock command deadline with
`--cli` or a direct Workspace command.

`agent get` prints the resolved Driver, Capabilities, Workspace Sources,
instructions, warnings, and metadata; see the
[CLI reference](/docs/cli/agents#inspect-an-agent-definition) for route and auth
needs. `--cli` runs the command directly without testing model tool choice, so
keep an Eval for tool choice.

## Check provider readiness

Provider-backed Agents need a provider executable and an authentication path
(local credentials or a `gateway`). `vitehub agent get` does not call the
provider. Call `status.get` on the Console endpoint to run `agent.status()`
without starting an Agent turn:

```bash
curl -X POST \
  -H 'Content-Type: application/json' -H 'x-vitehub-console: 1' \
  --data '{"agent":"support"}' \
  'http://localhost:5173/_vitehub/rpc/status.get'
```

The dev server accepts unsigned calls when `console` is unset or
`{ auth: false }`; deployed apps require
[signed requests](/docs/console/signed-requests) (`--url` and
`VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`). See
[Provider status](/docs/agents/provider-status) for response fields and caching.

After readiness passes, run a short real provider smoke test with tight
permissions. Status can be `unknown` when the provider shows no quota evidence,
which does not prove a turn will fail.

## Verify failures at the right layer

Fix the first layer that fails:

1. `agent get` fails: fix discovery or Definition configuration.
2. `agent dev` cannot start: check the host route, authentication path,
   requirements, and Capability requirements.
3. The Invocation starts but behaves wrong: add or update an Eval.
4. You cannot inspect or resume a completed Invocation: test the journal or
   Workflow on the target host.

Keep the command and its result with the change. If the change affects
discovery, a route, a provider, or persistence, a passing unit test does not
replace a host smoke test.
