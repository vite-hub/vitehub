import type { FakeGroup } from "./context.ts"

export function fakeAppEnv(): FakeGroup {
  return { handlers: {}, state: {} }
}
