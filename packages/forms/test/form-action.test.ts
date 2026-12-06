// @vitest-environment happy-dom
import { Field, FieldError, FieldLabel } from "@ui-sdk/vue/field"
import { Input } from "@ui-sdk/vue/input"
import * as v from "valibot"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { createApp, defineComponent, h, nextTick, ref } from "vue"
import { z } from "zod"

import { createMemoryFormsStore, defineForm, handleFormRequest } from "../src/index.ts"
import { FormHoneypot, formRoute, useFormAction } from "../src/vue.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Component } from "vue"

const Contact = v.object({
  email: v.pipe(v.string(), v.email("Enter a valid email.")),
  seats: v.pipe(v.number(), v.maxValue(10, "Ten seats at most.")),
  message: v.pipe(v.string(), v.minLength(5, "Write a little more.")),
})

const ContactForm = defineComponent({
  setup() {
    const { attrs, errors, sent, error, pending, clear } = useFormAction("contact")
    const field = (name: string, label: string, type: string) => h(Field, { name, invalid: errors.value[name] ? true : undefined }, () => [
      h(FieldLabel, null, () => label),
      h(Input, { type, onValueChange: () => clear(name) }),
      errors.value[name] ? h(FieldError, { match: true }, () => errors.value[name]) : null,
    ])
    return () => h("form", attrs, [
      field("email", "Email", "text"),
      field("seats", "Seats", "number"),
      field("message", "Message", "text"),
      h(FormHoneypot),
      h("p", { role: "status" }, sent.value ? "Sent." : error.value && !Object.keys(errors.value).length ? error.value.message : ""),
      h("button", { type: "submit", "aria-busy": pending.value ? "true" : undefined }, "Send"),
    ])
  },
})

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  vi.unstubAllGlobals()
})

async function settle() {
  await nextTick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}

function mount(schema: StandardSchemaV1 = Contact, component: Component = ContactForm) {
  const store = createMemoryFormsStore()
  const requests: Request[] = []
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input), location.origin), init)
    requests.push(request.clone())
    return handleFormRequest("contact", defineForm({ schema }), request, { store })
  })
  const host = document.body.appendChild(document.createElement("div"))
  const app = createApp(component)
  app.mount(host)
  unmount = () => {
    app.unmount()
    host.remove()
  }
  const input = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
  const fill = async (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(name), value)
      input(name).dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }))
    }
    await settle()
  }
  const submit = async () => {
    host.querySelector("form")!.requestSubmit()
    await vi.waitFor(async () => {
      await settle()
      if (host.querySelector("button")?.hasAttribute("aria-busy")) throw new Error("still sending")
    })
    await settle()
  }
  const error = (name: string) => input(name).closest("[data-slot=field]")?.querySelector("[data-slot=field-error]")?.textContent ?? null
  return { host, input, fill, submit, error, requests, store }
}

