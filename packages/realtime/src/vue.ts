import Collaboration from "@tiptap/extension-collaboration"
import { useUserSession } from "@vite-hub/auth/vue"
import { viteHubBasePath } from "@vite-hub/internal/runtime/page-tools-shared"
import type * as decoding from "lib0/decoding"
import { computed, getCurrentInstance, markRaw, onMounted, onScopeDispose, ref, shallowRef, toValue, watch } from "vue"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"

import type { AnyExtension } from "@tiptap/core"
import type { MaybeRefOrGetter, Ref } from "vue"
import type { Awareness } from "y-protocols/awareness"
import type { RealtimeCaretOptions } from "./caret.ts"
import type { RealtimeIdentity } from "./presence.ts"
import type { RealtimeCheckpoint, RealtimeDocumentStatus, RealtimeEditor, RealtimePerson, RealtimeReadOnlyReason, RealtimeRequestResult, RealtimeResetReason, RealtimeSaved, RealtimeUser, RealtimeWorkspaceChange } from "./types.ts"
import { resolveRealtimeApplicationPath } from "./application-path.ts"
import { RealtimeCaret } from "./caret.ts"
import { createWorkspaceConnection } from "./client/workspace.ts"
import { createRealtimeEditorExtensions } from "./editor.ts"
import { keepRealtimeSocketAlive } from "./keepalive.ts"
import { onRoomStatus, sendOwnAwarenessUpdates, showPeersAfterReconnect } from "./reconnect.ts"
import { readRealtimeStatus, realtimeDocumentLayout } from "./layout.ts"
import { isRecord } from "@vite-hub/internal/object"

/** Reads a room document as Markdown and fields with the editor codec, such as the `previous` document of a reset. */
export { readRealtimeYDoc } from "./document.ts"
import { createRealtimeIdentity, getRealtimePeople } from "./presence.ts"
import {
  decodeRealtimeControlPayload,
  isRetryableRealtimeRequestCode,
  messageRealtimeControl,
  realtimeInvalidDocumentCode,
  realtimeReadOnlyCode,
  realtimeSourceChangedCode,
  realtimeSyncPendingCode,
} from "./protocol.ts"
import { realtimeErrorDiagnostics, type RealtimeRequestAction } from "./error-diagnostics.ts"

export type { RealtimeRequestError, RealtimeRequestErrorCode, RealtimeRequestFailure, RealtimeRequestResult } from "./types.ts"

/**
 * The key of the sync plugin in `extensions`. Realtime bundles y-tiptap, so the key from an installed `@tiptap/y-tiptap`
 * finds no state in these editors. Use this one with `getState(editor.state)` and `transaction.getMeta()`.
 */
export { ySyncPluginKey } from "@tiptap/y-tiptap"

export { RealtimeCaret } from "./caret.ts"
export type { RealtimeCaretOptions, RealtimeCaretUser } from "./caret.ts"

export type RealtimeStatus = "connected" | "connecting" | "disconnected"

function serverRequestError(code: string | undefined, action: RealtimeRequestAction) {
  switch (code) {
    case realtimeInvalidDocumentCode: return realtimeErrorDiagnostics.REALTIME_INVALID_DOCUMENT({ action })
    case realtimeReadOnlyCode: return realtimeErrorDiagnostics.REALTIME_READ_ONLY({ action })
    case realtimeSourceChangedCode: return realtimeErrorDiagnostics.REALTIME_SOURCE_CHANGED({ action })
    case realtimeSyncPendingCode: return realtimeErrorDiagnostics.REALTIME_SYNC_PENDING({ action })
  }
}

export interface RealtimeResetEvent {
  /** Room seed the client reconnects to. */
  epoch: string
  /** The document this client held before the reset, including edits the room did not save. Destroyed after listeners return. */
  previous: Y.Doc
  /** `source-changed`: the stored document changed outside the room. `stale`: the room was re-seeded while this client was away. */
  reason: RealtimeResetReason
}

