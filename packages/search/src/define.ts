/**
 * `defineSearch()`: one search index, from one `server/search/<name>.ts`. It checks the definition when the module
 * loads, so a wrong field list fails at build or start time, never in a request.
 */
import { searchErrors } from "./errors.ts"

import type { SearchDefinition, SearchRow, SearchPage } from "./types.ts"

const fieldPattern = /^[A-Za-z_$][\w$]*$/
const brand = Symbol.for("vitehub.search.definition")

/** An index has at most four fields. */
export const MAX_SEARCH_FIELDS = 4

function invalid(message: string): never {
  throw searchErrors.SEARCH_DEFINITION_INVALID({ message: `[vitehub] ${message}` })
}

/** One search index. Default-export it from `server/search/<name>.ts`; the file name is the index name. */
export function defineSearch<const Fields extends readonly string[]>(definition: {
  fields: Fields
  rows: (page: SearchPage) => Promise<readonly SearchRow<Fields>[]> | readonly SearchRow<Fields>[]
}): SearchDefinition<Fields> {
  if (typeof definition !== "object" || definition === null) invalid("defineSearch() takes an object with `fields` and `rows`.")
  const { fields, rows } = definition
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > MAX_SEARCH_FIELDS) invalid(`\`fields\` must list one to ${MAX_SEARCH_FIELDS} field names, most important first, such as ["title", "text"].`)
  for (const field of fields) {
    if (typeof field !== "string" || !fieldPattern.test(field)) invalid(`The field name ${JSON.stringify(field)} is not a JavaScript name. Use a name such as title.`)
    if (field === "id") invalid("`id` is the id of each row, not a field. Remove it from `fields`.")
  }
  if (new Set(fields).size !== fields.length) invalid("`fields` contains a field two times.")
  if (typeof rows !== "function") invalid("`rows` must be a function that returns the rows of the index, page by page: rows({ after, limit }).")
  return Object.freeze({ [brand]: true, fields, rows })
}

/** Whether a value is the result of `defineSearch()`. */
export function isSearchDefinition(value: unknown): value is SearchDefinition {
  return typeof value === "object" && value !== null && Reflect.get(value, brand) === true
}
