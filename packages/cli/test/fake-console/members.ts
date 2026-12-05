import type { FakeGroup } from "./context.ts"

/** The answers of the `members` operations. Add one handler for each operation, and the state that the test reads. */
export function fakeMembers(): FakeGroup {
  return { handlers: {}, state: {} }
}
