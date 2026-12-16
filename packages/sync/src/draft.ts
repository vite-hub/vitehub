/**
 * A draft is independent of the delivery queue. Compare revisions when updating
 * a shared editor so a stale tab cannot replace or submit a newer draft.
 */
import { randomUUID } from "@vite-hub/internal/browser-environment"
import { computed, shallowRef, watch } from "vue"

import { localTransaction, submitted } from "./client/local.ts"
import { syncErrors } from "./errors.ts"

import type { DraftRecord } from "./delivery.ts"

/** Save text as it changes. Pass snapshot() to enqueue and then call clear(snapshot). */
export function useDraft(account: () => string | undefined, key: () => string) {
  const text = shallowRef("")
  const error = shallowRef<unknown>()
  const ready = shallowRef(false)
  let editor: { committed?: DraftRecord } = {}
  const scope = computed(() => {
    const owner = account()
    return owner ? [owner, key()] : undefined
  })
  let record: DraftRecord | undefined
  let saving: Promise<void> = Promise.resolve()
  let restoring = false
  function restore(value?: DraftRecord) {
    restoring = true
    record = value
    editor = { committed: value }
    text.value = value?.text ?? ""
    restoring = false
  }
  if (typeof window !== "undefined") {
    watch(scope, (id) => {
      ready.value = false
      error.value = undefined
      restore()
      if (!id) return
      void localTransaction<DraftRecord | undefined>(["draft"], (tx, finish) => {
        const read = tx.objectStore("draft").get(id)
        read.onsuccess = () => finish(read.result)
      }).then((stored) => {
        if (scope.value !== id) return
        restore(stored)
        ready.value = true
      }, (cause) => {
        if (scope.value === id) error.value = cause
      })
    }, { immediate: true, flush: "sync" })
    watch(text, (value) => {
      const id = scope.value
      if (restoring || !ready.value || !id) return
      const owner = editor
      const next = { key: id, text: value, revision: randomUUID() }
      record = next
      saving = saving.then(() => localTransaction<void>(["draft"], (tx, finish) => {
        const store = tx.objectStore("draft")
        const read = store.get(id)
        read.onsuccess = () => {
          const previous = owner.committed
          const revision = previous && !submitted.has(previous) ? previous.revision : undefined
          if (revision !== read.result?.revision) return tx.abort()
          store.put(next, id)
          finish()
        }
      })).then(() => {
        owner.committed = next
        if (scope.value !== id) return
        error.value = undefined
      }, (cause) => {
        if (scope.value === id) error.value = cause
      })
    }, { flush: "sync" })
  }
  return {
    text,
    ready,
    error,
    async snapshot() {
      const current = record
      await saving
      if (!current || current !== record || current !== editor.committed) throw syncErrors.SYNC_DRAFT_CHANGED()
      return current
    },
    clear(sent: DraftRecord) {
      if (sent === record) restore()
    },
  }
}
