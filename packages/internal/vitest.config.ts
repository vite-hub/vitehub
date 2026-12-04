import { fileURLToPath } from "node:url"
import { defineConfig, mergeConfig } from "vitest/config"

import { nodeAndTypeTests } from "../../vitest.shared.ts"

export default mergeConfig(nodeAndTypeTests, defineConfig({
  resolve: { alias: { "@vite-hub/ui/motion/core": fileURLToPath(new URL("../ui/src/motion-core.ts", import.meta.url)) } },
}))
