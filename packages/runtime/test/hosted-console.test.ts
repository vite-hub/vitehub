import { describe, expect, it, vi } from "vitest"

import { hostedConsoleUrl } from "../src/index.ts"
import { configuredConsoleOrigin, consoleEmbedMessage, hostedConsoleEditorUrl, isConsoleEditorEmbedPath, normalizeConsolePath, normalizeConsoleProjectUrl, readConsoleEmbedMessage } from "../src/internal/console.ts"

describe("hosted Console links", () => {
  it("builds an /open URL with the project and the Console path", () => {
    const url = hostedConsoleUrl("https://app.example.com", "/agents/bot/invocations/abc")
    expect(url).toBe("https://console.vitehub.dev/open?project=https%3A%2F%2Fapp.example.com&path=%2Fagents%2Fbot%2Finvocations%2Fabc")
    const params = new URL(url).searchParams
    expect(params.get("project")).toBe("https://app.example.com")
    expect(params.get("path")).toBe("/agents/bot/invocations/abc")
  })

  it("keeps the application mount, and drops a trailing slash and a pasted Console path", () => {
    expect(new URL(hostedConsoleUrl("https://app.example.com/portal/", "/kv")).searchParams.get("project")).toBe("https://app.example.com/portal")
    expect(new URL(hostedConsoleUrl("https://app.example.com/portal/_vitehub/kv", "/kv")).searchParams.get("project")).toBe("https://app.example.com/portal")
  })

  it.each(["/_vitehub-app", "/portal/_vitehub-assets"])("keeps the application mount %s", (base) => {
    const project = `https://app.example.com${base}`
    expect(normalizeConsoleProjectUrl(`${project}/`)).toBe(project)
    expect(new URL(hostedConsoleUrl(project, "/kv")).searchParams.get("project")).toBe(project)
    expect(normalizeConsoleProjectUrl(`${project}/_vitehub`)).toBe(project)
    expect(normalizeConsoleProjectUrl(`${project}/_vitehub/kv`)).toBe(project)
  })

  it("uses another Console origin", () => {
    expect(hostedConsoleUrl("http://localhost:3000", "/kv", "http://127.0.0.1:4871")).toBe("http://127.0.0.1:4871/open?project=http%3A%2F%2Flocalhost%3A3000&path=%2Fkv")
  })

  it("uses the Console origin that vitehub({ console: { url } }) builds in", () => {
    vi.stubGlobal("__VITEHUB_CONSOLE_URL__", "https://console.example.com")
    try {
      expect(configuredConsoleOrigin()).toBe("https://console.example.com")
      expect(new URL(hostedConsoleUrl("https://app.example.com", "/kv")).origin).toBe("https://console.example.com")
    }
    finally {
      vi.unstubAllGlobals()
    }
    expect(configuredConsoleOrigin()).toBe("https://console.vitehub.dev")
  })

  it("reads VITEHUB_CONSOLE_URL on the server when the build sets no console.url", () => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", "https://console.example.com/")
    try {
      expect(configuredConsoleOrigin()).toBe("https://console.example.com")
      expect(new URL(hostedConsoleUrl("https://app.example.com", "/kv")).origin).toBe("https://console.example.com")
      vi.stubGlobal("__VITEHUB_CONSOLE_URL__", "https://console.build.example.com")
      expect(configuredConsoleOrigin()).toBe("https://console.build.example.com")
    }
    finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it.each(["", "http://console.example.com", "https://console.example.com/console", "https://user@console.example.com", "console.example.com"])("refuses VITEHUB_CONSOLE_URL=%j", (value) => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", value)
    try {
      expect(() => configuredConsoleOrigin()).toThrow(expect.objectContaining({ code: "RUNTIME_CONSOLE_URL_INVALID" }))
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("keeps the query and the fragment of the Console path", () => {
    expect(normalizeConsolePath("/kv?key=a b#value")).toBe("/kv?key=a%20b#value")
    expect(normalizeConsolePath("/agents/~0062/invocations/a%2Fb")).toBe("/agents/~0062/invocations/a%2Fb")
  })

  it("removes the /_vitehub prefix of an app Console path", () => {
    expect(normalizeConsolePath("/_vitehub/agents/bot")).toBe("/agents/bot")
    expect(normalizeConsolePath("/_vitehub")).toBe("/")
    expect(normalizeConsolePath("/_vitehubs")).toBe("/_vitehubs")
  })

  it("rejects paths that leave the Console", () => {
    for (const path of [
      "",
      "kv",
      "https://example.com/kv",
      "javascript:alert(1)",
      "//example.com",
      "/\\example.com",
      "/\t/example.com",
      "/\n/example.com",
      "/.//example.com",
      "/_vitehub//example.com",
    ]) {
      expect(normalizeConsolePath(path), path).toBeUndefined()
      expect(() => hostedConsoleUrl("https://app.example.com", path), path).toThrowError(expect.objectContaining({ code: "RUNTIME_CONSOLE_PATH_INVALID" }))
    }
    expect(normalizeConsolePath("/../../kv")).toBe("/kv")
  })

  it("accepts https projects and http projects on loopback hosts only", () => {
    expect(normalizeConsoleProjectUrl("http://127.0.0.1:4872")).toBe("http://127.0.0.1:4872")
    expect(normalizeConsoleProjectUrl("http://[::1]:3000/app")).toBe("http://[::1]:3000/app")
    for (const project of ["http://app.example.com", "ftp://app.example.com", "javascript:alert(1)", "app.example.com", "https://user:secret@app.example.com"]) {
      expect(normalizeConsoleProjectUrl(project), project).toBeUndefined()
      expect(() => hostedConsoleUrl(project, "/kv"), project).toThrowError(expect.objectContaining({ code: "RUNTIME_CONSOLE_PROJECT_URL_INVALID" }))
    }
  })
})

describe("Console editor embed", () => {
  it("adds the embed query to the /open link", () => {
    const url = new URL(hostedConsoleEditorUrl("https://app.example.com/portal", "/content/posts/hello", "https://console.example.com"))
    expect(url.origin).toBe("https://console.example.com")
    expect(Object.fromEntries(url.searchParams)).toEqual({ project: "https://app.example.com/portal", path: "/content/posts/hello", embed: "editor" })
  })

  it.each(["/content/posts/hello", "/content/settings", "/content/docs/guide/intro", "/content/posts/h%C3%A9llo"])("allows the document editor path %s", (path) => {
    expect(isConsoleEditorEmbedPath(path)).toBe(true)
  })

  it.each(["/", "/env", "/content", "/content/", "/content/-/settings", "/content/../env", "/content/%2e%2e/env", "/content/posts/./hello", "/content/posts/hello?tab=history", "/content/posts/hello#top", "/_vitehub/content/posts/hello", "//content/posts", "/content//hello", "/content/posts/héllo"])("refuses the path %s", (path) => {
    expect(isConsoleEditorEmbedPath(path)).toBe(false)
    expect(() => hostedConsoleEditorUrl("https://app.example.com", path, "https://console.example.com")).toThrow()
  })

  it("reads a message only from the Console origin", () => {
    const data = consoleEmbedMessage("saved")
    expect(readConsoleEmbedMessage({ origin: "https://console.example.com", data }, "https://console.example.com")).toBe("saved")
    expect(readConsoleEmbedMessage({ origin: "https://app.example.com", data }, "https://console.example.com")).toBeUndefined()
    expect(readConsoleEmbedMessage({ origin: "https://console.example.com.evil.test", data }, "https://console.example.com")).toBeUndefined()
  })

  it.each([null, "saved", { event: "saved" }, { source: "vitehub-console-embed", event: "close" }, { source: "other", event: "ready" }])("ignores the message %j", (data) => {
    expect(readConsoleEmbedMessage({ origin: "https://console.example.com", data }, "https://console.example.com")).toBeUndefined()
  })
})
