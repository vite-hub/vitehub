import { inferAdditionalFields } from "better-auth/client/plugins"
import { admin, bearer, customSession, organization } from "better-auth/plugins"
import { describe, expectTypeOf, it } from "vitest"

import { defineAuth, extendAuth, type AuthFor, type ExtendedAuthDefinition } from "../src/index.ts"
import { extendAuthClient, type ExtendedAuthClientOptions } from "../src/vue.ts"
import { authClient, createAuthClient, loadAuthClient, provideAuthClient, setNuxtAppResolver, useAbility, useAuthClient, useUserSession, type RegisteredAuthClient } from "../src/vue.ts"

describe("Vue Auth client types", () => {
  it("types the plugins and user fields that parts add to the Auth Definition and the client options", () => {
    const definition = defineAuth({ plugins: [bearer()], user: { additionalFields: { locale: { type: "string" } } } })
    const billing = { id: "billing", schema: { user: { fields: { polarCustomerId: { type: "string", required: false } } } } } as const
    const part = extendAuth({ plugins: [admin(), billing], user: { additionalFields: { plan: { type: "string" } } } })
    type Definition = ExtendedAuthDefinition<typeof definition, [typeof part]>
    type ServerUser = AuthFor<Definition>["$Infer"]["Session"]["user"]

    expectTypeOf<ServerUser["locale"]>().toEqualTypeOf<string>()
    expectTypeOf<ServerUser["plan"]>().toEqualTypeOf<string>()
    expectTypeOf<ServerUser["polarCustomerId"]>().toEqualTypeOf<string | null | undefined>()
    expectTypeOf<AuthFor<Definition>["api"]["listUsers"]>().toBeFunction()

    const billingClient = () => ({ id: "billing-client", getActions: () => ({ checkout: async (plan: string) => ({ url: plan }) }) })
    const clientPart = extendAuthClient({ plugins: [billingClient()] })
    type Client = RegisteredAuthClient<{ definition: Definition, client: ExtendedAuthClientOptions<{}, [typeof clientPart]> }>
    expectTypeOf<Client["checkout"]>().toEqualTypeOf<(plan: string) => Promise<{ url: string }>>()
    expectTypeOf<Client["$Infer"]["Session"]["user"]["polarCustomerId"]>().toEqualTypeOf<string | null | undefined>()

    // @ts-expect-error A part takes only `plugins` and `user.additionalFields`.
    extendAuth({ trustedOrigins: ["https://example.com"] })
    // @ts-expect-error A part of `user` takes only `additionalFields`.
    extendAuth({ user: { modelName: "people" } })
    // @ts-expect-error A part of the client options takes only `plugins`.
    extendAuthClient({ baseURL: "https://example.com" })
  })

  it("gives the client the user and session fields that the Auth Definition adds", () => {
    const definition = defineAuth({
      plugins: [admin()],
      session: { additionalFields: { tenantId: { type: "string", required: true } } },
      user: { additionalFields: { plan: { type: ["free", "pro"], required: true } } },
    })
    type Client = RegisteredAuthClient<{ definition: typeof definition }>
    type Session = Client["$Infer"]["Session"]

    expectTypeOf<Session["user"]["plan"]>().toEqualTypeOf<"free" | "pro">()
    // `admin()` adds `role` to the user and `impersonatedBy` to the session.
    expectTypeOf<Session["user"]["role"]>().toEqualTypeOf<string | null | undefined>()
    expectTypeOf<Session["session"]["tenantId"]>().toEqualTypeOf<string>()
    expectTypeOf<Session["session"]["impersonatedBy"]>().toEqualTypeOf<string | null | undefined>()

    const { user, session } = useUserSession({} as Client)
    expectTypeOf(user.value!.plan).toEqualTypeOf<"free" | "pro">()
    expectTypeOf(session.value!.tenantId).toEqualTypeOf<string>()
  })

  it("keeps the fields when the registry also has abilities", () => {
    // The generated `auth.d.ts` adds `abilities` next to `definition` when the app has `shared/abilities.ts`.
    const definition = defineAuth({ user: { additionalFields: { plan: { type: "string", required: true } } } })
    type User = RegisteredAuthClient<{ definition: typeof definition, abilities: { "posts.edit": () => boolean } }>["$Infer"]["Session"]["user"]
    expectTypeOf<User["plan"]>().toEqualTypeOf<string>()
  })

  it("reads the fields from a Definition callback", () => {
    const definition = defineAuth(({ requestOrigin }) => ({
      baseURL: requestOrigin,
      plugins: [admin()],
      user: { additionalFields: { plan: { type: "string", required: false } } },
    }))
    type User = RegisteredAuthClient<{ definition: typeof definition }>["$Infer"]["Session"]["user"]
    expectTypeOf<User["plan"]>().toEqualTypeOf<string | null | undefined>()
    expectTypeOf<User["role"]>().toEqualTypeOf<string | null | undefined>()
  })

  it("keeps the fields when a server plugin has no schema", () => {
    // `bearer()` has no `schema`. It must not turn `user` and `session` into `never`.
    const definition = defineAuth({
      plugins: [bearer(), organization()],
      user: { additionalFields: { plan: { type: "string", required: true } } },
    })
    type Session = RegisteredAuthClient<{ definition: typeof definition }>["$Infer"]["Session"]
    expectTypeOf<Session["user"]["plan"]>().toEqualTypeOf<string>()
    expectTypeOf<Session["session"]["activeOrganizationId"]>().toEqualTypeOf<string | null | undefined>()
  })

  it("gives the client the user and session fields that customSession() returns", () => {
    const definition = defineAuth({
      plugins: [admin(), customSession(async ({ user, session }) => ({
        user: { ...user, accessLevel: "manager" as const },
        session: { ...session, tenantId: "tenant-1" },
      }))],
      user: { additionalFields: { plan: { type: "string", required: true } } },
    })
    type Client = RegisteredAuthClient<{ definition: typeof definition }>
    const { user, session } = useUserSession({} as Client)
    expectTypeOf(user.value!.accessLevel).toEqualTypeOf<"manager">()
    expectTypeOf(session.value!.tenantId).toEqualTypeOf<string>()
    // The fields of the Definition and its other plugins stay.
    expectTypeOf(user.value!.plan).toEqualTypeOf<string>()
    expectTypeOf(user.value!.role).toEqualTypeOf<string | null | undefined>()
  })

  it("keeps the plugin endpoints out of the default client", () => {
    const definition = defineAuth({ plugins: [admin(), customSession(async session => session)] })
    type Client = RegisteredAuthClient<{ definition: typeof definition }>
    expectTypeOf<Client>().not.toHaveProperty("admin")
  })

  it("keeps the plain Better Auth fields when the Definition type is any", () => {
    // `.vitehub/types/auth.d.ts` gives `any` when the app's tsconfig cannot resolve `server/auth.ts`. `JSON.parse()` returns `any` too.
    type UnresolvedDefinition = ReturnType<typeof JSON.parse>
    expectTypeOf<RegisteredAuthClient<{ definition: UnresolvedDefinition }>>().toEqualTypeOf<RegisteredAuthClient<{}>>()
  })

  it("accepts a custom client with required additional fields", () => {
    const client = createAuthClient({ plugins: [inferAdditionalFields({ user: { plan: { type: "string", required: true } } })] })
    provideAuthClient(client)
    setNuxtAppResolver(() => ({ runWithContext: run => run(), $vitehubAuthClient: client }))
    expectTypeOf(useAbility(client).ready.value).toEqualTypeOf<boolean>()
    expectTypeOf(useUserSession(client).user.value!.plan).toEqualTypeOf<string>()
    expectTypeOf(loadAuthClient(client)).resolves.toEqualTypeOf(client)
  })

  it("types the default client from the generated Auth registry", () => {
    expectTypeOf(authClient).toEqualTypeOf<RegisteredAuthClient>()
    expectTypeOf(useAuthClient()).toEqualTypeOf<RegisteredAuthClient>()
    expectTypeOf(useUserSession().user.value).toEqualTypeOf<RegisteredAuthClient["$Infer"]["Session"]["user"] | null>()
  })

  it("keeps the plain Better Auth fields without a discovered Auth Definition", () => {
    type Session = RegisteredAuthClient<{}>["$Infer"]["Session"]
    expectTypeOf<keyof Session["user"]>().toEqualTypeOf<"id" | "createdAt" | "updatedAt" | "email" | "emailVerified" | "name" | "image">()
  })
})
