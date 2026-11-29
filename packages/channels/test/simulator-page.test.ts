import { Script } from "node:vm"

import { expect, it } from "vitest"

import { isSimulatorPlatform, renderSimulatorPage, simulatorPlatforms } from "../src/simulator.ts"

function pageConfig(html: string): unknown {
  const script = /<script type="module">([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  new Script(script)
  const json = /\}\)\((\{"agent".*?\}), \{ message:/.exec(script)?.[1]
  return JSON.parse(json ?? "null")
}

it("knows the chat apps that it can draw", () => {
  expect(simulatorPlatforms.every(isSimulatorPlatform)).toBe(true)
  expect(isSimulatorPlatform("whatsapp")).toBe(false)
  expect(isSimulatorPlatform("toString")).toBe(false)
})

it.each(["discord", "slack", "teams", "telegram"] as const)("renders a %s chat from messages, without a route", (platform) => {
  const html = renderSimulatorPage({
    agent: "Support Bot",
    messages: [
      { at: "2026-03-02T09:15:00.000Z", role: "user", text: "My invoice shows the wrong address." },
      { at: new Date("2026-03-02T09:15:20.000Z"), role: "assistant", text: "I updated it. The **new invoice** is in your inbox." },
    ],
    platform,
  })

  expect(html).not.toMatch(/<link|<img|src=/)
  expect(pageConfig(html)).toEqual({
    agent: "Support Bot",
    messages: [
      { at: "2026-03-02T09:15:00.000Z", role: "user", text: "My invoice shows the wrong address." },
      { at: "2026-03-02T09:15:20.000Z", role: "assistant", text: "I updated it. The **new invoice** is in your inbox." },
    ],
    platform: expect.any(String),
    user: "You",
  })
})

it("keeps message text from closing the page script", () => {
  const html = renderSimulatorPage({ agent: "Support Bot", messages: [{ role: "user", text: "</script><img src=x>" }], platform: "slack" })

  expect(html).not.toContain("</script><img")
  expect(pageConfig(html)).toMatchObject({ messages: [{ role: "user", text: "</script><img src=x>" }] })
})

it("keeps the theme that the page asks for, whatever the system theme", () => {
  const css = (theme?: "dark" | "light") => /<style>([\s\S]*)<\/style>/.exec(renderSimulatorPage({ agent: "Support Bot", platform: "teams", theme }))?.[1] ?? ""

  expect(css()).toMatch(/@media \(prefers-color-scheme:\s*dark\)/)
  expect(css("dark")).not.toContain("prefers-color-scheme")
  expect(css("dark")).toContain("@media all")
  expect(css("light")).not.toContain("prefers-color-scheme")
  expect(css("light")).toContain("@media not all")
})

it("links the other simulator pages and marks the current one", () => {
  const html = renderSimulatorPage({
    agent: "Support Bot",
    links: [
      { href: "/demo/discord", platform: "discord" },
      { current: true, href: "/demo/slack", name: "helpdesk", platform: "slack" },
    ],
    platform: "slack",
    route: "/api/chat",
  })

  expect(html).toContain("<span class=\"sim-links\"><a href=\"/demo/discord\">Discord</a><a aria-current=\"page\">Slack (helpdesk)</a></span>")
  expect(pageConfig(html)).toMatchObject({ route: "/api/chat" })
})
