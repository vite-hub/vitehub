import type { ConsoleOperationGroup } from "./context.ts"

/** Handlers of `members.*` and `invitations.*`. Add one entry for each operation of `members.ts` in the contract. */
export const membersHandlers: ConsoleOperationGroup<"invitations" | "members"> = {}
