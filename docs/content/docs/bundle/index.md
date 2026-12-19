---
title: Bundle reports
description: Measure the client and the server of a production build, the code that loads at startup, and why each package is in the output.
navigation.title: Overview
navigation.order: 1
icon: i-lucide-package
---

A bundle report describes the JavaScript that a production build wrote. After the build, one command tells you, or your coding agent, how big the client and the server are, how much code loads at startup, and why each package is in the output. `@vite-hub/bundle` writes the report and adds the `vitehub bundle` commands.

Use it to find what makes a Worker slow to start, to check that a change makes the output smaller, and to stop a deploy that the host would reject.

## Turn it on

Set `bundle: true` in `vitehub()` or `nuxt.config.ts` (see [Get started](/docs/bundle/get-started#turn-on-the-report)), then build your app and read the report:

```bash [Terminal]
vite build                         # or nuxt build
vitehub bundle                     # client and server size, startup size, largest groups
vitehub bundle why @libsql/client  # the import chain from the entry to the package
```

These commands read `.vitehub/bundle/` directly and do not need a running server. Development builds are not measured.

## What the report says

- **Client and server.** The bytes and gzip bytes of the JavaScript that the build wrote, and of the files that load at startup.
- **Groups.** Each module counts toward one group: a ViteHub package, framework package, dependency, app folder, or generated code.
- **Why.** The shortest import chain from an entry point to a package, file, or group.
- **Routes.** In a Nuxt app, what the browser loads on the first visit to each page route.
- **Against.** The change from a saved report, side by side.
- **Checks.** Problems that the report proves, such as a server that is too large for the host.

Vite apps with Nitro 3, Nuxt 4.7 apps with the `nitro` package, and Nuxt 5 apps are supported. Continue with [Get started](/docs/bundle/get-started), [Read the report](/docs/bundle/report), [Checks](/docs/bundle/checks), or [Reference](/docs/bundle/reference).
