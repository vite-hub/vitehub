import * as decoding from "lib0/decoding"
import * as Y from "yjs"

type Struct = Y.Item | Y.GC
type Content = Y.Item["content"]
type SharedType = NonNullable<ReturnType<Y.Doc["share"]["get"]>>
type DeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"]

interface ResolvedStruct {
  clock: number
  end: number
  parent: SharedType | undefined
  parentSub: string | null
}

export interface RealtimeSyncPlan {
  bound: number
  changes: boolean
}

const stateBytes = new WeakMap<Y.Doc, { bytes: number }>()

function plainContent(content: Content): boolean {
  return content instanceof Y.ContentString
    || content instanceof Y.ContentAny
    || content instanceof Y.ContentJSON
    || content instanceof Y.ContentDeleted
    || content instanceof Y.ContentBinary
    || content instanceof Y.ContentEmbed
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

function growthBound(byteLength: number, structs: readonly { id: Y.ID }[], ds: DeleteSet): number {
  let ranges = 0
  for (const list of ds.clients.values()) ranges += list.length
  const clients = new Set(structs.map(struct => struct.id.client)).size + ds.clients.size
  return byteLength + 160 * (structs.length + ranges) + 64 * clients + 16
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
  const formattedClients = new Set<number>()
  let changes = false

  const lookup = (id: Y.ID): Pick<ResolvedStruct, "parent" | "parentSub"> | undefined => {
    if (id.clock < Y.getState(store, id.client)) {
      const struct = storedStruct(document, id)
      if (struct instanceof Y.GC) return { parent: undefined, parentSub: null }
      if (!(struct.parent instanceof Y.AbstractType)) return
      return { parent: struct.parent, parentSub: struct.parentSub }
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
    if (clock + struct.length > known) changes = true
    const entries = resolved.get(client) ?? []
    resolved.set(client, entries)
    if (struct instanceof Y.GC) {
      entries.push({ clock, end: clock + struct.length, parent: undefined, parentSub: null })
      continue
    }
    if (!plainContent(struct.content)) return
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
    else if (struct.parent) return
    else {
      const neighbor = left ?? right
      parent = neighbor?.parent
      parentSub = neighbor?.parentSub ?? null
    }
    if (parent) {
      if (parent._item?.deleted || within(parent, status)) return
      if (formatted(parent)) {
        if (parentSub !== null || struct.content instanceof Y.ContentDeleted) return
        formattedClients.add(client)
      }
      const current = parentSub === null ? undefined : parent._map.get(parentSub)
      if (current && !current.deleted && !plainContent(current.content)) return
    }
    entries.push({ clock, end: clock + struct.length, parent, parentSub })
  }
  if (ends.size !== declaredClientSections) return

  for (const [client, list] of decoded.ds.clients) {
    const known = Y.getState(store, client)
    const end = Math.max(known, ends.get(client) ?? 0)
    for (const { clock, len } of list) {
      if (clock >= end || clock + len > end || (clock + len > known && formattedClients.has(client))) return
      const stop = Math.min(clock + len, known)
      if (clock < stop) {
        const structs = store.clients.get(client)!
        for (let index = Y.findIndexSS(structs, clock); index < structs.length; index++) {
          const struct = structs[index]!
          if (struct.id.clock >= stop) break
          if (struct instanceof Y.GC || struct.deleted) continue
          const parent = struct.parent instanceof Y.AbstractType ? struct.parent : undefined
          if (!plainContent(struct.content) || within(parent, status) || formatted(parent)) return
          changes = true
        }
      }
    }
  }
  return { bound: growthBound(update.byteLength, decoded.structs, decoded.ds), changes }
}
