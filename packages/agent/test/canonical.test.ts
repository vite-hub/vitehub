import { expect, it } from "vitest"

import { canonicalJson } from "../src/internal/canonical.ts"

it("preserves dates from admission schemas and sorts nested JSON keys", () => {
  const submitted = new Date(0)
  const body = { messages: [{ submitted, parts: ["first", "second"] }] }
  expect(canonicalJson(body)).toBe(JSON.stringify({ messages: [{ parts: ["first", "second"], submitted }] }))
  expect(canonicalJson(body)).not.toBe(canonicalJson({ messages: [{ submitted: new Date(1), parts: ["first", "second"] }] }))
})
