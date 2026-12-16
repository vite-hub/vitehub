/**
 * Transactions complete only after the browser commits the change. Track the submitted
 * snapshot by object identity so only its own editor can continue from a removed revision.
 */
import type { DraftRecord } from "../delivery.ts"

export const submitted = new WeakSet<DraftRecord>()

let opening: Promise<IDBDatabase> | undefined

function openLocal() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("vitehub-local", 1)
    request.onupgradeneeded = () => {
      for (const name of ["delivery", "draft", "cache"]) request.result.createObjectStore(name)
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = db.onclose = () => {
        db.close()
        opening = undefined
      }
      resolve(db)
    }
    request.onerror = () => {
      opening = undefined
      reject(request.error)
    }
  })
  return opening
}

/** Resolve only after the account record commits. Propagate aborts to the editor. */
export async function localTransaction<Result>(stores: string[], run: (transaction: IDBTransaction, finish: (result: Result) => void) => void) {
  const db = await openLocal()
  return new Promise<Result>((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite")
    let result: Result
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error ?? new Error("Could not save changes on this device."))
    run(tx, value => { result = value })
  })
}
