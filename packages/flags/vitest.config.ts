import { mergeConfig } from "vitest/config"

import { serialNodeAndTypeTests } from "../../vitest.shared.ts"

export default mergeConfig(serialNodeAndTypeTests, {
  test: { testTimeout: 30_000 },
})
