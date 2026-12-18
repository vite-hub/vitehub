# @vite-hub/gateways

An AI gateway is one object that knows where AI requests go and how to sign them. A gateway has three capabilities:

- **Driver routes.** It routes Codex and Claude Code model requests, for example through Vercel AI Gateway or CLIProxyAPI.
- **AI SDK models.** `languageModel(gateway, modelId)` from `@vite-hub/gateways/ai-sdk` returns an [AI SDK](https://ai-sdk.dev) model that sends its requests through the gateway.
- **`gateway.ask()`.** It answers typed [TypeSafe Jev](https://typesafe.ai) questions, such as "which category fits this transaction". Only gateways that can reach Jev have `ask()`.

`ask(prompt, { model, schema })` sends one model request and returns typed data that a schema checked. Without `schema`, it returns the answer text.

The package has no Agent, Vite, or Nitro code. It works in a plain Node script, a Worker, or another framework, and its only dependency is `nostics`. ViteHub applications import it as `vite-hub/gateways`. User docs: [AI Gateways](https://vitehub.dev/docs/gateways).

## Install

`languageModel()`, `ask()`, and `gateway.ask()` load optional peer dependencies only when you use them. `gateway.ask()` needs `advocaat`, the TypeSafe client. `languageModel()` needs the AI SDK provider package of its model API, usually `@ai-sdk/openai-compatible` (`@ai-sdk/openai` with `openai()`), and `ask(prompt, { model, schema })` needs `ai`:

```sh
pnpm add @vite-hub/gateways advocaat
pnpm add @vite-hub/gateways ai @ai-sdk/openai-compatible
```

## Use a model with the AI SDK

```ts
import { generateText } from 'ai'
import { openrouter } from '@vite-hub/gateways'
import { languageModel } from '@vite-hub/gateways/ai-sdk'

// Reads OPENROUTER_API_KEY when it sends the request.
const model = languageModel(openrouter(), 'google/gemini-3.8-flash')

const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })
```

Change the preset to change the provider. The model ID is the ID that the gateway uses. The `api` option selects the model API, and the type accepts only the APIs that the gateway serves:

| `api` | Request | URL | Package |
| --- | --- | --- | --- |
| `'chat'` | OpenAI Chat Completions | `openai-compatible` | `@ai-sdk/openai-compatible`, or `@ai-sdk/openai` with `openai()` |
| `'responses'` | OpenAI Responses | `openai-compatible`, else `codex`; `zai()` uses `codex` | `@ai-sdk/openai` |
| `'messages'` | Anthropic Messages | `claude-code` | `@ai-sdk/anthropic` |

The default is `'chat'` when the gateway has an `openai-compatible` URL, else `'messages'`, else `'responses'`. Use `api: 'responses'` for OpenAI reasoning models that call tools. The gateway resolves its URL, key, and headers for each request from the values that you passed or from `process.env`. Pass `fetch` to use a custom fetch implementation.

Put `providerOptions` under the gateway name for compatible Chat (such as `{ openrouter: { ... } }`), `openai` for `openai()` Chat and Responses, and `anthropic` for Messages. Compatible Chat passes request fields to the gateway. `openai()` Chat reads native SDK options and still sends raw Chat Completions fields such as `parallel_tool_calls`. A raw field takes precedence over its SDK option.

Chat keeps JSON mode for schema output. It adds the JSON schema to the system instructions if you supply them, or to the user message if you do not. `ask()` validates the result locally and accepts schemas with optional fields. `emulate()` sends the schema as a structured output instead.

`fallbackModel(models)` from `@vite-hub/gateways/ai-sdk` returns one AI SDK model for a list of models. When a model fails before it produced any output, the request goes to the next one, and the error of the last model surfaces. See [Fall back to another model](https://vitehub.dev/docs/gateways/server-api#fall-back-to-another-model).

## Get typed data from one call

`ask(prompt, { model, schema })` sends one request to an AI SDK model and returns the answer that the schema validated, as `[error, data]`. It needs the `ai` package. Use `languageModel(gateway, modelId)` to send it through any gateway:

```ts
import { z } from 'zod'
import { ask, openrouter } from '@vite-hub/gateways'
import { languageModel } from '@vite-hub/gateways/ai-sdk'

const [error, receipt] = await ask('MERCADONA 23.10 -34.90 EUR', {
  model: languageModel(openrouter(), 'google/gemini-3.8-flash'),
  schema: z.object({ merchant: z.string(), amount: z.number() }),
})
if (error) throw error

receipt.merchant // string
```

`schema` is a [Standard Schema](https://standardschema.dev) that converts to JSON Schema: Zod 4, ArkType, or Valibot wrapped with `toStandardJsonSchema()` from `@valibot/to-json-schema`. Leave out `schema` to get the answer as a string: `const [error, summary] = await ask(log, { model })`. Options: `instructions` (system instructions), `signal`, and `onUsage`. `error` is `GATEWAYS_ASK_MODEL_FAILED` when the request fails and `GATEWAYS_ASK_OUTPUT_INVALID` when the answer does not match the schema or has no text. Setup errors, such as a missing key or a schema without JSON Schema, throw. Use an Agent when the model must call tools or keep a conversation.

## Ask your first question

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

```ts
import { ask, typesafe } from '@vite-hub/gateways'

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

`gateway.ask(state, questions, { signal, onUsage })` sends the questions in sequential bounded requests. The shared state plus each question must fit below 30,000 bytes. It retries up to two times when the provider answers 408, 429, 500, 502, 503, or 504, or when the network fails. `onUsage` receives the `model`, `provider`, and token `usage` of each request. It returns `[error, answers]`: a rejected key returns `GATEWAYS_R0008` and a provider that still fails returns `GATEWAYS_R0009`. A missing key or a question that the `ask` builders did not make throws.

### Ask with any model

`askWithModel(model)` answers the same questions with any [AI SDK](https://ai-sdk.dev) model, in one structured output request. Use it where a gateway with `ask()` goes. It needs the `ai` package:

```ts [label.ts]
import { ask, askWithModel } from '@vite-hub/gateways'
import { openai } from '@ai-sdk/openai'

const [error, answers] = await askWithModel(openai('gpt-5.1-mini')).ask('MERCADONA 23.10 -34.90 EUR', {
  category: ask.choice('Which category fits this bank transaction?', ['groceries', 'eatingOut']),
})
if (error) throw error // GATEWAYS_ASK_MODEL_FAILED when the model request fails
```

A chat model gives one answer and how sure it is. `probabilities` put that number on the answer and share the rest between the other options. Jev gives a real probability for every option, so prefer it when you compare or rank options.

### Test without a key

`scriptedAsk(script)` from `@vite-hub/gateways/testing` returns a `gateway` whose `ask()` answers each question with `script(key, question, state)`, and the `calls` that it received. `answers.choice()`, `answers.score()`, `answers.chance()`, and `answers.first()` build answers that pass the same checks as a Jev answer:

```ts [label.test.ts]
import { ask } from '@vite-hub/gateways'
import { answers, scriptedAsk } from '@vite-hub/gateways/testing'

const { gateway, calls } = scriptedAsk((key, question) => key === 'category' ? answers.choice(question, 'groceries', 0.9) : answers.first(question))
const [, result] = await gateway.ask('MERCADONA 23.10 -34.90 EUR', {
  category: ask.choice('Which category fits this bank transaction?', ['groceries', 'eatingOut']),
})
result?.category.choice // 'groceries'
```

`ask()` calls `onUsage` with `provider: 'scripted'` and the `usage` option. `{ error: 'GATEWAYS_R0008' }` or `{ error: 'GATEWAYS_R0009' }` returns a rejected key or a failing provider instead.

## Presets

| Preset | Codex | Claude Code | Gemini | OpenAI-compatible | `ask()` | Variables |
| --- | --- | --- | --- | --- | --- | --- |
| `vercel()` | `https://ai-gateway.vercel.sh/codex/v1` | `https://ai-gateway.vercel.sh/claude-code` | | `https://ai-gateway.vercel.sh/v1` | `typesafe-ai/jev` at `https://ai-gateway.vercel.sh/v4/ai` | `AI_GATEWAY_API_KEY`, then `VERCEL_OIDC_TOKEN` |
| `cloudflare()` | | | | `.../<account>/<gateway>/compat` | `jev-latest` through a [custom provider](#typesafe-through-cloudflare-ai-gateway) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_GATEWAY_ID`, `CLOUDFLARE_AI_GATEWAY_TOKEN`, `CLOUDFLARE_AI_GATEWAY_API_KEY`, `TYPESAFE_API_KEY`, `CLOUDFLARE_AI_GATEWAY_SLUG` (see [Cloudflare AI Gateway](#cloudflare-ai-gateway)) |
| `openrouter()` | `https://openrouter.ai/api/v1` | `https://openrouter.ai/api` | | `https://openrouter.ai/api/v1` | | `OPENROUTER_API_KEY` |
| `litellm()` | `<url>/v1` | `<url>` | `<url>` | `<url>/v1` | | `LITELLM_URL`, `LITELLM_API_KEY` |
| `cliproxy()` | `<url>/v1` | `<url>` | `<url>` | `<url>/v1` | | `CLIPROXY_URL`, `CLIPROXY_API_KEY` |
| `ollama()` | `<url>/v1` | `<url>` | | `<url>/v1` | | `OLLAMA_URL` (default `http://localhost:11434`), `OLLAMA_API_KEY` (default `ollama`) |
| `emulate()` | | `<url>` (AI SDK `messages` only) | | `<url>/v1` | | `VITEHUB_EMULATE_URL` (default `http://localhost:4014`). No key. |
| `google()` | | | `https://generativelanguage.googleapis.com` | `https://generativelanguage.googleapis.com/v1beta/openai` (`api: 'chat'` only) | | `GEMINI_API_KEY` |
| `moonshot()` | `https://api.moonshot.ai/v1` | `https://api.moonshot.ai/anthropic` | | `https://api.moonshot.ai/v1` | | `MOONSHOT_API_KEY`, then `KIMI_API_KEY` |
| `zai()` | `https://api.z.ai/api/v1` | `https://api.z.ai/api/anthropic` | | `https://api.z.ai/api/paas/v4` (`api: 'responses'` uses the Codex URL) | | `ZAI_API_KEY` |
| `deepseek()` | `https://api.deepseek.com` | `https://api.deepseek.com/anthropic` | | `https://api.deepseek.com` | | `DEEPSEEK_API_KEY` |
| `minimax()` | `https://api.minimax.io/v1` | `https://api.minimax.io/anthropic` | | `https://api.minimax.io/v1` | | `MINIMAX_API_KEY` |
| `alibaba()` | `<workspace>/compatible-mode/v1`, only with `workspaceId` | `<domain>/apps/anthropic` | | `<domain>/compatible-mode/v1` (`api: 'responses'` only with `workspaceId`) | | `DASHSCOPE_API_KEY` |
| `openai()` | `https://api.openai.com/v1` | | | `https://api.openai.com/v1` | | `OPENAI_API_KEY` |
| `chatgpt()` | `https://api.openai.com/v1` through a ChatGPT Connection | | | | | None |
| `anthropic()` | | `https://api.anthropic.com` | | | | `ANTHROPIC_API_KEY` |
| `typesafe()` | | | | | `jev-latest` at `https://api.typesafe.ai` | `TYPESAFE_API_KEY`, `TYPESAFE_DEFAULT_MODEL` |

The type of a preset lists the model APIs that it serves: `AiGateway<{ routes: "codex" }>` accepts only gateways with a Codex URL, so a ViteHub Codex Driver with `anthropic()` and `languageModel(typesafe(), ...)` are type errors. `vercel()`, `typesafe()`, and `cloudflare()` return `AiGateway<{ ask: true }>`. `chatgpt()` returns a `ChatGPTGateway` descriptor for the Agent runtime. The other presets have no `ask()`, so `ask()` on them is a type error. CLIProxyAPI, LiteLLM, Ollama, the AI emulator, OpenRouter, OpenAI, Anthropic, and the Cloudflare OpenAI-compatible endpoint forward model APIs only, not TypeSafe's `/v1/systemone`.

The `gemini` route serves the Gemini CLI, which reads `GOOGLE_GEMINI_BASE_URL` and `GEMINI_API_KEY` and sends the key in `x-goog-api-key`. `aiGatewayHarnessRoute(gateway, harness)` checks for the route key for Claude Code, Codex, or Gemini CLI, or for Kimi Code, OpenCode, and Pi configured for Chat Completions. Antigravity, Cursor, Grok, Kiro, FX, Muse, and a generic ACP agent sign in to their own service, so it finds no route for them. It skips SDK-only presets and does not check alternate protocols or verify CLI compatibility.

`moonshot()`, `zai()`, and `minimax()` take `region: 'china'` for a key from the China platform. `zai({ codingPlan: true })` uses the GLM Coding Plan endpoint. `alibaba({ region, workspaceId })` selects the Model Studio region and, with `workspaceId`, the workspace domain, which also serves Codex. See [Model providers](https://vitehub.dev/docs/gateways/configure#model-providers).

`cloudflareAccess()` returns the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers for a gateway behind Cloudflare Access, from `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Pass it as `headers`, for example `cliproxy({ headers: cloudflareAccess() })`.

`aiGatewayEnv` lists the variables that each preset reads.

## Credentials

`chatgpt({ connection?: string })` is a credential-free descriptor for a ViteHub Codex Driver or a model-backed Driver (`driver: { model, gateway: chatgpt() }`). It defaults to the `chatgpt` Connection. The Agent runtime applies the Connection's read policy and resolves a fresh plan token. This descriptor has no `apiKey` callback or `ask()` method. Configure `chatgpt({ appName })` from `@vite-hub/connections/chatgpt` on the Connection and sign in with `vitehub connections connect chatgpt`. See [ChatGPT plan usage](https://vitehub.dev/docs/connections/chatgpt).

A preset reads each value that you do not pass when it sends a request. Direct `gateway.ask()` calls, including imports from `vite-hub/gateways`, read `process.env`: `VITEHUB_<PRESET>_<FIELD>` first, such as `VITEHUB_TYPESAFE_API_KEY`, then the vendor variable in the table. Provider Drivers and ask Drivers supply Server Env, with the Cloudflare bindings of the request. `languageModel()` reads `process.env`, also in an AI SDK model Driver. For a direct call with provider-backed Server Env or request bindings, load the values in your application and pass them to the preset.

Vercel keeps its credentials in separate Server Env fields: `vercel.apiKey` reads `AI_GATEWAY_API_KEY`, and `vercel.oidcToken` reads `VERCEL_OIDC_TOKEN`. The API key takes precedence; a token uses OIDC authentication even when an Env provider supplies it. A deployed Vercel Function or Daemon needs neither variable: without them, `vercel()` uses the OIDC token that Vercel gives each request or Daemon.

A value that you pass replaces its variable. Pass the values when the application stores the credentials, for example one key for each tenant:

```ts fragment
import { cloudflare, typesafe, vercel } from '@vite-hub/gateways'

typesafe({ apiKey: tenant.typesafeKey })
vercel({ apiKey: tenant.aiGatewayKey })
cloudflare({ accountId, gatewayId, token: tenant.gatewayToken, typesafeApiKey: tenant.typesafeKey, slug })
```

An `apiKey` or header value can also be a function that returns the value for each request. `undefined` fails the request; it does not fall back to the variable. `cloudflare()` reads two keys, `typesafeApiKey` for `ask()` and an optional `providerApiKey` for models. `typesafe()`, `vercel()`, and `cloudflare()` also take `model` and `fetch` for `ask()`.

### Several API keys

A gateway preset takes a list of keys in `apiKey`, for example when each key has its own spend limit:

```ts fragment
import { anthropic } from '@vite-hub/gateways'

const keys = (['apiKey1', 'apiKey2', 'apiKey3'] as const).map(name => () => useServerEnv().anthropic[name])
anthropic({ apiKey: keys })
```

Each Agent Invocation uses the next key in round-robin order and keeps it for its whole provider session. A key that resolves to `undefined` or an empty string is skipped. When no key resolves, the request fails like a missing key.

When a provider Driver fails with `PROVIDER_QUOTA_EXHAUSTED`, `PROVIDER_AUTHENTICATION_FAILED`, or a rate limit before it produced any output or tool call, the key rests until the reset time of the error, or one hour. The Invocation then runs once more on the next key. After output or a tool call, the error surfaces as for one key. The rest state lives in memory, in each process.

`languageModel()` uses the next key for each model request. When the provider answers 401, 403, or 429, the key rests until the `retry-after` time of the response, or one hour, and the request runs once more on the next key. A Driver and a model that share one gateway object share the rest state.

The usage record of an Invocation names its key in `credentialSource.label`, as `<preset>#<position>`, such as `anthropic#2`. The position is 1-based in your list, and the label never holds the secret. A list does not balance spend: use the spend limit of each key in the provider's console as the budget.

## AI emulator

`emulate()` sends model requests to the [AI emulator](https://emulate.dev/docs/ai) (`@emulators/ai`). The emulator answers from rules that you write, not from a model, so the same request gets the same answer each time. Use it in dev and tests. It needs no AI key.

Start the emulator:

```sh
npx emulate@0.14.0 start --service ai --port 4014
```

Then use it like any other gateway:

```ts [answer.ts]
import { generateText } from 'ai'
import { emulate } from '@vite-hub/gateways'
import { languageModel } from '@vite-hub/gateways/ai-sdk'

// Reads VITEHUB_EMULATE_URL, else uses http://localhost:4014.
const model = languageModel(emulate(), 'gpt-5.1', { api: 'responses' })

const { text } = await generateText({ model, prompt: 'Hello' })
```

- `emulate()` serves AI SDK models with `api: 'chat'`, `'responses'`, and `'messages'`. The emulator accepts any model ID.
- Without a matching rule, the emulator returns a default reply. For `Output.object()` and `generateObject()`, that reply follows your schema on all three APIs.
- It reads no credentials. It sends the key `emulate`, because the AI SDK providers need a key.
- `emulate({ url })` replaces `VITEHUB_EMULATE_URL`.
- In a test, start the emulator in the test process with `createEmulator({ service: 'ai', port: 0, seed: { ai: { strict: true, rules } } })` from the `emulate` package, and pass its `url`. With `strict: true`, a request that no rule matches fails with a 400 that shows the missing rule.
- `GET <url>/_ai/calls` lists each request and the rule that answered it.
- The emulator rejects hosted tools, such as web search.
- It does not serve the CLI Drivers. It has no Codex URL, so `codexDriver({ gateway: emulate() })` is a type error, because the emulator rejects the `custom` tools that the Codex CLI sends. To run a Codex Agent without tools on the emulator, set `VITEHUB_MODELS=emulate`, and ViteHub sets up Codex for it. Read [Run on the AI emulator](https://vitehub.dev/docs/agents/agent-drivers#run-on-the-ai-emulator). Claude Code cannot use it either, because the emulator rejects its `system` turns. Its URL is there only for AI SDK `messages` models.

## Cloudflare federated credentials

On Cloudflare Workers, `anthropic({ binding: "CLAUDE" })` and `openai({ binding: "OPENAI" })` send AI SDK model requests through a [`federated_credentials` binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/federated-credentials/) of your Wrangler config. Cloudflare authenticates each request, so the Worker holds no API key. The binding exists only in a deployed Worker and serves no Driver. A missing binding fails with `GATEWAYS_BINDING_MISSING`.

## Workload identity federation

`anthropic({ federation: { organizationId, federationRuleId } })` and `openai({ federation: { identityProviderId, serviceAccountId } })` exchange an OIDC identity token for a short-lived access token, so the app stores no provider key. They serve AI SDK models and the Claude Code and Codex Drivers. On Vercel the token comes from the running Function. Elsewhere pass `identityToken`, such as `() => env.OPENAI_OIDC.getToken()` for a Cloudflare `oidc_tokens` binding. The gateway keeps the access token until shortly before it expires. A Driver run that lasts longer than the token lifetime fails. Read [Workload identity federation](https://vitehub.dev/docs/gateways/configure#workload-identity-federation).

## Cloudflare AI Gateway

`cloudflare()` sends AI SDK model requests to the [OpenAI-compatible endpoint](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/) of a Cloudflare AI Gateway: `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat/chat/completions`. This endpoint supports only `api: 'chat'`; `api: 'responses'` is rejected. Model IDs are `{provider}/{model}`, such as `openai/gpt-5` or `workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast`.

Each request needs a gateway token, a provider key, or both:

| Setup | Variables | Headers |
| --- | --- | --- |
| The gateway stores the provider keys, or uses Unified Billing | `CLOUDFLARE_AI_GATEWAY_TOKEN` | `cf-aig-authorization` |
| Open gateway, provider key in the request | `CLOUDFLARE_AI_GATEWAY_API_KEY` (or `providerApiKey`) | `Authorization` |
| Authenticated gateway, provider key in the request | Both | Both |

`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_GATEWAY_ID` are always required. A request without a token and without a provider key fails with `GATEWAYS_R0002` before it is sent. The two keys never mix: `ask()` sends only the TypeSafe key, and model requests send only the provider key. `cloudflare({ apiKey })` throws and names both options. `cloudflare()` does not route Drivers: Codex and Claude Code need the vendor endpoints of the gateway, each with that vendor's key. To route a Driver through Cloudflare, define a gateway for it.

### TypeSafe through Cloudflare AI Gateway

Cloudflare AI Gateway has no TypeSafe provider. `cloudflare().ask()` reaches TypeSafe through a [custom provider](https://developers.cloudflare.com/ai-gateway/configuration/custom-providers/) that you create once per Cloudflare account. It reads `TYPESAFE_API_KEY`, or `typesafeApiKey` when you pass it. The gateway then logs each request, and its caching and rate limits apply.

1. In the Cloudflare dashboard, go to **Compute & AI** > **AI Gateway** and create a gateway. Its name is the gateway ID.
2. Go to **Custom Providers** and select **Add Custom Provider**. Set the slug to `typesafe` and the base URL to `https://api.typesafe.ai`. Or use the Cloudflare API:

   ```sh
   curl https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai-gateway/custom-providers \
     -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"name":"TypeSafe","slug":"typesafe","base_url":"https://api.typesafe.ai","enable":true}'
   ```

3. If the gateway is authenticated, create a gateway token in the gateway settings.
4. Set the variables:

   ```sh
   TYPESAFE_API_KEY=...
   CLOUDFLARE_ACCOUNT_ID=...
   CLOUDFLARE_AI_GATEWAY_ID=...
   # Only for an authenticated gateway.
   CLOUDFLARE_AI_GATEWAY_TOKEN=...
   # Only when the custom provider slug is not typesafe.
   CLOUDFLARE_AI_GATEWAY_SLUG=...
   ```

`cloudflare().ask()` sends `POST https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/custom-<slug>/v1/systemone` with the TypeSafe key as `Authorization` and the gateway token as `cf-aig-authorization`. TypeSafe still bills the requests.

## Custom gateways

Use `defineAiGateway()` for an endpoint without a preset. It routes model requests and has no `ask()`. Its type lists the keys of `baseURL`:

```ts
import { defineAiGateway } from '@vite-hub/gateways'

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
| `baseURL` | One URL for each model API: `codex` (OpenAI Responses at `<url>/responses`, for the Codex Driver), `claude-code` (Anthropic Messages at `<url>/v1/messages`, for the Claude Code Driver and `api: 'messages'`), and `openai-compatible` (OpenAI Chat Completions at `<url>/chat/completions` and Responses at `<url>/responses`, for AI SDK models). A function runs for each request. |
| `apiKey` | A string or a function. |
| `apiKeyEnv` | Host variables that supply the key, in order. |
| `auth` | `'bearer'` (default) sends `Authorization: Bearer <key>`. `'x-api-key'` sends `x-api-key: <key>`. |
| `headers` | Extra headers. Each value is a secret, like `apiKey`. |

## Use with ViteHub Agents

In a ViteHub application, set a gateway as `driver.gateway` to route an Agent's model requests, pass `languageModel(gateway, modelId)` from `vite-hub/gateways/ai-sdk` as an AI SDK Driver `model`, or pass a gateway with `ask()` to an ask Driver. ViteHub declares the variables of each preset that a server file imports in Server Env. See [Use with Agents](https://vitehub.dev/docs/gateways/agents) in the ViteHub docs.

`@vite-hub/gateways/internal` is for ViteHub packages: model API route resolution and `ask()` with trace observers.

## Errors

Every error has a `code`, a `why`, and a `fix`. Errors from `ask()` keep the provider error as `cause`.

| Code | When |
| --- | --- |
| `GATEWAYS_R0001` | A gateway definition is not valid, such as an unknown option or a URL that is not http or https. It throws when you call the preset. |
| `GATEWAYS_R0002` | A key is missing or empty. The message names the variable to set, or `apiKey` when you passed it. |
| `GATEWAYS_R0003` | A header value is missing, empty, or has a line break. |
| `GATEWAYS_R0004` | A URL, a Cloudflare account ID, or an AI Gateway ID is missing or not valid, or the gateway does not serve the Driver or model API. |
| `GATEWAYS_R0005` | `ask()` on a gateway that only routes model requests. |
| `GATEWAYS_R0006` | `ask()` without the `advocaat` package. Install it with `pnpm add advocaat`. |
| `GATEWAYS_R0007` | A Jev question that the `ask` builders do not make, or a question that is too large. |
| `GATEWAYS_R0008` | The provider rejected the key with 401 or 403. `status` is 503, and the error has `providerStatus` and `requestId`. The `fix` names the variable to rotate. |
| `GATEWAYS_R0009` | The provider still failed after three attempts. `status` is 502, and the error has `providerStatus` and `requestId`. |
| `GATEWAYS_R0010` | `languageModel()` without the AI SDK provider package of its model API. The message names the package to install. |
| `GATEWAYS_R0011` | `askWithModel()` without the `ai` package. Install it with `pnpm add ai`. |
| `GATEWAYS_R0012` | The model of `askWithModel()` answered a question with a value that is not one of its options, or gave no number as the probability of an `ask.if()` or `ask.chance()` question. |
