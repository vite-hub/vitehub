# Jobs

A nightly repository reviewer: every night it clones each repository, runs its test and lint scripts in a Sandbox, posts a GitHub commit status, and emails a digest.

![Jobs](./.github/screenshot.png)

## Features

- **Schedule**: `server/schedules/nightly-review.ts` starts the review every day at 03:00 UTC. "Run nightly now" starts it by hand.
- **Queue**: `server/queues/review.ts` starts one Workflow run per repository and retries a start that fails. The runs do not wait for each other, so each one starts its own Sandbox at once.
- **Workflow**: `server/workflows/review/` checks out, runs the checks, writes the report, and sends the digest. Each step retries on its own.
- **Sandbox**: `server/sandbox-tasks/review/` installs and runs `npm test` and `npm run lint` in an isolated container.
- **Forge**: clones the repository at its branch and posts the `jobs/nightly-review` commit status.
- **Markdown Template**: `report.template.md` and `server/emails/digest.md` render the run report and the digest.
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
| `TURSO_DATABASE_URL` | A libSQL or Turso database URL. Without it, Node keeps a SQLite file in .vitehub/data, and Cloudflare uses D1. | No |
| `TURSO_AUTH_TOKEN` | The Turso token for TURSO_DATABASE_URL. | No |
| `KV_REST_API_URL` | Vercel only. The REST URL of the Upstash Redis store that keeps ViteHub's KV state on Vercel. | On Vercel |
| `KV_REST_API_TOKEN` | The token for KV_REST_API_URL. | On Vercel |

For private repositories, the server downloads a source archive (up to 64 MiB) at the branch's commit and passes only the archive and the SHA to the Sandbox. Archive checkouts have no Git history. Resend gets an idempotency key per batch, so a retried digest step does not send the mail twice.

## Deploy

### Docker

```bash
pnpm exec nuxt build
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

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, and run `pnpm db:migrate` with the same variables. Set `KV_REST_API_URL` and `KV_REST_API_TOKEN` from an Upstash Redis store, and `REDIS_URL` so Realtime works across Vercel instances. The nightly review runs as a Vercel Workflow, and the Sandbox signs in with the deployment's OIDC token.

## Run the checks on each push

Every route under `/api/**` is for the owner only, so a GitHub webhook gets `401` there. Put the webhook in a public route outside `/api`, such as `server/routes/github.post.ts`. Read the raw body and check it with `provider.webhooks.verify({ headers, body, secret })` from `useForge().provider()`. Declare the secret with `env({ secret: true })` in `nuxt.config.ts` and give GitHub the same value. Create the run only after the check passes, as `server/api/repositories/[id]/run.post.ts` does.
