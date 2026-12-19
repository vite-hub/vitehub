# @vite-hub/i18n

`@vite-hub/i18n` translates the text of a Vue app and its server routes. You write each message in your own language, with no message keys. The build turns each message into an ID, keeps one translation record per message in `locales/`, and the server picks the locale of each request. It needs Nitro 3: use Vite with Nitro 3, or Nuxt 5.

Full docs: [vitehub.dev/docs/i18n](https://vitehub.dev/docs/i18n)

## Install

```sh
pnpm add vite-hub @vite-hub/i18n vue
```

## Enable i18n

Set the locales in the ViteHub options. The first locale is the source locale, the language that you write in the code.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: { host: "node", i18n: { locales: ["en", "es"] } },
})
```

## User reference

- [i18n configuration](https://vitehub.dev/docs/i18n/configure) for Vite and Nuxt setup, `createI18n()`, `useLocale()`, writing messages, `vitehub i18n` (`status`, `export`, `import`, `prune`), and Workspace-backed translations.
- [i18n server API](https://vitehub.dev/docs/i18n/server-api) for `t`, `plural`, `select`, `selectOrdinal`, `msg`, `translate()`, `getLocale()`, `getLocales()`, `setLocale()`, `useTranslations()`, `i18nPlugin()`, and Nitro cache `x-vitehub-locale` / `Vary` headers.

## Contributor exports

- `@vite-hub/i18n` exports `t`, `plural`, `select`, `selectOrdinal`, `msg`, `translate()`, `getLocale()`, `getLocales()`, and `setLocale()`.
- `@vite-hub/i18n/vue` exports `createI18n()`, `i18nPlugin()`, and `useLocale()` for Vue apps.
- `@vite-hub/i18n/server` exports `useTranslations()` and `agentI18n` (for the `i18n()` Agent Capability).
- `@vite-hub/i18n/vite` exports `hubI18n()`, the plugin that `vitehub({ i18n })` adds. It is for `vitehub()` and library authors; an app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

In a ViteHub app, import the same functions from `vite-hub/i18n`, `vite-hub/i18n/vue`, and `vite-hub/i18n/server`.
