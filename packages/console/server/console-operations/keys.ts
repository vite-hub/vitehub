import type { ConsoleOperationGroup } from "./context.ts"

/** Handlers of `keys.*` and `mcp-connections.*`. Add one entry for each operation of `keys.ts` in the contract. */
export const keysHandlers: ConsoleOperationGroup<"keys" | "mcp-connections"> = {}
