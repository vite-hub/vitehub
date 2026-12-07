---
title: Sandbox concepts
description: How a Sandbox Task, its provider, and the app that starts it fit together.
navigation.title: Concepts
navigation.order: 11
navigation.group: Concepts
icon: i-lucide-lightbulb
---

A Sandbox is a machine away from your app process. Vercel, Cloudflare, and `container` isolate it. `trusted-host` and Crabbox do not, so use them for trusted code only. `useSandbox()` opens one for commands, files, and ports. A Sandbox Task runs a named package in one. The app chooses the driver in Vite config, and the code stays portable. The driver supplies the isolation, filesystem, network, and process limits, and `capabilities` reports what it can do.

## A run has two sides

The app calls `useSandboxTask(name).run(payload, options)` and gets `[error, data]`. The task gets the payload in its entry point. Validate requests and authenticate users in the app. Pass only the data the task needs.

The result reports the run outcome. No `error` means the entry point returned. It does not give the Sandbox access to your app's filesystem or credentials.

## Provider choice changes the boundary

Cloudflare Sandbox and Vercel Sandbox run the same packages, but their limits and local development differ. Choose the provider in [Hosts](/docs/sandbox/hosts). Check the generated output with the ViteHub CLI before you deploy.

Read [Sandbox Task configuration](/docs/sandbox/configure) for package layout and options. Read [Limits and errors](/docs/sandbox/limits-and-errors) before you accept untrusted input.
