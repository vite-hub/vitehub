// @vitest-environment happy-dom
import { expect, it } from "vitest"

it("keeps the icon rail beside the sidebar of a page and restores the stored choice after it", async () => {
  localStorage.setItem("vitehub-console:sidebar", "open")
  const { consoleSidebarOpen, setConsoleSidebarBeside, setConsoleSidebarOpen } = await import("../src/console/runtime/client/sidebar")
  expect(consoleSidebarOpen.value).toBe(true)

  setConsoleSidebarBeside(true)
  expect(consoleSidebarOpen.value).toBe(false)

  setConsoleSidebarOpen(true)
  expect(consoleSidebarOpen.value).toBe(true)
  setConsoleSidebarOpen(false)
  expect(localStorage.getItem("vitehub-console:sidebar")).toBe("open")

  setConsoleSidebarOpen(true)
  setConsoleSidebarBeside(false)
  expect(consoleSidebarOpen.value).toBe(true)
  setConsoleSidebarBeside(true)
  expect(consoleSidebarOpen.value).toBe(false)
  setConsoleSidebarBeside(false)
})
