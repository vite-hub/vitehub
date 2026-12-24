import { defineFlags, flagsErrors, setFlagChoice, useFlags } from "@vite-hub/flags"
import { createDrizzleFlagsStore, flagsSchema, flagsTables } from "@vite-hub/flags/database"
import { flagsOperations } from "@vite-hub/flags/operations"
import { explainFlag, listFlags } from "@vite-hub/flags/runtime"
import { hubFlags, usesFlags } from "@vite-hub/flags/vite"
import { refreshFlags, setFlagChoice as chooseFlag, useFlags as useBrowserFlags } from "@vite-hub/flags/vue"

import type { FlagExplanation, FlagRule, FlagsDefinition, FlagUser } from "@vite-hub/flags"
import type { FlagsStore } from "@vite-hub/flags/database"
import type { Plugin } from "vite"

const definition = defineFlags({
  newEditor: { description: "The new editor.", default: false, public: true, userChoice: true },
  listLayout: { values: ["list", "grid"], default: "list", public: true },
  fastImport: { default: ({ user }) => user?.role === "admin" },
  betaSearch: { default: false, userChoice: true },
})

declare module "@vite-hub/flags" {
  interface FlagsRegister {
    definition: typeof definition
  }
}

export const typed: FlagsDefinition<typeof definition.flags> = definition
const user: FlagUser = { id: "user_1", role: "admin" }
export async function read(): Promise<"list" | "grid"> {
  const flags = await useFlags({ user })
  const editor: boolean = flags.newEditor
  void editor
  return flags.listLayout
}
export async function choose(event: { req: Request }): Promise<string | undefined> {
  const [error] = await setFlagChoice(event, "newEditor", true)
  await setFlagChoice(event, "betaSearch", false)
  // @ts-expect-error A flag without userChoice takes no choice.
  await setFlagChoice(event, "listLayout", "grid")
  return error?.code
}
export async function explain(): Promise<FlagExplanation | undefined> {
  const [, data] = await explainFlag("newEditor", user)
  await listFlags()
  return data
}
export const rule: FlagRule = { value: true, roles: ["admin"], percent: 10 }
export const tables: readonly string[] = flagsTables
export const schema: object = flagsSchema
export const store: typeof createDrizzleFlagsStore = createDrizzleFlagsStore
export const storeType: FlagsStore | undefined = undefined
export const operations: number = flagsOperations.length
export const plugin: Plugin = hubFlags({ database: true, auth: true })
export const uses: boolean = usesFlags({ projectRoot: "." })
export const code: string = flagsErrors.FLAGS_UNKNOWN({ flag: "x" }).code
export function browser(): boolean | undefined {
  const flags = useBrowserFlags()
  void refreshFlags()
  void chooseFlag("newEditor", null)
  // @ts-expect-error The browser chooses only flags with public and userChoice.
  void chooseFlag("betaSearch", true)
  return flags.newEditor
}
