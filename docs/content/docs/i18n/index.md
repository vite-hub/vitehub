---
title: i18n
layout: landing
navigation.title: Overview
description: Write your app in one language with no message keys. ViteHub collects the messages for translators and serves each request in its own locale.
seo.title: Translate Vite and Nuxt apps with ViteHub i18n
navigation.order: 1
icon: i-ph-translate-light
---

::product-hero{headline="Translate Vue and server text without keys." tagline="Write source text with `t` and `<Trans>`."}
  :landing-demo{name="i18n"}
::

::product-files
```vue [src/App.vue]
<script setup lang="ts">
import { useLocale } from 'vite-hub/i18n/vue'

const { locale, setLocale } = useLocale()
</script>

<template>
  <!-- No import and no key: write the English text -->
  <h1>{{ t`Deploy your agent` }}</h1>
  <p><Trans>Read the <a href="/docs">docs</a> first.</Trans></p>
  <button @click="setLocale(locale === 'en' ? 'es' : 'en')">{{ locale }}</button>
</template>
```

```ts [server/api/greeting.ts]
import { defineEventHandler, getQuery } from 'vite-hub/server'
import { getLocale, plural, t } from 'vite-hub/i18n'

// No event to pass: `t` reads the locale of this request.
export default defineEventHandler((event) => {
  const count = Number(getQuery(event).count ?? 1)
  return {
    locale: getLocale(),
    message: t`Payment received`,
    items: plural(count, { one: '# item', other: '# items' }),
  }
})
```

```json [locales/es/segments/52/5220fa743183ff60.json]
{
  "hash": "5220fa743183ff60",
  "source": "Deploy your agent",
  "text": "Despliega tu agente",
  "origin": "human",
  "review": "edited",
  "derived": "fresh",
  "updatedAt": "2026-11-07T12:00:00.000Z"
}
```
::

## Pick it when

Pick i18n for UI and API strings. Pick Content for long-form Markdown pages.

::product-features
  :::product-feature-item{title="Write text, not keys" icon="i-lucide-text-cursor-input" to="/docs/i18n/configure#write-messages"}
  Use `t` and `<Trans>` in Vue templates without imports. Use `msg` with `translate()` at module top level.
  :::

  :::product-feature-item{title="Pick locale per request" icon="i-lucide-server" to="/docs/i18n/server-api#how-the-server-picks-the-locale"}
  Reads `locale` cookie, `Accept-Language`, then source locale. Server routes pass no `event` via async context.
  :::

  :::product-feature-item{title="Compile IDs and locale chunks" icon="i-lucide-hash" to="/docs/i18n/configure#what-the-build-does"}
  Build on Vite with Nitro 3, Nuxt 4.7 with `nitro`, or Nuxt 5. Rebuild to show new `locales/` edits.
  :::

  :::product-feature-item{title="Manage Diglot and PO files" icon="i-lucide-file-text" to="/docs/i18n/configure#translate-the-messages"}
  Keeps one Diglot file per message and locale. Check gaps with `vitehub i18n status`. Import and export PO files.
  :::
::

## Next

- [Get started with i18n](/docs/i18n/get-started)
- [Configure i18n](/docs/i18n/configure)
- [Read i18n limits and errors](/docs/i18n/limits-and-errors)

::agent-only
Use i18n to translate the text of a Vue app and its server routes. Do not add message keys, and do not add a config file for another i18n library. Write each message in the source language, which is the first entry of `i18n.locales`.

In Vue templates, use ``{{ t`Text` }}`` and `<Trans>` with no import. In scripts and server code, import `t`, `plural`, `select`, `selectOrdinal`, and `msg` from `vite-hub/i18n`. Do not call `t` at the top level of a module. Use `msg` there, and call `translate()` where the code runs.

Check coverage with `pnpm vitehub i18n status --json`. Each translation is a Diglot record in `locales/<locale>/segments/<hh>/<hash>.json`: edit its `text` field only, or use `pnpm vitehub i18n import <locale> <file.po>`. A translation must keep each `{0}` of its message. i18n needs Nitro 3: use Vite with Nitro 3, Nuxt 4.7 with the `nitro` package, or Nuxt 5. Follow the [Nuxt install guide](/docs/frameworks-hosts/nuxt#install-the-module) for the matching ViteHub version.
::
