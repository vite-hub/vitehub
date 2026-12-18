import type { AnyContentCollection } from "./collections-types.ts"

/** `blog-posts` and `blogPosts` → `Blog Posts`. */
export function titleCase(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[-_/\s]+/).filter(Boolean).map(part => `${part[0]!.toUpperCase()}${part.slice(1)}`).join(" ")
}

/** The title of a document in a list: the singleton label, the `titleField` text, or the id. */
export function titleOf(collection: AnyContentCollection, data: Record<string, unknown> | undefined, id: string): string {
  if (collection.kind === "singleton") return collection.label
  const title = collection.titleField && data ? data[collection.titleField] : undefined
  return typeof title === "string" && title.trim() ? title : id
}
