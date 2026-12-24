---
title: Push limits and errors
description: Message size, request limits, what a push service can see, and every Push error code.
navigation.title: Limits and errors
navigation.order: 5
icon: i-lucide-circle-alert
---

## Limits

| Item | Limit | Notes |
| --- | --- | --- |
| Message | 3,993 bytes | The JSON of `title`, `body`, `url`, `tag`, and `data` together |
| Answer of a push service | 10 seconds | Then the device counts as `failed` |
| Browser route | 60 requests per minute per user | Counted in memory in each server process |
| Many devices on Cloudflare Workers | About 200 in one `send()` | A Worker opens six connections at a time. Split a longer list with [Queue](/docs/queue) |

`push.send()` waits for every push service. To answer a request sooner, send from a [Queue](/docs/queue) job.

## What a push service sees

ViteHub encrypts each message for one browser. The push service sees the address of the device, the size, and the time, but not the text.

The Database holds the address and keys of each device. The private key of your app is sealed with `VITEHUB_SECRET`, so a copy of the Database is not enough to send notifications.

## If you lose `VITEHUB_SECRET`

`push.send()` returns [`PUSH_KEYS_UNREADABLE`](/docs/push/diagnostics/push_keys_unreadable). Delete the row in `vitehub_push_keys`. ViteHub makes a new key pair, and each browser must subscribe again.

## Errors

A wrong option fails when the app starts or builds. The methods of `push` never throw: they return `[error, undefined]`, and `error.code` names what failed. See [Push diagnostics](/docs/push/diagnostics) for every code and how to fix it.
