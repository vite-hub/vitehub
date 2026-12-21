# Starter

A minimal Vite + Nitro 3 app on ViteHub with KV storage and API routes.

![Starter](./screenshot.png)

## Create an app from this template

```sh
pnpm create vitehub@latest my-app --template starter --yes
cd my-app
pnpm dev
```

Or copy the template folder directly:

```sh
pnpm dlx giget@latest gh:vite-hub/vitehub/templates/vite/starter my-app
cd my-app
pnpm install
pnpm dev
```

## Scripts

- `pnpm dev`: start the Vite dev server on port 3000.
- `pnpm build`: build the client and Nitro server into `.output`.
- `pnpm start`: run the built Node server.
- `pnpm typecheck`: prepare `.vitehub` types and run `tsc --noEmit`.

## Routes

- `/`: minimal client page backed by the server API.
- `GET /api/health`: returns `{ "ok": true }`.
- `GET /api/visits`: returns the current visit count stored in KV.
- `POST /api/visits`: increments the visit count stored in KV.
