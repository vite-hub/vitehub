// @vitest-environment happy-dom
import { Window } from "happy-dom"
import { createApp, defineComponent, h, nextTick, type Component } from "vue"
import { describe, expect, it, vi } from "vitest"

import { consoleHintPrompt, consoleProblemPrompt, consoleProjectProblemPrompt, consolePromptCodes } from "../src/console/runtime/client/prompts/problem"
import { ConsoleRequestError, consoleNetworkError } from "../src/console/runtime/client/request"
import ConsoleSetupHint from "../src/console/runtime/components/console-setup-hint.vue"
import ConsoleState from "../src/console/runtime/components/console-state.vue"
import { consoleDiagnostic, type ConsoleDiagnosticCode } from "../src/console/runtime/diagnostics"

const UButton = defineComponent({
  props: { label: String, onClick: Function, target: String, to: String },
  setup(props, { slots }) {
    return () => props.to
      ? h("a", { "data-button": props.label, href: props.to, target: props.target }, props.label)
      : h("button", { "data-button": props.label, onClick: props.onClick }, props.label ?? slots.default?.())
  },
})
const UEmpty = defineComponent({
  props: { description: String, title: String },
  setup: (props, { attrs, slots }) => () => h("div", attrs, [h("h2", props.title), slots.description?.() ?? props.description, slots.body?.(), slots.actions?.()]),
})
const UAlert = defineComponent({
  props: { description: String, title: String },
  setup: (props, { attrs, slots }) => () => h("div", attrs, [h("h2", props.title), slots.description?.() ?? props.description, slots.actions?.()]),
})
const UIcon = defineComponent({ props: { name: String }, setup: props => () => h("span", { "data-icon": props.name }) })
const UTooltip = defineComponent({ setup: (_props, { slots }) => () => slots.default?.() })

function render(props: Record<string, unknown>, component: Component = ConsoleState as Component) {
  const root = new Window().document.createElement("div")
  const app = createApp(component, props)
  app.component("UAlert", UAlert).component("UButton", UButton).component("UEmpty", UEmpty).component("UIcon", UIcon).component("UTooltip", UTooltip)
  app.mount(root)
  const buttons = [...root.querySelectorAll("[data-button]")].map(button => button.getAttribute("data-button"))
  return { app, buttons, root }
}

const browserWindow = globalThis as unknown as EventTarget

function goOffline() {
  let onLine = false
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => onLine })
  return {
    async reconnect() {
      onLine = true
      browserWindow.dispatchEvent(new Event("online"))
      await nextTick()
    },
    restore: () => Reflect.deleteProperty(navigator, "onLine"),
  }
}

