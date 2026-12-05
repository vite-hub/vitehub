import type { FakeGroup } from "./context.ts"

/** The answers of the `app-env` operations. Add one handler for each operation, and the state that the test reads. */
export function fakeAppEnv(): FakeGroup {
  return { handlers: {}, state: {} }
}
