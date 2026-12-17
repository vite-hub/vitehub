---
title: WebContainer limits and errors
description: What a WebContainer cannot run, and the errors that @vite-hub/web-container throws.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-triangle-alert
---

## Limits

- Node is 24.22.2 (measured in December 2026) and cannot be changed. `engines` and `.nvmrc` are ignored.
- A full Nuxt app is heavy. Measured with the Agent and Dashboard templates: the `node_modules` snapshot is about 112 MiB gzipped, in 6 parts. The first HTTP 200 takes 41 to 97 s. The browser uses about 5 GiB of memory. Use a desktop browser, and let the reader click to boot the app instead of booting on page load.
- `node:sqlite` loads but has no `exec()` or `prepare()`. Use `@libsql/client` with a `file:` URL.
- workerd and Miniflare cannot run, so the Cloudflare preset cannot run locally in a container.
- Outbound `fetch()` from the app is subject to CORS from a StackBlitz origin. A blocked request fails with `SocketError: other side closed`.
- `AsyncLocalStorage` loses its store at the first `await`. `@vite-hub/auth` gives Better Auth a request-state store that works there.
- Spawned arguments lose backslashes. Mount a script file and run it instead of `node -e`.
- Only one container runs per page, and only one `run("dev")` may be active in it.
- The preview origin does not answer a `fetch()` from the page. Show it in an `<iframe>`.
- `createNodeModulesSnapshot()` requires Linux, macOS, or WSL. It rejects Windows before it changes files, because npm's Windows command shims cannot be restored as POSIX bin links.

## Errors

`bootWebContainer()` throws `WEB_CONTAINER_UNSUPPORTED` when the page cannot run a WebContainer, `container.run("dev")` throws `WEB_CONTAINER_DEV_RUNNING` when a dev server is already running, and `createNodeModulesSnapshot()` throws `WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH` when the `lockfile` that you pass no longer matches the app. Each error has a `fix` and a `docs` link to its page in [WebContainer diagnostics](/docs/web-container/diagnostics).

### `RangeError: Offset is outside the bounds of the DataView`

One container failed with this error after two full ViteHub installs. Use one container for each app, and call `teardown()` before you boot the next.

### A second `run("dev")` rejects

Only one `dev` run, or run with `preview: true`, may be active, also while it spawns. Another call rejects with [`WEB_CONTAINER_DEV_RUNNING`](/docs/web-container/diagnostics/web_container_dev_running). Call `kill()` on the first run and await its `exit` before you start it again.
