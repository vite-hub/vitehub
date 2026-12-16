import { afterEach, describe, expect, it, vi } from "vitest"

import { consoleMediaFileUrl, consoleMediaUrl } from "../src/console/runtime/client/media-library.ts"
import { consoleAppOrigin, consoleProject, projectFetch, resolveProjectUrl, setConsoleProject } from "../src/console/runtime/client/project.ts"
import { consoleLiveDefinition } from "../src/console/runtime/client/presence.ts"
import { parseConsoleDocumentSetup } from "../src/console/runtime/definitions.ts"
import { requestConsoleOperation } from "../src/console/runtime/client/request.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { operationRpcFetch } from "./support/operation-rpc.ts"

const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ ok: true, value: [] }))
const pageProject = consoleProject()

afterEach(() => {
  setConsoleProject(pageProject)
  fetchMock.mockClear()
  vi.unstubAllGlobals()
})

describe("Console project transport", () => {
  it("sends requests to the page origin by default, as before", async () => {
    vi.stubGlobal("fetch", operationRpcFetch(fetchMock))
    expect(consoleProject()).toEqual({ origin: "", base: "" })

    await requestConsoleOperation("kv.list", { store: "default" })

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe("/_vitehub/rpc/kv.list")
    expect(init?.credentials).toBe("same-origin")
    expect(init?.headers).toEqual({ "content-type": "application/json", [consoleRpcHeader]: "1" })
  })

  it("names the origin of the app pages for the page preview", () => {
    expect(consoleAppOrigin("https://console.test")).toBe("https://console.test")
    setConsoleProject({ origin: "https://www.test", base: "" })
    expect(consoleAppOrigin("https://console.test")).toBe("https://www.test")
    setConsoleProject({ origin: "", base: "/p/site", remote: true, app: { origin: "https://www.test", base: "" } })
    expect(consoleAppOrigin("https://console.test")).toBe("https://www.test")
  })

  it("keeps the application mount of the page", async () => {
    vi.stubGlobal("fetch", operationRpcFetch(fetchMock))
    setConsoleProject({ origin: "", base: "/portal" })

    await projectFetch("/_vitehub/rpc", { method: "POST", body: "{}" })

    expect(fetchMock.mock.calls[0]![0]).toBe("/portal/_vitehub/rpc")
  })

  it("uses only the signed Content room through the account project mount", () => {
    const live = (definition: string, signed?: unknown) => consoleLiveDefinition(parseConsoleDocumentSetup({ live: { definition, signed } }))
    expect(live("custom")).toEqual({ definition: "custom" })
    expect(live("content", true)).toEqual({ definition: "content" })

    setConsoleProject({ origin: "", base: "/p/site", remote: true })
    expect(live("content", true)).toEqual({ definition: "content", baseURL: "/p/site" })
    expect(live("content")).toBeUndefined()
    expect(live("content", "true")).toBeUndefined()
    expect(live("custom", true)).toBeUndefined()

    setConsoleProject({ origin: "https://app.example.com", base: "/p/site", remote: true })
    expect(live("content", true)).toBeUndefined()
    vi.stubGlobal("location", { origin: "https://app.example.com" })
    expect(live("content", true)).toEqual({ definition: "content", baseURL: "/p/site" })
  })

  it.each(["/p", "/p/", "/portal", "/p/site/other", "/p/site?x", "/p/site#x", "/p/site\\other", "/p/.", "/p/..", "/p/%2e."])("keeps live editing off an invalid account mount %s", (base) => {
    setConsoleProject({ origin: "", base, remote: true })
    expect(consoleLiveDefinition({ live: { definition: "content", signed: true } })).toBeUndefined()
  })

  it("builds absolute URLs of a remote project and sends no authorization header", async () => {
    vi.stubGlobal("fetch", operationRpcFetch(fetchMock))
    setConsoleProject({ origin: "https://agents.example.com", base: "/portal" })

    await requestConsoleOperation("kv.list", {})

    const [rpcUrl, rpcInit] = fetchMock.mock.calls[0]!
    expect(rpcUrl).toBe("https://agents.example.com/portal/_vitehub/rpc/kv.list")
    expect(rpcInit?.headers).toEqual({ "content-type": "application/json", [consoleRpcHeader]: "1" })
    expect(rpcInit?.credentials).toBe("same-origin")
  })

  it("puts the served URLs of media files on the project origin", () => {
    expect(consoleMediaUrl("/_vitehub/blob/", "a b.png")).toBe("/_vitehub/blob/a%20b.png")

    setConsoleProject({ origin: "https://agents.example.com", base: "/portal" })

    expect(consoleMediaUrl("/_vitehub/blob/", "a b.png")).toBe("https://agents.example.com/_vitehub/blob/a%20b.png")
    expect(consoleMediaFileUrl({ pathname: "a.png", url: "/files/a.png" }, null)).toBe("https://agents.example.com/files/a.png")
    expect(consoleMediaFileUrl({ pathname: "a.png", url: "https://cdn.example.com/a.png" }, null)).toBe("https://cdn.example.com/a.png")
    expect(resolveProjectUrl("//cdn.example.com/a.png")).toBe("//cdn.example.com/a.png")
  })
})
