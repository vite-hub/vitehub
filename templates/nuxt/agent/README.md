# Agent

A personal assistant that chats on the web, in Slack and in Discord, reads your Gmail and web pages, and keeps notes in its own Workspace.

![Agent](./screenshot.png)

## Features

- **Agent** (`server/agents/assistant.ts`): one assistant with tools, instructions and saved chats.
- **Gateways**: real models through one AI gateway key, and an AI emulator when there is no key.
- **Auth**: only the owner can use the app. In Slack and Discord, the assistant answers only the owner IDs that you set.
- **Connections**: connect your Google account, so the assistant can search and read Gmail.
- **Channels**: the same assistant answers in Slack, in Discord and on a signed inbox webhook.
- **Presets**: a Gmail labeller (`server/agents/labeller.ts`) sorts new mail into labels.
- **Workspace**, **Source** and **Shell**: the assistant searches the read-only `docs/` folder and writes notes in `notes/`. `server/workspaces/assistant.ts` defines the Workspace.
- **Browser**: Browser runs on Cloudflare only. There, the assistant reads a page on a host that `READ_PAGE_HOSTS` lists, through Browser Run. In dev, on Docker, and on Vercel, `read_page` reports that the host has no Browser.
- **Blob**: file and image attachments in the chat.
- **Rate Limit**: 20 messages and 20 uploads a minute for each user.

## Setup

```sh
npx giget@latest gh:vite-hub/vitehub/templates/nuxt/agent my-agent
cd my-agent
pnpm install
pnpm dev
```

The app runs with no keys. Without `AI_GATEWAY_API_KEY`, the AI emulator answers in dev.

To become the owner:

1. Run `pnpm exec vitehub auth claim`. Set `VITEHUB_ADMIN_CLAIM` in `.env` to the hash that it prints, and keep the code private.
2. Open the app, create an account, and enter the code. Your account gets the `admin` role, and only accounts with that role can use the app.
3. To close sign-up, set `VITEHUB_MEMBERS` to your email. Accounts with the `admin` role always get in.

The Setup page lists every key below, what it turns on, and whether it is set.

## Environment

The Setup page lists each key that has a description, from `env.server` in `nuxt.config.ts` or from the ViteHub package that reads it, such as the Slack and Discord Channels.

| Name | What it unlocks | Required |
| --- | --- | --- |
| `VITEHUB_SECRET` | Signs sessions. | Production |
| `VITEHUB_ADMIN_CLAIM` | The one-time code that makes the first account the owner. | To claim the owner |
| `VITEHUB_MEMBERS` | Only the accounts that it lists, and the owner, can sign up and sign in. | No |
| `VITEHUB_PUBLIC_URL` | The public URL of the app, such as `https://agent.example.com`. Auth uses it as its base URL. Without it, Auth uses the request URL. | Behind a proxy |
| `TURSO_DATABASE_URL` | Stores users and Connections in Turso. Without it, the app uses a SQLite file. Cloudflare uses D1 and ignores it. | Vercel |
| `TURSO_AUTH_TOKEN` | The token of the Turso database. | With Turso |
| `VITEHUB_AGENT_STATE_URL` | Where the Agent keeps its State. The Dockerfile sets a file on the volume. | Vercel |
| `AI_GATEWAY_API_KEY` | Real answers from every model in the picker, through one AI gateway. | No |
| `VITEHUB_EMULATE_URL` | URL of the AI emulator, `http://localhost:4014` when it is not set. | No |
| `INBOX_WEBHOOK_SECRET` | Signs the inbox webhook. | No |
| `SLACK_OWNER_ID` | Your Slack member ID. In Slack, the assistant answers only this person. | For Slack |
| `SLACK_BOT_TOKEN` | Slack bot token that posts replies as the Slack app. | For Slack |
| `SLACK_SIGNING_SECRET` | Slack signing secret that checks the signature of each Slack request. | For Slack |
| `DISCORD_OWNER_ID` | Your Discord user ID. In Discord, the assistant answers only this person. | For Discord |
| `DISCORD_BOT_TOKEN` | Discord bot token that reads and sends messages as the bot. | For Discord |
| `DISCORD_PUBLIC_KEY` | Discord public key that checks the signature of each interaction request. | For Discord |
| `DISCORD_APPLICATION_ID` | Discord application ID of the bot. | For Discord |
| `READ_PAGE_HOSTS` | Comma-separated hosts, such as `example.com,vitehub.dev`, whose pages the assistant can read. Each host matches exactly, so `example.com` does not allow `www.example.com`. Without it, the assistant reads no pages. | No |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google Connection, so the assistant can search and read your Gmail. | No |
| `VITEHUB_CONNECTIONS_KEY` | Encrypts the saved Google grant. Create one with `openssl rand -base64 32`. | With Google |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | The labeller reads and labels your Gmail. The refresh token needs the `gmail.modify` scope. | No |
| `GMAIL_PUBSUB_AUDIENCE`, `GMAIL_PUBSUB_SERVICE_ACCOUNT`, `GMAIL_PUBSUB_SUBSCRIPTION`, `GMAIL_PUBSUB_TOPIC` | Pub/Sub push starts the labeller when mail arrives. | No |