describe("Console state", () => {
  it("shows a 403 without a dead-end retry", () => {
    const retry = vi.fn()
    const { app, buttons, root } = render({
      error: new ConsoleRequestError(403, {
        code: "CONSOLE_ACCESS_DENIED",
        message: "The Console access policy rejected this account.",
      }),
      retry,
      title: "Could not load Agents",
    })
    try {
      expect(root.querySelector("[role=alert]")).not.toBeNull()
      expect(root.textContent).toContain("Could not load Agents")
      expect(root.textContent).toContain("rejected this account")
      expect(root.textContent).toContain("ask the Console owner for access")
      expect(root.textContent).toContain("CONSOLE_ACCESS_DENIED · 403")
      expect(buttons).toEqual(["Read the docs"])
      expect(root.querySelector("a")?.getAttribute("href")).toBe("https://vitehub.dev/docs/console/access#who-can-call-the-endpoint")
    }
    finally { app.unmount() }
  })

  it("asks to sign in again for a 401", () => {
    const { app, buttons, root } = render({ error: new ConsoleRequestError(401), retry: vi.fn(), title: "Could not load Env" })
    try {
      expect(buttons).toEqual(["Sign in again", "Read the docs"])
      expect([...root.querySelectorAll("p")].map(paragraph => paragraph.textContent)).toEqual(["You are not signed in, or your session ended."])
    }
    finally { app.unmount() }
  })

  it("offers a retry only for a transient failure with a retry handler", () => {
    const retry = vi.fn()
    const transient = render({ error: new ConsoleRequestError(503), retry, title: "Could not load keys" })
    const withoutHandler = render({ error: new ConsoleRequestError(503), title: "Could not load keys" })
    try {
      expect(transient.buttons).toEqual(["Try again", "Read the docs"])
      const view = transient.root.ownerDocument.defaultView
      if (!view) throw new TypeError("Expected a happy-dom window.")
      transient.root.querySelector("[data-button='Try again']")?.dispatchEvent(new view.MouseEvent("click"))
      expect(retry).toHaveBeenCalledOnce()
      expect(withoutHandler.buttons).toEqual(["Read the docs"])
    }
    finally {
      transient.app.unmount()
      withoutHandler.app.unmount()
    }
  })

  it("says the browser is offline and tries again once it is back online", async () => {
    const network = goOffline()
    const retry = vi.fn()
    const unreachable = consoleNetworkError(new TypeError("Failed to fetch"))
    const withRetry = render({ error: unreachable, retry, title: "Couldn't load the database" })
    const withoutRetry = render({ error: unreachable, title: "Couldn't load the database" })
    try {
      expect(withRetry.root.textContent).toContain("This browser is offline")
      expect(withRetry.root.textContent).toContain("CONSOLE_OFFLINE")
      expect(withRetry.root.textContent).not.toContain("restarting")
      await network.reconnect()
      expect(retry).toHaveBeenCalledOnce()
      expect(withRetry.root.textContent).toContain("CONSOLE_UNAVAILABLE")
      expect(withoutRetry.root.textContent).toContain("CONSOLE_UNAVAILABLE")
    }
    finally {
      withRetry.app.unmount()
      withoutRetry.app.unmount()
      network.restore()
    }
  })

  it("does not retry a failure that a retry cannot repair when the browser is back online", async () => {
    const network = goOffline()
    const retry = vi.fn()
    const { app } = render({ error: new ConsoleRequestError(403), retry, title: "Could not load Agents" })
    try {
      await network.reconnect()
      expect(retry).not.toHaveBeenCalled()
    }
    finally {
      app.unmount()
      network.restore()
    }
  })

  it("keeps the compact actions short enough for one sidebar row", () => {
    const { app, buttons, root } = render({ compact: true, error: new ConsoleRequestError(500), retry: vi.fn(), title: "Could not load Agents" })
    try {
      expect(buttons).toEqual(["Try again", "Docs"])
      expect(root.textContent).toContain("· 500")
    }
    finally { app.unmount() }
  })

  it("links the setup guide of the section in an empty state", () => {
    const { app, buttons, root } = render({ description: "Add a KV store.", section: "kv", title: "No keys yet" })
    try {
      expect(root.querySelector("[role=status]")).not.toBeNull()
      expect(root.textContent).toContain("Add a KV store.")
      expect(buttons).toEqual(["Get started"])
      expect(root.querySelector("a")?.getAttribute("href")).toBe("https://vitehub.dev/docs/kv/get-started")
    }
    finally { app.unmount() }
  })

  it("leads with a Copy prompt when the fix is a change to the app, and keeps the fix and docs by hand", () => {
    const { app, buttons, root } = render({ error: new ConsoleRequestError(500, { code: "CONSOLE_KEY_NOT_CONFIGURED" }), retry: vi.fn(), title: "Could not load KV" })
    try {
      const prompt = root.querySelector("[data-slot=copy-prompt-text]")?.textContent
      expect(prompt).toContain("set the `VITEHUB_CONSOLE_KEY_<NAME>` value on its host with the public key shown in its Console link")
      const byHand = root.querySelector("[data-slot=copy-prompt-by-hand]")
      expect(byHand?.textContent).toContain("wrangler secret put")
      expect(byHand?.querySelector("a")?.getAttribute("href")).toBe("https://vitehub.dev/docs/console/signed-requests")
      expect(buttons).toEqual([])
    }
    finally { app.unmount() }
  })

  it("keeps a problem with nothing to change in the app as it was", () => {
    const { app, root } = render({ error: new ConsoleRequestError(503), retry: vi.fn(), title: "Could not load keys" })
    try { expect(root.querySelector("[data-slot=copy-prompt-text]")).toBeNull() }
    finally { app.unmount() }
  })

  it("builds a Copy prompt from the code, fix, and docs of another server problem", () => {
    const docs = "https://vitehub.dev/docs/content/diagnostics/content_r0021"
    const fix = "Remove `kv: false` from `vitehub()` so Content can keep the head in KV."
    const error = new ConsoleRequestError(500, { code: "CONTENT_R0021", message: "The app has no KV store.", fix, docs })
    const { app, root } = render({ error, title: "Could not load Content" })
    try {
      expect(root.querySelector("[data-slot=copy-prompt-text]")?.textContent).toBe(`Fix \`CONTENT_R0021\` in this app: ${fix} Follow ${docs}`)
      expect(root.querySelector("[data-slot=copy-prompt-by-hand]")?.textContent).toContain(fix.replaceAll("`", ""))
    }
    finally { app.unmount() }
  })

  it.each([
    { name: "without a docs link", docs: undefined },
    { name: "with a docs link on another site", docs: "https://example.com/docs/fix" },
  ])("shows the fix of another server problem without a prompt $name", ({ docs }) => {
    const error = new ConsoleRequestError(500, { code: "OWNER_FAILED", message: "The owner failed.", fix: "Restart the owner.", ...(docs ? { docs } : {}) })
    const { app, root } = render({ error, title: "Could not load it" })
    try {
      expect(root.querySelector("[data-slot=copy-prompt-text]")).toBeNull()
      expect(root.textContent).toContain("Restart the owner.")
    }
    finally { app.unmount() }
  })

  it("puts the setup guide of an empty state under Do it by hand when it has a prompt", () => {
    const prompt = "Add ViteHub KV to this app. Follow https://vitehub.dev/docs/kv/get-started"
    const { app, root } = render({ description: "Add a KV store.", prompt, section: "kv", title: "No keys yet" })
    try {
      expect(root.querySelector("[data-slot=copy-prompt-text]")?.textContent).toBe(prompt)
      expect(root.querySelector("[data-slot=copy-prompt-by-hand] a")?.getAttribute("href")).toBe("https://vitehub.dev/docs/kv/get-started")
    }
    finally { app.unmount() }
  })
})

