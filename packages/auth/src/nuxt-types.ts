import type { AuthRole } from "./roles.ts"

/** Who may open a page: signed-in users (`user`) or signed-out visitors (`guest`). */
export type AuthPageMode = "guest" | "user"

/**
 * The `auth` key of `definePageMeta()` in Nuxt. `'user'` or `true` sends visitors without a session to the login
 * page. `'guest'` sends signed-in users away, for example from the login page. `false` turns the guard off.
 */
export type AuthPageMeta = boolean | AuthPageMode | {
  only?: AuthPageMode
  /** Where to send the visitor instead of the configured redirect. */
  redirectTo?: string
  /** The role, or one of the roles, that `user.role` must have. A signed-in user without it gets a 403 error page. */
  role?: AuthRole
}

/** What the Nuxt page guard reads from the public runtime config: the Auth path and `access` of the Auth Definition. */
export interface AuthPageGuardConfig {
  basePath: string
  /** The sign-in page of `access.signIn`, or `null` when the Auth route starts a provider sign-in. */
  signInPage: string | null
  /** `access.afterSignIn`, where signed-in users go from `auth: 'guest'` pages. */
  afterSignIn: string
  /** The roles of the `{ role }` values of `access.pages`. The guard of entry `i` is the middleware `vitehub-auth-role-<i>`. */
  pageRoles?: AuthRole[]
}

/**
 * `access.pages`: the Nuxt pages that the page guard protects, by route pattern, such as `'/dashboard/**'`. A key has
 * static segments, `:name`, and a last `**`. `'user'`, `'guest'`, and `{ role }` work as in `definePageMeta({ auth })`.
 * `false` removes the guard of a wider pattern from the matching pages.
 */
export type AuthPages = Record<`/${string}`, AuthPageMode | false | { role: AuthRole }>
