import { defineNuxtConfig } from "nuxt/config";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedTemplates, templateCommand } from "./app/data/examples.ts";
import { docsIcons } from "./app/utils/docs-sidebar-icons.ts";
import { capabilityReferences, expandCapabilityTools } from "./modules/vitehub-docs/capability-references.ts";
import { expandLandingDemos } from "./modules/vitehub-docs/landing-demo-markdown.ts";
import { iconSourceFiles, usedIconCollection } from "./modules/vitehub-docs/used-icons.ts";
import { releases } from "./modules/vitehub-docs/release-data.ts";

import type { ModuleOptions as IconOptions } from "@nuxt/icon";

export async function docsWorkerFirst(publicDir: string) {
  const rules = new Set(["/", "/*/", "/examples", "!/_nuxt/*", "!/robots.txt"]);
  const staticDirs = new Set(["_nuxt", "_tutorials", "images", "og", "examples"]);
  const assetFirstPrefixes = ["/api/_docs/", "/_tutorials/", "/images/", "/og/", "/examples/"];
  const compactWorkerRule = (path: string) => {
    for (let length = 2; length <= path.length; length++) {
      const prefix = path.slice(0, length);
      if (!assetFirstPrefixes.some(assetPrefix => assetPrefix.startsWith(prefix))) return `${prefix}*`;
    }
    return path;
  };
  const keepWorker = (path: string, directory: boolean) => {
    rules.add(compactWorkerRule(path));
    if (directory) rules.add(compactWorkerRule(`${path}/`));
    else if (path.endsWith(".html")) rules.add(compactWorkerRule(path.slice(0, -5)));
  };

  for (const entry of await readdir(publicDir, { withFileTypes: true })) {
    if (staticDirs.has(entry.name) || entry.name === "robots.txt") continue;
    if (entry.name === "api" && entry.isDirectory()) {
      for (const child of await readdir(join(publicDir, "api"), { withFileTypes: true })) {
        if (child.name !== "_docs") keepWorker(`/api/${child.name}`, child.isDirectory());
      }
    } else {
      keepWorker(`/${entry.name}`, entry.isDirectory());
    }
  }
  return [...rules].sort();
}

