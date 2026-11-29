# Dashboard

A team feedback hub with public feedback, a blog, and a private inbox. Run it locally with Nuxt, or deploy it to Node (including Docker), Cloudflare Workers, or Vercel.

## Set up the team

1. Install dependencies, run `pnpm exec nuxt prepare`, then run `pnpm db:migrate` for the local database. Run `pnpm db:seed` to add sample customers and feedback. On Cloudflare, provision and migrate the `dashboard` D1 database. On Vercel, set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the build and the deployment, connect Upstash KV and Vercel Blob, and run `pnpm db:migrate` with the same variables.
2. Run `pnpm exec vitehub auth claim`. Set `VITEHUB_ADMIN_CLAIM` to the printed hash and keep the one-time code private. Set `VITEHUB_SECRET` on production hosts before you start the app.
3. Create an account and claim the code on the Team access page. To approve other accounts, give them the `admin` role in the ViteHub Auth Console. Only approved accounts can read the inbox or use the publishing, moderation, and MCP tools. The blog, feedback form, help, and reader comments stay public.

The local Agent uses an emulated model and needs no AI provider key. The Setup page in the dashboard lists the keys for the production integrations.

## Test the Vercel build locally

Use ViteHub packages with KV-backed Rate Limit on Vercel. Start a test-only libSQL server and an Upstash-compatible Redis HTTP endpoint. Set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` if the database requires it, `KV_REST_API_URL`, and `KV_REST_API_TOKEN` before running `pnpm test:templates --template dashboard --mode vercel --no-gates` from the repository root. The harness migrates the database, writes test data, and starts its own Blob emulator; don't point it at production storage.
