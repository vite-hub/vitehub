import { runCodemod } from "../../src/index.ts"
import { createApp } from "../support/temp.ts"

export async function runPrimitives(files: Record<string, string>) {
  const cwd = await createApp({ "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.9.0" } }), ...files })
  return runCodemod("primitives", { cwd, dryRun: true })
}
