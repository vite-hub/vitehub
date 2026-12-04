import { requireAuth } from "vite-hub/auth/server"

export default async (request: Request) => `user:${(await requireAuth(request)).user.id}`
