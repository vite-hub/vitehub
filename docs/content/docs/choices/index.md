---
title: Choices
layout: landing
navigation.title: Overview
description: Turn what people type into choices from your options, for filters, search facets, and command palettes.
seo.title: Text to filters and choices for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-list-checks
---

::product-hero{headline="Turn user text into selections from your options." tagline="Declare options in `defineChoices()`, resolve text on your server, and connect Vue inputs with `useChoices()`."}
  :landing-demo{name="choices"}
::

::code-tree
```ts [server/utils/forecast-choices.ts] fragment
import { defineChoices, toOptions } from 'vite-hub/choices'
import { typesafe } from 'vite-hub/gateways'

// Bridge in: your data becomes options
export const forecast = defineChoices({
  gateway: typesafe(), // reads TYPESAFE_API_KEY
  groups: {
    supplier: {
      label: 'Supplier',
      options: toOptions(suppliers, {
        value: s => s.id,
        label: s => s.name,
      }),
    },
  },
})
```

```ts [server/api/choices.post.ts]
import { defineEventHandler, HTTPError, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { forecast } from '../utils/forecast-choices'

// The route is yours. Add auth and limits here.
export default defineEventHandler(async (event) => {
  const { text } = await readValidatedBody(event, v.parser(v.object({ text: v.string() })))
  const [error, selection] = await forecast.resolve(text)
  if (error) throw new HTTPError({ status: 422, message: error.message })
  return selection
})
```

```vue [FilterBar.vue]
<script setup lang="ts">
import { useChoices } from 'vite-hub/choices/vue'
import type { forecast } from '~~/server/utils/forecast-choices'

const filters = useFilters() // your state
const ai = useChoices<typeof forecast>({
  resolve: (text, { signal }) =>
    $fetch('/api/choices', { method: 'POST', body: { text }, signal }),
  // Bridge out: the selection becomes your state
  onSelect: selection => filters.setSuppliers(selection.supplier),
})
</script>

<template>
  <input v-model="ai.text.value" @keydown.enter="ai.submit()">
</template>
```
::

## Pick it when

Pick Choices for fixed filters or commands. Pick Agents for tools or free text.

::product-features
  :::product-feature-item{title="Never invent an option" icon="i-lucide-list-checks" to="/docs/choices/concepts#the-model-never-invents-a-value"}
  Returns `include` and `exclude`. Every value comes from your options.
  :::

  :::product-feature-item{title="Own the route and state" icon="i-lucide-route" to="/docs/choices/client"}
  Call `resolve()` in your server route. `useChoices()` wires Vue inputs.
  :::

  :::product-feature-item{title="Develop without an API key" icon="i-lucide-flask-conical" to="/docs/choices/limits-and-errors#decisions_r0005"}
  Without a key, presets word-match in dev and tests only.
  :::

  :::product-feature-item{title="Built-in limits and errors" icon="i-lucide-scale" to="/docs/choices/limits-and-errors#limits"}
  Defaults cap 100 options, 300 characters. Cannot compare numbers.
  :::
::

## Next

- [Build a filter box](/docs/choices/get-started)
- [Read the server API](/docs/choices/server-api)

::agent-only
Use Choices to turn free text into a typed selection over options that the app declares. Choices has no routes, no UI, and no store. Write the two bridges: data to options, and selection to state.

Call `resolve()` only on the server, inside a route that you own. Never import the choices value in browser code. Import its type with `import type`. A decision model cannot compare numbers or invent a value, so keep numeric filters in normal controls.

Prove it with `inspect()` first, then with a test gateway that has `ask()`. Do not claim live model behavior without a key.
::
