---
title: AI Gateways configuration
description: Pick a preset for your provider, pass or read its keys, and set up Cloudflare AI Gateway and TypeSafe through it.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

A preset is a ready-made gateway for one provider. Its type says what it serves. For an endpoint without a preset, use [`defineAiGateway()`](/docs/gateways/server-api#custom-gateways).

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

Preset types list what they serve, so TypeScript catches a wrong gateway:

- `AiGateway<{ routes: "codex" }>` accepts only gateways with a Codex URL, so `driver: codexDriver({ gateway: anthropic() })` and `languageModel(typesafe(), ...)` are type errors.
- A preset whose endpoint lacks a model API rejects it: `languageModel(google(), 'gemini-3.8-flash', { api: 'responses' })` is a type error.
- Only `vercel()`, `typesafe()`, and `cloudflare()` return `AiGateway<{ ask: true }>`; `ask()` on others is a type error.
- CLIProxyAPI, LiteLLM, Ollama, the AI emulator, OpenRouter, the [model providers](#model-providers), OpenAI, Anthropic, and the Cloudflare OpenAI-compatible endpoint forward only model APIs, not TypeSafe's `/v1/systemone`.
- `chatgpt()` has no key and no `ask()`. It uses the plan of a ChatGPT [Connection](/docs/connections/chatgpt). Only the Agent runtime reads it.

Behind Cloudflare Access, pass `cloudflareAccess()` as `headers`, such as `cliproxy({ headers: cloudflareAccess() })`. It returns `CF-Access-Client-Id` and `CF-Access-Client-Secret` from `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.

`aiGatewayEnv` lists the variables that each preset reads.

## Credentials

A preset reads each value that you did not pass when it sends a request:

- Direct `gateway.ask()` calls, including imports from `vite-hub/gateways`, read `process.env`: `VITEHUB_<PRESET>_<FIELD>` first, such as `VITEHUB_TYPESAFE_API_KEY`, then the vendor variable in the table.
- Provider Drivers and ask Drivers supply [Server Env](/docs/env/configure) with the request's Cloudflare bindings.
- `languageModel()` reads `process.env`, also in an AI SDK model Driver.

For a direct call that needs provider-backed Server Env or request bindings, load the values yourself and pass them.

Vercel uses separate Server Env fields: `vercel.apiKey` reads `AI_GATEWAY_API_KEY` and wins over `vercel.oidcToken`, which reads `VERCEL_OIDC_TOKEN`. A token uses OIDC authentication, even from an Env provider. A deployed Vercel Function or Daemon needs neither variable: without them, `vercel()` uses the OIDC token that Vercel gives each request or Daemon.

A passed value replaces its variable. Pass values when your application stores credentials, such as one key per tenant:

```ts fragment
import { cloudflare, typesafe, vercel } from 'vite-hub/gateways'

typesafe({ apiKey: tenant.typesafeKey })
vercel({ apiKey: tenant.aiGatewayKey })
cloudflare({ accountId, gatewayId, token: tenant.gatewayToken, typesafeApiKey: tenant.typesafeKey, slug })
```

- An `apiKey` or header value can be a sealed Server Env value or a per-request function.
- `apiKey` can be a list of keys. Each Agent Invocation uses the next usable key and keeps it. A key that resolves to nothing is skipped. A provider Driver that fails on a key with an exhausted quota, rejected credentials, or a rate limit, before any output or tool call, rests that key until the error's reset time (one hour without one) and runs once more on the next key. The usage record names the key in `credentialSource.label`, such as `anthropic#2`.
- `languageModel()` uses the next key of a list for each model request. When the provider answers 401, 403, or 429, the key rests until the `retry-after` time of the response (one hour without one), and the request runs once more on the next key.
- `undefined` fails the request instead of falling back to the variable.
- `cloudflare()` reads `typesafeApiKey` for `ask()` and an optional `providerApiKey` for models ([Cloudflare AI Gateway](#cloudflare-ai-gateway)).
- `typesafe()`, `vercel()`, and `cloudflare()` also take `model` and `fetch` for `ask()`.

## Gemini CLI

The `gemini` route serves the [Gemini CLI](https://github.com/google-gemini/gemini-cli). The CLI sends Gemini API requests to `<url>/v1beta/models/<model>:generateContent`, with the key in `x-goog-api-key`. `google()`, `cliproxy()`, and `litellm()` serve it.

The Gemini CLI reads the URL from `GOOGLE_GEMINI_BASE_URL` and the key from `GEMINI_API_KEY`. Set the URL to the proxy root, without `/v1` or `/v1beta`, because the CLI adds `/v1beta` itself. Choose Gemini API key authentication in the CLI, not Google sign-in:

```sh
GOOGLE_GEMINI_BASE_URL="https://proxy.example" GEMINI_API_KEY="$CLIPROXY_API_KEY" gemini
```

`geminiDriver({ gateway })` sets these variables for you and runs the CLI in a private Home, as [Gemini CLI](/docs/agents/agent-drivers#gemini-cli) shows.

- A gateway sends the key of the `gemini` route only in `x-goog-api-key`, whatever its `auth`.
- `aiGatewayHarnessRoute(gateway, harness)` checks for a route key for one configuration. It checks `claude-code`, `codex`, or `gemini` for the corresponding CLI, and `openai-compatible` for Kimi Code, OpenCode, and Pi configured for Chat Completions. It skips SDK-only presets such as `emulate()`. It does not verify CLI compatibility or check alternate protocols such as Anthropic Messages for OpenCode. Agent Drivers use the Codex, Claude Code, Gemini CLI, Antigravity, Kimi Code, OpenCode, and Pi routes. Read [Routes for each harness](/docs/gateways/agents#routes-for-each-harness).
- `AiGateway<{ routes: AiGatewayHarnessRoute<'gemini'> }>` requires a `gemini` route key, so `ollama()` is a type error there.

## Model providers

These presets send requests to the API of one model provider, with no proxy between. Use them for open-weight and Chinese models, such as Kimi, GLM, DeepSeek, MiniMax, and Qwen. Each one reads the provider's own key. The key works only in the region where you created it, so pass the same region to the preset. All of them serve OpenCode and Pi through their OpenAI-compatible URL. [Model IDs for each provider](/docs/gateways/agents#model-ids-for-each-provider) lists current model IDs.

| Preset | Models | Options | Default | Other regions |
| --- | --- | --- | --- | --- |
| `google()` | Gemini | | `generativelanguage.googleapis.com` | |
| `moonshot()` | Kimi | `region` | `api.moonshot.ai` | `'china'`: `api.moonshot.cn` |
| `zai()` | GLM | `region`, `codingPlan` | `api.z.ai` | `'china'`: `open.bigmodel.cn` |
| `deepseek()` | DeepSeek | | `api.deepseek.com` | |
| `minimax()` | MiniMax | `region` | `api.minimax.io` | `'china'`: `api.minimax.cn` |
| `alibaba()` | Qwen | `region`, `workspaceId` | `dashscope-intl.aliyuncs.com` (`ap-southeast-1`) | `cn-beijing`, `cn-hongkong`, and, with `workspaceId`, `ap-northeast-1`, `eu-central-1`, `us-east-1` |

### Google

`google()` uses the [Gemini API](https://aistudio.google.com/api-reference). It serves Gemini CLI and [Antigravity](/docs/agents/agent-drivers#antigravity) through the `gemini` route. AI SDK models use its [OpenAI-compatible endpoint](https://aistudio.google.com/docs/openai), which has Chat Completions only. It has no Codex or Claude Code URL.

```ts [server/api/answer.ts]
import { google } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

// Reads GEMINI_API_KEY.
const model = languageModel(google(), 'gemini-3.8-flash', { api: 'chat' })
```

### Moonshot AI

`moonshot()` uses the [Kimi API](https://platform.kimi.ai/docs/api/overview). It serves Codex, Claude Code, and AI SDK models.

```ts [server/agents/review/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'
import { moonshot } from 'vite-hub/gateways'

// Reads MOONSHOT_API_KEY, then KIMI_API_KEY. A key from platform.kimi.com needs region: 'china'.
export default defineAgent({
  driver: claudeCodeDriver({ model: 'kimi-k3.1-pro', gateway: moonshot() }),
})
```

### Z.ai

`zai()` uses the [Z.ai API](https://docs.z.ai/guides/overview/quick-start) for GLM models. It serves Codex, Claude Code, and AI SDK models. For Chat Completions with a GLM Coding Plan key, set `codingPlan: true` to use `/api/coding/paas/v4` ([endpoints](https://docs.z.ai/devpack/notice/api-key-management)). Responses uses `/api/v1` with or without `codingPlan`.

```ts [server/agents/review/agent.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'
import { zai } from 'vite-hub/gateways'

// Reads ZAI_API_KEY. A key from bigmodel.cn needs region: 'china'.
export default defineAgent({
  driver: claudeCodeDriver({ model: 'glm-5.3', gateway: zai({ codingPlan: true }) }),
})
```

### DeepSeek

`deepseek()` uses the [DeepSeek API](https://api-docs.deepseek.com). It serves Codex and AI SDK Responses at its API root, which also serves Chat Completions. It serves Claude Code and AI SDK Messages through its [Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api).

```ts [server/api/answer.ts]
import { deepseek } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

// Reads DEEPSEEK_API_KEY.
const model = languageModel(deepseek(), 'deepseek-v4-pro', { api: 'responses' })
```

### MiniMax

`minimax()` uses the [MiniMax API](https://platform.minimax.io/docs/api-reference/text-anthropic-api). It serves [Codex](https://platform.minimax.io/docs/m-plan/codex), Claude Code, and AI SDK models.

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { minimax } from 'vite-hub/gateways'

// Reads MINIMAX_API_KEY. A key from minimax.cn needs region: 'china'.
export default defineAgent({
  driver: codexDriver({ model: 'MiniMax-M3', gateway: minimax() }),
})
```

### Alibaba Cloud Model Studio

`alibaba()` uses [Model Studio](https://www.alibabacloud.com/help/en/model-studio/regions/) for Qwen models. Without `workspaceId`, it uses the DashScope domain of the region, which serves Claude Code and AI SDK models with `api: 'chat'` and `'messages'`. With `workspaceId`, it uses the workspace domain `<workspaceId>.<region>.maas.aliyuncs.com`, which also serves Codex and `api: 'responses'` through the [Responses API](https://www.alibabacloud.com/help/en/model-studio/compatibility-with-openai-responses-api). Only the workspace domain exists in `ap-northeast-1`, `eu-central-1`, and `us-east-1`.

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { alibaba } from 'vite-hub/gateways'

// Reads DASHSCOPE_API_KEY. The key and the workspace must be in the same region.
export default defineAgent({
  driver: codexDriver({ model: 'qwen3.7-plus', gateway: alibaba({ region: 'us-east-1', workspaceId: 'ws-...' }) }),
})
```

## AI emulator

`emulate()` sends model requests to the [AI emulator](https://emulate.dev/docs/ai) (`@emulators/ai`). The emulator answers from rules that you write, not from a model, so the same request gets the same answer each time. Use it in dev and tests. It needs no AI key.

Start the emulator:

```sh
npx emulate@0.14.0 start --service ai --port 4014
```

Then use it like any other gateway:

```ts [server/api/answer.ts]
import { generateText } from 'ai'
import { emulate } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

// Reads VITEHUB_EMULATE_URL, else uses http://localhost:4014.
const model = languageModel(emulate(), 'gpt-5.1', { api: 'responses' })

const { text } = await generateText({ model, prompt: 'Hello' })
```

- `emulate()` serves AI SDK models with `api: 'chat'`, `'responses'`, and `'messages'`. The emulator accepts any model ID.
- Without a matching rule, the emulator returns a default reply. For `Output.object()` and `generateObject()`, that reply follows your schema on all three APIs.
- It reads no credentials. It sends the key `emulate`, because the AI SDK providers need a key.
- `emulate({ url })` replaces `VITEHUB_EMULATE_URL`.
- To send the models of all Agents to the emulator without a change to the Agent files, set `VITEHUB_MODELS=emulate`. Read [Run on the AI emulator](/docs/agents/agent-drivers#run-on-the-ai-emulator).
- In a test, start the emulator in the test process with `createEmulator({ service: 'ai', port: 0, seed: { ai: { strict: true, rules } } })` from the `emulate` package, and pass its `url`. With `strict: true`, a request that no rule matches fails with a 400 that shows the missing rule. In an Agent test, [`emulateModels()`](/docs/agents/testing#run-the-model-driver-without-an-ai-key) does this for you.
- `GET <url>/_ai/calls` lists each request and the rule that answered it.
- The emulator rejects hosted tools, such as web search.
- It does not serve the CLI Drivers. It has no Codex URL, so `codexDriver({ gateway: emulate() })` is a type error, because the emulator rejects the `custom` tools that the Codex CLI sends. To run a Codex Agent without tools on the emulator, set `VITEHUB_MODELS=emulate`, and ViteHub sets up Codex for it. Read [Run on the AI emulator](/docs/agents/agent-drivers#run-on-the-ai-emulator). Claude Code cannot use it either, because the emulator rejects its `system` turns. Its URL is there only for AI SDK `messages` models.

## Cloudflare federated credentials

On Cloudflare Workers, `anthropic()` and `openai()` can call the provider through a [`federated_credentials` binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/federated-credentials/). Cloudflare signs in to the provider for each request, so the Worker holds no API key. The binding is in open beta.

Add the binding to the Wrangler config of your project. ViteHub does not write it:

```jsonc [wrangler.jsonc]
{
  "federated_credentials": [{
    "binding": "CLAUDE",
    "provider": "anthropic",
    "organization_id": "<organization-id>",
    "federation_rule_id": "<federation-rule-id>"
  }]
}
```

Then pass its name:

```ts [server/api/answer.ts]
import { anthropic } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

const model = languageModel(anthropic({ binding: 'CLAUDE' }), 'claude-opus-5-5')
```

- `binding` replaces `apiKey` and `headers`, and `languageModel()` then takes no `fetch`.
- It serves AI SDK models only. The Codex and Claude Code Drivers run a separate process that cannot use a binding.
- The binding exists only in a deployed Worker. Elsewhere the request fails with `GATEWAYS_BINDING_MISSING`, and no API key variable is read. Use an API key for local development.

## Workload identity federation

`anthropic()` and `openai()` can trade an OIDC identity token for a short-lived access token, so the app stores no provider key. This is [Anthropic workload identity federation](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation) and [OpenAI workload identity federation](https://developers.openai.com/api/docs/guides/workload-identity-federation). Unlike `binding`, it also serves the Claude Code and Codex Drivers.

On Vercel, turn on OIDC federation for the project, register the Vercel issuer with the provider, and pass the IDs of the federation rule:

```ts [server/api/answer.ts]
import { anthropic, openai } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

const claude = anthropic({ federation: { organizationId: '<organization-id>', federationRuleId: 'fdrl_...' } })
const gpt = openai({ federation: { identityProviderId: '<identity-provider-id>', serviceAccountId: '<service-account-id>' } })

const model = languageModel(claude, 'claude-opus-5-5')
```

Anthropic also takes `serviceAccountId` and `workspaceId`. Set `workspaceId` when the rule is on for more than one workspace.

ViteHub reads the identity token of the running Function: the `x-vercel-oidc-token` request header, then the `VERCEL_OIDC_TOKEN_FILE` file, then `VERCEL_OIDC_TOKEN`. On another host, pass `identityToken`, a function that returns the token. On Cloudflare Workers, add an `oidc_tokens` binding to the Wrangler config, with the provider's audience, such as `https://api.openai.com/v1`, and register the issuer `https://oidc.cloudflare.com/accounts/<account-id>`. That issuer has no `/federated` suffix, because `getToken()` tokens do not come from a `federated_credentials` binding.

```ts [server/utils/gpt.ts] fragment
import { env } from 'cloudflare:workers'
import { openai } from 'vite-hub/gateways'

export const gpt = openai({
  federation: {
    identityProviderId: '<identity-provider-id>',
    serviceAccountId: '<service-account-id>',
    identityToken: () => env.OPENAI_OIDC.getToken(),
  },
})
```

- `federation` replaces `apiKey`, `binding`, and `headers`. No API key variable is read. Without an identity token the request fails with `GATEWAYS_FEDERATION_TOKEN_MISSING`.
- The gateway keeps the access token until 60 seconds before it expires, and concurrent requests share one exchange. It does not keep a failed exchange.
- A failed exchange fails with `GATEWAYS_FEDERATION_EXCHANGE_FAILED`, which names the provider and the HTTP status. The error holds no token and no response body.
- A Driver gets the access token when the Invocation starts, and Claude Code or Codex cannot renew it. A Driver run that lasts longer than the token lifetime fails. Set a longer token lifetime in the federation rule, up to 24 hours on Anthropic, or split the work into shorter Invocations.

## Cloudflare AI Gateway

`cloudflare()` sends AI SDK model requests through a Cloudflare AI Gateway, which logs each request and applies its caching and rate limits. It uses the gateway's [OpenAI-compatible endpoint](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/), `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat/chat/completions`, which supports only `api: 'chat'` (ViteHub rejects `api: 'responses'`). Model IDs are `{provider}/{model}`, such as `openai/gpt-5` or `workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast`.

```ts [server/api/answer.ts]
import { generateText } from 'ai'
import { cloudflare } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

const model = languageModel(cloudflare(), 'workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast')
```

Each request needs a gateway token, a provider key, or both:

| Setup | Variables | Headers |
| --- | --- | --- |
| The gateway stores the provider keys, or uses Unified Billing | `CLOUDFLARE_AI_GATEWAY_TOKEN` | `cf-aig-authorization` |
| Open gateway, provider key in the request | `CLOUDFLARE_AI_GATEWAY_API_KEY` (or `providerApiKey`) | `Authorization` |
| Authenticated gateway, provider key in the request | Both | Both |

`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_GATEWAY_ID` are always required. A request with neither token nor provider key fails with [`GATEWAYS_R0002`](/docs/gateways/limits-and-errors#gateways_r0002) before it is sent. The keys never mix: `ask()` sends only the TypeSafe key, and model requests only the provider key. `cloudflare({ apiKey })` throws with an error that names both options.

`cloudflare()` supports AI SDK models and `ask()`, but no provider Driver accepts it as `driver.gateway`. For Codex or Claude Code through Cloudflare, define a custom gateway that uses the corresponding vendor endpoint. [Custom gateways](/docs/gateways/server-api#custom-gateways) shows an example for Codex.

### TypeSafe through Cloudflare AI Gateway

Cloudflare AI Gateway has no TypeSafe provider, so `cloudflare().ask()` uses a [custom provider](https://developers.cloudflare.com/ai-gateway/configuration/custom-providers/) that you create once per Cloudflare account. It reads `TYPESAFE_API_KEY`, or a passed `typesafeApiKey`.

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

   ```sh [.env]
   TYPESAFE_API_KEY=...
   CLOUDFLARE_ACCOUNT_ID=...
   CLOUDFLARE_AI_GATEWAY_ID=...
   # Only for an authenticated gateway.
   CLOUDFLARE_AI_GATEWAY_TOKEN=...
   # Only when the custom provider slug is not typesafe.
   CLOUDFLARE_AI_GATEWAY_SLUG=...
   ```

`cloudflare().ask()` sends `POST https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/custom-<slug>/v1/systemone` with the TypeSafe key as `Authorization` and the gateway token as `cf-aig-authorization`. TypeSafe still bills them.
