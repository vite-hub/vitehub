import { Buffer } from "node:buffer"
import { Readable } from "node:stream"

import { Response as UndiciResponse } from "undici"
import { expect, it, onTestFinished, vi } from "vitest"

import { checkQueueHandlerResponse } from "../src/internal/handler-response.ts"

it("logs cancellation failure without the rejection in production", async () => {
  vi.stubEnv("NODE_ENV", "production")
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {})
  onTestFinished(() => {
    vi.unstubAllEnvs()
    debug.mockRestore()
  })
  const body = new ReadableStream({ cancel: () => Promise.reject(new Error("sensitive cancellation details")) })
  checkQueueHandlerResponse(new Response(body))
  await vi.waitFor(() => expect(debug).toHaveBeenCalledExactlyOnceWith(
    "[vitehub:queue] The Queue handler response body could not be cancelled.",
  ))
})

it("completes a 200 Response from another Fetch implementation with a Web stream body", () => {
  expect(() => checkQueueHandlerResponse(new UndiciResponse("done"))).not.toThrow()
})

it("completes a 200 node-fetch style Response with a Node stream body", () => {
  const body = Readable.from([Buffer.from("done")])
  const nodeFetchStandIn = { [Symbol.toStringTag]: "Response", status: 200, statusText: "OK", headers: new Headers(), body }
  expect(() => checkQueueHandlerResponse(nodeFetchStandIn)).not.toThrow()
  expect(body.destroyed).toBe(true)
})
