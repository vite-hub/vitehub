import type { FakeGroup } from "./context.ts"

export function fakeMembers(): FakeGroup {
  return { handlers: {}, state: {} }
}
