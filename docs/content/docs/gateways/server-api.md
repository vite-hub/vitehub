---
title: AI Gateways server API
description: Use a gateway as an AI SDK model, get typed data with ask(), ask Jev questions with gateway.ask() or askWithModel(), and define a custom gateway.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

A ViteHub app imports the presets, `ask`, `askWithModel()`, and `defineAiGateway()` from `vite-hub/gateways`, and `languageModel()` from `vite-hub/gateways/ai-sdk`. Other projects import the same names from `@vite-hub/gateways`. The package has no Agent, Vite, or Nitro code, so it also works in a plain Node script, a Worker, or another framework.

## Use a model with the AI SDK

`languageModel(gateway, modelId, options?)` returns an [AI SDK](https://ai-sdk.dev) model that sends its requests through the gateway:

```ts [answer.ts]
import { generateText } from 'ai'
import { openrouter } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

// Reads OPENROUTER_API_KEY when it sends the request.
const model = languageModel(openrouter(), 'google/gemini-3.8-flash')

const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })
```

It needs the AI SDK provider package of its model API. The `api` option selects the model API, and its type accepts only APIs that the gateway serves:

| `api` | Request | URL | Package |
| --- | --- | --- | --- |
| `'chat'` | OpenAI Chat Completions | `openai-compatible` | `@ai-sdk/openai-compatible`, or `@ai-sdk/openai` with `openai()` |
| `'responses'` | OpenAI Responses | `openai-compatible`, else `codex`; `zai()` uses `codex` | `@ai-sdk/openai` |
| `'messages'` | Anthropic Messages | `claude-code` | `@ai-sdk/anthropic` |

The default `api` is `'chat'` with an `openai-compatible` URL, else `'messages'` with a `claude-code` URL, else `'responses'`. So `anthropic()` uses Anthropic Messages, and `openai()` uses Chat Completions until you pass `api: 'responses'`, which OpenAI reasoning models that call tools need. `openai()` uses `@ai-sdk/openai` for both, so an OpenAI app installs only that package.

- The gateway rereads its URL, key, and headers per request, so a rotated key applies at once.
- `languageModel()` reads `process.env`, like a direct `ask()` call. Pass `fetch` for a custom implementation.
- Put `providerOptions` under the gateway name for compatible Chat (such as `{ openrouter: { ... } }`), `openai` for `openai()` Chat and Responses, and `anthropic` for Messages. Compatible Chat passes request fields to the gateway. `openai()` Chat reads native SDK options and still sends raw Chat Completions fields such as `parallel_tool_calls`. A raw field takes precedence over its SDK option.
- Chat keeps JSON mode for schema output. It adds the JSON schema to the system instructions if you supply them, or to the user message if you do not. `ask()` validates the result locally and accepts schemas with optional fields. `emulate()` sends the schema as a structured output instead.

### Fall back to another model

`fallbackModel(models, options?)` returns one AI SDK model for a list of models. It sends each request to the first model. When that model fails before it produced any output, it sends the request to the next one:

```ts [answer.ts]
import { generateText } from 'ai'
import { anthropic, openai } from 'vite-hub/gateways'
import { fallbackModel, languageModel } from 'vite-hub/gateways/ai-sdk'

const model = fallbackModel([
  languageModel(openai(), 'gpt-6.3', { api: 'responses' }),
  languageModel(anthropic(), 'claude-opus-5-5'),
], {
  onFallback: ({ error, from }) => console.warn(`No answer from ${from.modelId}.`, error),
})

const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })
```

- The error of the last model surfaces. `onFallback` gets each earlier error.
- A stream that fails after its first output keeps its error, because the caller has read part of the answer.
- A request that you aborted is not sent again.
- Each model reads only its own `providerOptions`, so one object can hold the options of all the models.
- The AI SDK retries a request on the whole list. Set `maxRetries: 0` to try each model once.

## Get typed data from a model

`ask(prompt, { model, schema })` sends one request to a model and returns the answer that your schema validated, as `[error, data]`. Use it for one structured answer, such as a summary or fields read from text. It needs the `ai` package:

```ts [server/utils/read-receipt.ts]
import { z } from 'zod'
import { ask, cliproxy } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

const Receipt = z.object({
  merchant: z.string(),
  amount: z.number().describe('Negative when money goes out.'),
  category: z.enum(['groceries', 'eatingOut', 'other']),
})

export async function readReceipt(text: string) {
  const [error, receipt] = await ask(text, {
    instructions: 'Read one bank transaction. Use only facts from the text.',
    model: languageModel(cliproxy(), 'claude-opus-5-5'),
    schema: Receipt,
  })
  if (error) throw error
  return receipt // { merchant: string, amount: number, category: 'groceries' | 'eatingOut' | 'other' }
}
```

| Option | Description |
| --- | --- |
| `model` | An AI SDK model, such as `languageModel(gateway, modelId)` for any gateway, or an AI SDK gateway model ID. |
| `schema` | A [Standard Schema](https://standardschema.dev) that converts to JSON Schema: Zod 4, ArkType, or Valibot wrapped with `toStandardJsonSchema()` from `@valibot/to-json-schema`. Without `schema`, `data` is the answer text. |
| `instructions` | System instructions. |
| `signal` | Cancels the request. |
| `onUsage` | Gets the `model`, `provider`, and token `usage` of the request. |

`error` is [`GATEWAYS_ASK_MODEL_FAILED`](/docs/gateways/diagnostics/gateways_ask_model_failed) when the request fails, and [`GATEWAYS_ASK_OUTPUT_INVALID`](/docs/gateways/diagnostics/gateways_ask_output_invalid) when the answer is not JSON that the schema accepts, or has no text. A setup error, such as a missing key or a schema without JSON Schema, throws. The AI SDK retries a failed request two times.

Leave out `schema` to get text, such as a summary:

```ts [server/utils/summarize-run.ts]
import { ask, cliproxy } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

export async function summarizeRun(log: string) {
  const [error, summary] = await ask(log, {
    instructions: 'Summarize this eval run in three sentences.',
    model: languageModel(cliproxy(), 'claude-opus-5-5'),
  })
  if (error) throw error
  return summary // string
}
```

`ask()` sends one request and calls no tools. Use an [Agent](/docs/agents) when the model must call tools, keep a conversation, or run in the background.

## Ask questions

`gateway.ask(state, questions, options?)` sends typed questions to [TypeSafe Jev](https://typesafe.ai). Only `vercel()`, `typesafe()`, and `cloudflare()` have it. It needs `advocaat`, the TypeSafe client.

Pick the builder by the answer that you want. The answer types come from the questions.

| You want | Write | You get |
| --- | --- | --- |
| Yes or no | `ask.if(instructions, { threshold? })` | `boolean`. `true` when the probability of yes is above `threshold`. The default is `0.5`. |
| The probability of yes | `ask.chance(instructions, { true?, false? })` | `{ chance }`, from `0` to `1`. |
| One label | `ask.switch(instructions, criteria)` | The label, such as `'groceries'`. |
| One label, with how sure the model is | `ask.choice(instructions, criteria)` | `{ choice, confidence, probabilities }`. |
| A rating on an ordered scale | `ask.score(instructions, levels)` | `{ score, ratio, confidence, legend, probabilities }`, for 2 to 10 levels. |
| The same question for each item of a list | `ask.each(items, { key, question })` | One question for each item, under the key that `key(item)` returns. Pass the map to `gateway.ask()`, or spread it into your questions. |

For `ask.switch()` and `ask.choice()`, `criteria` maps labels to descriptions, or is a list of 2 to 255 labels.

```ts [label.ts]
import { ask, typesafe } from 'vite-hub/gateways'

// Reads TYPESAFE_API_KEY.
const gateway = typesafe()

const [error, answers] = await gateway.ask('MERCADONA 23.10 -34.90 EUR', {
  category: ask.choice('Which category fits this bank transaction?', {
    groceries: 'Food and household shopping.',
    eatingOut: 'Restaurants and cafes.',
  }),
  recurring: ask.if('Is it a recurring payment?'),
})
if (error) throw error

answers.category.choice // 'groceries' | 'eatingOut'
answers.category.confidence // 0 to 1
answers.recurring // boolean
```

`gateway.ask()` returns `[error, answers]`. A rejected key returns [`GATEWAYS_R0008`](/docs/gateways/limits-and-errors#gateways_r0008), and a provider that still fails after the retries returns [`GATEWAYS_R0009`](/docs/gateways/limits-and-errors#gateways_r0009). In a route, `return toResponse(error)` from `vite-hub/runtime` answers 503 or 502. A missing key or a question that the `ask` builders did not make throws.

`options` takes `signal` to cancel the requests, and `onUsage`, which gets the `model`, `provider`, and token `usage` of each request. [Limits](/docs/gateways/limits-and-errors#limits) gives the size limit and the retries.

### Ask with any model

`askWithModel(model)` answers the same questions with any [AI SDK](https://ai-sdk.dev) model, in one structured output request. Use it where a gateway with `ask()` goes. It needs the `ai` package:

```ts [label.ts]
import { ask, askWithModel } from 'vite-hub/gateways'
import { openai } from '@ai-sdk/openai'

const [error, answers] = await askWithModel(openai('gpt-5.1-mini')).ask('MERCADONA 23.10 -34.90 EUR', {
  category: ask.choice('Which category fits this bank transaction?', ['groceries', 'eatingOut']),
})
if (error) throw error // GATEWAYS_ASK_MODEL_FAILED when the model request fails
```

A chat model gives one answer and how sure it is. `probabilities` put that number on the answer and share the rest between the other options. Jev gives a real probability for every option, so prefer it when you compare or rank options.

### Test without a key

`scriptedAsk(script)` from `vite-hub/gateways/testing` returns a `gateway` whose `ask()` answers each question with `script(key, question, state)`, and the `calls` that it received. Build the answers with `answers`, so they pass the same checks as a Jev answer:

```ts [label.test.ts]
import { ask } from 'vite-hub/gateways'
import { answers, scriptedAsk } from 'vite-hub/gateways/testing'

const { gateway, calls } = scriptedAsk((key, question) => key === 'category' ? answers.choice(question, 'groceries', 0.9) : answers.first(question))

const [, result] = await gateway.ask('MERCADONA 23.10 -34.90 EUR', {
  category: ask.choice('Which category fits this bank transaction?', ['groceries', 'eatingOut']),
})
result?.category.choice // 'groceries'
calls[0]?.state // 'MERCADONA 23.10 -34.90 EUR'
```

| Helper | Answer |
| --- | --- |
| `answers.choice(question, label, probability?)` | `label` gets `probability` (default `1`), and the other labels share the rest. The chosen label must tie for or have the highest probability. |
| `answers.score(question, level, probability?)` | `level` gets `probability` (default `1`), with the `score`, `ratio`, and `legend` that Jev returns. |
| `answers.chance(probability)` | `{ chance }`. |
| `answers.first(question)` | The first label, level `0`, or yes. |

`ask()` calls `onUsage` with `provider: 'scripted'` and the `usage` option, zero by default. Pass `{ error: 'GATEWAYS_R0008' }` or `{ error: 'GATEWAYS_R0009' }` to return a rejected key or a failing provider instead, with the same public message as a real gateway.

## Custom gateways

`defineAiGateway()` covers an endpoint without a preset. It routes model requests, has no `ask()`, and its type lists the `baseURL` keys, so Driver and `languageModel()` types accept it only where it fits:

```ts [server/gateways.ts]
import { defineAiGateway } from 'vite-hub/gateways'

// Codex through Cloudflare AI Gateway's OpenAI endpoint.
export const codexThroughCloudflare = defineAiGateway({
  name: 'cloudflare-openai',
  baseURL: {
    codex: () => `https://gateway.ai.cloudflare.com/v1/${process.env.CLOUDFLARE_ACCOUNT_ID}/${process.env.CLOUDFLARE_AI_GATEWAY_ID}/openai`,
  },
  apiKeyEnv: ['OPENAI_API_KEY'],
  headers: { 'cf-aig-authorization': () => `Bearer ${process.env.CLOUDFLARE_AI_GATEWAY_TOKEN}` },
})
```

| Option | Description |
| --- | --- |
| `name` | Shown in inspection and diagnostics. |
| `baseURL` | One URL per model API: `codex` (OpenAI Responses at `<url>/responses`, for the Codex Driver), `claude-code` (Anthropic Messages at `<url>/v1/messages`, for the Claude Code Driver and `api: 'messages'`), `gemini` (the Gemini API, for Gemini CLI and Antigravity), and `openai-compatible` (Chat Completions at `<url>/chat/completions` and Responses at `<url>/responses`, for AI SDK models). A function runs per request. |
| `apiKey` | A string, a sealed value, or a function. |
| `apiKeyEnv` | Host variables that supply the key, in order. |
| `auth` | `'bearer'` (default) sends `Authorization: Bearer <key>`. `'x-api-key'` sends `x-api-key: <key>`. The `gemini` route always sends `x-goog-api-key: <key>`. |
| `headers` | Extra headers. Each value is a secret, like `apiKey`. |

For Antigravity, a custom `gemini` gateway must accept `POST <url>/v1beta/models/<model>:streamGenerateContent?alt=sse` and return a Gemini server-sent event stream. Implementing `:generateContent` alone is not enough.

## Other exports

| Export | Description |
| --- | --- |
| `cloudflareAccess()` | Headers for a gateway behind Cloudflare Access. See [Presets](/docs/gateways/configure#presets). |
| `aiGatewayEnv` | The variables that each preset reads. |
| `aiGatewayHarnessRoute(gateway, harness)` | Looks up a route key for the specified configuration, skipping SDK-only presets. Does not verify CLI compatibility. See [Gemini CLI](/docs/gateways/configure#gemini-cli). |
| `aiGatewayHarnessRoutes` | Route keys for `claude-code`, `codex`, and `gemini`, plus Chat Completions configurations for `kimi`, `opencode`, and `pi`. |
| `chatgpt({ connection? })` | A gateway without a key for a Codex Driver or a model-backed Driver. It uses the `chatgpt` Connection by default. See [ChatGPT plan usage](/docs/connections/chatgpt). |
