/**
 * Contract: Vue composable for compressed URL query and hash state.
 */
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { ref } from "vue"

import type { Ref } from "vue"

export { decodeUrlState, encodeUrlState } from "./url.ts"

export interface UseUrlStateOptions<T> {
  debounce?: number
  hash?: boolean
  history?: "push" | "replace"
  schema?: StandardSchemaV1<unknown, T>
}

/** Binds a reactive ref to a compressed URL query or hash parameter. */
export function useUrlState<T>(_key: string, initial: T, _options?: UseUrlStateOptions<T>): Ref<T> {
  // SAFETY: initial value matches Ref<T> placeholder stub replaced in U10.
  return ref(initial) as Ref<T>
}
