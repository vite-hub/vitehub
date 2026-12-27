import { mapWithLimit } from '@vite-hub/internal/concurrency'
import { isPlainRecord } from '@vite-hub/internal/object'
import { tryDeserializeResponse } from '@vite-hub/runtime/internal/response'
import { isSandboxTaskError, sandboxTaskError } from '../sandbox-task/errors'
import type { TaskSandbox } from './task-sandbox'

export const SANDBOX_VALUE_MARKER = 'vitehub:sandbox-task:value'

const SIDECAR_READ_CONCURRENCY = 16
const emptyBytes = new Uint8Array(0)

type BinaryDescriptor = {
  id: number
  kind: 'blob' | 'buffer' | 'uint8array'
  tag: 'binary'
  type?: string
}

type ObjectDescriptor = {
  entries: Array<[string, unknown]>
  tag: 'object'
}

type PendingSidecar = {
  id: number
  kind: 'blob' | 'buffer' | 'uint8array'
  type?: string
  assign: (value: Blob | Buffer | Uint8Array) => void
}

type NodeUtilTypes = {
  isBoxedPrimitive(value: unknown): boolean
  isSymbolObject(value: unknown): boolean
}

const nodeUtilTypes: NodeUtilTypes | undefined = (() => {
  try {
    if (typeof process === 'undefined') return undefined
    const getBuiltinModule: unknown = Reflect.get(process, 'getBuiltinModule')
    if (typeof getBuiltinModule !== 'function') return undefined
    const mod: unknown = Reflect.apply(getBuiltinModule, process, ['node:util'])
    if (!isObjectRecord(mod) || !isObjectRecord(mod.types)) return undefined
    const { isBoxedPrimitive, isSymbolObject } = mod.types
    if (typeof isBoxedPrimitive !== 'function' || typeof isSymbolObject !== 'function')
      return undefined
    return {
      isBoxedPrimitive: (value: unknown) => Boolean(isBoxedPrimitive.call(mod.types, value)),
      isSymbolObject: (value: unknown) => Boolean(isSymbolObject.call(mod.types, value)),
    }
  }
  catch {
    return undefined
  }
})()

const primitiveUnboxers = [
  Boolean.prototype.valueOf,
  Number.prototype.valueOf,
  String.prototype.valueOf,
  BigInt.prototype.valueOf,
] as const

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

function isObjectDescriptorEntry(item: unknown): item is [string, unknown] {
  return Array.isArray(item) && item.length === 2 && typeof item[0] === 'string'
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true })
  }
  else {
    target[key] = value
  }
}

const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get

const blobSizeGetter = typeof Blob === 'undefined'
  ? undefined
  : Object.getOwnPropertyDescriptor(Blob.prototype, 'size')?.get
const blobArrayBuffer = typeof Blob === 'undefined' ? undefined : Blob.prototype.arrayBuffer

function readBlobSize(blob: Blob): number {
  return blobSizeGetter ? Reflect.apply(blobSizeGetter, blob, []) : blob.size
}

async function readBlobBytes(blob: Blob) {
  return new Uint8Array(await (blobArrayBuffer ? Reflect.apply(blobArrayBuffer, blob, []) : blob.arrayBuffer()))
}

function isUint8Array(value: unknown): value is Uint8Array {
  if (!ArrayBuffer.isView(value) || !typedArrayTag) return false
  try { return typedArrayTag.call(value) === 'Uint8Array' }
  catch { return false }
}

function invokeValueOf(value: unknown): { value: unknown } {
  const valueOf = isObjectRecord(value) ? value.valueOf : undefined
  if (typeof valueOf !== 'function')
    throw new TypeError('Boxed primitive valueOf is not callable.')
  return { value: Reflect.apply(valueOf, value, []) }
}

function unboxJsonPrimitive(value: unknown): { value: unknown } | undefined {
  if (nodeUtilTypes) {
    if (!nodeUtilTypes.isBoxedPrimitive(value) || nodeUtilTypes.isSymbolObject(value))
      return undefined
    return invokeValueOf(value)
  }
  if (isPlainRecord(value)) return undefined
  for (const unbox of primitiveUnboxers) {
    try { Reflect.apply(unbox, value, []) }
    catch { continue }
    return invokeValueOf(value)
  }
  return undefined
}

