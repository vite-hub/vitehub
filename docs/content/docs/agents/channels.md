---
title: Agent Channels
navigation.title: Channels
description: Agent Channels connect an Agent to web chat, Slack, Discord, Teams, Telegram, GitHub, and other platforms, and keep transport apart from identity.
navigation.order: 40
navigation.group: Channels
icon: i-lucide-radio
navigation.kind: Guides
---

A Channel connects your Agent to a place where people send messages, such as a web chat, Slack, or GitHub. When a message arrives, the Channel starts an Invocation, one run of the Agent, and sends the reply back to the same place.

Use [Trusted Invokers](/docs/agents/trusted-invokers) for trusted identity and [Input Commands](/docs/agents/capabilities/input-commands) for explicit command handling.

## Supported channels

Set up provider credentials and permissions first.

::supported-channels
::

A Channel is a connection in `server/channels/<name>.ts` defined with `defineChannel()` from `vite-hub/channels`, or inline in the Agent. Server code sends through it with `useChannel(name).send()`. For HTTP webhooks routed to handlers, Queues, or Workflows, see [Channels](/docs/channels).

## Add a Channel

::copy-prompt
Add a Channel to this app in `server/channels/` and list it in the Agent that answers it. Follow https://vitehub.dev/docs/agents/channels#add-a-channel
::

Install the Channels package in the app. An Agent with a Channel needs it, also when the Channel is inline in the Agent file. Without it, the build stops with `VITE_HUB_R0136` and this command:

```bash pm
pnpm add @vite-hub/channels
```

Define the Channel in `server/channels` with an adapter from `vite-hub/channels/adapters`:

```ts [server/channels/portal.ts]
import { webChat } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'

export default defineChannel({ adapter: webChat() })
```

```ts [server/channels/github.ts]
import { github } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'

export default defineChannel({ adapter: github() })
```

Then list the Channel names in the Agent:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  channels: ['portal', 'github'],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

- The Agent answers the messages of each Channel that it lists. A Channel sends its messages to one Agent, so two Agents cannot list the same name.
- ViteHub reads the names from the Agent file, so write them as string literals.
- A Channel that adds an Agent Workspace goes inline: `channels: { github: github({ pullRequest: { workspace: true } }) }`.
- Code that builds an Agent outside `server/agents`, such as a test, also passes its Channels inline, by name.
- Server code, such as a Schedule, sends through any of these Channels with `useChannel(name).send()`, also when the Channel is inline: `useChannel('slack').send('Deploy finished.', { recipient: { user: 'U0456' } })`. See [Send through a chat adapter](/docs/channels/server-api#send-through-a-chat-adapter).
- The `github()`, `gitlab()`, and `forgejo()` Channels talk to the Forge through [Forge](/docs/forge). Install it with `pnpm add @vite-hub/forge`. The build stops with this command when the app uses one of these Channels without it. Apps without them do not install or bundle Forge.

The server bundle contains only the adapters that you import. Every Channel also answers webhooks at `/_vitehub/channels/<name>`. See [Webhook paths](/docs/agents/channel-webhooks#webhook-paths).

Built-in adapters include `discord()`, `github()`, [`gitlab()` and `forgejo()`](/docs/agents/forge-channels), [`gmail()`](/docs/agents/gmail), `slack()`, `teams()`, `telegram()`, and `webChat()`. Use `channelAdapter(kind, options)` for platforms without a built-in adapter.

- `webChat()` adds a generated AI SDK chat route by default. See [Web chat](/docs/agents/web-chat).
- `teams()` tells the Agent to cite sources as descriptive Markdown links to verified URLs. A native web citation that the Chat SDK cannot resolve shows `[source link unavailable]`, also while streaming. Codex app-server gives no citation-ID-to-URL map, so those links cannot be recovered. Ordinary links stay as they are.

## Try Channels without credentials

Set `agent.channels.simulate` to talk to the Agent through its Slack, Discord, Teams, and Telegram Channels in `vite dev` before you create any bot or token:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { agent: { channels: { simulate: true } } },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [vitehub({ agent: { channels: { simulate: true } } }), nitro()],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ agent: { channels: { simulate: true } } })],
})
```
:::
::

Each simulated Channel replaces its provider with the Chat SDK [web adapter](https://chat-sdk.dev/adapters/official/web). Its webhook route accepts an AI SDK chat request and streams the reply as an AI SDK UI message stream:

```sh
curl -N http://localhost:3000/_vitehub/agents/support/webhooks/discord \
  -H 'content-type: application/json' \
  -d '{"id":"try-1","messages":[{"id":"m1","role":"user","parts":[{"type":"text","text":"Hello"}]}]}'
