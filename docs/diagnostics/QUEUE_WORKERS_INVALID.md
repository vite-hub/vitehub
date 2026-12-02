---
description: "Fix QUEUE_WORKERS_INVALID in ViteHub. The server stops at start because QUEUE_WORKERS is set to a value that is not true or false."
seo.title: "QUEUE_WORKERS_INVALID: Invalid QUEUE_WORKERS value"
---

A Node server that uses the postgres Queue provider stops at start with `QUEUE_WORKERS_INVALID`. The `QUEUE_WORKERS` variable on that server has a value that is not `true` or `false`.

## Why it happens

When the server starts, the postgres provider reads `QUEUE_WORKERS` to know if this process runs jobs. It accepts `true` and `false`, in any case and with spaces around them. An empty or missing variable means `true`. Any other value, such as `0`, `no`, or `off`, throws this error, so a typo cannot silently turn the workers on or off.

## Fix it

```diff [.env]
-QUEUE_WORKERS=0
+QUEUE_WORKERS=false
```

Set `QUEUE_WORKERS=false` on a server process that sends jobs but must not run them, such as a web server. Remove the variable, or set it to `true`, on a process that must run jobs. Then start the server again. The startup log and `vitehub queue list` show `workers: false` on a process that does not run jobs.

## Related

- [Queue hosts](/docs/queue/hosts)
- [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery)
- [Node instances](/docs/frameworks-hosts/node-instances)