function hasMarker(value: Record<string, unknown>) {
  return Object.prototype.hasOwnProperty.call(value, SANDBOX_VALUE_MARKER)
}

function tagged(value: BinaryDescriptor | ObjectDescriptor) {
  return { [SANDBOX_VALUE_MARKER]: value }
}

function serializationError(message: string, details?: Record<string, unknown>, cause?: unknown) {
  return sandboxTaskError(message, {
    code: 'SANDBOX_TASK_SERIALIZATION_ERROR',
    cause,
    details,
  })
}

/** The limits on one value that crosses the Sandbox boundary: its nesting depth and its binary sidecar files. */
export interface SandboxTaskTransferLimits {
  maxDepth: number
  maxSidecars: number
  maxSidecarBytes: number
}

export const DEFAULT_SANDBOX_TASK_TRANSFER_LIMITS: SandboxTaskTransferLimits = {
  maxDepth: 32,
  maxSidecars: 64,
  maxSidecarBytes: 64 * 1024 * 1024,
}

export const DEFAULT_SANDBOX_TASK_TRANSFER_BYTES = 4 * 1024 * 1024

function transferLimitError(label: string, limit: string, value: number, maximum: number) {
  return sandboxTaskError(`Sandbox ${label} exceeds its ${limit} limit (${value} > ${maximum}).`, {
    code: 'SANDBOX_TASK_TRANSFER_LIMIT',
    details: { label, limit, value, maximum },
  })
}

export function isSandboxTaskTransferLimitError(error: unknown) {
  return isSandboxTaskError(error) && error.code === 'SANDBOX_TASK_TRANSFER_LIMIT'
}

/** Rejects a JSON envelope whose UTF-8 size is above `maximum` bytes. */
export function assertSandboxTaskTransferBytes(json: string, label: string, limit: 'maxInputBytes' | 'maxOutputBytes' | 'maxDiagnosticBytes', maximum: number) {
  const bytes = new TextEncoder().encode(json).byteLength
  if (bytes > maximum)
    throw transferLimitError(label, limit, bytes, maximum)
}