```

Open the same URL in a browser to chat in an unofficial simulator page that looks like the platform. It streams replies from the same route, and its top bar links the other simulated Channels of the Agent. You can also point an AI SDK `useChat` client at the route.

The page comes from `@vite-hub/channels/simulator`. Use `renderSimulatorPage()` from it to draw the same page for a demo, with fixed messages or your own AI SDK chat route. See the [Channels server API](/docs/channels/server-api#draw-a-chat-page-for-a-demo).

To find the simulated Channels:

- `pnpm vitehub channels list` marks each one and prints the path of its chat page.
- The `channels.list` operation returns them with `simulated: true` and `simulator`.
- The Console Channels page marks them and shows the chat page of the selected one with an **Open chat** button.

What a simulation does and does not do:

- The Agent still runs as that Channel, with its instructions and message settings.
- Delivery runs inline in the HTTP request, also with `messages.durable: true` or an active Workflow runtime.
- A simulated Channel is a direct message with one user. Mentions, threads, cards, and buttons are not simulated.
- Webhook verification, Telegram polling, and the Discord Gateway are off.
- The simulated user is `learner`. An `access({ chat })` rule that admits only an owner refuses it. Admit it with the `simulated` flag of the rule's context. See [Chat admission](/docs/agents/capabilities/access#chat-admission).
- The Channels need no bot token or webhook secret. In a simulated `vite dev`, Server Env declares their values optional, so `useServerEnv()` works without them. A build still requires them.

The option sets the Server Env value `VITEHUB_CHANNELS=simulate` in `vite dev` only, and `vite dev` prints a line when it does. `VITEHUB_CHANNELS=simulate vite dev` works too. The runtime ignores the value when `NODE_ENV` is `production`.

Simulation applies to every app in the same Node.js process. To simulate only one app, start its dev server in a separate process.

## Connect an adapter platform

Adapter Channels connect Discord, Slack, Teams, Telegram, and similar platforms through a Chat SDK adapter. They deliver the completed response by default. Set `messages.stream: true` on the Agent, or `messages.stream` on one Channel, to publish draft and edit updates while the Agent writes.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { discord } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    discord: discord({
      adapter: {
        botToken: process.env.DISCORD_BOT_TOKEN,
        publicKey: process.env.DISCORD_PUBLIC_KEY,
      },
      messages: { lockScope: 'thread' },
    }),
  },
  driver: { run: () => 'Hello from ViteHub.' },
})
```

Install the matching `@chat-adapter/*` package when a built-in Channel uses adapter options, and keep credentials in Server Env. For a full bot, follow the guide for [Slack](/docs/guides/slack-ai-bot), [Discord](/docs/guides/discord-ai-bot), or [Telegram](/docs/guides/telegram-ai-bot).

### Channel Env

Built-in Channels read credentials from Server Env, the server environment that ViteHub manages, under `env.server.<channel>`. ViteHub finds Channel factories in Agent files and declares their fields, so most apps declare nothing. Passed options beat Env values. Declare a field yourself for a non-default variable name or provider, or for a Channel outside a discovered Agent file. [Server Env](/docs/env) shows the discovered fields and whether each is required or secret.

Each field reads its canonical name first, then vendor names. The canonical name is `VITEHUB_` plus the path in upper snake case. See [Server Env variable names](/docs/env/configure).

- `telegram()` reads `VITEHUB_TELEGRAM_BOT_TOKEN`, then `TELEGRAM_BOT_TOKEN`.
- `github()`, `gitlab()`, and `forgejo()` then read the `FORGES_` name of the [`forges`](https://forges.link/reference/environment-variables) library, such as `FORGES_GITHUB_TOKEN`, but never `GH_TOKEN` or `GITHUB_TOKEN`. In GitHub Actions, set `VITEHUB_GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}`.
- `teams()` always builds its adapter from `TEAMS_APP_ID`, `TEAMS_APP_PASSWORD`, `TEAMS_APP_TENANT_ID`, and `TEAMS_API_URL` in `env.server.teams`, so it needs no credential options. Install `@chat-adapter/teams`.

`TEAMS_API_URL` is optional. Without it, each reply goes to the service URL of its conversation. Set it only to send every call to a gateway or an emulator. Pass `adapter` options such as `userName` or `appType`, or your own adapter or factory:

```ts [server/agents/support.ts] fragment
teams({ adapter: { userName: 'Support' } })
```

For Telegram, ViteHub can own the verified webhook route and register it after deploy:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { telegram } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    telegram: telegram({ allowedUserIds: ['123'] }),
  },
  driver: { run: () => 'Hello from ViteHub.' },
})
```

```bash [Terminal]
pnpm vitehub channels sync \
  --stage staging \
  --url https://staging.example.com \
  --agent support \
  --channel telegram \
  --json
```

The command is a dry run by default. Apply a reviewed plan with `--apply` and the exact `--confirm-origin`. See [CLI channel synchronization](/docs/cli/agents#synchronize-channel-webhooks) for the safeguards on deletion and secrets.

## Scope abilities to one Channel

A Capability gives the Agent an ability, such as API tools. Channel Capabilities apply only when that Channel is active. Agent-level Capabilities apply to every Invocation.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { openapi } from 'vite-hub/agent/capabilities'
import { teams, webChat } from 'vite-hub/channels/adapters'

const portalApi = openapi({
  cli: { name: 'portal-api' },
  operations: ['purchaseOrders'],
  spec: 'https://portal.example.com/_openapi.json',
})

export default defineAgent({
  channels: {
    portal: webChat({ capabilities: [portalApi] }),
    teams: teams(),
  },
  driver: { run: () => 'ok' },
})
```

