import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "choices",
  "type": "code-result",
  "label": "your route",
  "summary": "The text \"nord parts except vak supply\" resolves to one included and one excluded supplier, and onSelect writes it to the filters. Empty text returns an error, and nothing is asked.",
  "files": [
    {
      "path": "server/api/choices.post.ts",
      "code": "import { defineEventHandler, HTTPError, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { forecast } from '../utils/forecast-choices'\n\n// The route is yours. Add auth and limits here.\nexport default defineEventHandler(async (event) => {\n  const { text } = await readValidatedBody(event, v.parser(v.object({ text: v.string() })))\n  const [error, selection] = await forecast.resolve(text)\n  if (error) throw new HTTPError({ status: 422, message: error.message })\n  return selection\n})"
    },
    {
      "path": "FilterBar.vue",
      "code": "<script setup lang=\"ts\">\nimport { useChoices } from 'vite-hub/choices/vue'\nimport type { forecast } from '~~/server/utils/forecast-choices'\n\nconst filters = useFilters() // your state\nconst ai = useChoices<typeof forecast>({\n  resolve: (text, { signal }) =>\n    $fetch('/api/choices', { method: 'POST', body: { text }, signal }),\n  // Bridge out: the selection becomes your state\n  onSelect: selection => filters.setSuppliers(selection.supplier),\n})\n</script>\n\n<template>\n  <input v-model=\"ai.text.value\" @keydown.enter=\"ai.submit()\">\n</template>"
    },
    {
      "path": "server/utils/forecast-choices.ts",
      "code": "import { defineChoices, toOptions } from 'vite-hub/choices'\nimport { wordGateway } from 'vite-hub/choices/testing'\n\nconst suppliers = [\n  { id: 'nord', name: 'Nord Parts' },\n  { id: 'vak', name: 'Vak Supply' },\n]\n\nexport const forecast = defineChoices({\n  gateway: wordGateway(),\n  groups: {\n    supplier: {\n      label: 'Supplier',\n      options: toOptions(suppliers, {\n        value: supplier => supplier.id,\n        label: supplier => supplier.name,\n      }),\n    },\n  },\n})"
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
      "body": "supplier · include: nord · exclude: vak"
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
      "body": "The text is empty. Nothing was asked.",
      "note": "The text is empty or longer than limits.text."
    }
  ],
  "steps": [
    {
      "line": 0,
      "show": "ask",
      "hot": "ask"
    },
    {
      "line": 2,
      "hot": "ask"
    },
    {
      "line": 3,
      "show": "state",
      "hot": "state"
    },
    {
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
