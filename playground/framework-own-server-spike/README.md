# Framework that owns its server: second spike

Probe for frameworks that own their server and build (SvelteKit 3, Astro 7). Nitro stays the outer server: the framework builds, then the adapter hands Nitro a `{ fetch }` entry. It is not wired into the workspace and is not public API.

- `bridge/host.ts`: the framework-neutral part. In dev it runs Nitro in the Vite process and lets Nitro hand a request it does not answer back to the framework's middleware. In build it runs Nitro's build once, after the framework, with the fields of the user's Vite config.
- `bridge/sveltekit.ts`: `sveltekit({ adapter: vitehub({ kv: true }) })`. The adapter is `packages/vite-hub/src/internal/framework-sveltekit.ts`; the bridge adds the dev half.
- `bridge/astro.ts`: `adapter: vitehub({ kv: true })`. The adapter is `packages/vite-hub/src/internal/framework-astro.ts`; the bridge adds the dev half.
- `sveltekit/`, `astro/`: the same case in both: KV, Queue, Auth, a form, a prerendered page, a page that reads KV, alias, `define`, `--mode` and a user `nitro` key.
- `s3a-check.mjs`: one check for dev, the Node build and local `wrangler dev`. `s3a-run.sh` starts a server and a TLS proxy, runs the check and stops both. `s3a-build.sh` builds for Node and Cloudflare.

Each app was run outside the repository with `bridge/` copied next to its config and packed ViteHub packages in `../packs`. The build half lives in the package: `framework-host.ts` and the two adapters in `packages/vite-hub/src/internal/`. They are internal files without a package export, so the bridge loads them from `node_modules/vite-hub/dist/internal/` by path.
