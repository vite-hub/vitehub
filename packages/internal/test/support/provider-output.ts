import {
  contributeProviderDeploymentOutput,
  createProviderOutputCatalog,
} from "../../src/build/deployment-output.ts"

import { tempDir } from "./temp.ts"

type Contribution = Parameters<typeof contributeProviderDeploymentOutput>[1]
type Generation = Parameters<typeof contributeProviderDeploymentOutput>[2]

export async function openProviderCatalog(prefix = "vitehub-provider-output-") {
  const catalog = createProviderOutputCatalog()
  const rootDir = await tempDir(prefix)
  const contribute = (
    owner: Contribution["owner"],
    write: Contribution["write"],
    generation?: Generation,
  ) => contributeProviderDeploymentOutput(catalog, { owner, rootDir, write }, generation)
  const stage = (
    contribution: Omit<Contribution, "rootDir">,
    generation?: Generation,
  ) => contributeProviderDeploymentOutput(catalog, { ...contribution, rootDir }, generation)
  return { catalog, contribute, rootDir, stage }
}

export function createGate() {
  const started = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  return {
    pause: async () => {
      started.resolve()
      await released.promise
    },
    release: () => released.resolve(),
    started: started.promise,
  }
}
