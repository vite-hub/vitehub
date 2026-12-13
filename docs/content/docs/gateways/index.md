---
title: AI Gateways
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send AI model requests through one gateway object, and ask typed TypeSafe Jev questions, from Agents, Choices, or your own server code.
navigation.order: 1
icon: i-lucide-waypoints
---

::product-hero{install="pnpm add @vite-hub/gateways ai @ai-sdk/openai-compatible" headline="Route AI model calls from one place." tagline="Use one gateway to send model requests from your server or Agents, or to ask typed TypeSafe questions."}
  :landing-demo{name="gateways"}
::

## Use it when

| You need | Use |
| --- | --- |
| Model routing or single-call typed `ask()` answers | AI Gateways |
| Multi-turn work with tools, memory, or channels | [Agents](/docs/agents) |
| Selections from app-defined options based on user text | [Choices](/docs/choices) |

## Hosts

::support-matrix{rows="gateways"}
::

Runs on server hosts with outbound `fetch()`. On Workers, pass binding credentials explicitly for direct calls. [Configure credentials](/docs/gateways/configure#credentials).

## What you get

- [Typed provider presets](/docs/gateways/configure#presets): Vercel, Cloudflare, OpenRouter, CLIProxyAPI, Ollama, OpenAI, Anthropic, Google, and TypeSafe; types block invalid routes.
- [AI SDK and Agents](/docs/gateways/agents): pass a gateway to `languageModel()` or set `driver.gateway` on CLI Drivers like Codex.
- [Structured single calls](/docs/gateways/server-api#get-typed-data-from-a-model): `ask(prompt, { model, schema })` returns `[error, data]` validated with Standard Schema.
- [TypeSafe Jev questions](/docs/gateways/server-api#ask-questions): `gateway.ask()` answers typed choices and booleans on `typesafe()`, `vercel()`, and `cloudflare()`.
- [Per-request keys](/docs/gateways/configure#credentials): presets read server env keys on each request so rotations apply at once.

## Limits

- `gateway.ask()` caps state plus each question at 30,000 bytes. It retries up to twice on network errors or HTTP 408, 429, 500, 502, 503, and 504.
- `ask()` needs `ai`, `gateway.ask()` needs `advocaat`, and `languageModel()` needs its AI SDK provider package.
- Server-only; keep gateway credentials out of browser code.

See [Limits and errors](/docs/gateways/limits-and-errors).

## Next

- [Send a gateway request](/docs/gateways/get-started)
- [Read the server API](/docs/gateways/server-api)

::agent-only
Use AI Gateways when server code sends model requests or asks typed questions. For one model call that returns data in a fixed shape, use `ask(prompt, { model, schema })` with `languageModel()`, not an Agent. For one call that returns text, use `ask(prompt, { model })`, not `generateText()`. Import presets from `vite-hub/gateways` and `languageModel()` from `vite-hub/gateways/ai-sdk`. Install `@vite-hub/gateways`, plus `advocaat` for `gateway.ask()`, `ai` for `ask()`, and the AI SDK provider package for `languageModel()`.

Pick a preset whose type serves the use: a Codex or Claude Code URL for a Driver, a Gemini URL for Gemini CLI or Antigravity, an OpenAI-compatible URL for `languageModel()`, and `ask: true` for `gateway.ask()`. `aiGatewayHarnessRoute(gateway, harness)` looks up a route key for a [specific configuration](/docs/gateways/configure#gemini-cli), not general CLI compatibility. Never import a gateway in browser code. Keys are read on the server for each request.

Prove it with a real request and a real key. Without a key, show that the request fails with `GATEWAYS_R0002` and the variable that it names.
::
