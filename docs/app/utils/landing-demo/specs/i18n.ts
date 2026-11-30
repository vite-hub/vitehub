// The i18n landing demo. Ported from the landing preview (preview/demos/i18n.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// "Payment received" has no Spanish text yet: vitehub i18n status reports it missing.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "i18n",
  "type": "code-result",
  "label": "Vue · locale es",
  "summary": "The h1 is plain English in the template. Switching to es shows the stored Spanish segment. vitehub i18n status lists the one text that has no Spanish yet.",
  "files": [
    {
      "path": "src/App.vue",
      "code": "<script setup lang=\"ts\">\nimport { useLocale } from 'vite-hub/i18n/vue'\n\nconst { locale, setLocale } = useLocale()\n</script>\n\n<template>\n  <!-- No import and no key: write the English text -->\n  <h1>{{ t`Deploy your agent` }}</h1>\n  <p><Trans>Read the <a href=\"/docs\">docs</a> first.</Trans></p>\n  <button @click=\"setLocale(locale === 'en' ? 'es' : 'en')\">{{ locale }}</button>\n</template>"
    },
    {
      "path": "locales/es/segments/52/5220fa743183ff60.json",
      "code": "{\n  \"hash\": \"5220fa743183ff60\",\n  \"source\": \"Deploy your agent\",\n  \"text\": \"Despliega tu agente\",\n  \"origin\": \"human\",\n  \"review\": \"edited\",\n  \"derived\": \"fresh\",\n  \"updatedAt\": \"2026-11-07T12:00:00.000Z\"\n}"
    },
    {
      "path": "server/api/greeting.ts",
      "code": "import { defineEventHandler, getQuery } from 'h3'\nimport { getLocale, plural, t } from 'vite-hub/i18n'\n\n// No event to pass: `t` reads the locale of this request.\nexport default defineEventHandler((event) => {\n  const count = Number(getQuery(event).count ?? 1)\n  return {\n    locale: getLocale(),\n    message: t`Payment received`,\n    items: plural(count, { one: '# item', other: '# items' }),\n  }\n})"
    }
  ],
  "code": [
    {
      "path": "src/App.vue",
      "lines": [
        "<h1>{{ t`Deploy your agent` }}</h1>",
        "<button @click=\"setLocale(locale === 'en' ? 'es' : 'en')\">{{ locale }}</button>"
      ]
    },
    {
      "path": "locales/es/segments/52/5220fa743183ff60.json",
      "lines": [
        "\"source\": \"Deploy your agent\",",
        "\"text\": \"Despliega tu agente\","
      ]
    },
    {
      "path": "server/api/greeting.ts",
      "lines": [
        "message: t`Payment received`,"
      ]
    }
  ],
  "rows": [
    {
      "id": "en",
      "req": "locale en",
      "status": "h1",
      "body": "Deploy your agent"
    },
    {
      "id": "es",
      "req": "setLocale('es')",
      "status": "h1",
      "tone": "ok",
      "body": "Despliega tu agente"
    },
    {
      "id": "miss",
      "req": "vitehub i18n status",
      "status": "es",
      "tone": "err",
      "body": "4 messages · 75% translated, 1 missing",
      "note": "The missing one is t`Payment received` in server/api/greeting.ts."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "en",
      "hot": "en"
    },
    {
      "at": 1600,
      "line": [
        1,
        2,
        3
      ],
      "show": "es",
      "hot": "es"
    },
    {
      "at": 3000,
      "line": 4,
      "show": "miss",
      "hot": "miss"
    }
  ],
  "hosts": [],
  "off": []
};

export default spec;
