import { inject, provide } from "vue"

import type { InjectionKey } from "vue"
import type { RouteLocationRaw } from "vue-router"

/** A document that a reference field can name: its id and its title. */
export interface ConsoleReferenceTarget {
  id: string
  title: string
}

/**
 * Finds and names the documents that `reference()` fields point to, such as an author of a post. The document editor
 * section provides it with `provideConsoleReferences()`. Without one, reference fields show the stored ids as text.
 */
export interface ConsoleReferences {
  /** The documents of `collection` that match `query`. An empty query lists its first documents. */
  search(collection: string, query: string): Promise<ConsoleReferenceTarget[]>
  /** The title of each id that names a document of `collection`. An id with no document is not in the result. */
  titles(collection: string, ids: readonly string[]): Promise<Map<string, string>>
  /** The Console location that opens a document. */
  location(collection: string, id: string): RouteLocationRaw
}

const referencesKey: InjectionKey<ConsoleReferences> = Symbol("vitehub-console-references")

/** Makes `references` the reference lookup of every schema form below this component. */
export function provideConsoleReferences(references: ConsoleReferences): void {
  provide(referencesKey, references)
}

/** The reference lookup that a parent provided, or undefined. */
export function useConsoleReferences(): ConsoleReferences | undefined {
  return inject(referencesKey, undefined)
}
