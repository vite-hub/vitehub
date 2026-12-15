# create-vitehub

[![npm version](https://img.shields.io/npm/v/create-vitehub)](https://npmx.dev/package/create-vitehub)
[![npm downloads](https://img.shields.io/npm/dm/create-vitehub)](https://npmx.dev/package/create-vitehub)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

Creates a ViteHub app.

```sh
pnpm create vitehub@latest
npm create vitehub@latest
```

Start a journal with the [CMS template](https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/cms) and edit the first post in the local Console at `/admin`.

```sh
pnpm create vitehub@latest journal --template cms --yes
cd journal
pnpm dev
```

`create-vitehub` runs `vitehub init` from [`@vite-hub/cli`](../cli/README.md) with the same flags. In a terminal it asks for the
folder, the framework, the host, and the features, then shows the plan before it writes. Without a terminal, give every
answer as a flag:

```sh
pnpm create vitehub@latest my-app --host node --features kv --yes
npm create vitehub@latest -- my-app --host node --features kv --yes
```

`npm create` needs `--` before the flags. The command prints the same app as a `Stack:` line that you can run again.
User docs: [vitehub init](https://vitehub.dev/docs/cli/project).