describe("Console problem prompts", () => {
  it("has a prompt for each code whose fix changes the app, and none for the others", () => {
    expect(consolePromptCodes).toEqual(expect.arrayContaining(["CONSOLE_KEY_NOT_CONFIGURED", "CONSOLE_DEVELOPMENT_ONLY", "CONSOLE_FEATURE_DISABLED"]))
    for (const code of consolePromptCodes) expect(consoleProblemPrompt({ code, docs: consoleDiagnostic(code).docs }), code).toMatch(new RegExp(`^Fix \`${code}\``))
    const others: ConsoleDiagnosticCode[] = ["CONSOLE_SIGN_IN_REQUIRED", "CONSOLE_ACCESS_DENIED", "CONSOLE_UNAVAILABLE", "CONSOLE_REQUEST_FAILED", "CONSOLE_NOT_FOUND", "CONSOLE_SIGNATURE_STALE", "CONSOLE_MCP_UNREACHABLE"]
    for (const code of others) expect(consoleProblemPrompt({ code, docs: consoleDiagnostic(code).docs }), code).toBeUndefined()
    expect(consoleProblemPrompt({ code: "OWNER_FAILED", docs: "https://vitehub.dev/docs/kv" })).toBeUndefined()
    expect(consoleProblemPrompt({ code: "CONSOLE_UNAVAILABLE", fix: "Try again.", docs: "https://vitehub.dev/docs/console" })).toBeUndefined()
    expect(consoleProblemPrompt({ code: "OWNER_FAILED", fix: `Set ${"a very long option ".repeat(20)}.`, docs: "https://vitehub.dev/docs/kv" })).toBeUndefined()
  })

  it("has a prompt for a project that must change, and none for one that is down or refused access", () => {
    const docs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"
    expect(consoleProjectProblemPrompt({ kind: "missing", docs })).toMatch(/^Set `console: true`/)
    expect(consoleProjectProblemPrompt({ kind: "signed", code: "CONSOLE_KEY_UNKNOWN", docs })).toMatch(/^Fix `CONSOLE_KEY_UNKNOWN`/)
    expect(consoleProjectProblemPrompt({ kind: "unreachable", docs })).toBeUndefined()
    expect(consoleProjectProblemPrompt({ kind: "failed", code: "CONSOLE_ACCESS_DENIED", docs })).toBeUndefined()
  })

  it("never puts the value of a key in a prompt", () => {
    for (const code of consolePromptCodes) expect(consoleProblemPrompt({ code, docs: consoleDiagnostic(code).docs })).not.toMatch(/VITEHUB_CONSOLE_KEY_\w*=/)
  })

  it("offers local CLI use or signed remote access when the dev server refuses non-loopback calls", () => {
    const code = "CONSOLE_LOOPBACK_ONLY"
    const prompt = consoleProblemPrompt({ code, docs: consoleDiagnostic(code).docs })
    expect(prompt).toContain("use the ViteHub CLI on the dev server's machine")
    expect(prompt).toContain("configure a `VITEHUB_CONSOLE_KEY_<NAME>` public key, and use signed calls")
    expect(prompt).toContain("/console/development#share-a-development-server")
  })

  it("turns an owner hint with docs into a prompt, and leaves one without docs or with another site alone", () => {
    expect(consoleHintPrompt({ message: "Add `authorize` to `defineContent()`.", docs: "https://vitehub.dev/docs/content/configure#access" })).toBe("Add `authorize` to `defineContent()`. Follow https://vitehub.dev/docs/content/configure#access")
    expect(consoleHintPrompt({ message: "Publish documents with Publish instead." })).toBeUndefined()
    expect(consoleHintPrompt({ message: "Add a policy.", docs: "https://example.com/docs" })).toBeUndefined()
    expect(consoleHintPrompt({ message: "you should add a policy.", docs: "https://vitehub.dev/docs/content/configure#access" })).toBeUndefined()
  })
})

describe("Console setup hint", () => {
  const hint = { message: "Add `authorize` to `defineContent()` to decide who may read, edit, and publish documents.", docs: "https://vitehub.dev/docs/content/configure#access" }

  it("leads with a Copy prompt and keeps the sentence and docs link by hand", () => {
    const { app, root } = render({ hint }, ConsoleSetupHint as Component)
    try {
      expect(root.querySelector("[data-slot=copy-prompt-text]")?.textContent).toBe(`${hint.message} Follow ${hint.docs}`)
      expect(root.querySelector("[data-slot=copy-prompt-by-hand] a")?.getAttribute("href")).toBe(hint.docs)
    }
    finally { app.unmount() }
  })

  it("stays one line when inline or without docs", () => {
    for (const props of [{ hint, inline: true }, { hint: { message: hint.message } }]) {
      const { app, root } = render(props, ConsoleSetupHint as Component)
      try {
        expect(root.querySelector("[data-slot=copy-prompt-text]")).toBeNull()
        expect(root.textContent).toContain("authorize")
      }
      finally { app.unmount() }
    }
  })
})
