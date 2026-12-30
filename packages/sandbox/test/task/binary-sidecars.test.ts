import { runInNewContext } from "node:vm"
import { describe, expect, it, vi } from "vitest"

import {
  decodeSandboxTaskValue,
  encodeSandboxTaskValue,
  encodeSandboxTaskValueStaged,
  SANDBOX_VALUE_MARKER,
} from "../../src/task/runtime/binary-sidecars.ts"

it("encodes boxed primitives created in another realm", async () => {
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } }

  await expect(encodeSandboxTaskValue(sandbox as never, {
    bool: runInNewContext("new Boolean(true)"),
    number: runInNewContext("new Number(7)"),
    string: runInNewContext("new String('ready')"),
    bigint: runInNewContext("Object(9n)"),
  }, "/assets", "payload")).resolves.toEqual({ bool: true, number: 7, string: "ready", bigint: 9n })
})

it("checks the total size again when writing staged sidecars", async () => {
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } }
  const buffer: ArrayBuffer = runInNewContext("new ArrayBuffer(1, { maxByteLength: 4 })")
  const staged = await encodeSandboxTaskValueStaged(sandbox as never, new Uint8Array(buffer), "/assets", "payload", undefined, {
    maxDepth: 10,
    maxSidecars: 1,
    maxSidecarBytes: 3,
  })
  runInNewContext("buffer.resize(4)", { buffer })
  await expect(staged.writeSidecars()).rejects.toMatchObject({ code: "SANDBOX_TASK_TRANSFER_LIMIT" })
  expect(sandbox.fs.writeFile).not.toHaveBeenCalled()
})

it("omits properties deleted by an earlier getter", async () => {
  const value = {
    get first() {
      Reflect.deleteProperty(this, "later")
      return 1
    },
    later: 2,
  }
  await expect(encodeSandboxTaskValue({} as never, value, "/assets", "payload"))
    .resolves.toStrictEqual({ first: 1 })
})

it("reports a non-callable boxed valueOf as a serialization error", async () => {
  const number = Object.defineProperty(new Number(5), "valueOf", { value: null })
  await expect(encodeSandboxTaskValue({} as never, number, "/assets", "payload"))
    .rejects.toMatchObject({ code: "SANDBOX_TASK_SERIALIZATION_ERROR" })
})

it("honors boxed primitive valueOf overrides", async () => {
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } }
  const number = new Number(5)
  number.valueOf = () => 2

  await expect(encodeSandboxTaskValue(sandbox as never, number, "/assets", "payload"))
    .resolves.toBe(2)
})

it.each([
  ["subclass tag", "new (class extends Uint8Array { get [Symbol.toStringTag]() { return 'Bytes' } })([0, 1, 2, 3, 4]).subarray(1, 4)"],
  ["own tag", "Object.defineProperty(new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4), Symbol.toStringTag, { value: 'Bytes' })"],
  ["throwing tag", "Object.defineProperty(new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4), Symbol.toStringTag, { get() { throw new Error('tag read') } })"],
])("encodes foreign byte arrays with a %s", async (_label, expression) => {
  const bytes = runInNewContext(expression) as Uint8Array
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async (_path: string, _bytes: Uint8Array, _options: { signal?: AbortSignal }) => {}) } }

  await expect(encodeSandboxTaskValue(sandbox as never, bytes, "/assets", "payload")).resolves.toEqual({
    "vitehub:sandbox-task:value": { id: 0, kind: "uint8array", tag: "binary" },
  })
  expect(Array.from(bytes)).toEqual([1, 2, 3])
  expect(sandbox.fs.writeFile).toHaveBeenCalledOnce()
  expect(sandbox.fs.writeFile.mock.calls[0]?.[0]).toBe("/assets/0")
  expect(sandbox.fs.writeFile.mock.calls[0]?.[1]).toBe(bytes)
  expect(sandbox.fs.writeFile.mock.calls[0]?.[2]).toEqual({ signal: undefined })
})

it("does not encode another typed array with a Uint8Array tag as a byte sidecar", async () => {
  const value = runInNewContext("Object.defineProperty(new Uint16Array([1, 2, 3]), Symbol.toStringTag, { value: 'Uint8Array' })")
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } }

  await expect(encodeSandboxTaskValue(sandbox as never, value, "/assets", "payload"))
    .resolves.toEqual({ 0: 1, 1: 2, 2: 3 })
  expect(sandbox.fs.writeFile).not.toHaveBeenCalled()
})

