import { hasAuthMembers } from "@vite-hub/auth/server"
import { useAuth } from "vite-hub/auth/server"

export default {
  async fetch(request: Request): Promise<Response> {
    const auth = await useAuth(request).$context
    return Response.json({ github: auth.socialProviders.some(provider => provider.id === "github"), passkeySignUp: !hasAuthMembers(auth) }, { headers: { "cache-control": "no-store" } })
  },
}
