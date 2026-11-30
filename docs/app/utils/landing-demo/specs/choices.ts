// The choices landing demo. Ported from the landing preview (preview/demos/choices.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Empty text returns DECISIONS_R0003 and the model is not asked
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "choices",
  "type": "code-result",
  "label": "your route",
  "summary": "The text \"nord parts except vak supply\" resolves to one included and one excluded supplier, and onSelect writes it to the filters. Empty text returns DECISIONS_R0003.",
  "files": [
    {
      "path": "server/api/choices.post.ts",
      "code": "import { defineEventHandler, HTTPError, readValidatedBody } from 'h3'\nimport * as v from 'valibot'\nimport { forecast } from '../utils/forecast-choices'\n\n// The route is yours. Add auth and limits here.\nexport default defineEventHandler(async (event) => {\n  const { text } = await readValidatedBody(event, v.parser(v.object({ text: v.string() })))\n  const [error, selection] = await forecast.resolve(text)\n  if (error) throw new HTTPError({ status: 422, message: error.message })\n  return selection\n})"
    },
    {
      "path": "FilterBar.vue",
      "code": "<script setup lang=\"ts\">\nimport { useChoices } from 'vite-hub/choices/vue'\nimport type { forecast } from '~~/server/utils/forecast-choices'\n\nconst filters = useFilters() // your state\nconst ai = useChoices<typeof forecast>({\n  resolve: (text, { signal }) =>\n    $fetch('/api/choices', { method: 'POST', body: { text }, signal }),\n  // Bridge out: the selection becomes your state\n  onSelect: selection => filters.setSuppliers(selection.supplier),\n})\n</script>\n\n<template>\n  <input v-model=\"ai.text.value\" @keydown.enter=\"ai.submit()\">\n</template>"
    }
  ],
  "code": [
    {
      "path": "server/api/choices.post.ts",
      "lines": [
        "const [error, selection] = await forecast.resolve(text)",
        "if (error) throw new HTTPError({ status: 422, message: error.message })",
        "return selection"
      ]
    },
    {
      "path": "FilterBar.vue",
      "lines": [
        "onSelect: selection => filters.setSuppliers(selection.supplier),"
      ]
    }
  ],
  "rows": [
    {
      "id": "ask",
      "req": "\"nord parts except vak supply\"",
      "status": "200",
      "tone": "ok",
      "body": "supplier · include: Nord Parts · exclude: Vak Supply"
    },
    {
      "id": "state",
      "req": "filters.setSuppliers()",
      "status": "state",
      "body": "Suppliers: Nord Parts, not Vak Supply"
    },
    {
      "id": "empty",
      "req": "\"\"",
      "status": "422",
      "tone": "err",
      "body": "DECISIONS_R0003 · nothing was asked",
      "note": "The text is empty or longer than limits.text."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "ask",
      "hot": "ask"
    },
    {
      "at": 1500,
      "line": 2,
      "hot": "ask"
    },
    {
      "at": 2700,
      "line": 3,
      "show": "state",
      "hot": "state"
    },
    {
      "at": 4000,
      "line": [
        0,
        1
      ],
      "show": "empty",
      "hot": "empty"
    }
  ],
  "hosts": [],
  "off": []
};

export default spec;
