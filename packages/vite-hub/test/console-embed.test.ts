import { describe, expect, it } from "vitest"

import { consoleEmbedAllows, isConsoleEmbed, startConsoleEmbed, tellConsoleEmbedParent } from "../src/console/runtime/client/embed.ts"

function frameParent() {
  const sent: [unknown, string][] = []
  return { sent, postMessage: (message: unknown, targetOrigin: string) => { sent.push([message, targetOrigin]) } }
}

const query = (project: string) => `?project=${encodeURIComponent(project)}&path=%2Fcontent%2Fposts%2Fhello&embed=editor`

describe("the Console editor embed", () => {
  it("posts to the origin of the project only", () => {
    const parent = frameParent()
    startConsoleEmbed(query("https://app.example.com/portal"), parent)
    tellConsoleEmbedParent("ready")
    expect(isConsoleEmbed()).toBe(true)
    expect(parent.sent).toEqual([[{ source: "vitehub-console-embed", event: "ready" }, "https://app.example.com"]])
  })

  it("is the embed for a private http project, which the server can frame", () => {
    const parent = frameParent()
    startConsoleEmbed(query("http://10.0.0.8:3000"), parent)
    tellConsoleEmbedParent("saved")
    expect(isConsoleEmbed()).toBe(true)
    expect(parent.sent).toEqual([[{ source: "vitehub-console-embed", event: "saved" }, "http://10.0.0.8:3000"]])
  })

  it("stays the embed, with no message, when the project is not a URL", () => {
    const parent = frameParent()
    startConsoleEmbed(query("javascript:alert(1)"), parent)
    tellConsoleEmbedParent("ready")
    expect(isConsoleEmbed()).toBe(true)
    expect(parent.sent).toEqual([])
  })

  it("lets the embed show document editor paths only", () => {
    startConsoleEmbed(query("https://app.example.com"), frameParent())
    expect(consoleEmbedAllows("/content/posts/hello")).toBe(true)
    expect(consoleEmbedAllows("/content/posts/other")).toBe(true)
    for (const path of ["/", "/env", "/content", "/content/-/settings", "/agents/bot", "/app-settings/danger"]) expect(consoleEmbedAllows(path), path).toBe(false)
    startConsoleEmbed(query("https://app.example.com"), undefined)
    expect(consoleEmbedAllows("/env")).toBe(true)
  })

  it("is not the embed in a tab or without the embed query", () => {
    startConsoleEmbed(query("https://app.example.com"), undefined)
    expect(isConsoleEmbed()).toBe(false)
    const parent = frameParent()
    startConsoleEmbed("?project=https%3A%2F%2Fapp.example.com&path=%2Fcontent%2Fposts%2Fhello", parent)
    tellConsoleEmbedParent("ready")
    expect(isConsoleEmbed()).toBe(false)
    expect(parent.sent).toEqual([])
  })
})