export interface UseRealtimeTiptapOptions {
  /** The app's base path on this origin, such as `/portal/`. Defaults to the app's build-time base. */
  baseURL?: string
  /** Set to false to join only the document room. The Workspace change socket is on by default. */
  workspaceEvents?: boolean
  /**
   * Editor schema shared with the definition's `editor`. Defaults to the built-in Markdown kit. Its `version` goes with
   * the connection: when it differs from the server's, the connection is read-only with `readOnlyReason` `version`.
   */
  editor?: Pick<RealtimeEditor, "extensions" | "version">
  enabled?: MaybeRefOrGetter<boolean>
  /** Sync editors in this page only. No server, Workspace storage or Auth session is used. */
  local?: boolean
  /** Presence identity. Defaults to the ViteHub Auth session; pass `null` for an anonymous guest. */
  identity?: MaybeRefOrGetter<RealtimeUser | null | undefined>
  /**
   * Other people's carets and selections, in their presence color. Defaults to `true`. They use TipTap's
   * CollaborationCaret classes (`collaboration-carets__caret`, `collaboration-carets__label`, `ProseMirror-yjs-selection`).
   * Pass `{ render, selectionRender }` to change the markup, or `false` to leave the carets out.
   */
  carets?: boolean | Partial<Pick<RealtimeCaretOptions, "render" | "selectionRender">>
  onReset?: (event: RealtimeResetEvent) => void
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

type RealtimeSavedJson = Omit<RealtimeSaved, "savedAt"> & { savedAt: string | null }
type RealtimeCheckpointJson = Omit<RealtimeCheckpoint, "savedAt" | "snapshot"> & { savedAt: string | null, snapshot: Omit<RealtimeCheckpoint["snapshot"], "createdAt"> & { createdAt: string } }

function isRealtimeSaved(value: unknown): value is RealtimeSavedJson {
  if (!isRecord(value) || !isRecord(value.document) || !isString(value.document.body)) return false
  if (value.document.fields !== undefined && !isRecord(value.document.fields)) return false
  if (value.digest !== null && !isString(value.digest)) return false
  if (value.savedAt !== null && !isString(value.savedAt)) return false
  if (value.error !== null && !isString(value.error)) return false
  return Array.isArray(value.issues) && (value.savedBy === null || isRecord(value.savedBy))
}

function reviveSaved<TJson extends RealtimeSavedJson>(json: TJson): Omit<TJson, "savedAt"> & { savedAt: Date | null } {
  return { ...json, savedAt: json.savedAt === null ? null : new Date(json.savedAt) }
}

function isRealtimeCheckpoint(value: unknown): value is RealtimeCheckpointJson {
  if (!isRealtimeSaved(value) || !isString(value.digest)) return false
  const snapshot = "snapshot" in value ? value.snapshot : undefined
  if (!isRecord(snapshot)) return false
  if (typeof snapshot.id !== "string" || typeof snapshot.createdAt !== "string") return false
  if (snapshot.name !== undefined && !isString(snapshot.name)) return false
  if (!isRecord(snapshot.entries)) return false
  return Object.values(snapshot.entries).every((entry) => {
    if (!isRecord(entry) || (entry.type !== "file" && entry.type !== "directory")) return false
    if (entry.digest !== undefined && !isString(entry.digest)) return false
    if (entry.metadata !== undefined && !isRecord(entry.metadata)) return false
    if (entry.size !== undefined) {
      if (typeof entry.size !== "number" || !Number.isFinite(entry.size)) return false
    }
    return true
  })
}

function isRefreshResult(value: unknown): value is { digest: string | null, reseeded: boolean } {
  return isRecord(value) && (value.digest === null || isString(value.digest)) && typeof value.reseeded === "boolean"
}

let localChannel: string | undefined

export function useRealtimeTiptap(definition: string, documentId: MaybeRefOrGetter<string | undefined>, options: UseRealtimeTiptapOptions = {}) {
  // SAFETY: The ViteHub Auth session user is a Better Auth user record; presence reads only id, name, email, and image.
  const sessionUser: Ref<Record<string, unknown> | null | undefined> | undefined = !options.local && options.identity === undefined
    ? useUserSession().user as Ref<Record<string, unknown> | null | undefined>
    : undefined
  const identity = () => options.identity === undefined ? sessionUser?.value : toValue(options.identity)
  const createExtensions = () => options.editor ? options.editor.extensions() : createRealtimeEditorExtensions({ collaborative: true })
  const createCarets = (awareness: Awareness): AnyExtension[] => {
    if (options.carets === false) return []
    const { render, selectionRender } = typeof options.carets === "object" ? options.carets : {}
    return [markRaw(RealtimeCaret.configure({
      awareness: markRaw(awareness),
      ...(render ? { render } : {}),
      ...(selectionRender ? { selectionRender } : {}),
    }))]
  }
  const document = shallowRef<Y.Doc>()
  const provider = shallowRef<WebsocketProvider>()
  const workspaceChange = shallowRef<RealtimeWorkspaceChange>()
  const people = shallowRef<RealtimePerson[]>([])
  const saveStatus = shallowRef<RealtimeDocumentStatus>()
  const status = ref<RealtimeStatus>("disconnected")
  const synced = ref(false)
  const readOnlyReason = ref<RealtimeReadOnlyReason | null>(null)
  const checkpointRequests = ref(0)
  const saveRequests = ref(0)
  const requestControllers = new Set<AbortController>()
  const refreshControllers = new Set<AbortController>()
  const resetListeners = new Set<(event: RealtimeResetEvent) => void>()
  if (options.onReset) resetListeners.add(options.onReset)
  let connectedDocumentId: string | undefined
  const enabled = () => options.enabled === undefined || toValue(options.enabled)
  let canConnect = !getCurrentInstance()

  function destroyDocument(resetReason?: RealtimeResetReason) {
    for (const controller of requestControllers) {
      if (resetReason === "source-changed" || (resetReason && refreshControllers.has(controller))) continue
      controller.abort()
      requestControllers.delete(controller)
      refreshControllers.delete(controller)
    }
    connectedDocumentId = undefined
    if (options.local) provider.value?.awareness.setLocalState(null)
    provider.value?.destroy()
    if (!resetReason) document.value?.destroy()
    provider.value = undefined
    document.value = undefined
    people.value = []
    saveStatus.value = undefined
    status.value = "disconnected"
    synced.value = false
    readOnlyReason.value = null
  }

  function currentPerson(clientId: number): RealtimeIdentity {
    const value = identity()
    const id = isString(value?.id) && value.id ? value.id : `guest:${clientId}`
    return createRealtimeIdentity({ ...value, id })
  }

  function updatePeople(current: WebsocketProvider) {
    people.value = getRealtimePeople(current.awareness.getStates())
  }

  function notifyWorkspaceChange(change: RealtimeWorkspaceChange) {
    if (enabled()) workspace?.notify(change)
  }

  function destroy() {
    destroyDocument()
    workspace?.destroy()
    workspace = undefined
  }

  const base = options.baseURL === undefined ? undefined : viteHubBasePath(options.baseURL)
  const endpoint = resolveRealtimeApplicationPath(`/_vitehub/realtime/${encodeURIComponent(definition)}`, base)

  function serverURL() {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
    return `${protocol}//${window.location.host}${endpoint}`
  }

  let workspace = options.local || typeof window === "undefined" || options.workspaceEvents === false ? undefined : createWorkspaceConnection(serverURL(), (change) => {
    workspaceChange.value = change
  })

  function connect(id: string) {
    const nextDocument = markRaw(new Y.Doc())
    const room = id.split("/").map(encodeURIComponent).join("/")
    const version = options.editor?.version
    const url = options.local ? `local:${localChannel ??= crypto.randomUUID()}/${encodeURIComponent(definition)}` : serverURL()
    const nextProvider = new WebsocketProvider(url, room, nextDocument, {
      connect: !options.local && canConnect,
      disableBc: !options.local,
      params: { clientId: String(nextDocument.clientID), ...version === undefined ? {} : { editor: version } },
    })
    if (!options.local) {
      keepRealtimeSocketAlive(nextProvider)
      nextProvider.messageHandlers[messageRealtimeControl] = (_encoder, decoder) => {
        if (provider.value !== nextProvider) return
        // SAFETY: y-websocket passes the lib0 decoder positioned after the message type.
        const control = decodeRealtimeControlPayload(decoder as decoding.Decoder)
        if (!control) return
        if (control.type === "session") {
          nextProvider.params.epoch = control.epoch
          readOnlyReason.value = control.access === "read" ? control.reason ?? "access" : null
          return
        }
        reset(id, control.reason, control.epoch)
      }
      sendOwnAwarenessUpdates(nextProvider)
      showPeersAfterReconnect(nextProvider)
    }
    nextProvider.awareness.setLocalStateField("user", currentPerson(nextDocument.clientID))
    nextProvider.awareness.on("change", ({ added, removed, updated }: { added: number[], removed: number[], updated: number[] }) => {
      if (provider.value !== nextProvider) return
      if (!added.length && !removed.length && updated.length === 1) {
        const client = updated[0]!
        const person = people.value.find(person => person.clientId === client)
        const user = nextProvider.awareness.getStates().get(client)?.user
        if (person && isRecord(user) && person.id === user.id && person.name === user.name
          && person.color === user.color && person.image === user.image) return
      }
      updatePeople(nextProvider)
    })
    updatePeople(nextProvider)
    const statusMap = nextDocument.getMap(realtimeDocumentLayout.status)
    statusMap.observe(() => {
      if (document.value === nextDocument) saveStatus.value = readRealtimeStatus(nextDocument)
    })
    onRoomStatus(nextProvider, (next) => {
      if (provider.value === nextProvider) status.value = next
    })
    nextProvider.on("sync", (value: boolean) => {
      if (provider.value !== nextProvider) return
      synced.value = value
      if (value) saveStatus.value = readRealtimeStatus(nextDocument)
    })
    connectedDocumentId = id
    document.value = nextDocument
    provider.value = nextProvider
    if (options.local) {
      nextProvider.connectBc()
      synced.value = true
    }
    else if (canConnect) status.value = "connecting"
  }

  function reset(id: string, reason: RealtimeResetReason, epoch: string) {
    const previous = document.value
    destroyDocument(reason)
    if (previous) {
      try {
        for (const listener of resetListeners) listener({ epoch, previous, reason })
      }
      finally {
        previous.destroy()
      }
    }
    if (enabled() && toValue(documentId) === id) connect(id)
  }

  function onReset(listener: (event: RealtimeResetEvent) => void): () => void {
    resetListeners.add(listener)
    return () => resetListeners.delete(listener)
  }

  async function request(action: RealtimeRequestAction): Promise<RealtimeRequestResult<unknown>> {
    const disconnected = (): RealtimeRequestResult<never> => [realtimeErrorDiagnostics.REALTIME_DISCONNECTED({ action }), undefined]
    const controller = new AbortController()
    requestControllers.add(controller)
    if (action === "refresh") refreshControllers.add(controller)
    try {
      const id = toValue(documentId)
      if (!id) return [realtimeErrorDiagnostics.REALTIME_MISSING_DOCUMENT({ action }), undefined]
      const room = id.split("/").map(encodeURIComponent).join("/")
      const current = document.value
      const query = action === "checkpoint" ? "history=checkpoint" : `document=${action}`
      const stillInScope = () => !controller.signal.aborted && toValue(documentId) === id && enabled()
      const stillCurrent = () => !!current && connectedDocumentId === id && document.value === current
      for (let attempt = 0; ; attempt++) {
        if (!stillInScope() || (action !== "refresh" && !stillCurrent())) return disconnected()
        let response: Response
        try {
          response = await fetch(`${endpoint}/${room}?${query}`, {
            body: action === "refresh" ? undefined : Uint8Array.from(Y.encodeStateAsUpdate(current!)).buffer,
            method: "POST",
            mode: "same-origin",
            signal: controller.signal,
          })
        }
        catch (cause) {
          if (!stillInScope() || (action !== "refresh" && !stillCurrent())) return disconnected()
          return [realtimeErrorDiagnostics.REALTIME_REQUEST_FAILED({ action, cause }), undefined]
        }
        let data: unknown
        try {
          data = await response.json()
        }
        catch {
          data = undefined
        }
        if (!stillInScope()) return disconnected()
        const errorData = isRecord(data) ? data : undefined
        const nestedData = isRecord(errorData?.data) ? errorData.data : undefined
        const serverCode = isString(nestedData?.code) ? nestedData.code : undefined
        if (action !== "refresh" && !stillCurrent() && (response.ok || serverCode !== realtimeSourceChangedCode)) return disconnected()
        if (response.ok) return [undefined, data]
        const message = isString(errorData?.statusMessage) && errorData.statusMessage
          ? errorData.statusMessage
          : isString(errorData?.message) ? errorData.message : undefined
        if (response.status === 409 && isRetryableRealtimeRequestCode(serverCode) && attempt < 20) {
          await new Promise(resolve => setTimeout(resolve, 50))
          continue
        }
        return [serverRequestError(serverCode, action) ?? realtimeErrorDiagnostics.REALTIME_REQUEST_FAILED({ action, message, status: response.status }), undefined]
      }
    }
    finally {
      requestControllers.delete(controller)
      refreshControllers.delete(controller)
    }
  }

  async function requestResult<TJson, TData>(action: RealtimeRequestAction, accepts: (data: unknown) => data is TJson, revive: (data: TJson) => TData): Promise<RealtimeRequestResult<TData>> {
    if (options.local || !enabled()) return [realtimeErrorDiagnostics.REALTIME_DISABLED({ action }), undefined]
    const [error, data] = await request(action)
    if (error) return [error, undefined]
    return accepts(data) ? [undefined, revive(data)] : [realtimeErrorDiagnostics.REALTIME_INVALID_RESPONSE({ action }), undefined]
  }

  async function trackedRequest<TJson, TData>(
    counter: Ref<number>,
    action: RealtimeRequestAction,
    accepts: (data: unknown) => data is TJson,
    revive: (data: TJson) => TData,
  ): Promise<RealtimeRequestResult<TData>> {
    if (!enabled()) return [realtimeErrorDiagnostics.REALTIME_DISABLED({ action }), undefined]
    counter.value++
    try {
      return await requestResult(action, accepts, revive)
    }
    finally {
      counter.value--
    }
  }

  const save = (): Promise<RealtimeRequestResult<RealtimeSaved>> =>
    trackedRequest(saveRequests, "save", isRealtimeSaved, reviveSaved)

  const checkpoint = (): Promise<RealtimeRequestResult<RealtimeCheckpoint>> =>
    trackedRequest(checkpointRequests, "checkpoint", isRealtimeCheckpoint, json => ({ ...reviveSaved(json), digest: json.digest, snapshot: { ...json.snapshot, createdAt: new Date(json.snapshot.createdAt) } }))

  async function refresh(): Promise<RealtimeRequestResult<{ digest: string | null, reseeded: boolean }>> {
    return await requestResult("refresh", isRefreshResult, result => result)
  }

  watch([() => toValue(documentId), enabled], ([id, active]) => {
    destroyDocument()
    if (!active || !id || typeof window === "undefined") return
    connect(id)
  }, { immediate: true })
  if (!options.local && !canConnect) onMounted(() => {
    canConnect = true
    const current = provider.value
    if (!current) return
    status.value = "connecting"
    current.connect()
  })

  watch(enabled, (active) => {
    if (active) workspace?.connect()
    else workspace?.disconnect()
  }, { immediate: true })

  watch(identity, () => {
    const current = provider.value
    if (!current) return
    current.awareness.setLocalStateField("user", currentPerson(current.doc.clientID))
    updatePeople(current)
  })

  onScopeDispose(destroy)

  return {
    document,
    extensions: computed<AnyExtension[]>(() => document.value
      && provider.value
      ? [
          ...createExtensions(),
          markRaw(Collaboration.configure({ fragment: markRaw(document.value.getXmlFragment(realtimeDocumentLayout.body)) })),
          ...createCarets(provider.value.awareness),
        ]
      : []),
    fields: computed(() => document.value?.getMap<unknown>(realtimeDocumentLayout.fields)),
    people,
    provider,
    readOnly: computed(() => readOnlyReason.value !== null),
    readOnlyReason,
    refresh,
    onReset,
    save,
    saveStatus,
    saving: computed(() => saveRequests.value > 0),
    status,
    synced,
    history: { checkpoint, pending: computed(() => checkpointRequests.value > 0) },
    workspace: {
      change: workspaceChange,
      notify: notifyWorkspaceChange,
    },
    destroy,
  }
}
