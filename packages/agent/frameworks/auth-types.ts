import { adminClient, inferAdditionalFields } from "better-auth/client/plugins"
import { expectTypeOf } from "vitest"

import { createAuthClient as createReactClient, useUserSession as useReactSession } from "../../auth/src/react.ts"
import { createAuthClient as createSvelteClient, useUserSession as useSvelteSession } from "../../auth/src/svelte.svelte.ts"

const options = { plugins: [adminClient(), inferAdditionalFields({ user: { plan: { type: "string" } } })] }

export function reactTypes() {
  const client = createReactClient(options)
  const session = useReactSession(client)
  expectTypeOf(client.admin.listUsers).toBeFunction()
  expectTypeOf(session.client.admin.listUsers).toBeFunction()
  expectTypeOf<NonNullable<typeof session.user>["plan"]>().toEqualTypeOf<string>()
  expectTypeOf(client.useSession().data).toEqualTypeOf(session.data)
  expectTypeOf(session.signOut).parameter(0).toMatchTypeOf<{ redirectTo?: string } | undefined>()
}

export function svelteTypes() {
  const client = createSvelteClient(options)
  const session = useSvelteSession(client)
  expectTypeOf(client.admin.listUsers).toBeFunction()
  expectTypeOf(session.client.admin.listUsers).toBeFunction()
  expectTypeOf<NonNullable<typeof session.user>["plan"]>().toEqualTypeOf<string>()
  expectTypeOf(client.useSession().subscribe).toBeFunction()
  expectTypeOf(session.signOut).parameter(0).toMatchTypeOf<{ redirectTo?: string } | undefined>()
}
