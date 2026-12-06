import type { FakeGroup } from "./context.ts"

export function fakeAccess(): FakeGroup {
  return { handlers: {}, state: {} }
}
