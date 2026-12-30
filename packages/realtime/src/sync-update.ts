import * as decoding from "lib0/decoding"
import * as Y from "yjs"

type Struct = Y.Item | Y.GC
type Content = Y.Item["content"]
type SharedType = NonNullable<ReturnType<Y.Doc["share"]["get"]>>
type DeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"]

interface ResolvedStruct {
  clock: number
  deleted: boolean
  end: number
  parent: SharedType | undefined
  parentSub: string | null
  type: SharedType | undefined
}

export interface RealtimeSyncPlan {
  bound: number
  changes: boolean
}

const stateBytes = new WeakMap<Y.Doc, { bytes: number }>()
const maxSubtreeScan = 256
const maxFormatScan = 1024
const maxGapScan = 256

function supportedContent(content: Content): boolean {
  return content instanceof Y.ContentString
    || content instanceof Y.ContentAny
    || content instanceof Y.ContentJSON
    || content instanceof Y.ContentDeleted
    || content instanceof Y.ContentBinary
    || content instanceof Y.ContentEmbed
    || content instanceof Y.ContentType
    || content instanceof Y.ContentFormat
}

function isYText(type: SharedType): boolean {
  return type instanceof Y.Text
}

function formatted(type: SharedType | undefined): boolean {
  return type instanceof Y.Text && type._hasFormatting
}

function within(type: SharedType | undefined, root: SharedType | undefined): boolean {
  if (!root) return false
  let current = type
  while (current) {
    if (current === root) return true
    const parent = current._item?.parent
    current = parent instanceof Y.AbstractType ? parent : undefined
  }
  return false
}

function countTypeDescendants(type: SharedType, limit: number): number | undefined {
  let count = 0
  const stack: SharedType[] = [type]
  while (stack.length) {
    const current = stack.pop()!
    for (let item = current._start; item; item = item.right) {
      if (item.deleted) continue
      if (!supportedContent(item.content)) return undefined
      if (++count > limit) return undefined
      if (item.content instanceof Y.ContentType) stack.push(item.content.type)
    }
    for (const item of current._map.values()) {
      if (item.deleted) continue
      if (!supportedContent(item.content)) return undefined
      if (++count > limit) return undefined
      if (item.content instanceof Y.ContentType) stack.push(item.content.type)
    }
  }
  return count
}

function countFormatItems(type: SharedType, limit: number): number | undefined {
  let formats = 0
  let scanned = 0
  for (let item = type._start; item; item = item.right) {
    if (++scanned > limit) return undefined
    if (!item.deleted && item.content instanceof Y.ContentFormat) formats++
  }
  return formats
}

function overlapsDeleteSet(ds: DeleteSet, item: Y.Item): boolean {
  const list = ds.clients.get(item.id.client)
  if (!list || !list.length) return false
  const start = item.id.clock
  const end = start + item.length
  let low = 0
  let high = list.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const entry = list[middle]!
    if (entry.clock + entry.len <= start) low = middle + 1
    else if (entry.clock >= end) high = middle - 1
    else return true
  }
  return false
}

function countGapFormats(origin: Y.Item, ds: DeleteSet, visited: Set<Y.Item>, limit: number): number | undefined {
  let formats = 0
  let scanned = 0
  const step = (start: Y.Item | null, direction: "left" | "right"): boolean => {
    for (let cursor = start; cursor; cursor = cursor[direction]) {
      if (++scanned > limit) return false
      if (!cursor.deleted && cursor.countable && !overlapsDeleteSet(ds, cursor)) break
      if (visited.has(cursor)) continue
      visited.add(cursor)
      if (!cursor.deleted && cursor.content instanceof Y.ContentFormat) formats++
    }
    return true
  }
  visited.add(origin)
  if (!step(origin.right, "right") || !step(origin.left, "left")) return undefined
  return formats
}