it("handles null-prototype objects, boxed symbols, shared DAG references, own __proto__, and cycles", async () => {
  const sandbox = { fs: { mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}) } }
  const shared = { nested: { ok: true } }
  const nullProto = Object.assign(Object.create(null), { key: "value" })
  const withOwnProto = Object.defineProperty({ safe: 1 }, "__proto__", {
    configurable: true,
    enumerable: true,
    value: { own: true },
    writable: true,
  })

  const encoded = await encodeSandboxTaskValue(sandbox as never, {
    boxedSymbol: Object(Symbol("sym")),
    nullProto,
    pair: [shared, shared],
    withOwnProto,
  }, "/assets", "payload") as Record<string, unknown>

  expect(encoded.boxedSymbol).toEqual({})
  expect(encoded.nullProto).toEqual({ key: "value" })
  expect(encoded.pair).toEqual([{ nested: { ok: true } }, { nested: { ok: true } }])
  expect(Object.hasOwn(encoded.withOwnProto as object, "__proto__")).toBe(true)
  expect(Object.getPrototypeOf(encoded.withOwnProto)).toBe(Object.prototype)
  expect((encoded.withOwnProto as Record<string, unknown>)["__proto__"]).toEqual({ own: true })

  const cyclicObj: Record<string, unknown> = {}
  cyclicObj.self = cyclicObj
  await expect(encodeSandboxTaskValue(sandbox as never, cyclicObj, "/assets", "payload"))
    .rejects.toMatchObject({ code: "SANDBOX_TASK_SERIALIZATION_ERROR" })

  const cyclicArr: unknown[] = []
  cyclicArr.push(cyclicArr)
  await expect(encodeSandboxTaskValue(sandbox as never, cyclicArr, "/assets", "payload"))
    .rejects.toMatchObject({ code: "SANDBOX_TASK_SERIALIZATION_ERROR" })
})

it("preserves exact sidecar ID ordering across mixed Blob and Uint8Array values", async () => {
  const written = new Map<string, Uint8Array>()
  const sandbox = {
    fs: {
      mkdir: vi.fn(async () => {}),
      writeFile: vi.fn(async (path: string, bytes: Uint8Array) => {
        written.set(path, bytes)
      }),
    },
  }
  const staged = await encodeSandboxTaskValueStaged(sandbox as never, [
    new Blob(["first"], { type: "text/plain" }),
    new Uint8Array([10, 20]),
    new Blob(["third"]),
  ], "/assets", "payload")
  await staged.writeSidecars()

  expect(staged.value).toEqual([
    { [SANDBOX_VALUE_MARKER]: { id: 0, kind: "blob", tag: "binary", type: "text/plain" } },
    { [SANDBOX_VALUE_MARKER]: { id: 1, kind: "uint8array", tag: "binary" } },
    { [SANDBOX_VALUE_MARKER]: { id: 2, kind: "blob", tag: "binary" } },
  ])
  expect(new TextDecoder().decode(written.get("/assets/0"))).toBe("first")
  expect(Array.from(written.get("/assets/1") ?? [])).toEqual([10, 20])
  expect(new TextDecoder().decode(written.get("/assets/2"))).toBe("third")
})

