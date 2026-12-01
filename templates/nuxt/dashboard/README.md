# Dashboard

A team feedback hub: customers send feedback and read the blog, and the team triages the inbox, writes posts, and asks an assistant about the numbers.

![Dashboard](./screenshot.png)

## Features

- **Auth** (`server/auth.ts`): email sign-in. Every `/api` route is for the team, except the routes in `access.public`. The team rule is in `shared/team.ts`. A route outside `/api`, such as `server/routes/export.csv.get.ts`, is public: add it to `access.routes` or put it under `server/api/`.
- **Database** (`server/databases/default`): customers and feedback, with Drizzle.
- **Forms** (`server/forms/feedback.ts`): the public feedback form, with a honeypot and a rate limit.
- **Sync** (`server/sync/feedback.ts`): the inbox updates live, and status changes go through the `setStatus` action.
- **Cache** and **KV**: cached public stats, and saved inbox preferences.
- **Blob**: profile pictures.
- **Agent**, **MCP** and **Device**: an inbox assistant, and MCP tools (`server/mcp/tools`) that a client such as Claude can use after OAuth consent. The assistant runs as the signed-in person (`invoker: authenticated()` in `server/agents/assistant.ts`), and its MCP tools see that person as the caller. A Schedule has no signed-in person, so the assistant refuses it with `AUTHENTICATION_REQUIRED`. For a timed report, call `feedbackStats()` from `server/utils/stats.ts` in the Schedule.
- **Choices**: "Filter in words" turns a sentence into inbox filters.
- **Content**, **CMS** and **Comments**: help pages in `content/help`, blog posts that the team writes in the app, and comments. Guests can comment only on `/blog/` pages (`server/comments.ts`).
- **Webhooks** (`server/webhooks/feedback.ts`): a signed POST for each new feedback message. `queue: true` in `nuxt.config.ts` delivers it in the background and retries it.
- **Rate Limit**, **Observability**, **Env** and **i18n**: assistant limits, PostHog events, a Setup page for the keys, and English and Spanish.

## Setup

```sh
npx giget@latest gh:vite-hub/vitehub/templates/nuxt/dashboard my-dashboard
cd my-dashboard
pnpm install
pnpm exec nuxt prepare
pnpm db:migrate
pnpm dev
```

The app runs with no keys. Without `AI_GATEWAY_API_KEY`, the AI emulator answers in dev. Run `pnpm db:seed` to add sample customers and feedback.

To set up the team:

1. Run `pnpm exec vitehub auth claim`. Set `VITEHUB_ADMIN_CLAIM` in `.env` to the hash that it prints, and keep the code private.
2. Open the app, create an account, and enter the code on the Team access page. Your account gets the `admin` role.
3. Give your teammates the `team` role in the ViteHub Console (Auth, Users, Change role). Other accounts see the Team access page.

The Setup page lists the optional keys, what each key turns on, and whether it is set.

### Change the schema

Edit `server/databases/default/index.ts`, then run `pnpm db:generate` to write a migration and `pnpm db:migrate` to apply it. Commit the new folder in `server/databases/default/migrations`.

### Translate

Write text in `t` tags, such as ``t`Inbox` ``. Run `pnpm exec vitehub i18n status` to see the missing Spanish text, then export and import a PO file with `vitehub i18n export es` and `vitehub i18n import es`. The translations go to `locales/es/`.

## Environment

The descriptions come from `env()` in `nuxt.config.ts`, from `server/databases/default`, and from the ViteHub packages, such as the webhook in `server/webhooks/feedback.ts`. The Setup page reads the same text. It does not list `VITEHUB_SECRET`, `VITEHUB_PUBLIC_URL`, `VITEHUB_ADMIN_CLAIM`, and the Turso keys, because the app needs them before it starts.

