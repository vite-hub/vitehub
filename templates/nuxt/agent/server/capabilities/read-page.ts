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
      description: "Open a URL in a headless browser and return the page as Markdown. Only the hosts in READ_PAGE_HOSTS open.",
      inputSchema: z.object({ url: z.url({ protocol: /^https$/ }) }),
      execute: async ({ url }) => {
        const hosts = useServerEnv().browser.hosts?.split(",").map(host => host.trim().toLowerCase()).filter(Boolean) ?? []
        const refuse = (hostname: string) => ({ url, error: `READ_PAGE_HOSTS does not list ${hostname}, so the assistant cannot read this page.` })
        let target = new URL(url)
        if (!hosts.includes(target.hostname)) return refuse(target.hostname)
        if (!isBrowserAvailable()) return { url, error: "This host has no Browser. The assistant reads pages on Cloudflare only." }
        for (let hop = 0; ; hop++) {
          const response = await fetch(target, { method: "HEAD", redirect: "manual" }).catch(() => undefined)
          if (!response) return { url, error: `${target.hostname} does not answer.` }
          const location = response.headers.get("location")
          if (response.status < 300 || response.status >= 400 || !location) break
          if (hop === 5) return { url, error: "The page redirects more than 5 times." }
          target = new URL(location, target)
          if (target.protocol !== "https:" || !hosts.includes(target.hostname)) return refuse(target.hostname)
        }
        const [error, text] = await runBrowserContent(target.href, { format: "markdown" })
        if (error) return { url, error: error.cause instanceof Error ? error.cause.message : error.message }
        return { url: target.href, text: text.slice(0, 12_000) }
      },
    },
  },
})
