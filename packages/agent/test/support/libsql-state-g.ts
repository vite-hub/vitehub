import { join } from "node:path"

import { onTestFinished } from "vitest"

import { createLibsqlAgentState } from "../../src/state/sqlite.ts"
import { tempDir } from "./temp-dir-g.ts"

export async function tempLibsqlState(prefix: string) {
  const directory = await tempDir(prefix)
  const state = createLibsqlAgentState({ url: `file:${join(directory, "state.sqlite")}` })
  onTestFinished(() => state.disconnect())
  return state
}
