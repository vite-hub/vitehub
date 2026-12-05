import type { FakeGroup } from "./context.ts"

/** The answers of the `access` operations. Add one handler for each operation, and the state that the test reads. */
export function fakeAccess(): FakeGroup {
  return { handlers: {}, state: {} }
}
