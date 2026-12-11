export const homeHero = {
  title: "The server layer for Vite apps.",
  description:
    "Add databases, KV, uploads, queues, auth, and AI Agents with one API. Deploy Vite or Nuxt to Cloudflare, Vercel, or Node.",
  start: { label: "Start building", to: "/docs/getting-started/first-server-primitive" },
  docs: { label: "Read the docs", to: "/docs" },
  nuxthub: { label: "Coming from NuxtHub?", to: "/docs/compare/nuxthub#migrate-from-nuxthub" },
} as const;

export const homeSeo = {
  title: "ViteHub: The server layer for Vite apps",
  description:
    "Add databases, KV, uploads, queues, auth, and AI Agents to Vite or Nuxt. Deploy to Cloudflare, Vercel, or Node. Netlify and Deno are experimental.",
} as const;

export const installOptions = {
  prompt: {
    label: "Prompt",
    value: "prompt",
    text: "Add ViteHub to this app. Read https://vitehub.dev, then suggest which parts of the app could use ViteHub: for a new project, the primitives to start with; for an existing app, the server code to migrate and how. Tell me your plan before you change code.",
  },
  packages: [
    { label: "pnpm", value: "pnpm", command: "pnpm add vite-hub nitro vite" },
    { label: "npm", value: "npm", command: "npm install vite-hub nitro vite" },
    { label: "bun", value: "bun", command: "bun add vite-hub nitro vite" },
    { label: "yarn", value: "yarn", command: "yarn add vite-hub nitro vite" },
  ],
} as const;

export const heroHosts = [
  { name: "Cloudflare", experimental: false },
  { name: "Vercel", experimental: false },
  { name: "Node", experimental: false },
  { name: "Netlify", experimental: true },
  { name: "Deno", experimental: true },
] as const;

export type HeroHost = (typeof heroHosts)[number]["name"];

export const heroJobs: readonly {
  id: string;
  label: string;
  path: string;
  code: readonly string[];
  hot: number;
  providers: Partial<Record<HeroHost, { default?: string; configure?: string }>>;
}[] = [
  {
    id: "kv",
    label: "KV",
    path: "server/api/settings.get.ts",
    code: [
      'import { defineEventHandler } from "vite-hub/server"',
      'import { kv } from "vite-hub/kv"',
      "",
      "export default defineEventHandler(async () => {",
      '  const [error, settings] = await kv.get("settings")',
      "  if (error) throw error",
      "  return settings",
      "})",
    ],
    hot: 4,
    providers: {
      Cloudflare: { default: "Workers KV" },
      Vercel: { default: "Upstash (with credentials)" },
      Node: { default: "fs-lite or an existing Postgres Database", configure: "Redis or Upstash" },
      Netlify: { default: "fs-lite or an existing Postgres Database", configure: "Redis or Upstash" },
      Deno: { default: "Deno KV" },
    },
  },
  {
    id: "database",
    label: "Database",
    path: "server/api/notes.get.ts",
    code: [
      'import { defineEventHandler } from "vite-hub/server"',
      'import { useDatabase } from "vite-hub/database"',
      "",
      "export default defineEventHandler(() => {",
      '  const { db, schema } = useDatabase("default")',
      "  return db.select().from(schema.notes)",
      "})",
    ],
    hot: 5,
    providers: {
      Cloudflare: { default: "D1" },
      Vercel: { configure: "Hosted libSQL, D1, or Postgres" },
      Node: { default: "SQLite", configure: "libSQL or Postgres" },
      Netlify: { configure: "Hosted libSQL, D1, or Postgres" },
      Deno: { configure: "Hosted libSQL, D1, or Postgres" },
    },
  },
  {
    id: "blob",
    label: "Blob",
    path: "server/api/avatars.post.ts",
    code: [
      'import { defineEventHandler } from "vite-hub/server"',
      'import { blob } from "vite-hub/blob"',
      "",
      "export default defineEventHandler(async (event) => {",
      "  const [error, files] = await blob.handleUpload(event, {",
      '    ensure: { maxSize: "8MB", types: ["image"] },',
      "  })",
      "  if (error) throw error",
      "  return files",
      "})",
    ],
    hot: 4,
    providers: {
      Cloudflare: { default: "R2" },
      Vercel: { default: "Vercel Blob" },
      Node: { default: "fs", configure: "S3" },
      Netlify: { default: "Netlify Blobs" },
      Deno: { configure: "S3" },
    },
  },
  {
    id: "queue",
    label: "Queue",
    path: "server/api/welcome.post.ts",
    code: [
      'import { defineEventHandler, readBody } from "vite-hub/server"',
      'import { useQueue } from "vite-hub/queue"',
      "",
      "export default defineEventHandler(async (event) => {",
      "  const payload = await readBody<{ email: string }>(event)",
      '  const [error, result] = await useQueue("welcome-email").send(payload)',
      "  if (error) throw error",
      "  return result",
      "})",
    ],
    hot: 5,
    providers: {
      Cloudflare: { default: "Queues" },
      Vercel: { default: "Vercel Queues" },
      Node: { default: "Local driver or an existing Postgres Database" },
    },
  },
];

