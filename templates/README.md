# Templates

Starter apps that developers copy. Templates cover both Vite + Nitro 3 and Nuxt on ViteHub.

| Template | Path | App |
| --- | --- | --- |
| Starter | `templates/vite/starter` | A minimal Vite + Nitro app with KV storage and API routes. |
| CMS | [`templates/nuxt/cms`](nuxt/cms/README.md) | A website with a home page, pricing, a changelog, and an editor in the local Console. |
| Dashboard | `templates/nuxt/dashboard` | A SaaS app with a landing page, a blog, and a signed-in dashboard. |
| Agent | `templates/nuxt/agent` | A chat assistant with tools, memory, and channels. |
| Jobs | `templates/nuxt/jobs` | A nightly repository reviewer that runs on a schedule. |

Start an app from a template with `pnpm create vitehub@latest <dir> --template <name>`. The same flag takes `calories`, `email-labeller`, and `my-pull-requests`, which have their own repository in `vite-hub`. [vitehub.dev/templates](https://vitehub.dev/templates) lists all of them, and `docs/test/examples.test.ts` keeps that page and the CLI's list the same. The CLI downloads the template from the release tag of its own version and needs `README.md` and `package.json` in the folder. `packages/cli/test/setup-init-template.test.ts` keeps the CLI's list in sync with `template.json`.

`template.json` in each template lists the primitives that it claims, with the package ids of this repository (`rate-limit`, `markdown-template`).

Jobs supports dev, Node with Docker, Cloudflare, and Vercel. It keeps repositories, runs and digests in the default Database (SQLite, D1, or Turso), and only its owner can use it. See [jobs/README.md](nuxt/jobs/README.md).

## Stack

- Nuxt 4.7 on Nitro 3, with `vite-hub/nuxt`.
- Tailwind 4 and the kit tokens (`@vite-hub/kit/styles/tokens.css` and `tailwind.css`).
- ui-sdk (`@ui-sdk/vue`, `@ui-sdk/core`) for behavior. Do not add `@nuxt/ui` or `reka-ui`.

## Conventions

- Use the default ViteHub APIs. If a template needs a workaround, fix the primitive instead.
- Write the code inline. Do not add a helper that has one caller.
- Write a comment only when the code cannot say it.
- Every third-party key is an optional Env value. The app starts without it, and the Setup page names each value that is missing.
- UI comes from owned components in `app/components/ui`, in shadcn style: ui-sdk parts styled with the kit tokens. Copy a component, then change it in place.
- The Nuxt UI templates are the quality bar for layout, states, and copy.

## Test a template

```sh
pnpm test:templates                                        # all templates in dev mode
pnpm test:templates -- --template dashboard --mode docker  # Node output in a Docker image
pnpm test:templates -- --template jobs --mode cloudflare   # cloudflare_module output on wrangler dev
pnpm test:templates -- --template agent --mode vercel      # Vercel output on the local function bridge
pnpm test:templates -- --template starter --mode vercel    # Vercel output with local Upstash in Docker
pnpm test:templates -- --template agent --url https://agent.example.com
```

The run checks three things:

- Coverage: the templates together claim every developer-facing primitive, except the exemptions in `test/templates/coverage.test.ts`.
- Gates: no `@nuxt/ui` or `reka-ui`, `nuxt typecheck`, and a copy in a temporary folder that installs from npm and builds. Skip them with `--no-gates`.
- Smoke flows: `test/templates/flows.ts` has one flow for each claimed primitive. A `pending` flow fails, so a template is done only when every flow runs.

Each template uses a fixed port (Dashboard 29641, Agent 29642, Jobs 29643, Starter 29644, CMS 29645). Set another one with `--port`.