export default defineNuxtConfig({
  modules: [
    (_options, nuxt) => {
      const options = nuxt.options as typeof nuxt.options & { icon?: IconOptions };
      if (!nuxt.options.dev) {
        const files = iconSourceFiles();
        options.icon = { ...options.icon, serverBundle: { collections: ["lucide", usedIconCollection("simple-icons", files), usedIconCollection("vscode-icons", files)] } };
      }
      if (!nuxt.options.nitro.static) return;
      options.icon = {
        ...options.icon,
        clientBundle: {
          scan: { globInclude: ["app/**/*.{vue,ts}"] },
          icons: [
            "lucide:calendar-check",
            "lucide:calendar-plus",
            "lucide:calendar-x",
            "lucide:circle-play",
            "lucide:clipboard-list",
            "lucide:door-open",
            "lucide:folder-plus",
            "lucide:graduation-cap",
            "lucide:hard-drive-download",
            "lucide:hard-drive-upload",
            "lucide:id-card",
            "lucide:menu",
            "lucide:message-circle-code",
            "lucide:moon",
            "lucide:square-terminal",
            "lucide:sun",
            "vscode-icons:file-type-js-official",
            "vscode-icons:file-type-text",
            "vscode-icons:file-type-toml",
            "vscode-icons:file-type-typescript",
            "vscode-icons:file-type-yaml",
          ],
        },
      };
    },
    "./modules/diagnostics", "@vite-hub/docs/nuxt", "./modules/vitehub-docs", "nuxt-schema-org", "vite-hub/nuxt",
  ],
  vitehub: {
    host: "cloudflare",
    auth: true,
    database: true,
    blob: false,
    kv: false,
    workspace: false,
    console: true,
    publicUrl: "https://vitehub.dev",
  },
  sourcemap: { server: false },
  docs: {
    parser: "./modules/vitehub-docs/parser.ts",
    runnable: {
      fixtures: "../fixtures/tutorials",
      initialPreviews: { "playground-notes": "src/App.vue" },
      start: "/docs/getting-started/installation",
      pnpmWorkspace: "..",
    },
    site: {
      name: "ViteHub",
      url: "https://vitehub.dev",
      description: "Portable Agents for Vite, built on Server Primitives.",
      logo: "/vitehub-mark.svg",
      badge: { label: releases[0]?.version ?? "Releases", to: "/releases", tooltip: "View ViteHub releases and breaking changes." },
    },
    categories: ["Start", "Agents", "Data", "Compute", "Access", "Messaging", "App and UI", "Content and files", "Develop and deploy", "Reference"],
    railExclude: ["Develop and deploy", "Reference"],
    start: {
      section: "getting-started",
      links: [
        { label: "All docs", to: "/docs", icon: "i-lucide-layout-grid" },
        { label: "Learn", to: "/learn", icon: "i-lucide-graduation-cap" },
        { label: "Playground", to: "/playground", icon: "i-lucide-code" },
        { label: "Projects", to: "/projects", icon: "i-lucide-folder" },
        { label: "Templates", to: "/templates", icon: "i-lucide-layout-template" },
      ],
    },
    socials: [{ label: "ViteHub on Discord", icon: "i-simple-icons-discord", to: "https://chat.vitehub.dev" }],
    footer: [
      { label: "About", to: "/about" },
      { label: "Examples", to: "/examples" },
      { label: "Contact", to: "/contact" },
      { label: "Privacy", to: "/privacy" },
    ],
    banner: "ViteHub is still experimental. Expect bugs and breaking changes.",
    github: { repo: "vite-hub/vitehub", dir: "docs/content" },
    icons: docsIcons,
    mcp: { name: "vitehub", guide: "/docs/console/mcp" },
    sitemap: ["/cms", "/learn", "/examples", "/projects", "/templates", "/releases"],
    seoAudit: "error",
    rawMarkdown: async (markdown: string) => expandCapabilityTools(expandLandingDemos(markdown), await capabilityReferences()),
    llms: {
      details: [
        "Rules for coding agents:",
        [
          "- Read the installed package exports and types before you write imports or options. When the installed packages, these docs, and remembered syntax disagree, follow the installed packages.",
          "- Prefer the `vite-hub` distribution: register `vitehub()` from `vite-hub` in the Vite config and import Runtime Helpers from feature subpaths such as `vite-hub/kv`. Some pages use owner packages such as `@vite-hub/kv`; follow the style that the project already uses.",
          "- Keep provider and host selection in the Vite config. Application code calls the same Runtime Helper on every host.",
          "- On Cloudflare, do not write a `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml`. The build generates the Worker config. Set the custom domain with `publicUrl`, D1 ids in the Database Definition or with `vitehub provision run`, and other Wrangler keys in `nitro.cloudflare.wrangler`.",
          "- Give an Agent authority only through Capabilities, Workspaces, Sources, or Channels. Do not pass application secrets or broad access to an Agent implicitly.",
          "- Open the raw page for one feature, such as `https://vitehub.dev/raw/docs/kv.md`, before you write code. Raw pages contain agent-only details that the rendered site does not show. Do not load llms-full.txt for one task.",
          "- Prove the change: run the Runtime Helper, Agent Invocation, webhook, or schedule, and inspect the generated `.vitehub/` state or provider output.",
        ].join("\n"),
      ].join("\n\n"),
      sections: [
        {
          title: "When to use ViteHub",
          description: "Use ViteHub when a Vite application needs portable server storage, queues, workflows, schedules, sandboxes, or other Server Primitives; when it needs inspectable Agent Definitions with explicit Capabilities and Workspaces; or when the same runtime behavior must deploy across supported hosts without leaking provider APIs into application code.",
          links: [
            {
              title: "Choose a ViteHub layer",
              description: "Decide whether the job needs a Server Primitive, an Agent, or both.",
              href: "https://vitehub.dev/raw/docs/getting-started.md",
            },
            {
              title: "Install ViteHub",
              description: "Install the framework distribution or a focused owner package.",
              href: "https://vitehub.dev/raw/docs/getting-started/installation.md",
            },
            {
              title: "Compare ViteHub",
              description: "Compare ViteHub with NuxtHub, Mastra, and the Cloudflare Agents SDK, and see when ViteHub is the wrong choice.",
              href: "https://vitehub.dev/raw/docs/compare.md",
            },
            {
              title: "Agent harness",
              description: "See how ViteHub runs Codex, Claude Code, or a model loop with Capabilities, Workspaces, Sandboxes, and approvals.",
              href: "https://vitehub.dev/raw/docs/agents/harness.md",
            },
          ],
        },
        {
          title: "Templates",
          description: "Each template is a full app. The command creates it in a new folder without questions.",
          links: publishedTemplates().map(template => ({
            title: `${template.name} template`,
            description: `${template.description} Run \`${templateCommand(template.slug, "pnpm", true)}\`, then open \`${template.startPath}\`.`,
            href: `https://vitehub.dev/raw/templates/${template.slug}.md`,
          })),
        },
        {
          title: "ViteHub developer resources",
          description: "Use these named machine interfaces to inspect ViteHub before reading the full documentation set. ViteHub is installed into your application and does not expose a shared hosted runtime API.",
          links: [
            {
              title: "ViteHub OpenAPI document",
              description: "Discover the public machine-readable resources served by vitehub.dev.",
              href: "https://vitehub.dev/openapi.json",
            },
            {
              title: "ViteHub MCP server",
              description: "Connect an MCP client to the Streamable HTTP documentation endpoint.",
              href: "https://vitehub.dev/mcp",
            },
            {
              title: "ViteHub CLI on npm",
              description: "Install the official CLI included with the vite-hub package.",
              href: "https://www.npmjs.com/package/vite-hub",
            },
          ],
        },
        {
          title: "Project and trust information",
          links: [
            { title: "About ViteHub", href: "https://vitehub.dev/raw/about.md" },
            { title: "Contact ViteHub", href: "https://vitehub.dev/raw/contact.md" },
            { title: "ViteHub privacy", href: "https://vitehub.dev/raw/privacy.md" },
          ],
        },
      ],
    },
  },
  site: {
    description: "Portable Agents for Vite, built on Server Primitives.",
    name: "ViteHub",
    url: "https://vitehub.dev",
  },
  schemaOrg: {
    defaults: false,
  },
  agentDiscovery: {
    discovery: {
      links: [
        { href: "/openapi.json", rel: "service-desc", type: "application/vnd.oai.openapi+json", title: "OpenAPI document: every route this site serves to agents", anchor: "/" },
      ],
    },
  },
  app: {
    head: {
      meta: [
        { property: "og:image", content: "https://vitehub.dev/og/vitehub.png" },
        { property: "og:image:type", content: "image/png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: "ViteHub: the server layer for Vite apps." },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:image", content: "https://vitehub.dev/og/vitehub.png" },
        { name: "twitter:image:alt", content: "ViteHub: the server layer for Vite apps." },
      ],
      link: [
        { rel: "icon", type: "image/png", href: "/favicon.png" },
        { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
      ],
    },
  },
  css: ["~/assets/main.css"],
  postcss: {
    plugins: {
      cssnano: {},
    },
  },
  vite: {
    optimizeDeps: { include: ["yaml"] },
    resolve: {
      alias: [
        { find: "debug", replacement: fileURLToPath(new URL("./app/shims/debug.ts", import.meta.url)) },
        { find: "extend", replacement: fileURLToPath(new URL("./app/shims/extend.ts", import.meta.url)) },
      ],
    },
  },
  icon: {
    provider: "server",
    fallbackToApi: false,
    customCollections: [
      {
        prefix: "unjs",
        dir: fileURLToPath(new URL("./app/assets/icons/unjs", import.meta.url)),
      },
    ],
    serverBundle: {
      collections: ["lucide", "simple-icons", "vscode-icons"],
    },
    clientBundle: {
      icons: [
        "vscode-icons:file-type-toml",
      ],
    },
  },
  devtools: {
    enabled: false,
  },
  hooks: {
    "nitro:init"(nitro) {
      nitro.hooks.hook("prerender:done", async () => {
        const assets = nitro.options.cloudflare?.wrangler?.assets;
        if (assets) assets.run_worker_first = await docsWorkerFirst(nitro.options.output.publicDir);
      });
    },
  },
  nitro: {
    preset: "cloudflare_module",
    minify: true,
    cloudflare: {
      deployConfig: true,
      nodeCompat: true,
      wrangler: {
        name: "vitehub-docs",
        minify: true,
        compatibility_date: "2026-07-19",
        workers_dev: false,
        preview_urls: true,
        upload_source_maps: false,
        routes: [
          {
            pattern: "vitehub.dev",
            custom_domain: true,
          },
          {
            pattern: "www.vitehub.dev",
            custom_domain: true,
          },
        ],
        assets: {
          run_worker_first: ["/*", "!/_nuxt/*", "!/robots.txt"],
        },
        observability: {
          enabled: true,
          head_sampling_rate: 0.1,
        },
      },
    },
    prerender: {
      failOnError: true,
      routes: ["/cms", "/openapi.json", "/robots.txt", "/releases"],
    },
  },
  compatibilityDate: "2026-05-30",
  experimental: {
    payloadExtraction: false,
    defaults: {
      nuxtLink: {
        trailingSlash: "remove",
      },
    },
  },
});