/** Encodes a value and holds its binary sidecars in memory. `writeSidecars()` writes them to the Sandbox. */
export async function encodeSandboxTaskValueStaged(
  sandbox: TaskSandbox,
  value: unknown,
  assetsDir: string,
  label: string,
  signal?: AbortSignal,
  limits: SandboxTaskTransferLimits = DEFAULT_SANDBOX_TASK_TRANSFER_LIMITS,
  rootDepth = 0,
) {
  const state: {
    nextId: number
    sidecarBytes: number
    pendingWrites: Array<{ id: number, bytes: Uint8Array }>
    pendingBlobs: Array<{ blob: Blob, expectedBytes: number, writeIndex: number }>
  } = { nextId: 0, sidecarBytes: 0, pendingWrites: [], pendingBlobs: [] }
  const throwIfAborted = () => signal?.throwIfAborted()
  const abortable = async <T>(operation: Promise<T>) => {
    try {
      return await operation
    }
    catch (error) {
      throwIfAborted()
      throw error
    }
  }

  function stageBytes(descriptor: Pick<BinaryDescriptor, 'kind' | 'type'>, bytes: Uint8Array) {
    throwIfAborted()
    if (state.nextId + 1 > limits.maxSidecars)
      throw transferLimitError(label, 'maxSidecars', state.nextId + 1, limits.maxSidecars)
    const sidecarBytes = state.sidecarBytes + bytes.byteLength
    if (sidecarBytes > limits.maxSidecarBytes)
      throw transferLimitError(label, 'maxSidecarBytes', sidecarBytes, limits.maxSidecarBytes)
    state.sidecarBytes = sidecarBytes
    const id = state.nextId++
    state.pendingWrites.push({ id, bytes })
    return tagged({ id, ...descriptor, tag: 'binary' })
  }

  function stageBlob(blob: Blob) {
    throwIfAborted()
    if (state.nextId + 1 > limits.maxSidecars)
      throw transferLimitError(label, 'maxSidecars', state.nextId + 1, limits.maxSidecars)
    const expectedBytes = readBlobSize(blob)
    const sidecarBytes = state.sidecarBytes + expectedBytes
    if (sidecarBytes > limits.maxSidecarBytes)
      throw transferLimitError(label, 'maxSidecarBytes', sidecarBytes, limits.maxSidecarBytes)
    state.sidecarBytes = sidecarBytes
    const id = state.nextId++
    const writeIndex = state.pendingWrites.length
    state.pendingWrites.push({ id, bytes: emptyBytes })
    state.pendingBlobs.push({ blob, expectedBytes, writeIndex })
    return tagged({ id, kind: 'blob', ...(blob.type ? { type: blob.type } : {}), tag: 'binary' })
  }

  function encode(entry: unknown, ancestors: Set<object>, key: string, applyToJSON: boolean, depth: number): unknown {
    if (!isObjectRecord(entry)) return entry

    if (typeof Blob !== 'undefined' && entry instanceof Blob) {
      const prototype = Object.getPrototypeOf(entry)
      if (prototype !== Blob.prototype && (typeof File === 'undefined' || prototype !== File.prototype))
        throw serializationError(`Sandbox ${label} Blob subclasses are not supported.`, { label })
      if (Object.hasOwn(entry, 'arrayBuffer'))
        throw serializationError(`Sandbox ${label} Blob arrayBuffer overrides are not supported.`, { label })
      return stageBlob(entry)
    }
    if (isUint8Array(entry)) {
      const buffer = typeof Buffer !== 'undefined' && Buffer.isBuffer(entry)
      return stageBytes({ kind: buffer ? 'buffer' : 'uint8array' }, entry)
    }

    if (applyToJSON) {
      try {
        const toJSON = entry.toJSON
        if (typeof toJSON === 'function') {
          const replacement: unknown = Reflect.apply(toJSON, entry, [key])
          return encode(replacement, ancestors, key, false, depth)
        }
      }
      catch (error) {
        if (isSandboxTaskError(error)) throw error
        throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label }, error)
      }
    }

    if (Array.isArray(entry)) {
      if (depth >= limits.maxDepth)
        throw transferLimitError(label, 'maxDepth', depth + 1, limits.maxDepth)
      if (ancestors.has(entry))
        throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label })
      ancestors.add(entry)
      try {
        const length = entry.length
        const items: unknown[] = Array.from({ length })
        for (let index = 0; index < length; index++) {
          const item = entry[index]
          items[index] = isObjectRecord(item)
            ? encode(item, ancestors, String(index), true, depth + 1)
            : item
        }
        return items
      }
      finally {
        ancestors.delete(entry)
      }
    }

    let boxed: { value: unknown } | undefined
    try {
      boxed = unboxJsonPrimitive(entry)
    }
    catch (error) {
      throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label }, error)
    }
    if (boxed) return encode(boxed.value, ancestors, key, false, depth)
    if (depth >= limits.maxDepth)
      throw transferLimitError(label, 'maxDepth', depth + 1, limits.maxDepth)
    if (ancestors.has(entry))
      throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label })

    ancestors.add(entry)
    try {
      let keys: string[]
      try {
        keys = Object.keys(entry)
      }
      catch (error) {
        throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label }, error)
      }
      if (hasMarker(entry)) {
        const entries: Array<[string, unknown]> = []
        for (let index = 0; index < keys.length; index++) {
          const entryKey = keys[index]!
          let item: unknown
          try {
            item = entry[entryKey]
          }
          catch (error) {
            throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label }, error)
          }
          if (!applyToJSON && entryKey === 'toJSON' && typeof item === 'function') continue
          entries.push([
            entryKey,
            isObjectRecord(item) ? encode(item, ancestors, entryKey, true, depth + 1) : item,
          ])
        }
        return tagged({ entries, tag: 'object' })
      }
      const out: Record<string, unknown> = {}
      for (let index = 0; index < keys.length; index++) {
        const entryKey = keys[index]!
        let item: unknown
        try {
          item = entry[entryKey]
        }
        catch (error) {
          throw serializationError(`Sandbox ${label} must be JSON-serializable.`, { label }, error)
        }
        if (!applyToJSON && entryKey === 'toJSON' && typeof item === 'function') continue
        setOwnProperty(
          out,
          entryKey,
          isObjectRecord(item) ? encode(item, ancestors, entryKey, true, depth + 1) : item,
        )
      }
      return out
    }
    finally {
      ancestors.delete(entry)
    }
  }

  const encoded = encode(value, new Set(), '', true, rootDepth)
  for (const pending of state.pendingBlobs) {
    throwIfAborted()
    const bytes = await readBlobBytes(pending.blob)
    throwIfAborted()
    const sidecarBytes = state.sidecarBytes - pending.expectedBytes + bytes.byteLength
    if (sidecarBytes > limits.maxSidecarBytes)
      throw transferLimitError(label, 'maxSidecarBytes', sidecarBytes, limits.maxSidecarBytes)
    state.sidecarBytes = sidecarBytes
    state.pendingWrites[pending.writeIndex]!.bytes = bytes
  }
  return {
    value: encoded,
    async writeSidecars() {
      if (!state.pendingWrites.length) return
      await abortable(sandbox.fs.mkdir(assetsDir, { recursive: true, signal }))
      await Promise.all(state.pendingWrites.map(({ id, bytes }) => abortable(sandbox.fs.writeFile(`${assetsDir}/${id}`, bytes, { signal }))))
    },
  }
}

