/** The signed-in user that a flag reads. ViteHub Auth passes its user; jobs and scripts pass `{ id }` or more. */
export interface FlagUser {
  id: string
  /** One role, or several separated by commas, as Better Auth's admin plugin stores them. */
  role?: string | null
  [key: string]: unknown
}

/** What a function `default` reads. */
export interface FlagContext {
  user: FlagUser | null
}

/** The options that every flag takes. */
export interface FlagOptions {
  /** What the flag changes. The Console and `vitehub flags list` show it. */
  description?: string
  /** Send the value to the browser. Without it, only server code reads the flag, and the browser never sees its name. */
  public?: boolean
  /** Each signed-in user can set an own value with `setFlagChoice()`. A rule without conditions still wins. */
  userChoice?: boolean
}

/** A flag that is on or off. */
export interface BooleanFlag extends FlagOptions {
  default: boolean | ((context: FlagContext) => boolean)
  values?: undefined
}

/** A flag with one of several string values. */
export interface ValuesFlag<V extends string = string> extends FlagOptions {
  values: readonly V[]
  default: NoInfer<V> | ((context: FlagContext) => NoInfer<V>)
}

export type AnyFlag = BooleanFlag | ValuesFlag

/** The argument of `defineFlags()`: each flag is a `BooleanFlag` or a `ValuesFlag` of its own values. */
export type FlagsShape<T> = { [K in keyof T]: T[K] extends { values: readonly (infer V extends string)[] } ? ValuesFlag<V> : BooleanFlag }

/** The value type of one flag. */
export type FlagValue<F> = F extends { values: readonly (infer V extends string)[] } ? V : boolean

/** The value of each flag, for one user. */
export type FlagValues<T> = { readonly [K in keyof T]: FlagValue<T[K]> }

/** The result of `defineFlags()`. */
export interface FlagsDefinition<T> {
  readonly flags: Readonly<T>
}

/**
 * The flags of the app. ViteHub writes `.vitehub/flags.d.ts`, which sets `definition` to the type of the default
 * export of `server/flags.ts`, so `useFlags()` returns a typed record.
 */
export interface FlagsRegister {}

type Registered = FlagsRegister extends { definition: FlagsDefinition<infer T> } ? T : Record<string, AnyFlag>

/** The flags of `server/flags.ts`. */
export type RegisteredFlags = Registered

/** The name of a flag of `server/flags.ts`. */
export type FlagName = keyof Registered & string

type NamesOf<T, Need> = string extends keyof T ? string : { [K in keyof T]: T[K] extends Need ? K : never }[keyof T] & string

/** The flags that server `setFlagChoice()` takes: the flags with `userChoice: true`. */
export type ChoiceFlagName<T = Registered> = NamesOf<T, { userChoice: true }>

/** The flags that `setFlagChoice()` in Vue takes: the flags with `public: true` and `userChoice: true`. */
export type PublicChoiceFlagName<T = Registered> = NamesOf<T, { public: true, userChoice: true }>

/** A stored rule. Without `users`, `roles`, and `percent`, it applies to everyone, also over a user's own choice. */
export interface FlagRule<V extends boolean | string = boolean | string> {
  value: V
  users?: readonly string[]
  roles?: readonly string[]
  /** A share of signed-in users, 0 to 100. Each user keeps the same answer, and 10 stays inside 20. */
  percent?: number
}

/** Where the value of a flag came from. */
export type FlagSource = "everyone" | "choice" | "users" | "roles" | "percent" | "default"

/** The value of one flag for one user, and why. */
export interface FlagExplanation<V extends boolean | string = boolean | string> {
  flag: string
  value: V
  source: FlagSource
  rule: FlagRule<V> | null
  choice: V | null
}
