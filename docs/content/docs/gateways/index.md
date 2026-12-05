---
title: AI Gateways
layout: landing
navigation.title: Overview
description: Send AI model requests through one gateway object, and ask typed TypeSafe Jev questions, from Agents, Choices, or your own server code.
navigation.order: 1
icon: i-lucide-waypoints
---

::product-hero{headline="Route AI model calls from one place." tagline="Share provider URLs and server keys across AI SDK, Agents, and `ask()`, even without Vite."}
  :landing-demo{name="gateways"}
::

::code-tree
```ts [server/api/answer.get.ts]
import { generateText } from 'ai'
import { defineEventHandler } from 'vite-hub/server'
import { openrouter } from 'vite-hub/gateways'
import { languageModel } from 'vite-hub/gateways/ai-sdk'

// Reads OPENROUTER_API_KEY when it sends the request
const model = languageModel(openrouter(), 'google/gemini-3.8-flash')

export default defineEventHandler(async () => {
  const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })
  return { text }
})
```

```ts [server/agents/review/agent.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { cliproxy } from 'vite-hub/gateways'

// Codex sends its model requests through your CLIProxyAPI
export default defineAgent({
  driver: codexDriver({ model: 'gpt-5.5', gateway: cliproxy() }),
})
```

```ts [server/utils/label.ts]
import { ask, typesafe } from 'vite-hub/gateways'

// Reads TYPESAFE_API_KEY. The answer types come from the questions.
export function label(transaction: string) {
  return typesafe().ask(transaction, {
    category: ask.choice('Which category fits this bank transaction?', {
      groceries: 'Food and household shopping.',
      eatingOut: 'Restaurants and cafes.',
    }),
    recurring: ask.if('Is it a recurring payment?'),
  })
}
```
::

## Pick it when

Pick AI Gateways for model routing or single `ask()` calls. Pick Agents for tools or multi-turn work.

::product-features
  :::product-feature-item{title="Pick typed provider presets" icon="i-lucide-sparkles" to="/docs/gateways/configure#presets"}
  Presets include Vercel, Cloudflare, OpenRouter, CLIProxyAPI, Ollama, OpenAI, Anthropic, Google, and TypeSafe. Types block wrong routes.
  :::

  :::product-feature-item{title="Connect AI SDK and Agents" icon="i-lucide-waypoints" to="/docs/gateways/agents"}
  Use `languageModel()` with its AI SDK provider, or set `driver.gateway` for CLI Drivers such as Codex.
  :::

  :::product-feature-item{title="Get typed single-call answers" icon="i-lucide-braces" to="/docs/gateways/server-api#get-typed-data-from-a-model"}
  `ask()` needs `ai`. `gateway.ask()` on TypeSafe, Vercel, or Cloudflare needs `advocaat`, under 30,000 bytes.
  :::

  :::product-feature-item{title="Keep keys on server" icon="i-lucide-key-round" to="/docs/gateways/configure#credentials"}
  Presets read server keys per request, so rotations apply at once. On Workers, pass binding keys to direct calls.
  :::
::

## Next

- [Start with Gateways](/docs/gateways/get-started)
- [Configure Gateways](/docs/gateways/configure)
- [Read the Gateways API](/docs/gateways/server-api)

::agent-only
Use AI Gateways when server code sends model requests or asks typed questions. For one model call that returns data in a fixed shape, use `ask(prompt, { model, schema })` with `languageModel()`, not an Agent. For one call that returns text, use `ask(prompt, { model })`, not `generateText()`. Import presets from `vite-hub/gateways` and `languageModel()` from `vite-hub/gateways/ai-sdk`. Install `@vite-hub/gateways`, plus `advocaat` for `ask()` and the AI SDK provider package for `languageModel()`.

Pick a preset whose type serves the use: a Codex or Claude Code URL for a Driver, a Gemini URL for the Gemini CLI, an OpenAI-compatible URL for `languageModel()`, and `ask: true` for `ask()`. `aiGatewayHarnessRoute(gateway, harness)` looks up a route key for a [specific configuration](/docs/gateways/configure#gemini-cli), not general CLI compatibility. Never import a gateway in browser code. Keys are read on the server for each request.

Prove it with a real request and a real key. Without a key, show that the request fails with `GATEWAYS_R0002` and the variable that it names.
::