describe("useFormAction", () => {
  it("shows, focuses, and clears the first item error by the shared control name", async () => {
    const schema = z.object({ emails: z.array(z.email({ error: "Enter a valid email." })) })
    let action!: ReturnType<typeof useFormAction>
    const ArrayForm = defineComponent({
      setup() {
        action = useFormAction("contact")
        const control = () => h("input", { name: "emails", onInput: () => action.clear("emails") })
        return () => h("form", { onSubmit: action.submit }, [
          control(),
          control(),
          h("button", { type: "submit", "aria-busy": action.pending.value ? "true" : undefined }, "Send"),
        ])
      },
    })
    const { host, input, fill, submit } = mount(schema, ArrayForm)
    host.querySelector("button")!.focus()
    await fill({ emails: "invalid" })
    await submit()
    expect(action.error.value?.issues.map(issue => issue.path)).toEqual([["emails", 0], ["emails", 1]])
    expect(action.errors.value).toEqual({ emails: "Enter a valid email." })
    expect(document.activeElement).toBe(input("emails"))
    await fill({ emails: "ada@example.com" })
    expect(action.errors.value).toEqual({})
  })

  it("shows each server error in the Field with the same name and focuses the first one", async () => {
    const { input, fill, submit, error } = mount()
    await fill({ email: "ada@example.com", seats: "12", message: "Hi" })
    await submit()
    expect(error("email")).toBeNull()
    expect(error("seats")).toBe("Ten seats at most.")
    expect(error("message")).toBe("Write a little more.")
    expect(input("seats").getAttribute("aria-invalid")).toBe("true")
    expect(input("seats").getAttribute("aria-describedby")).toContain(input("seats").closest("[data-slot=field]")!.querySelector("[data-slot=field-error]")!.id)
    expect(document.activeElement).toBe(input("seats"))
  })

  it("clears the error of a field when the person edits it", async () => {
    const { input, fill, submit, error } = mount()
    await fill({ email: "ada@example.com", seats: "12", message: "Hi" })
    await submit()
    await fill({ seats: "3" })
    expect(error("seats")).toBeNull()
    expect(input("seats").hasAttribute("aria-invalid")).toBe(false)
    expect(error("message")).toBe("Write a little more.")
  })

  it("sends the controls as form data, so the server decodes them to the schema types, and resets after a success", async () => {
    const { host, input, fill, submit, requests, store } = mount()
    await fill({ email: "ada@example.com", seats: "3", message: "Hello there" })
    await submit()
    expect(requests[0]!.headers.get("content-type")).toBe("application/x-www-form-urlencoded")
    expect((await store.list())[0]?.data).toEqual({ email: "ada@example.com", seats: 3, message: "Hello there" })
    expect(host.querySelector("[role=status]")?.textContent).toBe("Sent.")
    expect(input("email").value).toBe("")
  })

  it("gives the form its method and action through attrs, so it posts without JavaScript", () => {
    const { host } = mount()
    const form = host.querySelector("form")!
    expect(form.getAttribute("method")).toBe("post")
    expect(form.getAttribute("action")).toBe(formRoute("contact"))
    expect(useFormAction("contact", { base: "/docs/" }).attrs.action).toBe("/docs/_vitehub/forms/contact")
    expect(useFormAction("contact", { url: "/api/contact" }).attrs.action).toBe("/api/contact")
  })

  it("sends once while a send is pending", async () => {
    const { host, fill, submit, requests } = mount()
    await fill({ email: "ada@example.com", seats: "3", message: "Hello there" })
    host.querySelector("form")!.requestSubmit()
    await submit()
    expect(requests).toHaveLength(1)
  })

  it("sends the FormHoneypot field, so a bot that fills it gets a success and nothing is stored", async () => {
    const { host, input, fill, submit, requests, store } = mount()
    expect([input("website").tabIndex, input("website").getAttribute("aria-hidden"), input("website").autocomplete]).toEqual([-1, "true", "off"])
    await fill({ email: "ada@example.com", seats: "3", message: "Hello there", website: "https://spam.example" })
    await submit()
    expect(new URLSearchParams(await requests[0]!.text()).get("website")).toBe("https://spam.example")
    expect(await store.list()).toEqual([])
    expect(host.querySelector("[role=status]")?.textContent).toBe("Sent.")
  })
})

describe("useFormAction answer", () => {
  it("holds what onSubmit answers in data, typed from the Definition", async () => {
    const scan = defineForm({ schema: v.object({ url: v.string() }), store: false, onSubmit: () => ({ status: "queued" as const }) })
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => handleFormRequest("scan", scan, new Request(new URL(String(input), location.origin), init)))
    let action!: ReturnType<typeof useFormAction<typeof scan>>
    const ScanForm = defineComponent({
      setup() {
        action = useFormAction<typeof scan>("scan")
        return () => h("form", { onSubmit: action.submit }, [h("input", { name: "url", value: "https://example.com" }), h("button", { type: "submit" }, "Scan")])
      },
    })
    const host = document.body.appendChild(document.createElement("div"))
    const app = createApp(ScanForm)
    app.mount(host)
    unmount = () => {
      app.unmount()
      host.remove()
    }
    expect(action.data.value).toBeUndefined()
    host.querySelector("form")!.requestSubmit()
    await vi.waitFor(() => expect(action.sent.value).toEqual(expect.any(String)))
    expect(action.data.value).toEqual({ id: action.sent.value, status: "queued" })
    expectTypeOf(action.data.value?.status).toEqualTypeOf<"queued" | undefined>()
  })
})

describe("FormHoneypot", () => {
  it("takes the honeypot name of defineForm() and binds with v-model, for a form that sends an object", async () => {
    const trap = ref("")
    const host = document.body.appendChild(document.createElement("div"))
    const app = createApp(() => h(FormHoneypot, { name: "fax", modelValue: trap.value, "onUpdate:modelValue": (value: string) => { trap.value = value } }))
    app.mount(host)
    unmount = () => {
      app.unmount()
      host.remove()
    }
    const input = host.querySelector<HTMLInputElement>("input[name=fax]")!
    input.value = "bot"
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    expect(trap.value).toBe("bot")
    await nextTick()
    trap.value = ""
    await nextTick()
    expect(input.value).toBe("")
  })
})
