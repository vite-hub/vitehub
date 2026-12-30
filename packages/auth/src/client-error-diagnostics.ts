/**
 * Browser-reachable Auth diagnostic codes. Kept separate from `error-diagnostics.ts` so client bundles
 * (`vue.ts`, `ability-check.ts`, `client-extension.ts`) do not ship server, build, or CLI error strings.
 */
import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"

export const authClientErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/auth/diagnostics",
  codes: {
    // Page guard and component config errors. `defineAuth()`, `hubAuth()`, and the Nuxt module throw them.
    AUTH_CLIENT_SESSION_MISSING: {
      why: "The Auth client has no session store.",
      fix: "Pass the client returned by `createAuthClient()` to the Auth provider.",
    },
    AUTH_DUPLICATE_PLUGIN: {
      why: ({ plugin, files }: { plugin: string, files: string[] }) => files[0] === files[1]
        ? `${files[0]} adds the Better Auth plugin "${plugin}" twice.`
        : `Two Auth sources add the Better Auth plugin "${plugin}": ${files.join(" and ")}. Auth does not pick one.`,
      fix: "Keep the plugin in one of the files that the message names and remove it from the other. To change the options of a plugin that a Nuxt layer adds, change them in the file of the layer.",
    },
    AUTH_EXTENSION_OPTION_INVALID: {
      why: ({ file, option }: { file?: string, option?: string }) => option
        ? `${file ?? "`extendAuth()`"} sets \`${option}\`. A part of the Auth Definition takes only \`plugins\` and \`user.additionalFields\`.`
        : `${file} must have \`export default extendAuth({ ... })\` with an inline object literal, so that the build can read its plugins and fields.`,
      fix: "Move the option that the message names to `defineAuth()` in `server/auth.ts`, which holds every other Auth option. Keep `export default extendAuth({ plugins, user: { additionalFields } })` from `vite-hub/auth` in `server/auth.extend.ts`, with static keys and without a spread. In `app/auth.client.extend.ts`, keep `export default extendAuthClient({ plugins })` from `vite-hub/auth/vue`, and move other client options to `app/auth.client.ts`.",
    },

    // Published numbered errors.
    AUTH_R0020: withFix("Add the named rule to `shared/abilities.ts` with `defineAbilities()`, or use an existing ability name."),
    AUTH_R0021: withFix("Return the result at once. Load data before the ability check and pass it as a rule argument; remove `async` from the rule."),
  },
})

export const authRoleErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/auth/diagnostics",
  codes: {
    AUTH_ACCESS_ROLE_INVALID: withFix("Set `role` to a role name or a non-empty list of role names without commas, as Better Auth's `admin()` plugin stores them in `user.role`, for example `{ route: '/api/**', role: ['team', 'admin'] }` or `pages: { '/dashboard/**': { role: 'team' } }`."),
  },
})
