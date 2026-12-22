import { createApp } from "astro/app/entrypoint"

const app = createApp()

export default { fetch: (request: Request & { ip?: string }) => app.render(request, { addCookieHeader: true, clientAddress: request.ip }) }
