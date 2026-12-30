import type { Snippet } from "svelte"
import type { AbilityArgs, AbilityName, AbilityRefusal } from "./abilities.ts"

type PermissionArguments<Args extends unknown[]> = [] extends Args ? { args?: Args } : { args: Args }

export type AuthPermissionProps<Name extends AbilityName> = {
  check: Name
  /** Render nothing, such as while the data of `args` loads. */
  pending?: boolean
  /** What to render when the rule allows. The content of the component is shorthand for it. */
  allowed?: Snippet
  children?: Snippet
  /** What to render when the rule refuses, from the refusal. */
  denied?: Snippet<[AbilityRefusal<Name>]>
} & PermissionArguments<AbilityArgs<Name>>

/** Renders `allowed` or its content when the rule allows, `denied` when it refuses, and nothing until the session is known. */
declare function AuthPermission<const Name extends AbilityName>(internals: unknown, props: AuthPermissionProps<Name>): Record<string, never>

export default AuthPermission
