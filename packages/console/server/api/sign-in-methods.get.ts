import { useAuth } from "vite-hub/auth/server"

import { membersListed } from "../../src/accounts.ts"

export default {
  async fetch(request: Request): Promise<Response> {
    const { socialProviders } = await useAuth(request).$context
    return Response.json({ github: socialProviders.some(provider => provider.id === "github"), passkeySignUp: !membersListed() }, { headers: { "cache-control": "no-store" } })
  },
}
