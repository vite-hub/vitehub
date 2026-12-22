import { useAuth } from "vite-hub/auth/server"

export async function load({ request }) {
  const session = await useAuth(request).api.getSession({ headers: request.headers })
  return { email: session?.user.email ?? "nobody", secret: "guarded-loader-data" }
}
