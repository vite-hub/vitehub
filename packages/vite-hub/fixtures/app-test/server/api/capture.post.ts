import { defineHandler, HTTPError, readBody } from "h3"
import { blob } from "vite-hub/blob"
import { useBrowser } from "vite-hub/browser"

export default defineHandler(async (event) => {
  const body = await readBody<{ url?: unknown }>(event)
  if (typeof body?.url !== "string") throw new HTTPError({ message: "Send a URL.", status: 400 })

  const [browserError, shot] = await useBrowser("capture").run({ url: body.url })
  if (browserError) return { stored: null, error: browserError.code }

  const pathname = `screenshots/${new URL(body.url).hostname}.png`
  const [blobError] = await blob.put(pathname, shot.image, { contentType: "image/png" })
  if (blobError) throw blobError
  return { stored: pathname, error: null }
})
