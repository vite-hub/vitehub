import type { FakeGroup } from "./context.ts"

export function fakeKeys(): FakeGroup {
  return { handlers: {}, state: {} }
}
