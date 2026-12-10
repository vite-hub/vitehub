import { expectTypeOf, it } from "vitest"

import type { SyncLiveEvent, SyncPullDelta, SyncPullResponse } from "@vite-hub/sync"

it("keeps full pulls in the default event type and exposes deltas only by opt-in", () => {
  expectTypeOf<Extract<SyncLiveEvent, { type: "pull" }>["pull"]>().toEqualTypeOf<SyncPullResponse>()
  expectTypeOf<Extract<SyncLiveEvent<true>, { type: "pull" }>["pull"]>().toEqualTypeOf<SyncPullResponse | SyncPullDelta>()
})
