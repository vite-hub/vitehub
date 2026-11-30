import { useAuth } from "vite-hub/auth"

export default {
  async fetch(request: Request): Promise<Response> {
    const { socialProviders } = await useAuth(request).$context
    return Response.json({ github: socialProviders.some(provider => provider.id === "github") }, { headers: { "cache-control": "no-store" } })
  },
}
