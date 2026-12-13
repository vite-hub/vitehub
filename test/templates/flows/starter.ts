import { expect } from "vitest"
import * as v from "valibot"

import type { Flow } from "../flows.ts"

const healthSchema = v.object({ ok: v.boolean() })
const visitsSchema = v.object({ count: v.number() })

export const starter: Record<string, Flow> = {
  async kv(app) {
    const healthResponse = await app.fetch("/api/health")
    expect(healthResponse.status).toBe(200)
    const healthRaw: unknown = await healthResponse.json()
    expect(v.parse(healthSchema, healthRaw)).toEqual({ ok: true })

    const beforeResponse = await app.fetch("/api/visits")
    expect(beforeResponse.status).toBe(200)
    const beforeRaw: unknown = await beforeResponse.json()
    const before = v.parse(visitsSchema, beforeRaw).count

    const postResponse = await app.fetch("/api/visits", {
      body: JSON.stringify({ step: 2 }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
    expect(postResponse.status).toBe(200)
    const postedRaw: unknown = await postResponse.json()
    expect(v.parse(visitsSchema, postedRaw).count).toBe(before + 2)

    const afterResponse = await app.fetch("/api/visits")
    expect(afterResponse.status).toBe(200)
    const afterRaw: unknown = await afterResponse.json()
    expect(v.parse(visitsSchema, afterRaw).count).toBe(before + 2)
  },
}
