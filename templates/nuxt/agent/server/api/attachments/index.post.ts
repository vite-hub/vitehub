import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { blob } from "vite-hub/blob"
import { requireRateLimit } from "vite-hub/rate-limit"

export default defineEventHandler(async (event) => {
  const { user: { id: user } } = await requireAuth(event)
  await requireRateLimit(event, "attachments", { key: user, limit: 20, window: "1m" })
  const [error, files] = await blob.handleUpload(event, {
    formKey: "files",
    maxFiles: 5,
    ensure: { maxSize: "4MB", types: ["image", "text", "application/pdf", "application/json"] },
    put: { prefix: user, addRandomSuffix: true },
  })
  if (error) throw error
  return files.map(file => ({ url: `/api/attachments/${file.pathname}`, mediaType: file.contentType ?? "application/octet-stream", filename: file.pathname.split("/").pop() }))
})
