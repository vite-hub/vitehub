---
title: Hosts for every primitive
navigation.title: Primitive hosts
description: Find the hosts page of each primitive, and read which drivers each one supports before you pick a host.
navigation.order: 67
navigation.group: Deploy and operate
icon: i-lucide-cloud-cog
---

Your code does not change from host to host. A driver does the work on each host, and a driver can lack a feature. Each primitive has a `hosts` page, and most of them have a table that a test checks against the drivers. Read the table before you rely on a feature, or read `capabilities` on the handle at run time. See [Capabilities](/docs/reference/grammar#capabilities).

To see which host runs which driver, read the [support matrix](/docs/hosts/support-matrix). To see the flags of every driver from the terminal, run `vitehub inspect capabilities`.

## Server primitives

| Primitive | Page | The table lists |
| --- | --- | --- |
| Analytics | [Analytics hosts](/docs/analytics/hosts#compare-the-drivers) | Capabilities of each driver |
| Blob | [Blob hosts](/docs/blob/hosts#what-each-host-can-do) | What each host can do |
| Browser | [Browser hosts](/docs/browser/hosts#capabilities) | Capabilities of each driver |
| Channels | [Channels platforms](/docs/channels/hosts#capabilities) | Operations of each adapter |
| Database | [Database hosts](/docs/database/hosts#capabilities) | Capabilities of each driver |
| Email | [Email hosts](/docs/email/hosts#what-each-driver-can-do) | What each driver can do |
| KV | [KV hosts](/docs/kv/hosts#capabilities) | Capabilities of each driver |
| Web Push | [Web Push hosts](/docs/web-push/hosts#what-each-host-needs) | What each host needs |
| Queue | [Queue hosts](/docs/queue/hosts#capabilities) | Capabilities of each host |
| Rate Limit | [Rate Limit hosts](/docs/rate-limit/hosts#compare-the-drivers) | What each driver supports |
| Realtime | [Realtime hosts](/docs/realtime/hosts#capabilities) | Capabilities of each room driver |
| Sandbox | [Sandbox hosts](/docs/sandbox/hosts#capabilities) | Capabilities of each driver |
| Sandbox Task | [Sandbox Task](/docs/sandbox/tasks#reuse-a-sandbox-and-start-warm) | `reuse` and `warmStart` of each driver |
| Schedule | [Schedule hosts](/docs/schedule/hosts#capabilities) | Capabilities of each host |
| Shell | [Shell hosts](/docs/shell/hosts#capabilities) | Capabilities of each driver |
| Source | [Source hosts](/docs/source/hosts#capabilities) | What each loader needs |
| Workflow | [Workflows hosts](/docs/workflow/hosts#capabilities) | Capabilities of each driver |
| Workspace | [Workspace hosts](/docs/workspace/hosts#compare-the-stores) | What each Store supports |

## Other products

Auth, CMS, Comments, Daemon, Logs, and Webhooks have a `hosts` page for their host output and setup, and no capability table: [Auth](/docs/auth/hosts), [CMS](/docs/cms/hosts), [Comments](/docs/comments/hosts), [Daemon](/docs/daemon/hosts), [Logs](/docs/logs/hosts), and [Webhooks](/docs/webhooks/hosts).

Unsupported method calls return `<PRIMITIVE>_OPERATION_UNSUPPORTED` (see [The unsupported error](/docs/reference/grammar#the-unsupported-error)); Realtime flags describe room facts, and Shell commands writing to a read-only Workspace can exit nonzero instead.
