---
title: Choices
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Turn what people type into choices from your options, for filters, search facets, and command palettes.
seo.title: Text to filters and choices for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-list-checks
---

::product-hero{install="pnpm add @vite-hub/choices" headline="Turn user text into your declared options." tagline="Define options with `defineChoices()` from `vite-hub/choices` and bind Vue inputs with `useChoices()` from `vite-hub/choices/vue`."}
  :landing-demo{name="choices"}
::

## How it works

::how-it-works
### [List what people can pick](/docs/choices/get-started#declare-your-options)

The model can pick only from your list. It cannot invent a supplier.

```ts [server/utils/forecast-choices.ts] {4-7} fragment
groups: {
  supplier: {
    label: 'Supplier',
    options: toOptions(suppliers, {
      value: supplier => supplier.id,
      label: supplier => supplier.name,
    }),
  },
},
```

| Value | Label |
| --- | --- |
| `nord` | Nord Parts |
| `vak` | Vak Supply |

### [Turn text into values](/docs/choices/server-api#resolve-text)

The answer holds your values, not the words that the person typed.

```ts [server/api/choices.post.ts] {1} fragment
const [error, selection] = await forecast.resolve(text)
if (error) throw new HTTPError({ status: 422, message: error.message })
return selection
```

| Text | Answer |
| --- | --- |
| `nord parts except vak supply` | `{ "supplier": { "include": ["nord"], "exclude": ["vak"] } }` |
| Empty | `422` `The text is empty. Nothing was asked.` |

### [Set your own filters](/docs/choices/client#use-it)

Choices never changes your state. You do it in `onSelect`.

```ts [FilterBar.vue] {5} fragment
const ai = useChoices<typeof forecast>({
  resolve: (text, { signal }) =>
    $fetch('/api/choices', { method: 'POST', body: { text }, signal }),
  // Bridge out: the selection becomes your state
  onSelect: selection => filters.setSuppliers(selection.supplier),
})
```

| Filter | Suppliers |
| --- | --- |
| Shown | Nord Parts |
| Hidden | Vak Supply |
::

## Use it when

| You need | Use |
| --- | --- |
| Turning typed text into fixed filter, facet, or command picks | Choices |
| Single-call JSON extraction or free-form text | [AI Gateways](/docs/gateways) |
| Multi-turn chat or tool calls | [Agents](/docs/agents) |

## Hosts

| Host | Choices coverage |
| --- | --- |
| Node.js | Tested in Nuxt dev and build |
| Cloudflare | Tested in Nuxt dev and build |

No Vite plugin required. See [Nuxt test coverage](/docs/hosts/support-matrix#nuxt).

## Limits

- Defaults cap 40 groups, 100 options per group, 100 total options, and 300 text characters.
- Default thresholds are `option: 0.5` and `supported: 0.6`. Multi-select asks 1 question per option plus 1 `supported` check.
- Models cannot compare numbers or invent values.

See [Limits and errors](/docs/choices/limits-and-errors).

## Next

- [Build a filter box](/docs/choices/get-started)
- [Read the server API](/docs/choices/server-api)

::agent-only
Use Choices to turn free text into a typed selection over options that the app declares. Install `@vite-hub/choices` (plus `@vite-hub/gateways` and `advocaat` for TypeSafe). Import `defineChoices` and `toOptions` from `vite-hub/choices`, `useChoices` from `vite-hub/choices/vue`, and `wordGateway` from `vite-hub/choices/testing`.

Choices has no routes, no UI, and no store. Write the two bridges: data to options, and selection to state. Call `resolve()` only on the server, inside a route that you own. Never import the choices value in browser code; import its type with `import type`. A decision model cannot compare numbers or invent a value, so keep numeric filters in normal controls.

Prove it with `inspect()` first, then with `wordGateway()` or a test gateway that has `ask()`. Do not claim live model behavior without a key.
::
