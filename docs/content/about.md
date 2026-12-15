---
title: About ViteHub
description: ViteHub is an open-source framework for running server code and Agents on your own host.
---

You choose where your app runs, which model and storage providers it uses, and how to manage credentials, security, and operations. Installing ViteHub creates no account on vitehub.dev and sends no app data to a shared ViteHub service.

## What the project is for

Use the same server API in a local Vite app and on supported production hosts. For example, a route can save a setting in KV or add a job to a queue. An Agent can use the same Server Primitives through Capabilities.

- Your definitions stay in your repository.
- Runtime helpers keep provider bindings out of your app code.
- You can inspect the generated host files before you deploy.
- Coding agents can read installed types, generated files, CLI help, and public docs.

## Open development

The [ViteHub repository](https://github.com/vite-hub/vitehub) contains the source, issues, releases, and project history. The npm packages `vite-hub` and `@vite-hub/*` use the Apache 2.0 license.

Check the [docs](/docs) for the current API, supported hosts, and provider limits. [Contact ViteHub](/contact) for help, bug reports, documentation fixes, or private security reports.
