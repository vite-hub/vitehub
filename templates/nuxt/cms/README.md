# Northping

Start a Nuxt website with an editor on the same development server.

![Northping](./screenshot.png)

```sh
pnpm create vitehub@latest my-cms --template cms --yes
cd my-cms
pnpm dev
```

Open the URL printed by Nuxt. Follow **Open Console** or visit `/admin`. Open **Pages**, edit **Plans and pricing**, compare **Draft** with **Published**, then publish. Reload the public page at `/pricing`. A draft stays private until you publish.

Keep the unsigned dev server on your machine. Set a [Console signing key](https://vitehub.dev/docs/console/signed-requests) before sharing it through a proxy or tunnel.

## Make it yours

- Change the title and description in **Settings**. Edit **Home** in Console too. Published pages appear in the navigation.
- Select an **Image** in a page and add **Alt** text. The uploaded image replaces the static **Cover** when you publish. Use a JPEG, PNG, WebP or AVIF file of up to 8 MiB. Signed previews include the saved draft image. The public cover route serves only published pages. The rest of the Blob store stays private.
- Set search and social metadata in the SEO fields. ViteHub generates `/sitemap.xml` and `/robots.txt`.
- Edit the collections in `server/content.ts`. The first run uses `server/seed.json`. To start empty, remove the `seed` option and import before starting the server. After that, edit or delete the examples in Console and publish. Restarting keeps your changes.
- Use `pnpm vitehub content list pages` to inspect drafts, or add `--ref published` for the public list.

## Read from Vite

The optional `reader` folder is a separate Vite client. It reads `/api/content/list` and links to the pages. Run it in another terminal while the CMS is running.

```sh
cd reader
CMS_URL=http://localhost:3000 pnpm dlx vite
```

Use the origin printed by Nuxt. For production, proxy the same public path on the reader's host. Removing the reader folder does not affect the CMS.

## Deploy

Keep the SQLite file and Blob directory together on a persistent disk for one Node server. Run `pnpm build`, then `node .output/server/index.mjs`, or build the Dockerfile and mount a volume at `/app/.vitehub/data`. Set `VITEHUB_PUBLIC_URL` to the public origin and `VITEHUB_SECRET` to a persistent secret on the host.

Console shows a draft in a [signed preview frame](https://vitehub.dev/docs/content/preview#preview-frames). In production, the frame needs `VITEHUB_CONTENT_KEY` set to 32 random bytes encoded as base64 or hex. Without it, Console cannot show drafts. Generate it once with `openssl rand -base64 32` and keep it in the host's secret store.

On Cloudflare, provision D1 and R2 and apply the included migrations before serving traffic.

On Vercel, use a [hosted libSQL database](https://vitehub.dev/docs/database/hosts#select-a-hosted-database-for-vercel).

1. Create a Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the Vercel project for the build and runtime.
2. Connect a private Vercel Blob store to the project. Verify that Vercel sets `BLOB_READ_WRITE_TOKEN`.
3. With the same Turso variables in your shell, run `pnpm exec vitehub database migrate --remote` before serving traffic.

See [CMS hosts](https://vitehub.dev/docs/cms/hosts) for provisioning and [link the deployed app](https://vitehub.dev/docs/console/get-started#link-a-deployed-app) for signed editorial access. The local editor is only available in development.

Each deployment uses its own storage. Deploying the code alone starts the examples in an empty store. To [move published content and uploads](https://vitehub.dev/docs/content/cli#move-published-content), remove the `seed` option and its import in `server/content.ts` before the destination starts.

## Draft a headline from a comment

On the unsigned local dev server, open `/pricing` and click **Enable comments**. Press **C**, click the headline and send `Title: Pricing for small teams`. The Headline Agent replies in the thread. Click **Review in Console** to compare the draft with the published page. Only **Publish** changes the public page.

The Agent in `server/comments.ts` responds only to a local editor's `Title:` comment on a page headline. Other comments stay in the thread. In production, comments require a signed Console user and the Agent does not run.

You can also draft the title from another terminal in the project.

```sh
pnpm vitehub editor draft pricing "Pricing for small teams"
```

Open the page in Console, compare the draft with the published page, then decide whether to publish. The local Agent uses a deterministic driver, so it needs no model key. It reads the page through `content_get_document` and passes its digest to `content_save_draft`. If another editor saved a change in between, the Agent cannot overwrite it.

The CLI operation in `server/operations/editor/draft.ts` runs only on the unsigned local development server. It supplies the page ID to the Agent in `server/lib/headline.ts`. Both the Content policy and the Agent capability deny publishing. The example registers no public Agent route.