Channel Capabilities select abilities, not identity. Authenticate and resolve the Invoker at the route, trigger, or `access()` boundary.

## Add instructions to one Channel

Channel `instructions` apply only to Invocations that the Channel starts. They come after the Agent instructions and after built-in formatting rules, such as those of `teams()` and `telegram()`.

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { github } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    github: github({
      instructions: 'Review only the files that the pull request changes. Link each finding to its line.',
    }),
  },
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

They are trusted text from code. ViteHub reads them when the Invocation runs, so queued deliveries use the current text. Direct `runAgent()` calls and `run` Drivers do not get them. Inspection lists them as `Channel "<name>" instructions`.

## Run one Channel with its own Driver

A Channel can set `driver`. The Invocations that the Channel starts run with that Driver, and all other Invocations keep the Agent Driver. Use it to run chat on Claude Code and pull requests on Codex from one Agent.

```ts [server/agents/support.ts]
import { claudeCodeDriver, codexDriver, defineAgent } from 'vite-hub/agent'
import { channelAdapter, github, teams } from 'vite-hub/channels/adapters'

const claude = claudeCodeDriver({ model: 'claude-opus-5-5' })

export default defineAgent({
  channels: {
    github: github(),
    intake: channelAdapter('intake', { driver: claude }),
    teams: teams({ driver: claude }),
  },
  driver: codexDriver({ instructions: 'Answer in one short paragraph.' }),
})
```

The Channel Driver follows the same layering principle as `extends`. A Driver of a different kind replaces the Agent Driver and inherits its `instructions` if it accepts them. A Driver of the same kind merges into the Agent Driver, so `teams({ driver: codexDriver({ reasoningEffort: 'medium' }) })` changes only the fields that it sets.

- Each Driver has its own capacity. Channels that get the same Driver object share one pool.
- If the Agent Driver defines an output schema, every Channel Driver uses that same schema so shared hooks and callers receive the expected result type. A Channel cannot override an Agent Driver that uses `ask`, because its questions define the output contract.
- A thread stays with the provider that started it. When a thread moves to another provider, ViteHub starts a new session and sends the thread history.
- `title()` uses the Agent Driver unless you give it an explicit override.
- `driver: 'external'` is not allowed on a Channel.
- Health, `vitehub agent get`, and Agent inspection list each Channel Driver.
- A Claude Code Driver needs the app to install `@anthropic-ai/claude-agent-sdk`. See [Provider-backed Drivers](/docs/agents/agent-drivers#use-a-provider-backed-driver).

## Separate responsibilities

| Concern | Owner |
| --- | --- |
| Origin, event, thread, message, custody, and reply delivery | Channel |
| Trusted caller identity | Agent Invoker |
| User-authored command parsing | Input Commands Capability |
| Prior conversational messages | Chat History and sessions |
| Product event to Agent input | Trigger |

## Channels and Invocations

A Channel and an Invocation are separate records, so one Agent can run behind several Channels.

| | Channel | Agent Invocation |
| --- | --- | --- |
| Describes | Message origin and delivery | Invoker, Capabilities, execution, and result |
| Lifetime | Can contain many messages and Invocations | One request |
| Can exist alone | Yes. A Channel can receive a message without starting an Agent. | Yes. A route or schedule can start an Invocation without a Channel. |

Use verified Channel metadata to identify the Agent Invoker, choose a Capability, or select a Workspace Scope. Inspect the Channel and [Invocation](/docs/agents/invocations) together in [Observability](/docs/agents/observability), and verify flows with [Test an Agent](/docs/agents/testing).

To send an application message without an Agent, use the [Channels Server Primitive](/docs/channels).

## Next steps

::card-group
:::card{title="Web chat" icon="i-lucide-messages-square" to="/docs/agents/web-chat"}
Connect and resume a browser chat.
:::

:::card{title="Admission and delivery" icon="i-lucide-inbox" to="/docs/agents/channel-messages"}
Admission, steering, and custody.
:::

:::card{title="Conversations" icon="i-lucide-scroll-text" to="/docs/agents/channel-conversations"}
Export and keep transcripts.
:::

:::card{title="Webhook routes" icon="i-lucide-webhook" to="/docs/agents/channel-webhooks"}
Paths, signatures, and slow webhooks.
:::

:::card{title="Hooks and dispatch" icon="i-lucide-workflow" to="/docs/agents/channel-hooks"}
Hooks, dispatch, and change logs.
:::

:::card{title="Replay history" icon="i-lucide-history" to="/docs/agents/channel-replay"}
Replay without duplicate runs.
:::

:::card{title="GitHub pull requests" icon="i-lucide-git-branch" to="/docs/agents/github-pull-requests"}
Reconcile pull requests and hosted CI.
:::

:::card{title="Pull request triggers" icon="i-lucide-clipboard-check" to="/docs/agents/pull-request-triggers"}
Act on comments and reviews.
:::

:::card{title="Attachments and forms" icon="i-lucide-paperclip" to="/docs/agents/channel-attachments-forms"}
Files, images, and forms.
:::
::
