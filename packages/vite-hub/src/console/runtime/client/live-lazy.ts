/*
 * Defers loading the live room client and Markdown editor codec until a document opens a live room.
 * Non-body documents (JSON/YAML), new documents, locale edits, and local drafts never fetch Yjs,
 * ProseMirror, Tiptap, or the Comark codec. Disposing the owning scope clears focus and stops the
 * lazily created effect scope so room sockets and awareness listeners clean up on unmount.
 */
import { computed, effectScope, onScopeDispose, shallowRef, watch } from "vue"

import type { ComputedRef, EffectScope } from "vue"
import type { ConsoleLiveDocument, ConsoleLivePerson, ConsoleLiveReset, useConsoleLiveDocument } from "./live"

export type { ConsoleLiveDocument, ConsoleLivePerson, ConsoleLiveReset }

export type ConsoleLiveDocumentOptions = Parameters<typeof useConsoleLiveDocument>[0]

type ConsoleLiveModule = { useConsoleLiveDocument: typeof useConsoleLiveDocument }

/** The room state before `./live` loads, then the live document's own values. */
export interface LazyConsoleLiveDocument {
  document: ComputedRef<ConsoleLiveDocument["document"]["value"] | undefined>
  provider: ComputedRef<ConsoleLiveDocument["provider"]["value"] | undefined>
  fields: ComputedRef<Record<string, unknown> | undefined>
  writeFields: (next: Record<string, unknown>) => void
  others: ComputedRef<ConsoleLivePerson[]>
  focus: (field: string | undefined) => void
  ready: ComputedRef<boolean>
  status: ComputedRef<ConsoleLiveDocument["status"]["value"]>
  readOnlyReason: ComputedRef<ConsoleLiveDocument["readOnlyReason"]["value"]>
  saveStatus: ComputedRef<ConsoleLiveDocument["saveStatus"]["value"] | undefined>
  issues: ComputedRef<ConsoleLiveDocument["issues"]["value"]>
  save: () => Promise<string | null>
  identity: ComputedRef<ConsoleLiveDocument["identity"]["value"]>
}

/** Lazy wrapper around `useConsoleLiveDocument` that only imports `./live` when `options.room()` becomes defined. */
export function useLazyConsoleLiveDocument(
  options: ConsoleLiveDocumentOptions,
  loadModule: () => Promise<ConsoleLiveModule> = () => import("./live"),
): LazyConsoleLiveDocument {
  const inner = shallowRef<ConsoleLiveDocument>()
  let loading: Promise<void> | undefined
  let disposed = false
  let scope: EffectScope | undefined

  function load(): void {
    if (inner.value || loading || disposed) return
    loading = loadModule().then((module) => {
      if (disposed) return
      const nextScope = effectScope(true)
      const created = nextScope.run(() => module.useConsoleLiveDocument(options))
      if (!created || disposed) {
        nextScope.stop()
        return
      }
      scope = nextScope
      inner.value = created
    }).catch((error) => {
      loading = undefined
      console.error(error)
    })
  }

  watch(() => options.room(), (room) => {
    if (room) load()
  }, { immediate: true })

  onScopeDispose(() => {
    disposed = true
    inner.value?.focus(undefined)
    scope?.stop()
    scope = undefined
    inner.value = undefined
  })

  return {
    document: computed(() => inner.value?.document.value),
    provider: computed(() => inner.value?.provider.value),
    fields: computed(() => inner.value?.fields.value),
    writeFields: (next: Record<string, unknown>): void => inner.value?.writeFields(next),
    others: computed<ConsoleLivePerson[]>(() => inner.value?.others.value ?? []),
    focus: (field: string | undefined): void => inner.value?.focus(field),
    ready: computed(() => inner.value?.ready.value ?? false),
    status: computed(() => inner.value?.status.value ?? "connecting"),
    readOnlyReason: computed(() => inner.value?.readOnlyReason.value ?? null),
    saveStatus: computed(() => inner.value?.saveStatus.value),
    issues: computed(() => inner.value?.issues.value ?? []),
    save: async (): Promise<string | null> => (await inner.value?.save()) ?? null,
    identity: computed(() => inner.value?.identity.value),
  }
}
