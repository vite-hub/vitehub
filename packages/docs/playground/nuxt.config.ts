import { fileURLToPath } from "node:url"

import { mediaRoute, publicUrl } from "./site.ts"

export default defineNuxtConfig({
  alias: { "@vite-hub/docs/assistant": fileURLToPath(new URL("../dist/assistant-worker.js", import.meta.url)) },
  modules: [
    ["vite-hub/nuxt", {
      host: "cloudflare",
      name: "vitehub-docs-demo",
      publicUrl,
      auth: true,
      kv: false,
      agent: { invocations: "memory" },
      connections: {
        management: { actor: fileURLToPath(new URL("./server/connections-auth.ts", import.meta.url)) },
        database: "users",
      },
      blob: {
        stores: {
          default: { driver: "cloudflare", binding: "BLOB", bucketName: "vitehub-docs-demo" },
          media: { driver: "cloudflare", binding: "BLOB_MEDIA", bucketName: "vitehub-docs-demo-media" },
        },
        serve: {
          access: "public",
          store: "media",
          route: mediaRoute,
          headers: {
            "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          },
        },
      },
      console: {
        authorize: fileURLToPath(new URL("./server/console-authorize.ts", import.meta.url)),
      },
    }],
    "@vite-hub/docs/nuxt",
  ],
  docs: {
    site: {
      name: "Lumen",
      url: publicUrl,
      description: "Resize, compress, and convert images from the command line.",
      badge: { label: "demo", tooltip: "A made-up product. This site shows @vite-hub/docs on Cloudflare Workers." },
    },
    categories: ["Start", "Build", "Reference", "Demo"],
    railExclude: ["Reference"],
    start: { section: "getting-started", links: [
      { label: "All docs", to: "/docs", icon: "i-lucide-layout-grid" },
      { label: "Blog", to: "/blog", icon: "i-lucide-newspaper" },
      { label: "Changelog", to: "/changelog", icon: "i-lucide-history" },
      { label: "About", to: "/about", icon: "i-lucide-info" },
    ] },
    banner: "This is a demo of @vite-hub/docs. Sign in to edit the pages, comment on them, and connect your agent.",
    github: { repo: "vite-hub/vitehub", dir: "packages/docs/playground/content" },
    socials: [{ label: "ViteHub", to: "https://vitehub.dev", icon: "i-lucide-globe" }],
    mcp: { name: "lumen", guide: "/docs/this-site/connect-your-agent" },
    assistant: true,
  },
  nitro: {
    cloudflare: { wrangler: { assets: { run_worker_first: ["/", "/about", "/docs", "/docs/*", "/api/_docs/*"] } } },
    prerender: { ignore: ["/blog", "/changelog", mediaRoute, /^\/_vitehub(?:\/|$)/] },
  },
  linkChecker: { excludeLinks: [/^\/(?:blog|changelog|_vitehub)(?:\/|$)/, new RegExp(`^${mediaRoute}/`)] },
  routeRules: {
    "/blog": { prerender: false, swr: 60 },
    "/blog/**": { prerender: false, swr: 60 },
    "/changelog": { prerender: false, swr: 60 },
    "/changelog/**": { prerender: false, swr: 60 },
    "/api/blog/**": { swr: 60 },
    "/api/changelog/**": { swr: 60 },
  },
  compatibilityDate: "2026-11-01",
})