## Channels

| Channel | Webhook URL |
| --- | --- |
| Inbox | `/_vitehub/channels/inbox` |
| Slack | `/_vitehub/agents/assistant/webhooks/slack` |
| Discord | `/_vitehub/agents/assistant/webhooks/discord` |
| Gmail labeller (Pub/Sub push) | `/_vitehub/agents/labeller/webhooks/gmail` |

The labeller starts in dry run: it records the labels it would add and changes nothing. Set `dryRun: false` in the `options` of `server/agents/labeller.ts` to apply them. `pnpm exec vitehub channels sync` creates the labels and starts the Gmail watch on `GMAIL_PUBSUB_TOPIC`.

To send an inbox event, sign the raw body with HMAC-SHA256 and `INBOX_WEBHOOK_SECRET`, and send it in the `x-inbox-signature` header as `sha256=<hex>`.

### Try Slack and Discord in dev

`channels: { simulate: true }` in `nuxt.config.ts` runs Slack and Discord on a simulated chat in `pnpm dev`, with no tokens. Open `/_vitehub/agents/assistant/webhooks/slack` or `/_vitehub/agents/assistant/webhooks/discord` in the browser and chat as the simulated user. The owner rule admits that user only in dev. A production build never simulates a Channel.

### Who the assistant answers

The assistant can read your Gmail, so `access({ chat })` in `server/agents/assistant.ts` refuses every Slack or Discord message that is not from `SLACK_OWNER_ID` or `DISCORD_OWNER_ID`. Without an owner ID, that Channel answers nobody. To let more people in, change `resolve`, and remove `gmail()` first.

Browser Run allows only HTTPS requests to the exact hosts in `READ_PAGE_HOSTS`, including redirects and page assets. `read_page` does not run JavaScript. List only hosts that you trust: a listed host can still receive data in a URL. Chat replies render no raw HTML or remote images.

## Smoke test a deployment

Use a fresh, isolated deployment. The test claims the owner and writes test accounts, chats, files, and notes. Do not run it against an app that holds real data.

1. Run `pnpm exec vitehub auth claim`. Configure the deployment with the printed `VITEHUB_ADMIN_CLAIM` hash, a test-only `INBOX_WEBHOOK_SECRET`, and `READ_PAGE_HOSTS=vitehub.dev,google.com`.
2. Leave AI and Google credentials unset. Configure `VITEHUB_EMULATE_URL` on the deployment to a reachable test AI emulator that uses the rules in `emulator.ts`.
3. In the shell that runs the test, set `VITEHUB_TEMPLATE_AGENT_CLAIM_CODE` to the unclaimed code (not the hash) and set `INBOX_WEBHOOK_SECRET` to the deployment's test secret. For a Cloudflare deployment, also set `VITEHUB_TEMPLATE_AGENT_BROWSER=1`.
4. From the ViteHub repository root, run `node test/templates/run.mjs --template agent --url https://agent-test.example.com`.

Run the URL smoke test on Cloudflare to verify that Browser Run returns page Markdown and blocks redirects to unlisted hosts. The repository's local Wrangler does not support Browser Run Quick Actions. `--mode cloudflare` checks the generated Browser binding and rejects unlisted URLs before navigation.

## Deploy

Set `VITEHUB_SECRET` and `VITEHUB_ADMIN_CLAIM` on every host, then claim the owner on the deployed app.

### Vercel

1. Create a Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the build and the deployment.
2. Connect Upstash KV to the project, and set `VITEHUB_AGENT_STATE_URL` to a libSQL URL, such as a second Turso database.
3. Run `pnpm exec vitehub database migrate` with the Turso variables.
4. Run `pnpm exec vitehub deploy --host vercel`. It creates the Blob store and connects it to the project.

### Cloudflare

1. Run `pnpm exec vitehub deploy --host cloudflare`. It creates the D1 database, the KV namespace and the R2 bucket. The first deploy stops because the D1 migrations are not applied.
2. Apply them with `npx wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json`, then run the deploy again.
3. Set `VITEHUB_SECRET`, `VITEHUB_ADMIN_CLAIM` and the keys as Worker secrets with `npx wrangler secret put`.

### Docker

```sh
NITRO_PRESET=node-server pnpm build
docker build -t my-agent .
docker run -p 3000:3000 -v agent-data:/app/.vitehub/data \
  -e VITEHUB_SECRET=... -e VITEHUB_ADMIN_CLAIM=... my-agent
```

The server applies the database migrations when it starts. The volume keeps the database, the Agent State and the uploads.

Behind a reverse proxy that ends TLS, such as Caddy or nginx:

1. Set `trustProxy: true` in the `vitehub` options of `nuxt.config.ts` before the build. The server then reads `X-Forwarded-Proto` from the proxy, and the rate limits key on the client address, not the address of the proxy. Trust the proxy only when your proxy sets these headers.
2. Set `-e VITEHUB_PUBLIC_URL=https://agent.example.com`, so Auth uses the public `https` URL.
