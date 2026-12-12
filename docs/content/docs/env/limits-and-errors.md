---
title: Env limits and errors
description: Handle structured Env errors with stable codes and JSON-safe context, and check Env configuration before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Structured errors

A failed Env read throws a `ViteHubError` with a stable code and JSON-safe details. Codes separate invalid declarations, sync reads of provider values, missing values, invalid runtime values, and failed sources. Errors from your own build source resolvers stay unchanged.

```ts fragment
import { getViteHubErrorShape } from 'vite-hub/runtime'

try {
  await resolveEnv()
}
catch (error) {
  const shape = getViteHubErrorShape(error)
  if (shape?.code === 'ENV_SOURCE_FAILED') {
    console.error('Env source failed', shape.details?.source)
  }
  throw error
}
```

Error codes have standard messages and minimal details. Source identifiers include `git:branch`, `package.json`, `env`, `provider`, and `custom`. Raw variable names, provider keys, package paths, and provider diagnostics usually stay in `cause`. `ENV_REQUIRED_MISSING` can name the non-secret declaration path and host variables, and `ENV_DECLARATION_INVALID` can name the paths and variable in a canonical-variable collision. If a collision involves a built-in Server Env key such as `env.server.typesafe.apiKey`, remove your duplicate, move your custom source to that path, or rename your key. `error.toJSON()` exposes `code`, `message`, and `details`, never `cause`.

Wrong declaration helper calls and schema results use `ENV_R####` Nostics codes. Build integration bugs use `ENV_B####`.

## Seal errors

[`unseal()`](/docs/env/seal) returns these codes as `[error, undefined]`. Each error has `code`, `why`, `fix`, and `docs`.

### ENV_SEAL_EXPIRED

The `ttl` that `seal()` got has passed. `why` gives the expiry time. Seal a new value, or give `seal()` a longer `ttl`.

### ENV_SEAL_INVALID

The string is not a value from `seal()`, someone changed it, or another root secret sealed it. After a rotation of `VITEHUB_SECRET`, values sealed before it give this code unless the old secret is in `VITEHUB_SECRET_PREVIOUS`. Treat the string as untrusted and seal a new value.

### ENV_SEAL_SCHEMA_MISMATCH

The value opened, but it does not match the `schema` that `unseal()` got. `error.cause` has the schema issues; `why` and `error.toJSON()` do not include them, because they can contain the value. A value that an older deployment sealed can have an older shape. Seal a new value.

### ENV_SEAL_WRONG_PURPOSE

The value was sealed for another purpose. Pass the purpose that `seal()` used. This code shows that a token of one kind, such as a review token, was sent where another kind was expected.

### ENV_SEAL_ARGUMENT_INVALID

`seal()` and `unseal()` throw this code for a bad argument: an empty purpose, a zero `ttl`, a value that `JSON.stringify()` cannot write, or a `secret` shorter than 32 characters or an empty `secret` list.

### ENV_NOT_GENERATED

`useServerEnv()`, `usePublicEnv()`, or another accessor of `vite-hub/env` ran outside a Vite build, for example in a plain `node` script or a test without the Vite plugin. The Env Vite plugin generates the registry that these accessors read. Run the code through `vite dev`, `vite build`, or a framework that uses them, with `vitehub()` and Env on.

## Production checks

Built client code can see Public Env and Vite define values. Put secrets only in Server Env with `secret: true`.

> [!WARNING]
> Secret Env adds type friction and hides values by default, but it does not stop every leak. Unseal late. Never return a secret in responses, logs, traces, or Agent output.

A built server checks for missing required Server Env values that rely on host variables and have no default. It logs one [`ENV_SERVER_VALUES_MISSING`](/docs/env/diagnostics/env_server_values_missing) warning with the missing declarations and their variable names, then continues serving. This check does not validate values or query providers. On Cloudflare, it runs on the first request to each isolate because Workers receive bindings per request. Run `vitehub env check --stage production` before deploying to catch missing values early.
