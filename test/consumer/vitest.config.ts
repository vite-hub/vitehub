import { resolve } from "node:path"

import { defineConfig } from "vitest/config"

import { keepConfigWorkerLimit } from "../../vitest.shared.ts"

import { testLayerIncludes } from "../layers.ts"

export default defineConfig({
  plugins: [keepConfigWorkerLimit(1)],
  test: {
    environment: "node",
    env: {
      VITEHUB_CONSUMER_CONTRACT: "1",
    },
    fileParallelism: false,
    include: testLayerIncludes.consumer,
    root: resolve(import.meta.dirname, "../.."),
  },
})