function growthBound(byteLength: number, structs: readonly { id: Y.ID }[], ds: DeleteSet, extraDeletes = 0): number {
  let ranges = 0
  for (const list of ds.clients.values()) ranges += list.length
  const clients = new Set(structs.map(struct => struct.id.client)).size + ds.clients.size
  return byteLength + 160 * (structs.length + ranges) + 64 * clients + 224 * extraDeletes + 16
}

export function realtimeStateBytes(document: Y.Doc): { bytes: number } {
  const known = stateBytes.get(document)
  if (known) return known
  const ledger = { bytes: Y.encodeStateAsUpdate(document).byteLength }
  document.on("update", (update: Uint8Array) => {
    const { structs, ds } = Y.decodeUpdate(update)
    ledger.bytes += growthBound(update.byteLength, structs, ds)
  })
  stateBytes.set(document, ledger)
  return ledger
}

function storedStruct(document: Y.Doc, id: Y.ID): Struct {
  const structs = document.store.clients.get(id.client)!
  return structs[Y.findIndexSS(structs, id.clock)]!
}

function resolvedStruct(entries: readonly ResolvedStruct[], clock: number): ResolvedStruct | undefined {
  let low = 0
  let high = entries.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const entry = entries[middle]!
    if (clock < entry.clock) high = middle - 1
    else if (clock >= entry.end) low = middle + 1
    else return entry
  }
}

