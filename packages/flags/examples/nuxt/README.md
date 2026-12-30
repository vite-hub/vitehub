# Flags in a Nuxt app

A Nuxt app with ViteHub Auth and one flag, `newEditor`, that a user can turn on for themselves.

```sh
pnpm dev
FLAGS_E2E_URL=http://127.0.0.1:3000 pnpm e2e
```

`e2e.mjs` signs up two users, then changes the flag with `vitehub flags set` while the server runs. It checks that each
user gets their own value, that the `swr` page `/cached` holds only the values of a visitor who is not signed in, and that
a rule for everyone wins over a user's own choice.
