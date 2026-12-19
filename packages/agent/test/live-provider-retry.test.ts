import { expect, it, vi } from "vitest"

interface RetryProbe {
  deliveries?: Array<{ id?: string, marker: string }>
  driver: string
  id?: string
  status?: string
  result?: unknown
}

for (const driver of ["cloudflare", "openworkflow", "vercel", "netlify"]) {
  const url = process.env[`VITEHUB_LIVE_${driver.toUpperCase()}_PLAYGROUND`]
  it.skipIf(!url)(`retries an interrupted Agent delivery on ${driver}`, async () => {
    const marker = crypto.randomUUID()
    async function probe(id?: string): Promise<RetryProbe> {
      const response = await fetch(new URL("/api/tests/agent-retry", url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ driver, marker, id }),
        signal: AbortSignal.timeout(15_000),
      })
      expect(response.status).toBe(200)
      const data = await response.json() as RetryProbe
      expect(data.driver).toBe(driver)
      return data
    }
    const { id } = await probe()
    expect(id).toBeTruthy()
    await vi.waitFor(async () => {
      const state = await probe(id)
      if (driver === "vercel" || driver === "netlify") {
        expect(state.deliveries).toMatchObject([{ marker }, { marker }])
        expect(state.deliveries?.[0]?.id).toBeTruthy()
        expect(state.deliveries?.[1]?.id).toBe(state.deliveries?.[0]?.id)
      } else {
        expect(state).toMatchObject({ status: "completed", result: { attempt: 2, marker } })
      }
    }, { timeout: 180_000, interval: 2_000 })
  }, 210_000)
}
