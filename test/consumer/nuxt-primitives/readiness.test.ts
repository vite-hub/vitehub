import { expect, it, vi } from "vitest"

import { access } from "./access.ts"
import { probeOneNitroWorker, withNitroReadiness } from "./row.ts"

function unavailable() {
  return new Response(null, {
    status: 503,
    statusText: "Dev server is unavailable",
    headers: { refresh: "3" },
  })
}

it("replays a whole worker-local probe after a worker change, not on a stable worker", async () => {
  const error = new Error("rate-limit answered 404")
  const readWorker = vi.fn().mockResolvedValueOnce("first").mockResolvedValue("second")
  const probe = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)
  await probeOneNitroWorker(readWorker, probe)
  expect(probe).toHaveBeenCalledTimes(2)

  const stableProbe = vi.fn().mockRejectedValue(error)
  await expect(probeOneNitroWorker(readWorker, stableProbe)).rejects.toBe(error)
  expect(stableProbe).toHaveBeenCalledTimes(1)
})

it("retries an interrupted Nuxt dev read", async () => {
  const dispatch = vi.fn()
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(new Response("published"))
  const probe = withNitroReadiness("cloudflare-dev", dispatch)
  expect(await (await probe("/published")).text()).toBe("published")
  expect(dispatch).toHaveBeenCalledTimes(2)
})

it.each([400, 201])("returns the form's %i after a Nitro dev interruption", async (status) => {
  const dispatch = vi.fn()
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(new Response(null, { status }))
  const probe = withNitroReadiness("cloudflare-dev", dispatch, { replaySafe: true })
  const path = "/_vitehub/forms/primitive-contact"
  const init = {
    method: "POST",
    body: JSON.stringify({ email: "ada@example.com", message: "hello" }),
    headers: { "idempotency-key": crypto.randomUUID() },
  }
  expect((await probe(path, init)).status).toBe(status)
  expect(dispatch.mock.calls).toEqual([[path, init], [path, init]])
})

it("replays an idempotent run that a Nitro dev rebuild dropped", async () => {
  const dropped = Response.json({ error: true, stack: ["socket hang up", "at Socket.socketOnEnd (node:_http_client:790:25)"], status: 500, message: "HTTPError" }, { status: 500 })
  const dispatch = vi.fn()
    .mockResolvedValueOnce(dropped)
    .mockResolvedValueOnce(Response.json({ sum: 42 }))
  const probe = withNitroReadiness("node-dev", dispatch, { replaySafe: true })
  expect(await (await probe("/api/primitives/sandbox", { method: "POST" })).json()).toEqual({ sum: 42 })
  expect(dispatch).toHaveBeenCalledTimes(2)
})

it("returns application 500s and dropped writes without a replay", async () => {
  const dispatch = vi.fn()
    .mockResolvedValueOnce(Response.json({ message: "boom" }, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ stack: ["socket hang up"] }, { status: 500 }))
  expect((await withNitroReadiness("node-dev", dispatch, { replaySafe: true })("/run", { method: "POST" })).status).toBe(500)
  expect((await withNitroReadiness("node-dev", dispatch)("/run", { method: "POST" })).status).toBe(500)
  expect(dispatch).toHaveBeenCalledTimes(2)
})

it("does not retry Nuxt writes, build probes, or application errors", async () => {
  const dispatch = vi.fn()
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  expect((await withNitroReadiness("cloudflare-dev", dispatch)("/publish", { method: "POST" })).status).toBe(503)
  expect((await withNitroReadiness("cloudflare-build", dispatch, { replaySafe: true })("/publish", { method: "POST" })).status).toBe(503)
  expect((await withNitroReadiness("cloudflare-dev", dispatch, { replaySafe: true })("/application-error", { method: "POST" })).status).toBe(503)
  expect(dispatch).toHaveBeenCalledTimes(3)
})

it("retries the rejected form submission when the Nitro worker restarts", async () => {
  const mode = "cloudflare-dev"
  const origin = "http://127.0.0.1:3000"
  const dispatch = vi.fn()
    .mockResolvedValueOnce({ url: origin })
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(new Response("Enter a valid email.", { status: 400 }))
    .mockResolvedValueOnce(Response.json({ id: "submission" }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ data: { email: "ada@example.com", message: `message from ${mode}` }, form: "primitive-contact", status: "open" }))
  const forms = access.find(row => row.id === "forms")!
  await forms.probe({ appDir: "", fetch: dispatch, mode, origin, target: "cloudflare" })
  expect(dispatch).toHaveBeenCalledTimes(5)
  expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[2])
  const rejectedKey = new Headers(dispatch.mock.calls[1]?.[1]?.headers).get("idempotency-key")
  const acceptedKey = new Headers(dispatch.mock.calls[3]?.[1]?.headers).get("idempotency-key")
  expect(rejectedKey).toBeTruthy()
  expect(acceptedKey).toBeTruthy()
  expect(acceptedKey).not.toBe(rejectedKey)
})
