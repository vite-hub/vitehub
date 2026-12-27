import { join } from "node:path"

import { onTestFinished } from "vitest"

import { createLibsqlAgentState } from "../../src/state/sqlite.ts"
import { tempDir } from "./temp.ts"

export async function tempState(prefix: string, file = "state.sqlite") {
  const directory = await tempDir(prefix)
  const state = createLibsqlAgentState({ url: `file:${join(directory, file)}` })
  onTestFinished(() => state.disconnect())
  return state
}
