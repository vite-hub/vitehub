export { defineSearch, isSearchDefinition, MAX_SEARCH_FIELDS } from "./define.ts"
export { searchErrors } from "./errors.ts"
export { useSearch } from "./runtime.ts"
export { MAX_QUERY_WORDS, snippetParts } from "./text.ts"
export type {
  RegisteredSearchIndexes,
  SearchDefinition,
  SearchDialect,
  SearchFieldsOf,
  SearchIndex,
  SearchIndexName,
  SearchMatch,
  SearchMatchColumns,
  SearchPage,
  SearchRebuildResult,
  SearchRegister,
  SearchRow,
  SearchStatement,
  SearchWriteOptions,
} from "./types.ts"
