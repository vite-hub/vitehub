# Realtime notes

This public demo lets guests edit the same notes. Do not enter private data.

Run `pnpm dev` from this directory. To try the built Cloudflare Worker locally,
run `pnpm build`, then `pnpm exec wrangler dev --config .output/server/wrangler.json`.

The Cloudflare Durable Object keeps the shared title and body in its room
journal. The Workspace uses memory and supplies the initial document only.
The demo turns off Workspace autosave and does not offer a save or checkpoint
action.
