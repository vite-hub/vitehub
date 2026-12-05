import type { FakeGroup } from "./context.ts"

/** The answers of the `keys` operations. Add one handler for each operation, and the state that the test reads. */
export function fakeKeys(): FakeGroup {
  return { handlers: {}, state: {} }
}