export function planRealtimeSyncUpdate(update: Uint8Array, document: Y.Doc, statusKey: string | undefined): RealtimeSyncPlan | undefined {
  const { store } = document
  if (store.pendingStructs || store.pendingDs) return
  let decoded: ReturnType<typeof Y.decodeUpdate>
  let declaredClientSections: number
  try {
    declaredClientSections = decoding.readVarUint(decoding.createDecoder(update))
    decoded = Y.decodeUpdate(update)
  }
  catch {
    return
  }
  const status = statusKey === undefined ? undefined : document.share.get(statusKey)
  const ends = new Map<number, number>()
  const resolved = new Map<number, ResolvedStruct[]>()
  const clientFormattedParents = new Map<number, Set<SharedType>>()
  const fullFormatCleanup = new Set<SharedType>()
  let extraDeletes = 0
  let changes = false

  const lookup = (id: Y.ID): Pick<ResolvedStruct, "deleted" | "parent" | "parentSub" | "type"> | undefined => {
    if (id.clock < Y.getState(store, id.client)) {
      const struct = storedStruct(document, id)
      if (struct instanceof Y.GC) return { deleted: true, parent: undefined, parentSub: null, type: undefined }
      if (!(struct.parent instanceof Y.AbstractType)) return
      return {
        deleted: struct.deleted,
        parent: struct.parent,
        parentSub: struct.parentSub,
        type: struct.content instanceof Y.ContentType ? struct.content.type : undefined,
      }
    }
    return resolvedStruct(resolved.get(id.client) ?? [], id.clock)
  }

  for (const struct of decoded.structs) {
    if (struct instanceof Y.Skip) return
    const { client, clock } = struct.id
    const known = Y.getState(store, client)
    const end = ends.get(client)
    if (end === undefined ? clock > known : clock !== end) return
    if (clock < known && clock + struct.length > known) return
    ends.set(client, clock + struct.length)
    const isNew = clock + struct.length > known
    if (isNew) changes = true
    const entries = resolved.get(client) ?? []
    resolved.set(client, entries)
    if (struct instanceof Y.GC) {
      entries.push({ clock, deleted: true, end: clock + struct.length, parent: undefined, parentSub: null, type: undefined })
      continue
    }
    if (!supportedContent(struct.content)) return
    for (const id of [struct.origin, struct.rightOrigin]) {
      if (id && (id.client === client ? id.clock >= clock : id.clock >= Y.getState(store, id.client))) return
    }
    const left = struct.origin ? lookup(struct.origin) : undefined
    const right = struct.rightOrigin ? lookup(struct.rightOrigin) : undefined
    if ((struct.origin && !left) || (struct.rightOrigin && !right)) return
    let parent: SharedType | undefined
    let parentSub = struct.parentSub
    if ((left && !left.parent) || (right && !right.parent)) parent = undefined
    else if (typeof struct.parent === "string") {
      if (struct.parent === statusKey) return
      parent = document.share.get(struct.parent)
      if (!parent) return
    }
    else if (struct.parent instanceof Y.ID) {
      if (struct.parent.client === client ? struct.parent.clock >= clock : struct.parent.clock >= Y.getState(store, struct.parent.client)) return
      const parentEntry = lookup(struct.parent)
      if (!parentEntry || parentEntry.deleted || !parentEntry.type) return
      parent = parentEntry.type
    }
    else if (struct.parent) return
    else {
      const neighbor = left ?? right
      parent = neighbor?.parent
      parentSub = neighbor?.parentSub ?? null
    }
    if (parent) {
      if (parent._item?.deleted || within(parent, status)) return
      if (struct.content instanceof Y.ContentFormat) {
        if (!isYText(parent) || parentSub !== null) return
        if (isNew) fullFormatCleanup.add(parent)
      }
      if (formatted(parent)) {
        if (parentSub !== null) return
        if (isNew) {
          if (struct.content instanceof Y.ContentDeleted) fullFormatCleanup.add(parent)
          let set = clientFormattedParents.get(client)
          if (!set) clientFormattedParents.set(client, set = new Set())
          set.add(parent)
        }
      }
      const current = parentSub === null ? undefined : parent._map.get(parentSub)
      if (current && !current.deleted) {
        if (!supportedContent(current.content)) return
        if (isNew && current.content instanceof Y.ContentType) {
          const count = countTypeDescendants(current.content.type, maxSubtreeScan)
          if (count === undefined) return
          extraDeletes += count
        }
      }
    }
    entries.push({
      clock,
      deleted: struct.content instanceof Y.ContentDeleted,
      end: clock + struct.length,
      parent,
      parentSub,
      type: parent && struct.content instanceof Y.ContentType ? struct.content.type : undefined,
    })
  }
  if (ends.size !== declaredClientSections) return

  const gapVisited = new Set<Y.Item>()
  for (const [client, list] of decoded.ds.clients) {
    const known = Y.getState(store, client)
    const end = Math.max(known, ends.get(client) ?? 0)
    for (const { clock, len } of list) {
      if (clock >= end || clock + len > end) return
      if (clock + len > known) {
        const formattedParents = clientFormattedParents.get(client)
        if (formattedParents) {
          for (const text of formattedParents) fullFormatCleanup.add(text)
        }
      }
      const stop = Math.min(clock + len, known)
      if (clock < stop) {
        const structs = store.clients.get(client)!
        for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
          const struct = structs[index]!
          if (struct.id.clock >= stop) break
          if (struct instanceof Y.GC || struct.deleted) continue
          const parent = struct.parent instanceof Y.AbstractType ? struct.parent : undefined
          if (!supportedContent(struct.content) || within(parent, status)) return
          changes = true
          if (struct.content instanceof Y.ContentType) {
            const count = countTypeDescendants(struct.content.type, maxSubtreeScan)
            if (count === undefined) return
            extraDeletes += count
          }
          if (parent && formatted(parent)) {
            if (struct.content instanceof Y.ContentFormat) fullFormatCleanup.add(parent)
            else if (!fullFormatCleanup.has(parent)) {
              const gapCount = countGapFormats(struct, decoded.ds, gapVisited, maxGapScan)
              if (gapCount === undefined) return
              extraDeletes += gapCount
            }
          }
        }
      }
    }
  }
  for (const text of fullFormatCleanup) {
    const count = countFormatItems(text, maxFormatScan)
    if (count === undefined) return
    extraDeletes += count
  }
  return { bound: growthBound(update.byteLength, decoded.structs, decoded.ds, extraDeletes), changes }
}
