---
title: i18n
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Write your app in one language with no message keys. ViteHub collects the messages for translators and serves each request in its own locale.
seo.title: Translate Vite and Nuxt apps with ViteHub i18n
navigation.order: 1
icon: i-ph-translate-light
---

::product-hero{headline="Translate Vue and server text without keys." tagline="Write source text with `t` and `plural()` from `vite-hub/i18n` and `<Trans>` in Vue. Serve each request's locale."}
---
install: >-
  vitehub add i18n --option 'i18n.locales=["en","es"]'
---
  :landing-demo{name="i18n"}
::

## How it works

::how-it-works
### [Write text, not keys](/docs/i18n/configure#write-messages)

The build finds each message. Numbered tags replace your markup, so translators cannot break a link.

```vue [src/App.vue] {2} fragment
<h1>{{ t`Deploy your agent` }}</h1>
<p><Trans>Read the <a href="/docs">docs</a> first.</Trans></p>
```

| In the template | The translator sees |
| --- | --- |
| `t` | `Deploy your agent` |
| `<Trans>` | `Read the <0>docs</0> first.` |

### [Store each translation](/docs/i18n/configure#translate-the-messages)

Each translation is one file. A message without one shows the English text.

```json [locales/es/segments/52/5220fa743183ff60.json] {2} fragment
"source": "Deploy your agent",
"text": "Despliega tu agente",
```

```sh
$ vitehub i18n status
en           4 messages  source
es           4 messages  75% translated, 1 missing  locales/es
```

### [Match the request locale](/docs/i18n/server-api#how-the-server-picks-the-locale)

The cookie wins over the header. An unknown language gets the source locale.

```ts [server/api/greeting.ts] {4} fragment
export default defineEventHandler((event) => {
  const count = Number(getQuery(event).count ?? 1)
  return {
    locale: getLocale(),
    items: plural(count, { one: '# item', other: '# items' }),
  }
})
```

| `locale` cookie | `Accept-Language` | `locale` | `items`, with `?count=2` |
| --- | --- | --- | --- |
| None | `es-MX` | `es` | `2 artículos` |
| `en` | `es` | `en` | `2 items` |
| None | `fr` | `en` | `2 items` |
::

## Use it when

| You need | Use |
| --- | --- |
| Translated UI strings and server API messages | i18n |
| Long-form Markdown pages translated by locale | [Content](/docs/content) |
| Live translation edits without a rebuild | i18n with [Workspace](/docs/workspace) |

## Hosts

::support-matrix{rows="i18n"}
::

Requires Nitro 3 with request async context.

## Limits

- Use Vite with Nitro 3, Nuxt 4.7+ with `nitro`, or Nuxt 5. On Nuxt 4.7, `i18n.workspace` is unsupported.
- Workspace catalogs poll the `published` head at most once every 5 seconds. The live catalog route ignores the app base URL.
- `save()` rejects messages exceeding 256 distinct tag sequences per ICU branch expansion with `I18N_INVALID_TRANSLATION`.

See [Limits and errors](/docs/i18n/limits-and-errors).

## Next

- [Translate your first page](/docs/i18n/get-started)
- [Read the server API](/docs/i18n/server-api)

::agent-only
Use i18n to translate a Vue app and its server routes without message keys. Enable it with `vitehub add i18n --option 'i18n.locales=["en","es"]'` with the source language first. Do not add another i18n library config.

In Vue templates, write ``{{ t`Text` }}`` and `<Trans>` with no import. In scripts and server routes, import `t`, `plural`, `select`, `selectOrdinal`, and `msg` from `vite-hub/i18n`, and `useLocale` from `vite-hub/i18n/vue`. Never call `t` at module top level; wrap it in `msg` and call `translate()` inside a request or component.

Check coverage with `pnpm vitehub i18n status --json`. Each translation is a Diglot record in `locales/<locale>/segments/<hh>/<hash>.json`; edit only `text`, or run `pnpm vitehub i18n import <locale> <file.po>`. Keep every `{0}` placeholder and `<0>` tag intact. i18n needs Nitro 3: Vite with Nitro 3, Nuxt 4.7 with `nitro`, or Nuxt 5. Prove it with a request carrying `Accept-Language` for each configured locale and `vitehub i18n status --json`.
::
