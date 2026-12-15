# Field Notes

Start a Nuxt publication with an editor on the same development server.

```sh
pnpm dev
```

Open the URL printed by Nuxt. Follow **Open Console** or visit `/admin`. Open **Posts**, edit **The crossing**, compare **Draft** with **Published**, then publish. Reload the public article at `/posts/crossing`. A draft stays private until you publish.

Keep the unsigned dev server on your machine. Set a [Console signing key](https://vitehub.dev/docs/console/signed-requests) before sharing it through a proxy or tunnel.

## Make it yours

- Change the title and description in **Settings**. Edit the home page there too. Published pages appear in the navigation.
- Select an **Image** in a post and add **Alt** text. The uploaded image replaces the static **Cover** when you publish. Use a JPEG, PNG, WebP or AVIF file of up to 8 MiB. Signed previews include the saved draft image. The public cover route serves only published posts. The rest of the Blob store stays private.
- Set search and social metadata in the SEO fields. ViteHub generates `/sitemap.xml`, `/robots.txt` and `/rss.xml`.
- Edit the collections in `server/content.ts`. The first run uses `server/seed.json`. To start empty, remove the `seed` option and import before starting the server. After that, edit or delete the examples in Console and publish. Restarting keeps your changes.
- Use `pnpm vitehub content list posts` to inspect drafts, or add `--ref published` for the public list.

## Read from Vite

The optional `reader` folder is a separate Vite client. It reads `/api/content/list` and links to the posts. Run it in another terminal while the CMS is running.

```sh
cd reader
CMS_URL=http://localhost:3000 pnpm dlx vite
```

Use the origin printed by Nuxt. For production, proxy the same public path on the reader's host. Removing the reader folder does not affect the CMS.

## Deploy

Keep the SQLite file and Blob directory together on a persistent disk for one Node server. Run `pnpm build`, then `node .output/server/index.mjs`, or build the Dockerfile and mount a volume at `/app/.vitehub/data`. Set `VITEHUB_PUBLIC_URL` to the public origin and `VITEHUB_SECRET` to a persistent secret on the host.

To [preview drafts in production](https://vitehub.dev/docs/content/preview#signing-key), set `VITEHUB_CONTENT_KEY` to 32 random bytes encoded as base64 or hex. Generate it once with `openssl rand -base64 32` and keep it in the host's secret store.

On Cloudflare, provision D1 and R2 and apply the included migrations before serving traffic.

On Vercel, use a [hosted libSQL database](https://vitehub.dev/docs/database/hosts#select-a-hosted-database-for-vercel).

1. Create a Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the Vercel project for the build and runtime.
2. Connect a private Vercel Blob store to the project. Verify that Vercel sets `BLOB_READ_WRITE_TOKEN`.
3. With the same Turso variables in your shell, run `pnpm exec vitehub database migrate --remote` before serving traffic.

See [CMS hosts](https://vitehub.dev/docs/cms/hosts) for provisioning and [link the deployed app](https://vitehub.dev/docs/console/get-started#link-a-deployed-app) for signed editorial access. The local editor is only available in development.

Each deployment uses its own storage. Deploying the code alone starts the examples in an empty store. To [move published content and uploads](https://vitehub.dev/docs/content/cli#move-published-content), remove the `seed` option and its import in `server/content.ts` before the destination starts.

## Draft a headline from a comment

On the unsigned local dev server, open `/posts/crossing` and click **Enable comments**. Press **C**, click the headline and send `Title: Against the tide`. The Headline Agent replies in the thread. Click **Review in Console** to compare the draft with the published post. Only **Publish** changes the public page.

The Agent in `server/comments.ts` responds only to a local editor's `Title:` comment on a post headline. Other comments stay in the thread. In production, comments require a signed Console user and the Agent does not run.

You can also draft the title from another terminal in the project.

```sh
pnpm vitehub editor draft crossing "Against the tide"
```

Open the post in Console, compare the draft with the published page, then decide whether to publish. The local Agent uses a deterministic driver, so it needs no model key. It reads the post through `content_get_document` and passes its digest to `content_save_draft`. If another editor saved a change in between, the Agent cannot overwrite it.

The CLI operation in `server/operations/editor/draft.ts` runs only on the unsigned local development server. It supplies the post ID to the Agent in `server/lib/headline.ts`. Both the Content policy and the Agent capability deny publishing. The example registers no public Agent route.