export const heroPaneText = {
  default: "Default:",
  configure: "Configure:",
  unsupported: "Not supported",
  experimental: "experimental",
} as const;

export const agentStory = {
  title: "Define an Agent in one file.",
  body: "An Agent is one server file that uses the same primitives as your routes.",
  files: [
    {
      path: "server/agents/review.ts",
      label: "review.ts",
      code: [
        'import { codexDriver, defineAgent } from "vite-hub/agent"',
        'import { browser, kv } from "vite-hub/agent/capabilities"',
        'import { github } from "vite-hub/channels/adapters"',
        "",
        "export default defineAgent({",
        '  description: "Reviews pull requests.",',
        "  channels: {",
        '    github: github({ pullRequest: { reconcile: { events: ["opened"] } } }),',
        "  },",
        "  driver: codexDriver(),",
        '  workspace: { mode: "write" },',
        '  capabilities: [browser(), kv({ mode: "write" })],',
        "})",
      ],
    },
    {
      path: "server/api/reviews.get.ts",
      label: "reviews.get.ts",
      code: [
        'import { defineEventHandler } from "vite-hub/server"',
        'import { kv } from "vite-hub/kv"',
        "",
        "export default defineEventHandler(async () => {",
        "  const [error, page] = await kv.list()",
        "  if (error) throw error",
        "  return page.keys",
        "})",
      ],
    },
  ],
  notes: [
    {
      id: "channels",
      file: "server/agents/review.ts",
      line: 6,
      lines: [6, 7, 8],
      text: "A new GitHub pull request starts it.",
      doc: { label: "Channels", to: "/docs/channels/agent-channels" },
    },
    {
      id: "driver",
      file: "server/agents/review.ts",
      line: 9,
      lines: [9],
      text: "Uses Codex. Claude Code and AI models work.",
      doc: { label: "Agent Drivers", to: "/docs/agents/agent-drivers" },
    },
    {
      id: "workspace",
      file: "server/agents/review.ts",
      line: 10,
      lines: [10],
      text: "A writable folder of files.",
      doc: { label: "Workspace", to: "/docs/agents/workspace-context" },
    },
    {
      id: "capabilities",
      file: "server/agents/review.ts",
      line: 11,
      lines: [1, 11],
      text: "A browser and the app's KV.",
      doc: { label: "Capabilities", to: "/docs/agents/capabilities" },
    },
    {
      id: "kv",
      file: "server/api/reviews.get.ts",
      line: 4,
      lines: [1, 4],
      text: "Reads the same KV store the Agent writes.",
      doc: { label: "KV Capability", to: "/docs/kv/agent-capability" },
    },
  ],
} as const;