| Name | What it unlocks | Required |
| --- | --- | --- |
| `VITEHUB_SECRET` | Signs sessions. | Production |
| `VITEHUB_PUBLIC_URL` | The public origin, such as `https://feedback.example.com`. Auth and the MCP OAuth links use it. Without it, they use the request origin. | Behind a proxy |
| `VITEHUB_ADMIN_CLAIM` | The one-time code that makes the first account an admin. | To set up the team |
| `TURSO_DATABASE_URL` | Stores the users, customers, and feedback in Turso. Without it, the app uses a SQLite file. | Vercel |
| `TURSO_AUTH_TOKEN` | The token of the Turso database. | With Turso |
| `AI_GATEWAY_API_KEY` | Real answers from the inbox assistant, through the Vercel AI Gateway. | No |
| `TYPESAFE_API_KEY` | TypeSafe API key for Jev questions, such as the ask() of an Agent. "Filter in words" on the inbox uses it. | No |
| `TYPESAFE_DEFAULT_MODEL` | Jev model that answers ask(), jev-latest when it is not set. | No |
| `FEEDBACK_WEBHOOK_URL` | The receiver URL of the feedback webhook. | No |
| `FEEDBACK_WEBHOOK_SECRET` | Signs the feedback webhook. The receiver checks the signature with it. | No |
| `POSTHOG_API_KEY` | Sends the app events to PostHog. Without it, events go to the server log. | No |

## Deploy

Set `VITEHUB_SECRET` and `VITEHUB_ADMIN_CLAIM` on every host, then claim the code on the deployed app.

### Vercel

1. Create a Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the build and the deployment.
2. Connect Upstash KV to the project. KV holds the cache, the preferences, and the rate limits.
3. Run `pnpm exec nuxt prepare`, then run `pnpm db:migrate` with the Turso variables.
4. Run `pnpm exec vitehub deploy --host vercel`. It creates the Blob store and connects it to the project.

### Cloudflare

1. Run `pnpm exec vitehub deploy --host cloudflare`. It creates the `dashboard` D1 database, the KV namespace and the R2 bucket. The first deploy stops because the D1 migrations are not applied.
2. Apply them with `npx wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json`, then run the deploy again.
3. Set `VITEHUB_SECRET`, `VITEHUB_ADMIN_CLAIM` and the keys as Worker secrets with `npx wrangler secret put`.

### Docker

```sh
NITRO_PRESET=node-server pnpm build
docker build -t my-dashboard .
docker run -p 3000:3000 -v dashboard-data:/app/.vitehub/data \
  -e VITEHUB_SECRET=... -e VITEHUB_ADMIN_CLAIM=... my-dashboard
```

The server applies the database migrations when it starts. The volume keeps the database, KV, and the profile pictures.

Behind a reverse proxy that ends HTTPS, such as Caddy or nginx, set `trustProxy: true` in the `vitehub` block of `nuxt.config.ts` before the build, and set `VITEHUB_PUBLIC_URL` to the public origin:

```ts [nuxt.config.ts]
vitehub: {
  trustProxy: true,
}
```

```sh
docker run -p 3000:3000 -v dashboard-data:/app/.vitehub/data \
  -e VITEHUB_PUBLIC_URL=https://feedback.example.com -e VITEHUB_SECRET=... -e VITEHUB_ADMIN_CLAIM=... my-dashboard
```

With `trustProxy`, the server reads the `https` scheme from `X-Forwarded-Proto` and the client address from `X-Forwarded-For`, so sign-in works and each visitor gets their own rate limit. Set it only when the proxy sets these headers: without a proxy, a client can send its own `X-Forwarded-For` and skip the rate limits.

## Test the Vercel build locally

Start a test-only libSQL server and an Upstash-compatible Redis HTTP endpoint. Set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` if the database requires it, `KV_REST_API_URL`, and `KV_REST_API_TOKEN`, then run `pnpm test:templates --template dashboard --mode vercel --no-gates` from the repository root. The harness migrates the database, writes test data, and starts its own Blob emulator. Do not point it at production storage.
