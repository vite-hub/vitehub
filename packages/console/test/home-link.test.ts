import { afterEach, describe, expect, it, vi } from "vitest"

import { consoleHomeLink } from "../src/home-link.ts"

afterEach(() => vi.unstubAllEnvs())

function configure(label: string, url: string) {
  vi.stubEnv("VITEHUB_CONSOLE_HOME_LINK_LABEL", label)
  vi.stubEnv("VITEHUB_CONSOLE_HOME_LINK_URL", url)
}

describe("consoleHomeLink", () => {
  it("reads the label and the URL", () => {
    configure(" Team home ", "https://example.com")
    expect(consoleHomeLink()).toEqual({ href: "https://example.com/", label: "Team home" })
  })

  it("needs both values and an https URL", () => {
    for (const [label, url] of [["", ""], ["Home", ""], ["", "https://example.com"], ["Home", "http://example.com"], ["Home", "javascript:alert(1)"], ["Home", "example.com"]] as const) {
      configure(label, url)
      expect(consoleHomeLink(), `${label} ${url}`).toBeUndefined()
    }
  })
})
