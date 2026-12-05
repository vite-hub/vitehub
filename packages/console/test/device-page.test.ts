import { describe, expect, it } from "vitest"
import { onboardPrompt, renderDevicePage } from "../src/device-page.ts"
import { renderOAuthPage } from "../src/oauth-page.ts"

describe("device page", () => {
  it("offers the onboarding prompt once the device is authorized", async () => {
    const page = await renderDevicePage().text()
    expect(onboardPrompt).toContain("https://vitehub.dev/docs/console/agent-setup.md")
    expect(page).toContain(`data-prompt="${onboardPrompt}"`)
    expect(page).toContain("Device Authorized")
  })

  it("allows GitHub avatars only on the device page", () => {
    expect(renderDevicePage().headers.get("content-security-policy")).toContain("img-src https://avatars.githubusercontent.com;")
    expect(renderOAuthPage().headers.get("content-security-policy")).not.toContain("img-src")
  })
})
