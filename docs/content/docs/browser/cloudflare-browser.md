---
title: Run browser operations on Cloudflare with ViteHub
description: Select Cloudflare Browser Run, define a browser operation, and verify rendered HTML through a ViteHub server route.
navigation.title: Cloudflare Browser Run
navigation.order: 8
icon: i-lucide-globe
navigation.kind: Guide
---

Use Cloudflare Browser Run when a Worker needs a remote browser. You call each Browser Definition (one browser operation in a file in `server/browsers/`) with `useBrowser(name).run()`.

Follow [Run your first Browser Definition](/docs/browser/get-started) to set `host: 'cloudflare'` and `browser: { remote: true }`, define `page-html`, log in with `wrangler`, build, and run `wrangler dev`. You need a Cloudflare account with Browser Run access; remote mode uses the paid service even in local Wrangler dev. With pnpm 11 or later, first [set the Wrangler builds in `allowBuilds`](/docs/hosts/cloudflare#install-wrangler).

When verifying the route with `curl --fail-with-body`, check the HTTP status before you read the body: a provider or discovery error returns a non-2xx status. Before you publish a route that accepts URLs, add authentication and limit the URLs it can open (see [Network policy](/docs/browser/limits-and-errors#network-policy)).

This guide uses the built-in Cloudflare provider, not Browserbase. For binding options see [Configure Browser](/docs/browser/configure); for local Chromium see [Browser hosts](/docs/browser/hosts). For timeouts, concurrency, and account limits, read [Browser limits](/docs/browser/limits-and-errors) and the [Cloudflare Browser Run docs](https://developers.cloudflare.com/browser-rendering/).
