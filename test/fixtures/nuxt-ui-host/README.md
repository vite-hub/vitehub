# Nuxt UI host tests

This private app compares a host that uses Nuxt UI with the ViteHub kit. It owns the test dependencies and a copy of the previous theme. ViteHub UI and Docs do not install them.

Run `pnpm --filter nuxt-ui-host test:bridge` to compare Tailwind utilities in both themes. Run `pnpm --filter nuxt-ui-host test:motion` to check motion in the host. The ViteHub UI package tests its own parts with UI SDK.
