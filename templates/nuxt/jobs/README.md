# Jobs

A nightly repository reviewer: every night it clones each repository, runs its test and lint scripts in a Sandbox, posts a GitHub commit status, and emails a digest.

![Jobs](./.github/screenshot.png)

## Features

- **Schedule**: `server/schedules/nightly-review.ts` starts the review every day at 03:00 UTC. "Run nightly now" starts it by hand.
- **Queue**: `server/queues/review.ts` starts one Workflow run per repository. If the fourth start attempt fails, Jobs records the failure and includes it in the nightly digest. The handler returns when the run starts, so Queue `concurrency` does not limit how many runs go at once. See [Parallel runs](#parallel-runs).
- **Workflow**: `server/workflows/review.ts` checks out, runs the checks, writes the report, and sends the digest. Each step retries on its own.
- **Sandbox**: `server/sandbox-tasks/review/` installs and runs `npm test` and `npm run lint` in an isolated container.
- **Forge**: clones the repository at its branch and posts the `jobs/nightly-review` commit status.
- **Markdown Template**: `server/utils/review/report.template.md` and `server/emails/digest.md` render the run report and the digest.
- **Email**: sends the digest to `DIGEST_TO`.
- **Realtime**: run steps and log lines appear live in the browser.
- **Database**: `server/databases/default/` keeps repositories, runs, log lines, and digests.
- **Auth**: only the owner can open the app and its API.

## Setup

```bash
pnpm dlx giget@latest gh:vite-hub/vitehub/templates/nuxt/jobs jobs
cd jobs
pnpm install
pnpm exec nuxt prepare
pnpm db:migrate
pnpm dev
```

The Sandbox runs in Docker in dev, so start Docker first.

Only the owner can use Jobs, in dev too. To become the owner:

1. Run `pnpm exec vitehub auth claim`. Keep the printed code private.
2. Set `VITEHUB_ADMIN_CLAIM` to the printed hash, in `.env` for dev or on the host. A deployed app also needs `VITEHUB_SECRET` (`pnpm exec vitehub secret generate`).
3. Restart or deploy, create an account, and enter the code. Other accounts see only the claim form.

## Environment variables

Jobs runs without any key. The Setup page checks the Sandbox, GitHub, Email and links, and lists each key with its status. The key descriptions come from the `env` declarations in `nuxt.config.ts`.

| Name | What it unlocks | Required |
| --- | --- | --- |
| `VITEHUB_SECRET` | Signs sessions. Generate it with `vitehub secret generate`. | In production |
| `VITEHUB_ADMIN_CLAIM` | The hash from `vitehub auth claim`. The account that enters the code becomes the owner. | In production |
| `VITEHUB_PUBLIC_URL` | The public URL of this app, such as `https://jobs.example.com`. Auth, the digest links, and GitHub commit status links use it. Without it, Auth uses the request origin and Vercel links use the deployment URL. | Behind a proxy |
| `DIGEST_TO` | Where the nightly digest goes. Without it, the digest is saved but not sent. | No |
| `DIGEST_FROM` | The sender of the digest. Defaults to `Jobs <jobs@example.com>`. | No |
| `RESEND_API_KEY` | Sends the digest through Resend. Without it, the digest is saved but not sent (dev keeps an outbox). | No |
| `VITEHUB_GITHUB_TOKEN` | Private repository archives and GitHub commit statuses. Public repositories clone without credentials. | No |
| `VITEHUB_GITHUB_APP_ID` | The same as a token, but through a GitHub App installation. | No |
| `VITEHUB_GITHUB_PRIVATE_KEY` | The GitHub App private key, together with the app id. | No |
| `VITEHUB_GITHUB_BASE_URL` | GitHub Enterprise Server. Set it to the API URL, such as `https://github.example.com/api/v3`. | No |
| `VERCEL_TOKEN` | The Sandbox on Vercel outside a Vercel deployment. A Vercel deployment uses OIDC. | No |
| `REDIS_URL` | Realtime across server instances on Node or Vercel. One instance needs no key. | No |
| `TURSO_DATABASE_URL` | A libSQL or Turso database URL. Without it, Node keeps a SQLite file in .vitehub/data, and Cloudflare uses D1. | On Vercel |
| `TURSO_AUTH_TOKEN` | The Turso token for TURSO_DATABASE_URL. | On Vercel |
| `KV_REST_API_URL` | Vercel only. The REST URL of the Upstash Redis store that keeps ViteHub's KV state on Vercel. | On Vercel |
| `KV_REST_API_TOKEN` | The token for KV_REST_API_URL. | On Vercel |
| `CRON_SECRET` | Vercel only. Vercel sends it with each cron call. Without it, the cron route answers `401` and the nightly review never runs. | On Vercel |
| `VITEHUB_GITHUB_WEBHOOK_SECRET` | The secret of a GitHub push webhook. See [Run the checks on each push](#run-the-checks-on-each-push). | No |

## Parallel runs

Jobs does not limit how many reviews run at once. The Queue retries a failed start, and its handler returns as soon as the Workflow run starts, so `concurrency` on `defineQueue` does not limit runs. ViteHub has no Workflow option for this yet. The host sets the only limit, on Sandboxes:

- Cloudflare runs at most 12 Containers at once. Set `sandbox: { tasks: { maxInstances: 3 } }` in `nuxt.config.ts` to change it.
- Vercel limits concurrent Sandboxes per plan.
- Docker starts one container per run, so the Docker host is the limit.

For private repositories, the server downloads a source archive (up to 64 MiB) at the branch's commit and passes only the archive and the SHA to the Sandbox. Archive checkouts have no Git history. Resend gets an idempotency key per batch, so a retried digest step does not send the mail twice.

## Deploy

### Docker

```bash
NITRO_PRESET=node-server pnpm build
docker build -t jobs .
mkdir -p .vitehub/data
docker run -p 3000:3000 \
  -v "$PWD/.vitehub/data:/app/.vitehub/data" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e VITEHUB_SECRET=... -e VITEHUB_ADMIN_CLAIM=... -e VITEHUB_PUBLIC_URL=https://jobs.example.com \
  jobs
```

Each Sandbox Task runs in a Docker container next to the app, so the app needs a Docker daemon.

> [!WARNING]
> A mounted `/var/run/docker.sock` gives the container root access to the host. A repository's test script cannot reach the socket, because it runs in its own container, but anyone who controls the Jobs process controls the host. Run Jobs on its own VM, or set `DOCKER_HOST` to a socket proxy or a remote daemon that only runs Sandbox containers.

The server applies pending migrations to the SQLite file in `.vitehub/data` when it starts.

Behind a reverse proxy that ends TLS, such as Caddy or nginx, set `VITEHUB_PUBLIC_URL` to the https URL, so Auth accepts the browser's `Origin`. Also add `trustProxy: true` to `vitehub` in `nuxt.config.ts` and build again: the server then reads `X-Forwarded-Proto` and takes the client address from `X-Forwarded-For`, so each visitor gets an Auth rate limit of their own. Set it only when your proxy sets these headers, because a client could forge them otherwise. See [Run behind a reverse proxy](https://vitehub.dev/docs/frameworks-hosts/node-self-hosted#run-behind-a-reverse-proxy).

### Cloudflare

```bash
pnpm exec vitehub deploy --host cloudflare
```

The deploy creates the `jobs` D1 database and stops if a migration is pending. Apply it with `pnpm exec wrangler d1 migrations apply jobs --remote --config .output/server/wrangler.json`, then deploy again. Set `VITEHUB_SECRET` and `VITEHUB_ADMIN_CLAIM` as Worker secrets, or pass `--push-env`. The Sandbox uses Cloudflare Containers, which need the Workers Paid plan. Without them, runs record that the checks did not run.

### Vercel

```bash
pnpm exec vitehub deploy --host vercel
```

Set these in the Vercel project before the first deploy:

1. `VITEHUB_SECRET` and `VITEHUB_ADMIN_CLAIM`, as on the other hosts.
2. `CRON_SECRET`, a random string of 16 characters or more, such as the output of `pnpm exec vitehub secret generate`. Vercel sends it with each cron call. Without it, the nightly review never runs, and Setup shows the Schedule as not configured.
3. `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Run `pnpm db:migrate` with the same variables.
4. `KV_REST_API_URL` and `KV_REST_API_TOKEN` from an Upstash Redis store, and `REDIS_URL` so Realtime works across Vercel instances.

The nightly review runs as a Vercel Workflow, and the Sandbox signs in with the deployment's OIDC token.

## Run the checks on each push

Every route under `/api/**` is for the owner only, so a GitHub webhook gets `401` there. Put the webhook in a public route outside `/api`. `verifyWebhook()` checks the GitHub signature with the secret in `VITEHUB_GITHUB_WEBHOOK_SECRET`, the variable that Forge already reads. Give GitHub the same secret, choose the `push` event and the `application/json` content type.

```ts
// server/routes/github.post.ts
import { defineEventHandler, HTTPError } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"
import { verifyWebhook } from "vite-hub/env"

import { repositories } from "../databases/default"
import { createRun, startReview } from "../utils/runs"

export default defineEventHandler(async (event) => {
  const [error, push] = await verifyWebhook(event, { provider: "github", secret: "VITEHUB_GITHUB_WEBHOOK_SECRET" })
  if (error) throw new HTTPError({ status: 401, message: error.message })
  const { ref, repository } = push as { ref?: string, repository?: { full_name: string, default_branch: string } }
  if (!ref || !repository) return { started: 0 }
  const { db } = useDatabase()
  const watched = (await db.select().from(repositories))
    .filter(item => item.source === repository.full_name && ref === `refs/heads/${item.branch || repository.default_branch}`)
  for (const item of watched) await startReview((await createRun(item, "manual")).id)
  return { started: watched.length }
})
```
