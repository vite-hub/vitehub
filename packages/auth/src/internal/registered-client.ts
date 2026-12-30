/*
 * The options type of the default `authClient` of every framework entry: the options of the app's `auth.client.ts`,
 * with the fields that the app's Auth Definition and its plugins add to `user` and `session`.
 */
import type { BetterAuthClientOptions } from "better-auth"
import type { inferAdditionalFields } from "better-auth/client/plugins"
import type { AuthDefinition, AuthFor } from "../types.ts"

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

type RegisteredClientOptions<TRegistry> = TRegistry extends { client: infer TOptions }
  ? 0 extends 1 & TOptions ? {} : TOptions extends BetterAuthClientOptions ? TOptions : {}
  : {}

type ServerPluginTableFields<TSchema, TTable extends "session" | "user"> = TSchema extends { [Key in TTable]: { fields: infer TFields extends Record<string, unknown> } }
  ? TFields
  : {}

type ServerPluginSessionEndpoints<TEndpoints> = {
  [Key in keyof TEndpoints as TEndpoints[Key] extends { options: { metadata: { CUSTOM_SESSION: boolean } } } ? Key : never]: TEndpoints[Key]
}

type ServerPluginFields<TPlugin> = TPlugin extends { id: infer Id extends string, schema?: infer Schema, endpoints?: infer Endpoints }
  ? {
      id: Id
      $InferServerPlugin: {
        endpoints: ServerPluginSessionEndpoints<Endpoints>
        schema: { session: { fields: ServerPluginTableFields<Schema, "session"> }, user: { fields: ServerPluginTableFields<Schema, "user"> } }
      }
    }
  : never

type ServerFieldsClientOptions<TAuth extends { options: { plugins?: readonly unknown[] } }> = {
  plugins: Array<ReturnType<typeof inferAdditionalFields<TAuth>> | ServerPluginFields<NonNullable<TAuth["options"]["plugins"]>[number]>>
}

type ClientOptionsPlugins<TOptions> = TOptions extends { plugins?: infer TPlugins } ? TPlugins extends readonly (infer TPlugin)[] ? TPlugin : never : never

type RegisteredServerFieldsPlugins<TRegistry> = TRegistry extends { definition: infer TDefinition extends AuthDefinition }
  ? 0 extends 1 & TDefinition ? never : ServerFieldsClientOptions<AuthFor<TDefinition>>["plugins"][number]
  : never

/** The client options that the generated declarations register, with the plugins that carry the server's fields. */
export type RegisteredAuthClientOptions<TRegistry = ViteHub.AuthRegistry> = Omit<RegisteredClientOptions<TRegistry>, "plugins"> & {
  plugins: Array<ClientOptionsPlugins<RegisteredClientOptions<TRegistry>> | RegisteredServerFieldsPlugins<TRegistry>>
}
