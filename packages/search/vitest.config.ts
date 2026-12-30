import { mergeConfig } from "vitest/config"

import { serialNodeAndTypeTests } from "../../vitest.shared.ts"

export default mergeConfig(serialNodeAndTypeTests, {
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
})