describe("decodeSandboxTaskValue parallel sidecar decoding", () => {
  const binary = (id: number, kind: "blob" | "buffer" | "uint8array" = "uint8array", type?: string) => ({
    [SANDBOX_VALUE_MARKER]: { id, kind, ...(type ? { type } : {}), tag: "binary" },
  })

  it("decodes sidecars concurrently with bounded concurrency <= 16 and preserves all kinds and positions", async () => {
    const count = 24
    const input = {
      list: Array.from({ length: count }, (_, id) =>
        id % 3 === 0 ? binary(id, "uint8array") : id % 3 === 1 ? binary(id, "buffer") : binary(id, "blob", "text/plain"),
      ),
      escaped: {
        [SANDBOX_VALUE_MARKER]: {
          entries: [
            ["a", binary(count, "uint8array")],
            ["a", "final-value"],
          ],
          tag: "object",
        },
      },
      withProto: Object.defineProperty({}, "__proto__", {
        configurable: true,
        enumerable: true,
        value: binary(count + 1, "uint8array"),
        writable: true,
      }),
    }

    let active = 0
    let peakActive = 0
    const sandbox = {
      fs: {
        readFile: vi.fn(async (path: string) => {
          active++
          if (active > peakActive) peakActive = active
          await new Promise(resolve => setTimeout(resolve, 10))
          active--
          const id = Number(path.split("/").pop())
          return new Uint8Array([id, id + 1])
        }),
      },
    }

    const decoded = await decodeSandboxTaskValue(sandbox as never, input, "/assets", "result") as {
      escaped: Record<string, unknown>
      list: unknown[]
      withProto: Record<string, unknown>
    }

    expect(peakActive).toBeGreaterThan(1)
    expect(peakActive).toBeLessThanOrEqual(16)
    expect(sandbox.fs.readFile).toHaveBeenCalledTimes(count + 2)
    expect(decoded.list).toHaveLength(count)
    for (let id = 0; id < count; id++) {
      const item = decoded.list[id]
      if (id % 3 === 0) {
        expect(item).toBeInstanceOf(Uint8Array)
        expect(Array.from(item as Uint8Array)).toEqual([id, id + 1])
      }
      else if (id % 3 === 1) {
        expect(Buffer.isBuffer(item)).toBe(true)
        expect(Array.from(item as Buffer)).toEqual([id, id + 1])
      }
      else {
        expect(item).toBeInstanceOf(Blob)
        expect((item as Blob).type).toBe("text/plain")
        expect(Array.from(new Uint8Array(await (item as Blob).arrayBuffer()))).toEqual([id, id + 1])
      }
    }
    expect(decoded.escaped).toEqual({ a: "final-value" })
    expect(Object.hasOwn(decoded.withProto, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(decoded.withProto)).toBe(Object.prototype)
    expect(Array.from(decoded.withProto["__proto__"] as Uint8Array)).toEqual([count + 1, count + 2])
  })

  it("decodes a root binary sidecar directly", async () => {
    const sandbox = {
      fs: {
        readFile: vi.fn(async () => new Uint8Array([7, 8, 9])),
      },
    }
    const decoded = await decodeSandboxTaskValue(sandbox as never, binary(0, "uint8array"), "/assets", "result")
    expect(decoded).toBeInstanceOf(Uint8Array)
    expect(Array.from(decoded as Uint8Array)).toEqual([7, 8, 9])
  })

  it("validates depth, descriptor shape, and maxSidecars before issuing any readFile calls", async () => {
    const readFile = vi.fn(async () => new Uint8Array([1]))
    const sandbox = { fs: { readFile } }

    await expect(decodeSandboxTaskValue(sandbox as never, [binary(0), [[1]]], "/assets", "result", undefined, {
      maxDepth: 2,
      maxSidecars: 4,
      maxSidecarBytes: 100,
    })).rejects.toMatchObject({ code: "SANDBOX_TASK_TRANSFER_LIMIT", details: { limit: "maxDepth" } })
    expect(readFile).not.toHaveBeenCalled()

    await expect(decodeSandboxTaskValue(sandbox as never, [binary(0), { [SANDBOX_VALUE_MARKER]: { id: -1, kind: "uint8array", tag: "binary" } }], "/assets", "result"))
      .rejects.toMatchObject({ code: "SANDBOX_TASK_SERIALIZATION_ERROR" })
    expect(readFile).not.toHaveBeenCalled()

    await expect(decodeSandboxTaskValue(sandbox as never, [binary(0), binary(1), binary(2)], "/assets", "result", undefined, {
      maxDepth: 32,
      maxSidecars: 2,
      maxSidecarBytes: 100,
    })).rejects.toMatchObject({ code: "SANDBOX_TASK_TRANSFER_LIMIT", details: { limit: "maxSidecars", maximum: 2, value: 3 } })
    expect(readFile).not.toHaveBeenCalled()
  })

  it("aborts sibling reads and stops queuing new reads when maxSidecarBytes is exceeded", async () => {
    const abortedSignals: boolean[] = []
    const readFile = vi.fn(async (path: string, options?: { signal?: AbortSignal }) => {
      const id = Number(path.split("/").pop())
      if (id === 0) return new Uint8Array(6)
      return await new Promise<Uint8Array>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Uint8Array(1)), 200)
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          abortedSignals.push(true)
          reject(options.signal?.reason ?? new Error("aborted"))
        }, { once: true })
      })
    })
    const sandbox = { fs: { readFile } }
    const input = Array.from({ length: 32 }, (_, id) => binary(id))

    await expect(decodeSandboxTaskValue(sandbox as never, input, "/assets", "result", undefined, {
      maxDepth: 32,
      maxSidecars: 32,
      maxSidecarBytes: 5,
    })).rejects.toMatchObject({ code: "SANDBOX_TASK_TRANSFER_LIMIT", details: { limit: "maxSidecarBytes", maximum: 5, value: 6 } })

    expect(readFile.mock.calls.length).toBeLessThanOrEqual(16)
    expect(abortedSignals.length).toBeGreaterThan(0)
  })

  it("reports missing sidecars cleanly and aborts sibling reads without masking the error", async () => {
    let siblingAborted = false
    const readFile = vi.fn(async (path: string, options?: { signal?: AbortSignal }) => {
      const id = Number(path.split("/").pop())
      if (id === 1) return null
      return await new Promise<Uint8Array>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Uint8Array([1])), 200)
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          siblingAborted = true
          reject(new DOMException("Aborted", "AbortError"))
        }, { once: true })
      })
    })
    const sandbox = { fs: { readFile } }

    await expect(decodeSandboxTaskValue(sandbox as never, [binary(0), binary(1)], "/assets", "result"))
      .rejects.toMatchObject({ code: "SANDBOX_TASK_SERIALIZATION_ERROR", details: { id: 1, label: "result" } })
    expect(siblingAborted).toBe(true)
  })

  it("propagates caller AbortSignal reason during concurrent sidecar decoding", async () => {
    const controller = new AbortController()
    const abortReason = new Error("caller cancelled")
    const readFile = vi.fn(async (_path: string, options?: { signal?: AbortSignal }) => {
      return await new Promise<Uint8Array>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true })
      })
    })
    const sandbox = { fs: { readFile } }

    const promise = decodeSandboxTaskValue(sandbox as never, [binary(0), binary(1)], "/assets", "result", controller.signal)
    controller.abort(abortReason)

    await expect(promise).rejects.toBe(abortReason)
  })
})