export const closing = {
  title: "Start with one route or one Agent.",
  links: [
    { label: "Save your first KV value", to: "/docs/getting-started/first-server-primitive" },
    { label: "Build your first Agent", to: "/docs/getting-started/first-agent" },
  ],
  release: "0.x, APIs can change",
  license: { label: "Apache-2.0", to: "https://github.com/vite-hub/vitehub/blob/main/LICENSE" },
  matrix: { label: "Support matrix", to: "/docs/frameworks-hosts/support-matrix" },
} as const;

export const landingPrimitives = [
  {
    id: "agent",
    name: "Agent",
    description: "Portable automation",
    text: "Define Agents in one file",
    to: "/docs/agents",
    icon: "i-vitehub-agent",
  },
  {
    id: "kv",
    name: "KV",
    description: "State and cache",
    text: "Save and read by key",
    to: "/docs/kv",
    icon: "i-vitehub-kv",
  },
  {
    id: "database",
    name: "Database",
    description: "Relational data",
    text: "Query SQL tables with Drizzle",
    to: "/docs/database",
    icon: "i-vitehub-database",
  },
  {
    id: "blob",
    name: "Blob",
    description: "Files and uploads",
    text: "Store and serve uploaded files",
    to: "/docs/blob",
    icon: "i-vitehub-blob",
  },
  {
    id: "queue",
    name: "Queue",
    description: "Background jobs",
    text: "Run jobs after routes reply",
    to: "/docs/queue",
    icon: "i-vitehub-queue",
  },
  {
    id: "workflow",
    name: "Workflow",
    description: "Durable orchestration",
    text: "Run durable tasks in steps",
    to: "/docs/workflows",
    icon: "i-vitehub-workflow",
  },
  {
    id: "auth",
    name: "Auth",
    description: "Users and sessions",
    text: "Add sign-in and user sessions",
    to: "/docs/auth",
    icon: "i-vitehub-auth",
  },
  {
    id: "schedule",
    name: "Schedule",
    description: "Recurring work",
    text: "Run server code on schedule",
    to: "/docs/schedule",
    icon: "i-vitehub-schedule",
  },
  {
    id: "daemon",
    name: "Daemon",
    description: "Long-running work",
    text: "Keep one process running",
    to: "/docs/daemon",
    icon: "i-vitehub-daemon",
  },
  {
    id: "workspace",
    name: "Workspace",
    description: "Persistent file trees",
    text: "Keep files with path rules",
    to: "/docs/workspace",
    icon: "i-vitehub-workspace",
  },
  {
    id: "sandbox",
    name: "Sandbox",
    description: "Isolated execution",
    text: "Run code in isolated machines",
    to: "/docs/sandbox",
    icon: "i-vitehub-sandbox",
  },
  {
    id: "env",
    name: "Env",
    description: "Typed configuration",
    text: "Read typed settings and secrets",
    to: "/docs/env",
    icon: "i-vitehub-env",
  },
  {
    id: "logs",
    name: "Logs",
    description: "Structured logs",
    text: "Inspect structured request logs",
    to: "/docs/logs",
    icon: "i-vitehub-logs",
  },
  {
    id: "content",
    name: "Content",
    description: "Parse and search",
    text: "Serve and search Markdown pages",
    to: "/docs/content",
    icon: "i-vitehub-content",
  },
  {
    id: "source",
    name: "Source",
    description: "Read-only content",
    text: "Read project and GitHub files",
    to: "/docs/source",
    icon: "i-vitehub-source",
  },
  {
    id: "connections",
    name: "Connections",
    description: "Connected accounts",
    text: "Connect OAuth accounts and keys",
    to: "/docs/connections",
    icon: "i-vitehub-connections",
  },
  {
    id: "gateways",
    name: "AI Gateways",
    description: "Model request routing",
    text: "Route AI model requests",
    to: "/docs/gateways",
    icon: "i-vitehub-gateways",
  },
  {
    id: "choices",
    name: "Choices",
    description: "Text to choices",
    text: "Turn text into typed options",
    to: "/docs/choices",
    icon: "i-vitehub-choices",
  },
  {
    id: "realtime",
    name: "Realtime",
    description: "Live collaboration",
    text: "Edit documents together live",
    to: "/docs/realtime",
    icon: "i-vitehub-realtime",
  },
  {
    id: "browser",
    name: "Browser",
    description: "Browser operations",
    text: "Open pages in Cloudflare browsers",
    to: "/docs/browser",
    icon: "i-vitehub-browser",
  },
  {
    id: "shell",
    name: "Shell",
    description: "Command execution",
    text: "Run limited shell commands",
    to: "/docs/shell",
    icon: "i-vitehub-shell",
  },
  {
    id: "channels",
    name: "Channels",
    description: "Message delivery",
    text: "Connect chat apps and webhooks",
    to: "/docs/channels",
    icon: "i-vitehub-channels",
  },
  {
    id: "email",
    name: "Email",
    description: "Transactional email",
    text: "Send Markdown or Vue email",
    to: "/docs/email",
    icon: "i-vitehub-email",
  },
  {
    id: "forms",
    name: "Forms",
    description: "Visitor messages",
    text: "Collect and store visitor messages",
    to: "/docs/forms",
    icon: "i-vitehub-forms",
  },
  {
    id: "rate-limit",
    name: "Rate Limit",
    description: "Request budgets",
    text: "Cap requests per client",
    to: "/docs/rate-limit",
    icon: "i-vitehub-rate-limit",
  },
  {
    id: "cms",
    name: "CMS",
    description: "Editable documents",
    text: "Edit and publish Markdown drafts",
    to: "/docs/cms",
    icon: "i-vitehub-cms",
  },
  {
    id: "i18n",
    name: "i18n",
    description: "App translation",
    text: "Translate apps without message keys",
    to: "/docs/i18n",
    icon: "i-vitehub-i18n",
  },
  {
    id: "comments",
    name: "Comments",
    description: "Live page feedback",
    text: "Pin comments on live pages",
    to: "/docs/comments",
    icon: "i-vitehub-comments",
  },
  {
    id: "ui",
    name: "UI",
    description: "Agent interfaces",
    text: "Build Vue and Agent UI",
    to: "/docs/ui",
    icon: "i-vitehub-ui",
  },
  {
    id: "sync",
    name: "Sync",
    description: "Local table sync",
    text: "Sync SQLite rows to browsers",
    to: "/docs/sync",
    icon: "i-vitehub-sync",
  },
  {
    id: "device",
    name: "Device",
    description: "Stored browser reads",
    text: "Show last answers at once",
    to: "/docs/device",
    icon: "i-vitehub-device",
  },
  {
    id: "forge",
    name: "Forge",
    description: "Git forge identity",
    text: "Call GitHub, GitLab, or Forgejo",
    to: "/docs/forge",
    icon: "i-vitehub-forge",
  },
  {
    id: "webhooks",
    name: "Webhooks",
    description: "Signed event delivery",
    text: "Send signed events with retries",
    to: "/docs/webhooks",
    icon: "i-vitehub-webhooks",
  },
  {
    id: "mcp",
    name: "MCP server",
    description: "App MCP server",
    text: "Serve app tools over MCP",
    to: "/docs/mcp",
    icon: "i-vitehub-mcp",
  },
] as const;


type PrimitiveId = (typeof landingPrimitives)[number]["id"];

export const landingPrimitiveGroups: readonly { label: string; ids: readonly PrimitiveId[] }[] = [
  { label: "Data", ids: ["kv", "database", "blob", "sync", "device", "workspace"] },
  { label: "Background work", ids: ["queue", "workflow", "schedule", "daemon", "webhooks", "email"] },
  { label: "Users and access", ids: ["auth", "connections", "rate-limit", "forms"] },
  { label: "Agents", ids: ["agent", "channels", "gateways", "choices", "mcp", "ui"] },
  { label: "Content", ids: ["content", "source", "cms", "i18n", "comments", "realtime"] },
  { label: "Operate", ids: ["env", "logs", "sandbox", "browser", "shell", "forge"] },
];

export const landingCode: readonly { path: string; code: string }[] = [...heroJobs, ...agentStory.files].map((file) => ({
  path: file.path,
  code: file.code.join("\n"),
}));
