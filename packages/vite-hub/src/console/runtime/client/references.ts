/* Provides reference fields with paged document options, stored ID lookups, and links. */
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
  /** One page of options. An empty query browses the collection without search. */
  search(collection: string, query: string, cursor?: string): Promise<{ items: ConsoleReferenceTarget[], nextCursor: string | null }>
  /** A title, null for a confirmed missing document, or a rejected promise if the lookup fails. */
  title(collection: string, id: string): Promise<string | null>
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