/** Encodes a value and writes its binary sidecars to the Sandbox. */
export async function encodeSandboxTaskValue(
  sandbox: TaskSandbox,
  value: unknown,
  assetsDir: string,
  label: string,
  signal?: AbortSignal,
  limits: SandboxTaskTransferLimits = DEFAULT_SANDBOX_TASK_TRANSFER_LIMITS,
) {
  const encoded = await encodeSandboxTaskValueStaged(sandbox, value, assetsDir, label, signal, limits)
  await encoded.writeSidecars()
  return encoded.value
}

export async function decodeSandboxTaskValue(
  sandbox: TaskSandbox,
  value: unknown,
  assetsDir: string,
  label: string,
  signal?: AbortSignal,
  limits: SandboxTaskTransferLimits = DEFAULT_SANDBOX_TASK_TRANSFER_LIMITS,
): Promise<unknown> {
  const pendingSidecars: PendingSidecar[] = []

  function walk(entry: unknown, depth: number, assign: (resolved: Blob | Buffer | Uint8Array) => void): unknown {
    const assertContainerDepth = () => {
      if (depth >= limits.maxDepth)
        throw transferLimitError(label, 'maxDepth', depth + 1, limits.maxDepth)
    }
    if (Array.isArray(entry)) {
      assertContainerDepth()
      const length = entry.length
      const items: unknown[] = Array.from({ length })
      for (let index = 0; index < length; index++) {
        const item = entry[index]
        items[index] = isObjectRecord(item)
          ? walk(item, depth + 1, (resolved) => {
              items[index] = resolved
            })
          : item
      }
      return items
    }
    if (!isPlainRecord(entry)) return entry

    if (!hasMarker(entry)) {
      assertContainerDepth()
      const out: Record<string, unknown> = {}
      const keys = Object.keys(entry)
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index]!
        const item = entry[key]
        const decoded = isObjectRecord(item)
          ? walk(item, depth + 1, (resolved) => {
              setOwnProperty(out, key, resolved)
            })
          : item
        setOwnProperty(out, key, decoded)
      }
      return out
    }

    const descriptor = entry[SANDBOX_VALUE_MARKER]
    if (!isPlainRecord(descriptor) || typeof descriptor.tag !== 'string')
      throw serializationError(`Sandbox ${label} contains an invalid binary sidecar descriptor.`, { label })

    if (descriptor.tag === 'response') {
      const response = tryDeserializeResponse(descriptor.value)
      if (!response)
        throw serializationError(`Sandbox ${label} contains an invalid response descriptor.`, { label })
      return response
    }

    if (descriptor.tag === 'object') {
      assertContainerDepth()
      if (!Array.isArray(descriptor.entries) || !descriptor.entries.every(isObjectDescriptorEntry))
        throw serializationError(`Sandbox ${label} contains an invalid binary sidecar descriptor.`, { label })
      const entries = descriptor.entries
      const latestSlot = new Map<string, number>()
      for (let index = 0; index < entries.length; index++)
        latestSlot.set(entries[index]![0], index)
      const out: Record<string, unknown> = {}
      for (let index = 0; index < entries.length; index++) {
        const [key, item] = entries[index]!
        const isFinal = latestSlot.get(key) === index
        const decoded = walk(item, depth + 1, (resolved) => {
          if (isFinal) setOwnProperty(out, key, resolved)
        })
        if (isFinal) setOwnProperty(out, key, decoded)
      }
      return out
    }

    const sidecarId = descriptor.id
    if (descriptor.tag !== 'binary'
      || typeof sidecarId !== 'number'
      || !Number.isSafeInteger(sidecarId)
      || Object.is(sidecarId, -0)
      || sidecarId < 0
      || (descriptor.kind !== 'blob' && descriptor.kind !== 'buffer' && descriptor.kind !== 'uint8array')
      || (typeof descriptor.type !== 'undefined' && typeof descriptor.type !== 'string')) {
      throw serializationError(`Sandbox ${label} contains an invalid binary sidecar descriptor.`, { label })
    }

    if (pendingSidecars.length + 1 > limits.maxSidecars)
      throw transferLimitError(label, 'maxSidecars', pendingSidecars.length + 1, limits.maxSidecars)
    pendingSidecars.push({
      id: sidecarId,
      kind: descriptor.kind,
      type: descriptor.type,
      assign,
    })
    return undefined
  }

  let rootValue: unknown
  rootValue = walk(value, 0, (resolved) => {
    rootValue = resolved
  })
  if (!pendingSidecars.length) return rootValue

  signal?.throwIfAborted()
  const abortController = new AbortController()
  const readSignal = signal ? AbortSignal.any([signal, abortController.signal]) : abortController.signal
  let sidecarBytes = 0
  let firstError: { error: unknown } | undefined

  const recordFailure = (error: unknown) => {
    firstError ??= { error }
    if (!abortController.signal.aborted)
      abortController.abort(error)
    return firstError.error
  }

  try {
    await mapWithLimit(pendingSidecars, SIDECAR_READ_CONCURRENCY, async (sidecar) => {
      if (firstError || abortController.signal.aborted) return
      signal?.throwIfAborted()
      let bytes: Awaited<ReturnType<TaskSandbox['fs']['readFile']>>
      try {
        bytes = await sandbox.fs.readFile(`${assetsDir}/${sidecar.id}`, { signal: readSignal })
      }
      catch (error) {
        signal?.throwIfAborted()
        if (firstError) return
        throw recordFailure(error)
      }
      signal?.throwIfAborted()
      if (firstError) return
      if (!bytes) {
        throw recordFailure(serializationError(`Sandbox ${label} binary sidecar ${sidecar.id} does not exist.`, {
          id: sidecar.id,
          label,
        }))
      }
      const nextSidecarBytes = sidecarBytes + bytes.byteLength
      if (nextSidecarBytes > limits.maxSidecarBytes)
        throw recordFailure(transferLimitError(label, 'maxSidecarBytes', nextSidecarBytes, limits.maxSidecarBytes))
      sidecarBytes = nextSidecarBytes
      sidecar.assign(
        sidecar.kind === 'blob'
          ? new Blob([bytes], { type: sidecar.type || '' })
          : sidecar.kind === 'buffer'
            ? Buffer.from(bytes)
            : bytes,
      )
    })
  }
  catch (error) {
    signal?.throwIfAborted()
    throw firstError ? firstError.error : error
  }

  return rootValue
}
