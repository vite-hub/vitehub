---
title: CMS template
description: Start a Nuxt website with pages that you edit in a local Console. One command creates the app.
---

![CMS template with the home page of the Northping example site.](/examples/cms-template.png)

CMS is a Nuxt website with an editor on the same development server. You edit a page in the Console, compare the draft with the published page, then publish.

## Create the app

You need Node.js 24.15 or newer.

::tabs{sync="package-manager"}
:::tabs-item{label="pnpm"}
```bash
pnpm create vitehub@latest my-cms --template cms
```
:::
:::tabs-item{label="npm"}
```bash
npm create vitehub@latest -- my-cms --template cms
```
:::
:::tabs-item{label="bun"}
```bash
bun create vitehub@latest my-cms --template cms
```
:::
::

The command downloads the template into a new folder, names the package after the folder, and installs the dependencies. Then start the app.

```bash
cd my-cms
pnpm dev
```

Open the URL that Nuxt prints, then open `/admin`. Edit **Plans and pricing** in **Pages** and publish it. A draft stays private until you publish.

::copy-prompt
Create a ViteHub app from the CMS template. Run `pnpm create vitehub@latest my-cms --template cms --yes`. Open `server/content.ts` first, and read `README.md` for the setup. To deploy, run `pnpm exec vitehub deploy --host cloudflare`. https://vitehub.dev/raw/templates/cms.md has the details.
::

## Open this file first

`server/content.ts` defines the collections of the site: their fields, their routes, and the seed in `server/seed.json`. Change it to add your own page types.

## Built with

- [Content](/docs/content) keeps the pages and their drafts.
- [CMS](/docs/cms) is the editor in the Console.
- [Comments](/docs/comments)
- [Database](/docs/database) keeps the content.
- [Blob](/docs/blob) keeps the uploaded images.
- [Workspaces](/docs/workspace)

## Next step

Deploy the app.

```bash
pnpm exec vitehub deploy --host cloudflare
```

Each deployment has its own storage, so a new deployment starts with the example pages. The README gives the steps for a Node server, Cloudflare, and Vercel. See the [README](https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/cms/README.md) and the [source](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/cms).
