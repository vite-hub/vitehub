import { afterEach, expect, it, vi } from "vitest"

import { requestConsole } from "../src/console/runtime/client/request.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import consoleRpcHandler from "../src/console/runtime/server/rpc.ts"
import { installConsoleProjectName, installConsoleSections } from "../src/console/runtime/server/sections.ts"
import "./support/console-access.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

function serveWith(handler: typeof consoleRpcHandler): void {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(input, "http://vitehub.local"), init)
    expect(request.headers.get(consoleRpcHeader)).toBe("1")
    return handler.fetch(request)
  })
}

it("serves consecutive calls from different handler instances", async () => {
  installConsoleSections("/console-rpc-test", ["agents", "usage"])
  installConsoleProjectName("/console-rpc-test", "Stateless Console")
  serveWith(consoleRpcHandler)
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(requestConsole("/_vitehub/api/sections"))
      .resolves.toEqual({ projectName: "Stateless Console", sections: ["agents", "usage"] })
  }

  vi.resetModules()
  const { default: secondHandler } = await import("../src/console/runtime/server/rpc.ts")
  expect(secondHandler).not.toBe(consoleRpcHandler)
  serveWith(secondHandler)
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(requestConsole("/_vitehub/api/sections"))
      .resolves.toEqual({ projectName: "Stateless Console", sections: ["agents", "usage"] })
  }
  await expect(requestConsole("/_vitehub/api/definitions"))
    .rejects.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", message: expect.stringContaining("section"), name: "ConsoleRequestError", status: 400 })
})
