import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { H3Event, getQuery, readBody } from "h3"
import { afterEach, beforeEach, expect, it } from "vitest"

import { kvResult, kvSetCodes } from "../src/errors.ts"
import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"

let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), "vitehub-kv-request-values-")) })
afterEach(() => rm(base, { force: true, recursive: true }))

async function requestValues() {
  const event = new H3Event(new Request("http://app.test/notes?tag=a&tag=b&page=2", {
    body: "title=Hello&done=on",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  }))
  return { body: await readBody(event), query: getQuery(event) }
}

it("stores the h3 form body and query with every write method", async () => {
  const { body, query } = await requestValues()
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })

  await storage.setItem("note", body)
  await storage.setMany([{ key: "query", value: query }, { key: "nested", value: { body, list: [query] } }])
  expect(await storage.setIfAbsentItem!("claim", body)).toBe(true)

  expect(await readFile(join(base, "key-note"), "utf8")).toBe("{\"title\":\"Hello\",\"done\":\"on\"}")
  expect(await readFile(join(base, "key-query"), "utf8")).toBe("{\"tag\":[\"a\",\"b\"],\"page\":\"2\"}")
  expect(await storage.getItem("nested")).toEqual({ body: { done: "on", title: "Hello" }, list: [{ page: "2", tag: ["a", "b"] }] })
  expect(await storage.deleteIfEqualsItem!("claim", body)).toBe(true)
  await storage.dispose()
})

it("returns KV_INVALID_VALUE for a value that KV cannot store", async () => {
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  const circular: Record<string, unknown> = Object.create(null)
  circular.self = circular

  class Broken {
    toJSON() { throw new Error("no JSON") }
  }

  for (const value of [new Map([["a", 1]]), circular, new Broken()]) {
    const [error] = await kvResult("set", "default", () => storage.setItem("note", value), kvSetCodes)
    expect(error).toMatchObject({ code: "KV_INVALID_VALUE", fix: expect.not.stringContaining("Retry") })
  }
  await storage.dispose()
})
