import { afterEach, describe, expect, it, vi } from "vitest"

import { url as urlSource } from "../src/index.ts"
import { createWorkspaceSourceRequestExecution } from "../src/sources/request-execution.ts"
import { queryFromParams, serializedQuery } from "../src/sources/request-query.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("request query", () => {
  it("reads repeated keys, empty values, and percent escapes from a URL", () => {
    expect(queryFromParams(new URL("https://status.example.com/q?tag=a&tag=b&empty=&amp=%26&space=a+b&tag=c").searchParams)).toEqual({
      amp: "&",
      empty: "",
      space: "a b",
      tag: ["a", "b", "c"],
    })
    expect(queryFromParams(new URL("https://status.example.com/q").searchParams)).toBeUndefined()
    expect(queryFromParams(new URL("https://status.example.com/q?").searchParams)).toBeUndefined()
  })

  it("writes a declared query to a URL and reads it back", () => {
    expect(serializedQuery({ empty: "", flag: true, n: [1, 2], q: "a b&c=d" })).toEqual({
      empty: "",
      flag: "true",
      n: ["1", "2"],
      q: "a b&c=d",
    })
    expect(serializedQuery({ one: ["x"] })).toEqual({ one: "x" })
    expect(serializedQuery({})).toBeUndefined()
    expect(serializedQuery(undefined)).toBeUndefined()
  })

  it("keeps a declared __proto__ key as data", () => {
    const declared = { ["__proto__"]: ["a", "b"] }
    expect(serializedQuery(declared)).toEqual(declared)
  })
})

describe("request query in Source requests", () => {
  const cases: { name: string, query?: Record<string, unknown>, requested: string, url?: string }[] = [
    { name: "repeated keys", query: { tag: ["a", "b"] }, requested: "?tag=a&tag=b" },
    { name: "empty values", query: { empty: "" }, requested: "?empty=" },
    { name: "numbers and booleans", query: { flag: true, n: [1, 2] }, requested: "?n=1&n=2&flag=true" },
    { name: "percent escapes", query: { q: "a b&c=d/é" }, requested: "?q=a%20b%26c%3Dd%2F%C3%A9" },
    { name: "plus as space", query: { q: "a b&c" }, requested: "?q=a+b%26c" },
    { name: "query in the URL", url: "https://status.example.com/q?tag=a&tag=b&empty=&q=a%20b%26c", requested: "?q=a+b%26c&empty=&tag=a&tag=b" },
  ]

  it.each(cases)("matches and runs a request with $name", async ({ query, requested, url }) => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { headers: { "content-type": "application/json" } }))
    const execution = createWorkspaceSourceRequestExecution({
      name: "request-query-match",
      sources: { status: urlSource({ query, url: url ?? "https://status.example.com/q" }) },
    })!

    await expect(execution.executeSourceRequest({ method: "GET", url: `https://status.example.com/q${requested}` })).resolves.toMatchObject({ status: 200 })
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([
    { name: "a missing repeated value", requested: "?tag=a" },
    { name: "a reordered repeated value", requested: "?tag=b&tag=a" },
    { name: "an extra key", requested: "?tag=a&tag=b&extra=1" },
    { name: "an empty value for a declared value", requested: "?tag=a&tag=" },
  ])("rejects a request with $name", async ({ requested }) => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { headers: { "content-type": "application/json" } }))
    const execution = createWorkspaceSourceRequestExecution({
      name: "request-query-reject",
      sources: { status: urlSource({ query: { tag: ["a", "b"] }, url: "https://status.example.com/q" }) },
    })!

    await expect(execution.executeSourceRequest({ method: "GET", url: `https://status.example.com/q${requested}` })).rejects.toThrow("does not match a declared Source target")
    expect(request).not.toHaveBeenCalled()
  })
})
