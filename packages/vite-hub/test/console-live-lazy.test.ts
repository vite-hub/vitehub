import { computed, effectScope, onScopeDispose, ref, shallowRef } from "vue"
import { describe, expect, it, vi } from "vitest"

import { useLazyConsoleLiveDocument } from "../src/console/runtime/client/live-lazy"

import type { ConsoleLiveDocument, ConsoleLiveDocumentOptions } from "../src/console/runtime/client/live-lazy"

function createFakeLiveModule() {
  const focus = vi.fn()
  const writeFields = vi.fn()
  const save = vi.fn(async (): Promise<string | null> => "digest-1")
  const disposed = vi.fn()
  const ready = ref(false)
  const fields = shallowRef<Record<string, unknown> | undefined>()
  const status = ref<"connected" | "connecting" | "disconnected">("connecting")
  const readOnlyReason = ref<"access" | "document" | null>(null)
  const useConsoleLiveDocument = vi.fn((_options: ConsoleLiveDocumentOptions): ConsoleLiveDocument => {
    onScopeDispose(disposed)
    return {
      document: shallowRef(),
      provider: shallowRef(),
      fields,
      writeFields,
      others: computed(() => []),
      focus,
      ready: computed(() => ready.value),
      status,
      readOnlyReason,
      saveStatus: shallowRef(),
      issues: computed(() => []),
      save,
      identity: computed(() => ({ color: "#000", id: "u1", name: "Ana" })),
    }
  })
  return { disposed, fields, focus, module: { useConsoleLiveDocument }, ready, readOnlyReason, save, status, useConsoleLiveDocument, writeFields }
}

describe("useLazyConsoleLiveDocument", () => {
  it("stays unloaded while room is undefined, loads on first room, and cleans up on dispose", async () => {
    const fake = createFakeLiveModule()
    const loader = vi.fn(async () => fake.module)
    const room = ref<string | undefined>()
    const scope = effectScope()
    const live = scope.run(() => useLazyConsoleLiveDocument({
      definition: "content",
      room: () => room.value,
      user: () => undefined,
      onReset: () => undefined,
    }, loader))!

    await Promise.resolve()
    expect(loader).not.toHaveBeenCalled()
    expect(fake.useConsoleLiveDocument).not.toHaveBeenCalled()
    expect(live.ready.value).toBe(false)
    expect(live.status.value).toBe("connecting")
    expect(await live.save()).toBeNull()

    room.value = "posts/hello"
    await Promise.resolve()
    await Promise.resolve()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(fake.useConsoleLiveDocument).toHaveBeenCalledTimes(1)

    fake.ready.value = true
    fake.fields.value = { title: "Updated" }
    fake.status.value = "connected"
    expect(live.ready.value).toBe(true)
    expect(live.fields.value).toEqual({ title: "Updated" })
    expect(live.status.value).toBe("connected")

    live.writeFields({ title: "Edited" })
    live.focus("title")
    expect(fake.writeFields).toHaveBeenCalledWith({ title: "Edited" })
    expect(fake.focus).toHaveBeenCalledWith("title")
    expect(await live.save()).toBe("digest-1")

    scope.stop()
    expect(fake.focus).toHaveBeenLastCalledWith(undefined)
    expect(fake.disposed).toHaveBeenCalledTimes(1)
  })

  it("does not instantiate the live room when disposed before the dynamic import resolves", async () => {
    const fake = createFakeLiveModule()
    let resolveLoader!: (value: typeof fake.module) => void
    const pending = new Promise<typeof fake.module>((resolve) => {
      resolveLoader = resolve
    })
    const loader = vi.fn(() => pending)
    const scope = effectScope()
    scope.run(() => useLazyConsoleLiveDocument({
      definition: "content",
      room: () => "posts/hello",
      user: () => undefined,
      onReset: () => undefined,
    }, loader))

    expect(loader).toHaveBeenCalledTimes(1)
    scope.stop()
    resolveLoader(fake.module)
    await Promise.resolve()
    await Promise.resolve()
    expect(fake.useConsoleLiveDocument).not.toHaveBeenCalled()
    expect(fake.disposed).not.toHaveBeenCalled()
  })

  it("retries loading on a later room change after an import error", async () => {
    const fake = createFakeLiveModule()
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    let attempts = 0
    const loader = vi.fn(async () => {
      attempts++
      if (attempts === 1) throw new Error("chunk failed")
      return fake.module
    })
    const room = ref<string | undefined>("posts/first")
    const scope = effectScope()
    scope.run(() => useLazyConsoleLiveDocument({
      definition: "content",
      room: () => room.value,
      user: () => undefined,
      onReset: () => undefined,
    }, loader))

    await Promise.resolve()
    await Promise.resolve()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(fake.useConsoleLiveDocument).not.toHaveBeenCalled()

    room.value = "posts/second"
    await Promise.resolve()
    await Promise.resolve()
    expect(loader).toHaveBeenCalledTimes(2)
    expect(fake.useConsoleLiveDocument).toHaveBeenCalledTimes(1)

    scope.stop()
    errorSpy.mockRestore()
  })
})
