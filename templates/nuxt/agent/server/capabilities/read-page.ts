import { defineCapability } from "vite-hub/agent"
import { isBrowserAvailable, runBrowserContent } from "vite-hub/browser"
import { useServerEnv } from "vite-hub/env"
import { z } from "zod"

export const readPage = defineCapability({
  id: "read-page",
  tools: {
    read_page: {
      name: "read_page",
      title: "Read a web page",
      icon: "i-lucide-globe",
      description: "Open an HTTPS page in a headless browser and return Markdown. Browser requests must match READ_PAGE_HOSTS.",
      inputSchema: z.object({ url: z.url({ protocol: /^https$/ }) }),
      execute: async ({ url }) => {
        const hosts = useServerEnv().browser.hosts?.split(",").map(host => host.trim().toLowerCase()).filter(Boolean) ?? []
        const target = new URL(url)
        if (!hosts.includes(target.hostname)) return { url, error: `READ_PAGE_HOSTS does not list ${target.hostname}, so the assistant cannot read this page.` }
        if (!isBrowserAvailable()) return { url, error: "This host has no Browser. The assistant reads pages on Cloudflare only." }
        const [error, text] = await runBrowserContent({
          url: target.href,
          allowRequestPattern: hosts.map(host => `^https://${RegExp.escape(host)}(?::[0-9]+)?/`),
          setJavaScriptEnabled: false,
        }, { format: "markdown" })
        if (error) return { url, error: error.message }
        return { url, text: text.slice(0, 12_000) }
      },
    },
  },
})
