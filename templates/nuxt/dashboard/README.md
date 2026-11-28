# Dashboard

A team feedback hub with public feedback, a blog, and a private inbox. Run it locally with Nuxt or deploy it to Node (including Docker) or Cloudflare Workers. The template does not support Vercel: its hosted databases use Cloudflare D1 and its rate limiting needs a supported host driver.

## Set up the team

1. Install dependencies, run `pnpm exec nuxt prepare`, then run `pnpm db:migrate` for your local databases. On Cloudflare, provision and migrate both D1 databases.
2. Run `pnpm exec vitehub auth claim`. Set `VITEHUB_ADMIN_CLAIM` to the printed hash and keep the one-time code private. Set `VITEHUB_SECRET` on production hosts before starting the app.
3. Create an account and claim the code on the Team access page. To approve other accounts, assign them the `admin` role in the ViteHub Auth Console. Only approved accounts can read the inbox or use the publishing, moderation, and MCP tools. The blog, feedback form, help, and reader comments stay public.

The local Agent uses an emulated model and doesn't need an AI provider key. Production integrations can be configured from the keys listed on the dashboard Setup page.
