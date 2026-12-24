---
title: ViteHub integration and deployment guides
description: Connect ViteHub to hosted databases, storage and email, deploy an Agent, and choose providers for background work.
navigation.title: Overview
navigation.order: 1
icon: i-lucide-book-open-check
---

Use these after [Installation](/docs/getting-started/installation). End-to-end and multi-primitive guides live in this section; single-primitive provider guides live with their owning primitive and are linked below.

## Deploy an Agent

- [Deploy the same Agent on Cloudflare and Vercel](/docs/guides/deploy-agent-cloudflare-vercel).
- [Choose a TypeScript Agent framework](/docs/guides/typescript-agent-frameworks).
- [Compare ViteHub with other tools](/docs/compare).
- [Run the Claude Agent SDK in production](/docs/agents/claude-agent-sdk).
- [Run the Codex SDK in production](/docs/agents/codex-sdk).

## Build a chat bot

- [Build an AI Slack bot](/docs/guides/slack-ai-bot).
- [Build an AI Discord bot](/docs/guides/discord-ai-bot).
- [Build an AI Telegram bot](/docs/guides/telegram-ai-bot).

## Connect a database

- [Use Supabase for Postgres, Auth and Storage](/docs/guides/supabase).
- [Use Turso with ViteHub and Drizzle](/docs/database/turso).
- [Use Neon Postgres](/docs/database/neon-postgres).
- [Use Cloudflare D1](/docs/database/cloudflare-d1).

## Store values and files

- [Use Upstash Redis for KV](/docs/kv/upstash-redis).
- [Store files in Cloudflare R2](/docs/blob/cloudflare-r2).
- [Use Vercel Blob](/docs/blob/vercel-blob).
- [Cache server results with tags](/docs/guides/cache-server-results).

## Run server work

- [Send email with Resend](/docs/email/resend).
- [Run browser operations on Cloudflare](/docs/browser/cloudflare-browser).
- [Compare AI sandbox providers](/docs/sandbox/providers).
- [Choose Queue, Workflow, or Schedule](/docs/guides/background-jobs).
- [Run work one at a time with locks and leases](/docs/guides/run-one-at-a-time).
- [Use Vercel Queues](/docs/queue/vercel-queues).
- [Use Cloudflare Queues](/docs/queue/cloudflare-queues).
- [Use Vercel Cron Jobs](/docs/schedule/vercel-cron-jobs).

## Connect to cloud providers

- [Call AWS and Google Cloud without stored keys](/docs/guides/keyless-provider-access).

## Call GitHub, GitLab, or Forgejo

- [Call GitHub as your GitHub App with useForge()](/docs/forge/get-started).

## Add sign-in

- [Run Better Auth on Cloudflare Workers and D1](/docs/auth/cloudflare).

## Learn the concepts

- [Rate limiting vs throttling, and the four rate limiting algorithms](/docs/rate-limit/algorithms).
- [Durable execution: steps, retries, replay, and idempotency](/docs/workflow/durable-execution).

Each service sets its own access, pricing, quotas, and limits. One API does not make them the same or move data between services. The [support matrix](/docs/hosts/support-matrix) shows what we tested.
