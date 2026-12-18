# @vite-hub/choices

Turn text into choices over options that you declare. A person types "nord parts except vak supply". Your app gets back which options the text includes and excludes. Use it for filters, search facets, command palettes, and builders.

`defineChoices()` is a plain function on the server. It does not know your routes, your UI, or your store. You write the two bridges: from your data to options, and from the selection to your state. ViteHub applications import it as `vite-hub/choices`.

## Install

```sh
pnpm add @vite-hub/choices @vite-hub/gateways advocaat
```

The model call goes through an AI gateway that has `ask()`, such as `typesafe()` or `vercel()` from `@vite-hub/gateways`, to TypeSafe Jev. To use another model, pass any AI SDK model as `model` instead of `gateway`, and install `ai`. See [Run with no API key](https://vitehub.dev/docs/choices/server-api#run-with-no-api-key) for keyless word-match fallback in dev and tests.

## Use

```ts fragment
import { defineChoices, toOptions } from '@vite-hub/choices'
import { typesafe } from '@vite-hub/gateways'

export const forecast = defineChoices({
  name: 'forecast', // a label for logs only
  gateway: typesafe(), // reads TYPESAFE_API_KEY
  groups: {
    supplier: {
      label: 'Supplier',
      options: toOptions(suppliers, { value: s => s.code, label: s => s.name, aliases: s => [s.code] }),
    },
    chart: {
      label: 'Chart',
      multiple: false, // choose one
      options: [{ value: 'line', label: 'Line' }, { value: 'bar', label: 'Bar' }],
    },
  },
})

// In any server code: a route, a queue worker, a test.
const [error, selection] = await forecast.resolve('nord parts except vak supply')
if (error) return handle(error)

selection.supplier // { include: ['S2'], exclude: ['S1'] }
selection.chart // { value: null, confidence: 0, ranked: [{ value: 'line', probability: 0.1 }, ...] }
```

## User reference

- [Choices server API](https://vitehub.dev/docs/choices/server-api) for `defineChoices()`, `toOptions()`, `groups`, `hints`, `context`, `signal`, `onUsage`, `inspect()`, keyless fallback, and `@vite-hub/choices/testing` (`selectionGateway()`, `wordGateway()`).
- [Choices client](https://vitehub.dev/docs/choices/client) for `useChoices()` from `@vite-hub/choices/vue`.
- [Choices limits and errors](https://vitehub.dev/docs/choices/limits-and-errors) for group/option/text limits, `thresholds`, and `DECISIONS_*` codes.

## Contributor contracts and package notes

- **Debounced cancellation in `useChoices()`**: With `debounce` enabled, changing the text cancels the current request immediately, including while waiting for the next request to start.
- **CLI runner**: `vitehub choices list` and `vitehub choices run <file> <text>` run definitions by file path with no registry (`--export <name>`, `--context <json>`, `--inspect`). On a Choices error, `run` prints `{ "error": { "code", "message" } }` and exits with status 1. It reads gateway keys from the shell and `.env` files and loads the file with Vite without the project config, so Nuxt aliases and auto-imports do not resolve.
- **CLI namespace export**: `createChoicesCliNamespace()` from `@vite-hub/choices/cli` returns the same commands for another CLI. It needs `vite`.
