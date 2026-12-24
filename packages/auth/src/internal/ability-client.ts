/*
 * The checks of `useAbility()` and `<AuthPermission>` for every framework entry: the rules of `shared/abilities.ts`
 * asked about the user of a session state. They only shape what the page shows. The server checks again.
 */
import abilities from "#vitehub/auth/abilities"

import { checkAbility } from "../ability-check.ts"
import { AbilityError } from "../ability-error.ts"

import type { AbilityArgs, AbilityName } from "../abilities.ts"
import type { AbilityCheckRefusal } from "../ability-check.ts"

type AbilitySessionState = { isPending: boolean, data: unknown }

function userOf(state: AbilitySessionState): object | null {
  const user: unknown = typeof state.data === "object" && state.data !== null ? Reflect.get(state.data, "user") : undefined
  return typeof user === "object" && user !== null ? user : null
}

/** The refusal of a rule, `null` when it allows, or `undefined` while the session is unknown. */
export function abilityRefusal(state: AbilitySessionState, name: string, args: unknown[]): AbilityCheckRefusal | null | undefined {
  if (state.isPending) return undefined
  return checkAbility(abilities, userOf(state), name, args)
}

/** The checks that `useAbility()` returns in the React and Svelte entries. */
export interface AbilityChecks {
  /**
   * Whether a rule from `shared/abilities.ts` allows the visitor: `undefined` until the session is known. The arguments
   * are passed as they are, so load the data before you ask.
   */
  can: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => boolean | undefined
  /** Whether a rule refuses the visitor: the opposite of `can()`, and `undefined` until the session is known. */
  cannot: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => boolean | undefined
  /**
   * Checks a rule and throws an `AbilityError` when it refuses, with the status and the `{ code, details }` data that
   * `requireAbility()` sends. In the browser it asks Better Auth's `/get-session` for the current session. On the
   * server, a session that the page did not pass counts as signed out.
   */
  authorize: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => Promise<void>
}

type SessionReader = { getSession: () => Promise<{ data: unknown }> }

export function abilityChecks(client: SessionReader, state: () => AbilitySessionState): AbilityChecks {
  const allows = (name: string, args: unknown[]) => {
    const refusal = abilityRefusal(state(), name, args)
    return refusal === undefined ? undefined : refusal === null
  }
  return {
    can: (name, ...args) => allows(name, args),
    cannot: (name, ...args) => {
      const allowed = allows(name, args)
      return allowed === undefined ? undefined : !allowed
    },
    authorize: async (name, ...args) => {
      const session = "window" in globalThis ? { isPending: false, data: (await client.getSession()).data } : state()
      const refusal = checkAbility(abilities, userOf(session), name, args)
      if (refusal) throw new AbilityError(refusal)
    },
  }
}
