import type { ViteHubHost, DeploymentService } from "./deployment.ts"
import { invariant } from "./invariant.ts"

/** The catalog keys that an app can set in `vitehub({...})`. */
export const featureConfigKeys = [
  "agent", "analytics", "auth", "blob", "browser", "cache", "channels",
  "comments", "compress", "connections", "console", "daemon", "database", "email",
  "env", "i18n", "kv", "mcp", "observability",
  "webPush",
  "queue",
  "rateLimit", "realtime", "sandbox", "schedule", "workflow", "workspace",
] as const
export type FeatureConfigKey = (typeof featureConfigKeys)[number]

const unkeyedFeatures = [
  "choices",
  "cms",
  "content",
  "device",
  "flags",
  "forge",
  "forms",
  "gateways",
  "payments",
  "quotas",
  "search",
  "shell",
  "source",
  "sync",
  "webhooks",
] as const
export type FeatureId = FeatureConfigKey | (typeof unkeyedFeatures)[number]

/** The CLI lists all features in alphabetical order, including ones enabled by files or imports. */
export const featureIds: readonly FeatureId[] = [...featureConfigKeys, ...unkeyedFeatures].sort()

/** `dev` stores default Node development support. Use `featureSupport()` with the configured host for development lookups. */
export const featureHosts = ["dev", "aws-lambda", "cloudflare", "vercel", "netlify", "deno", "node"] as const
export type FeatureHost = (typeof featureHosts)[number]

export interface NativeHostSupport {
  level: "native"
  /** The default driver that ViteHub selects, such as `cloudflare`. */
  driver: string
  /** Short name for tables, such as `R2`. */
  display: string
  guarantee: "native" | "single-host" | "process-local"
  detail: string
  /** The first override whose environment variable has a non-empty, trimmed value replaces the default. */
  envOverrides?: readonly { env: string, support: Omit<NativeHostSupport, "envOverrides"> }[]
}

/**
 * How a host supports a feature when the app enables it in `vitehub({...})`.
 * - `native`: ViteHub selects a driver for the host. Credentials can still be needed.
 * - `explicit`: the app must set `option` to choose a driver.
 * - `unsupported`: `vitehub({...})` cannot provide the feature on this host.
 */
export type HostSupport
  = | NativeHostSupport
  | {
    level: "explicit"
    display: string
    /** The option path that selects a driver, such as `blob.driver`. */
    option: `${FeatureId}.${string}`
    detail: string
  }
  | { level: "unsupported", detail: string }

/** A feature that this feature turns on, unless the app sets the other feature to `false`. */
export interface FeatureImplication {
  feature: FeatureId
}

/** The starter Definition file that `vitehub add <feature> --name <name>` creates. */
export interface FeatureStarter {
  /**
   * `false` for a starter that is one fixed file. `vitehub add <feature>` writes it with no `--name`, ignores the
   * `name` that `file`, `template`, and `conflicts` receive, and leaves an existing Definition file as it is.
   */
  named?: false
  /** Default Definition name written when `vitehub add <feature>` runs without `--name` and the feature is off. */
  defaultName?: string
  /** The folder of the Definitions, relative to the project root, such as `server/queues`. */
  dir: string
  /** The path of the Definition `name`, relative to the project root. */
  file: (name: string) => string
  /** The source of a minimal Definition named `name`. */
  template: (name: string) => string
  /**
   * Other files, relative to the project root, that already define the Definition `name` or that the owner rejects
   * next to it. The starter is not written when one exists.
   */
  conflicts: (name: string) => readonly string[]
}

export interface FeatureDefinition<TId extends FeatureId = FeatureId> {
  id: TId
  title: string
  /** One sentence for pickers and docs. */
  summary: string
  docs: `/docs/${string}`
  /**
   * `false` when the feature has no key in `vitehub({...})`. A file in a server directory, listed in
   * `enabledByDiscovery`, turns it on, and `vitehub({ [id]: ... })` is not valid.
   */
  configKey?: false
  /** Whether the feature is unconditionally on when the app does not set its key. */
  enabledByDefault: boolean
  /** Steps that `vitehub add` prints after it adds the feature. */
  nextSteps?: readonly string[]
  /**
   * Files and folders in the configured server directories (default `server/`) that turn on a feature whose key is
   * unset. A key of `false` keeps the feature off.
   */
  enabledByDiscovery?: readonly string[]
  /** Packages that the app installs for this feature, in `pnpm add` order. */
  packages: readonly string[]
  /** Additional packages selected by literal provider options. */
  providerPackages?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>
  requiredOptions?: readonly { option: `${TId}.${string}`, detail: string }[]
  /** Development dependencies that the app installs for this feature. */
  devPackages: readonly string[]
  implies: readonly FeatureImplication[]
  /** The Deployment Plan service that this feature reads, when it has one. */
  service?: DeploymentService
  hosts: Readonly<Record<FeatureHost, HostSupport>>
  /** The starter Definition, for features with Definition files. */
  definition?: FeatureStarter
  /** Hosts that use `hosts.dev` during development instead of their deployment entry. Node always uses `hosts.dev`. */
  developmentOverrides?: readonly ViteHubHost[]
}

const noHostLimit = "No host limit in ViteHub."

function native(driver: string, display: string, detail: string, guarantee: "native" | "single-host" | "process-local" = "native"): NativeHostSupport {
  return { detail, display, driver, guarantee, level: "native" }
}

function explicit(option: `${FeatureId}.${string}`, display: string, detail: string): HostSupport {
  return { detail, display, level: "explicit", option }
}

function unsupported(detail: string): HostSupport {
  return { detail, level: "unsupported" }
}

function everywhere(driver: string, display: string, detail = noHostLimit): Record<FeatureHost, HostSupport> {
  const support = native(driver, display, detail)
  return { "aws-lambda": support, cloudflare: support, deno: support, dev: support, netlify: support, node: support, vercel: support }
}

type DefaultFields = "devPackages" | "enabledByDefault" | "implies" | "packages"
export interface FeatureDiscovery {
  entries: readonly string[]
  layout?: "flat" | "database" | "daemon"
}

type FeatureInput<K extends FeatureId> = Omit<FeatureDefinition<K>, DefaultFields | "id" | "configKey" | "enabledByDiscovery"> & Partial<Pick<FeatureDefinition<K>, DefaultFields>> & {
  discovery?: FeatureDiscovery
}

const sourceExtensions = ["ts", "mts", "js", "mjs", "cts", "cjs"] as const

function sourceFiles(base: string): string[] {
  return sourceExtensions.map(extension => `${base}.${extension}`)
}

const paymentsStarter: FeatureStarter = {
  conflicts: () => sourceFiles("server/payments"),
  dir: "server",
  file: () => "server/payments.ts",
  named: false,
  template: () => `import { definePayments, stripe } from "vite-hub/payments"

export default definePayments({
  provider: stripe(),
  async onPaid(payment) {
    console.log("paid", payment.order, payment.paidAmount, payment.currency)
  },
})
`,
}

const editableContentStarter: FeatureStarter = {
  conflicts: () => sourceFiles("server/content"),
  dir: "server",
  file: () => "server/content.ts",
  named: false,
  template: () => `import { defineContent } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import { z } from "zod"

export default defineContent({
  collections: {
    posts: documents({
      path: "posts/**/*.md",
      fields: {
        title: z.string(),
        date: z.coerce.date(),
      },
    }),
  },
})
`,
}

function starter(dir: string, template: (name: string) => string, options: { defaultName?: string, suffix?: string, folder?: string } = {}): FeatureStarter {
  return {
    conflicts: name => [
      ...sourceFiles(`${dir}/${name}`).slice(1),
      ...(options.folder ? sourceFiles(`${dir}/${name}/${options.folder}`) : []),
      ...(options.suffix ? [...sourceFiles(`src/${name}.${options.suffix}`), ...sourceFiles(`${name}.${options.suffix}`)] : []),
    ],
    ...(options.defaultName ? { defaultName: options.defaultName } : {}),
    dir,
    file: name => `${dir}/${name}.ts`,
    template,
  }
}

const s3Packages = ["@aws-sdk/client-s3", "@aws-sdk/lib-storage", "@aws-sdk/s3-presigned-post", "@aws-sdk/s3-request-presigner"]

const definitions: { [K in FeatureId]: FeatureInput<K> } = {
  agent: {
    definition: starter("server/agents", name => `import { defineAgent } from "vite-hub/agent"

export default defineAgent({
  driver: { run: () => ({ text: "Hello from ${name}." }) },
})
`, { folder: "agent", suffix: "agent" }),
    docs: "/docs/agents",
    discovery: { entries: ["agents"] },
    hosts: {
      ...everywhere("nitro", "Nitro"),
      deno: native("nitro", "Nitro", "Agent routes run in the Nitro output. The Agent Deno runtime is not supported on this host."),
      netlify: native("nitro", "Nitro", "Agent HTTP routes run in generated functions. `agent.invocations` is not supported, so `agent: true` fails the build. Set `agent: { invocations: false }` and configure invocations on each Agent Definition."),
    },
    packages: ["@vite-hub/agent"],
    summary: "Agents in `server/agents/` with tools, Capabilities, channels, and invocations.",
    title: "Agent",
  },
  analytics: {
    docs: "/docs/analytics",
    hosts: everywhere("database", "Database", "Keeps events in the Database of the app. `analytics.driver` selects KV, Cloudflare Analytics Engine, Plausible, PostHog, or Umami instead."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Analytics tables. The dev server applies it on start."],
    packages: ["@vite-hub/analytics"],
    summary: "Page views and your own events, kept in the Database or KV of the app or sent to PostHog, Umami, Plausible, or Cloudflare.",
    title: "Analytics",
  },
  auth: {
    docs: "/docs/auth",
    discovery: { entries: sourceFiles("auth") },
    hosts: everywhere("better-auth", "Better Auth"),
    packages: ["@vite-hub/auth", "better-auth", "@better-auth/drizzle-adapter", "drizzle-orm"],
    summary: "Better Auth sign-in, sessions, and organizations, with tables that ViteHub owns.",
    title: "Auth",
  },
  blob: {
    docs: "/docs/blob",
    hosts: {
      "aws-lambda": explicit("blob.driver", "S3", "Set `blob: { driver: \"s3\", bucket: \"my-bucket\" }` and grant the execution role access to the bucket."),
      cloudflare: native("cloudflare", "R2", "Cloudflare R2 binding or S3-compatible HTTP access."),
      deno: explicit("blob.driver", "S3", "Set `blob: { driver: \"s3\", bucket: \"my-bucket\" }` with a remote S3-compatible store. No Deno-native Blob driver is provided."),
      dev: native("fs", "fs", "Local filesystem storage for development.", "single-host"),
      netlify: native("netlify-blobs", "Netlify Blobs", "Netlify Blobs selected from the detected host."),
      node: native("fs", "fs / S3", "Filesystem, S3-compatible, MinIO, or files-sdk drivers.", "single-host"),
      vercel: native("vercel", "Vercel Blob", "Vercel Blob through the vercel driver."),
    },
    packages: ["@vite-hub/blob"],
    providerPackages: { driver: { s3: s3Packages, supabase: s3Packages } },
    service: "blob",
    summary: "Object storage for files and uploads, with one API on every host.",
    title: "Blob",
  },
  browser: {
    developmentOverrides: ["cloudflare", "vercel"],
    docs: "/docs/browser",
    discovery: { entries: ["browsers"] },
    hosts: {
      "aws-lambda": unsupported("Set BROWSER_CDP_URL to connect to a remote browser."),
      cloudflare: native("cloudflare", "Browser Run", "Cloudflare Browser Run binding and provider output."),
      deno: unsupported("Browser Definitions can connect to `BROWSER_CDP_URL`, which is not tested on Deno yet."),
      dev: native("local", "Local Chromium", "Starts a Chromium on this machine, from `BROWSER_EXECUTABLE_PATH`, Playwright, or the system. `BROWSER_CDP_URL` connects to a remote Chromium. Set `browser: { remote: true }` to use Browser Run in Cloudflare dev.", "single-host"),
      netlify: unsupported("Browser Definitions can connect to `BROWSER_CDP_URL`, which is not tested on Netlify yet."),
      node: native("local", "Local Chromium", "Starts a Chromium on the server, from `BROWSER_EXECUTABLE_PATH`, Playwright, or the system. Install Chromium in the Docker image. `BROWSER_CDP_URL` connects to a remote Chromium.", "single-host"),
      vercel: native("cdp", "Remote CDP", "Connects to the Chromium at `BROWSER_CDP_URL`, such as Browserless or Browserbase."),
    },
    packages: ["@vite-hub/browser"],
    service: "browser",
    summary: "Headless browser sessions for Agents and server code.",
    title: "Browser",
  },
  cache: {
    developmentOverrides: ["cloudflare", "deno", "vercel"],
    docs: "/docs/reference/config-options",
    hosts: {
      "aws-lambda": explicit("cache.driver", "KV", "Set `cache: { driver: \"kv\" }` and configure a shared KV store."),
      cloudflare: native("cloudflare", "Workers KV", "Workers KV binding `CACHE`."),
      deno: native("deno-kv", "Deno KV", "Native Deno KV."),
      dev: native("fs-lite", "fs-lite", "`.vitehub/data/cache` during development.", "single-host"),
      netlify: explicit("cache.driver", "KV", "`cache: true` has no default store on Netlify. Set `cache: { driver: \"kv\" }` and enable `kv`."),
      node: native("fs-lite", "fs-lite", "`.vitehub/data/cache` on the server disk.", "single-host"),
      vercel: native("vercel", "Runtime Cache", "Vercel Runtime Cache."),
    },
    summary: "Storage for Nitro's cache mount, used by defineCachedFunction() and defineCachedEventHandler().",
    title: "Cache",
  },
  channels: {
    docs: "/docs/channels",
    discovery: { entries: ["channels"] },
    hosts: everywhere("nitro", "Nitro"),
    packages: ["@vite-hub/channels"],
    summary: "Chat channels such as Slack, Discord, and GitHub that deliver messages to Agents.",
    title: "Channels",
  },
  choices: {
    docs: "/docs/choices",
    hosts: everywhere("gateways", "AI Gateways", "Runs on every host over fetch through an AI Gateway or AI SDK model."),
    implies: [{ feature: "gateways" }],
    nextSteps: ["Call `defineChoices()` from `vite-hub/choices` with a gateway from `vite-hub/gateways` (or `wordGateway()` from `vite-hub/choices/testing` offline)."],
    packages: ["@vite-hub/choices", "@vite-hub/gateways"],
    summary: "Turn user text into validated selections over declared options for filters, facets, and command palettes.",
    title: "Choices",
  },
  cms: {
    definition: editableContentStarter,
    docs: "/docs/cms",
    hosts: {
      "aws-lambda": explicit("database.connection", "libSQL / D1 + S3", "Use hosted libSQL or authenticated D1 HTTP and an S3-compatible Blob store."),
      cloudflare: native("cloudflare", "D1 + R2", "The editable starter keeps files in R2 and refs in D1."),
      deno: explicit("database.connection", "libSQL / D1 + S3", "Use hosted libSQL or authenticated D1 HTTP and an S3-compatible Blob store."),
      dev: native("sqlite", "SQLite + filesystem", "The editable starter uses local SQLite and filesystem Blob storage.", "single-host"),
      netlify: explicit("database.connection", "libSQL / D1 + Netlify Blobs", "Use hosted libSQL or authenticated D1 HTTP with Netlify Blobs."),
      node: native("sqlite", "SQLite / libSQL + Blob", "Use SQLite or hosted libSQL with a Blob store.", "single-host"),
      vercel: explicit("database.connection", "libSQL / D1 + Vercel Blob", "Use hosted libSQL or authenticated D1 HTTP with Vercel Blob."),
    },
    nextSteps: ["Run `vitehub database generate` to write the migration for the CMS tables. The dev server applies it on start."],
    packages: ["@vite-hub/cms", "@vite-hub/content", "zod"],
    summary: "Editable Content collections backed by Blob and Database or a GitHub repository.",
    title: "CMS",
  },
  comments: {
    docs: "/docs/comments",
    discovery: { entries: ["comments.ts", "comments.mts", "comments.js", "comments.mjs"] },
    hosts: everywhere("database", "Database"),
    implies: [{ feature: "database" }],
    packages: ["@vite-hub/comments"],
    summary: "Comments on the app's pages, stored in a ViteHub Database.",
    title: "Comments",
  },
  compress: {
    developmentOverrides: ["aws-lambda", "cloudflare", "deno", "netlify", "vercel"],
    docs: "/docs/compress",
    hosts: {
      "aws-lambda": native("etag", "ETag only", "The buffered Lambda handler serves uncompressed responses with ETag validation."),
      cloudflare: native("host", "Edge + ETag", "Cloudflare compresses responses at the edge while ViteHub handles ETag validation. Set `compress: { mode: \"always\" }` to compress in the Worker with gzip."),
      deno: native("host", "Edge + ETag", "Deno Deploy compresses responses at the edge while ViteHub handles ETag validation. Set `compress: { mode: \"always\" }` to compress in the server with Brotli or gzip."),
      dev: native("etag", "ETag only", "Development skips response compression by default and keeps ETag handling on. Set `compress: { mode: \"always\" }` to compress during development."),
      netlify: native("host", "Edge + ETag", "Netlify compresses responses at the edge while ViteHub handles ETag validation. Set `compress: { mode: \"always\" }` to compress in the function with Brotli or gzip."),
      node: native("server", "zstd / br / gzip", "Compresses dynamic responses on the Node server with zstd, Brotli, or gzip, handles ETag validation, and precompresses static assets during build."),
      vercel: native("host", "Edge + ETag", "Vercel compresses responses at the edge while ViteHub handles ETag validation. Set `compress: { mode: \"always\" }` to compress in the function with Brotli or gzip."),
    },
    packages: ["@vite-hub/compress"],
    summary: "Response compression (zstd, Brotli, gzip) and ETag handling on every host.",
    title: "Compress",
  },
  connections: {
    docs: "/docs/connections",
    discovery: { entries: ["connections"] },
    hosts: everywhere("database", "Database"),
    implies: [{ feature: "database" }],
    packages: ["@vite-hub/connections", "@vite-hub/database", "drizzle-orm"],
    summary: "OAuth and API key Connections in `server/connections/`, with grants stored in a Database.",
    title: "Connections",
  },
  console: {
    docs: "/docs/console",
    hosts: everywhere("nitro", "Nitro"),
    packages: [],
    summary: "The Operations endpoint and MCP at `/_vitehub`, which the hosted Console at console.vitehub.dev and the CLI call.",
    title: "Console",
  },
  daemon: {
    definition: starter("server/daemons", name => `import { setInterval } from "node:timers/promises"
import { defineDaemon } from "vite-hub/daemon"

export default defineDaemon({
  async run({ signal }) {
    for await (const _ of setInterval(60_000, undefined, { signal })) console.log("${name} is running")
  },
})
`, { suffix: "daemon" }),
    docs: "/docs/daemon",
    discovery: { entries: ["daemons"], layout: "daemon" },
    hosts: {
      "aws-lambda": unsupported("A Lambda invocation cannot run a persistent Daemon."),
      cloudflare: native("durable-object", "Durable Object", "One SQLite Durable Object `ViteHubDaemon` per Daemon runs it. Each Worker isolate calls `ensure()` once, and an alarm every 30 s starts `run()` again after a deploy or an eviction. A deploy or an eviction stops it without `onStop()`."),
      deno: unsupported("The build fails with `DAEMON_HOST_UNSUPPORTED`."),
      dev: native("process", "process", "The dev server runs each Daemon and restarts it when a file changes.", "single-host"),
      netlify: unsupported("The build fails with `DAEMON_HOST_UNSUPPORTED`."),
      node: native("process", "process", "A Nitro plugin runs each Daemon on one server. With a Default Database, servers share the Lease `daemon:<name>` in `vitehub_leases`, so one server runs it and another takes over within about 30 s. Without one, run one server. `DAEMONS=false` keeps a server from running Daemons."),
      vercel: native("vercel-daemon", "Vercel Daemon", "A Vercel Daemon runs each Daemon in its own container on production deployments. `vitehub prepare` writes the `daemons` of `vercel.json` and `Dockerfile.vitehub`. A Database is required. Preview deployments run no Daemon."),
    },
    packages: ["@vite-hub/daemon"],
    summary: "Long-running server processes in `server/daemons/`, such as a stream reader, that one server runs at a time.",
    title: "Daemon",
  },
  content: {
    definition: editableContentStarter,
    docs: "/docs/content/get-started",
    discovery: { entries: sourceFiles("content") },
    hosts: {
      "aws-lambda": explicit("database.connection", "libSQL / D1 + S3", "Use hosted libSQL or authenticated D1 HTTP and an S3-compatible Blob store."),
      cloudflare: native("cloudflare", "D1 + R2", "The editable starter keeps files in R2 and refs in D1."),
      deno: explicit("database.connection", "libSQL / D1 + S3", "Use hosted libSQL or authenticated D1 HTTP and an S3-compatible Blob store."),
      dev: native("sqlite", "SQLite + filesystem", "The editable starter uses local SQLite and filesystem Blob storage.", "single-host"),
      netlify: explicit("database.connection", "libSQL / D1 + Netlify Blobs", "Use hosted libSQL or authenticated D1 HTTP with Netlify Blobs."),
      node: native("sqlite", "SQLite / libSQL + Blob", "Use SQLite or hosted libSQL with a Blob store.", "single-host"),
      vercel: explicit("database.connection", "libSQL / D1 + Vercel Blob", "Use hosted libSQL or authenticated D1 HTTP with Vercel Blob."),
    },
    nextSteps: ["Run `vitehub database generate` to write the migration for the Content tables. The dev server applies it on start."],
    packages: ["@vite-hub/content", "@vite-hub/cms", "zod"],
    summary: "Editable Markdown documents in `server/content.ts`, with drafts and publishing.",
    title: "Content",
  },
  database: {
    definition: {
      conflicts: name => [
        ...sourceFiles(`server/databases/${name}`).slice(1),
        ...sourceFiles(`server/databases/${name}/index`),
        ...(name === "default" ? ["src/database.ts"] : [...sourceFiles(`src/${name}.database`), "src/database.ts"]),
      ],
      dir: "server/databases",
      file: name => `server/databases/${name}.ts`,
      template: name => `import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineDatabase } from "vite-hub/database"

export default defineDatabase({
${name === "default" ? "" : `  name: ${JSON.stringify(name)},\n`}  schema: {
    notes: sqliteTable("notes", {
      id: integer("id").primaryKey(),
      title: text("title").notNull(),
    }),
  },
})
`,
    },
    developmentOverrides: ["aws-lambda", "deno", "netlify", "vercel"],
    devPackages: ["drizzle-kit"],
    docs: "/docs/database",
    discovery: { entries: ["databases"], layout: "database" },
    hosts: {
      "aws-lambda": explicit("database.connection", "libSQL / D1 / Postgres", "Use hosted libSQL, authenticated D1 HTTP, or Postgres."),
      cloudflare: native("cloudflare", "D1", "Cloudflare D1 binding, with authenticated HTTP available for development. A PostgreSQL Database Definition connects through Hyperdrive or `connection.url`."),
      deno: explicit("database.connection", "libSQL / D1 / Postgres", "Configure hosted libSQL, D1 over authenticated HTTP, or a PostgreSQL Database Definition. No Deno-native database driver is provided."),
      dev: native("sqlite", "SQLite", "Local SQLite through libSQL and Drizzle.", "single-host"),
      netlify: explicit("database.connection", "libSQL / D1 / Postgres", "Configure hosted libSQL, D1 over authenticated HTTP, or a PostgreSQL Database Definition. No Netlify-native database driver is provided."),
      node: native("sqlite", "SQLite / libSQL / Postgres", "SQLite or hosted libSQL through the selected Database connection, or a PostgreSQL Database Definition. Several servers can share Postgres and migrate on start under one advisory lock.", "single-host"),
      vercel: explicit("database.connection", "libSQL / D1 / Postgres", "Configure hosted libSQL, D1 over authenticated HTTP, or a PostgreSQL Database Definition. The default local SQLite file is not supported in Vercel functions."),
    },
    packages: ["@vite-hub/database", "drizzle-orm"],
    providerPackages: { driver: { supabase: ["postgres"] } },
    summary: "Drizzle Databases in `server/databases/` with migrations and a local SQLite in development.",
    title: "Database",
  },
  device: {
    docs: "/docs/device",
    hosts: everywhere("browser", "IndexedDB", "Runs in the browser using IndexedDB with an in-memory fallback. No server host limit."),
    nextSteps: ["In Nuxt, set `device: { version: \"1\" }` in `vitehub` options. In Vite, call `await openDevice({ version: \"1\" })` from `vite-hub/device` before mounting the app."],
    packages: ["@vite-hub/device"],
    summary: "Stored browser reads in IndexedDB that show the last server answer immediately on reload.",
    title: "Device",
  },
  email: {
    docs: "/docs/email",
    hosts: {
      "aws-lambda": explicit("email.driver", "Resend / PostHog", "Configure the built-in Resend or PostHog driver. Both send with fetch."),
      cloudflare: native("cloudflare", "Cloudflare Email", "The Cloudflare Email driver is the default. Resend and PostHog are also supported."),
      deno: explicit("email.driver", "Resend / PostHog", "Configure the built-in Resend or PostHog driver. Both send with fetch."),
      dev: native("log", "Log", "`email: true` keeps each message in the development outbox and sends nothing. Set `email.driver` for a production build.", "process-local"),
      netlify: explicit("email.driver", "Resend / PostHog", "Configure the built-in Resend or PostHog driver."),
      node: explicit("email.driver", "Resend / PostHog / SMTP / custom", "Configure Resend, PostHog, `smtp` with the `nodemailer` package, or a driver module for another provider."),
      vercel: explicit("email.driver", "Resend / PostHog", "Configure the built-in Resend or PostHog driver."),
    },
    developmentOverrides: ["aws-lambda", "deno", "netlify", "vercel"],
    packages: ["@vite-hub/email"],
    summary: "Send email from server code and Agents, with a development outbox.",
    title: "Email",
  },
  env: {
    docs: "/docs/env",
    enabledByDefault: true,
    hosts: everywhere("nitro", "Nitro"),
    summary: "Typed environment variables and secrets, validated at build and at runtime.",
    title: "Env",
  },
  flags: {
    definition: {
      conflicts: () => sourceFiles("server/flags"),
      dir: "server",
      file: () => "server/flags.ts",
      named: false,
      template: () => `import { defineFlags } from "vite-hub/flags"

export default defineFlags({
  newEditor: {
    description: "The new editor.",
    default: false,
    public: true,
    userChoice: true,
  },
})
`,
    },
    docs: "/docs/flags",
    discovery: { entries: ["flags.ts", "flags.mts", "flags.js", "flags.mjs"] },
    hosts: everywhere("database", "Database", "Runs on every host with a ViteHub Database."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Flags tables, then change a flag with `vitehub flags set newEditor true`."],
    packages: ["@vite-hub/flags"],
    summary: "Feature flags in `server/flags.ts` with rules and user choices that change with no deploy.",
    title: "Flags",
  },
  forge: {
    docs: "/docs/forge",
    hosts: everywhere("forge", "GitHub / GitLab / Forgejo / Gitea", "Runs on every host over HTTP. Set VITEHUB_GITHUB_APP_ID and VITEHUB_GITHUB_PRIVATE_KEY (or VITEHUB_GITHUB_TOKEN) for GitHub."),
    nextSteps: ["Set `VITEHUB_GITHUB_APP_ID` and `VITEHUB_GITHUB_PRIVATE_KEY` (or `VITEHUB_GITHUB_TOKEN`) in `.env`, then call `useForge()` from `vite-hub/forge` in server code."],
    packages: ["@vite-hub/forge"],
    summary: "One Forge identity for GitHub Apps, GitHub, GitLab, Forgejo, and Gitea providers from server env.",
    title: "Forge",
  },
  forms: {
    definition: starter("server/forms", () => `import * as v from "valibot"
import { defineForm } from "vite-hub/forms"

export default defineForm({
  schema: v.object({
    email: v.pipe(v.string(), v.email()),
    message: v.pipe(v.string(), v.trim(), v.minLength(1)),
  }),
})
`, { defaultName: "contact" }),
    docs: "/docs/forms",
    discovery: { entries: ["forms"], layout: "flat" },
    hosts: everywhere("database", "Database", "Runs on every host with a ViteHub Database."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Forms table. The dev server applies it on start."],
    packages: ["@vite-hub/forms", "valibot"],
    summary: "Validated forms in `server/forms/` with spam protection, inbox storage, and email notifications.",
    title: "Forms",
  },
  quotas: {
    definition: {
      conflicts: () => sourceFiles("server/quotas"),
      dir: "server",
      file: () => "server/quotas.ts",
      named: false,
      template: () => `import { defineQuotas } from "vite-hub/quotas"

export default defineQuotas({
  meters: {
    runs: { per: "day" },
  },
  plans: {
    free: { runs: 100 },
    pro: { runs: null },
  },
  plan: () => "free",
})
`,
    },
    docs: "/docs/quotas",
    discovery: { entries: sourceFiles("quotas") },
    hosts: everywhere("database", "Database", "Runs on every host with a ViteHub Database: SQLite, libSQL, D1, or Postgres."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Quotas tables. The dev server applies it on start."],
    packages: ["@vite-hub/quotas"],
    summary: "Plan limits for each user in `server/quotas.ts`: reserve before the work, commit with it in one Database batch.",
    title: "Quotas",
  },
  gateways: {
    docs: "/docs/gateways",
    hosts: {
      ...everywhere("fetch", "HTTP", "Calls the configured AI provider over fetch with server credentials. No Vite or Nitro runtime is required."),
      cloudflare: native("fetch", "HTTP", "Calls the configured AI provider over fetch. Pass Worker binding credentials explicitly for direct calls."),
    },
    nextSteps: ["Set your provider API key in `.env` (such as `OPENROUTER_API_KEY` or `AI_GATEWAY_API_KEY`) and import a preset from `vite-hub/gateways`."],
    packages: ["@vite-hub/gateways"],
    summary: "Shared AI gateway objects for Agents, AI SDK models, and typed `ask()` calls.",
    title: "AI Gateways",
  },
  i18n: {
    docs: "/docs/i18n",
    hosts: everywhere("nitro", "Nitro 3", "Requires Nitro 3 with request async context: Nuxt 4.7 or newer with the nitro package, Nuxt 5, or Vite with Nitro 3. On Nuxt 4, use i18n without i18n.workspace. Nitro 2 and Nuxt before 4.7 are unsupported."),
    packages: ["@vite-hub/i18n"],
    requiredOptions: [{ option: "i18n.locales", detail: "Pass a nonempty JSON array of locale names or set locales in your I18n config." }],
    summary: "Messages with translation records for each locale and a locale for each request.",
    title: "I18n",
  },
  kv: {
    developmentOverrides: ["aws-lambda", "netlify"],
    docs: "/docs/kv",
    hosts: {
      "aws-lambda": explicit("kv.driver", "Upstash / Redis", "Configure Upstash, Redis, or a shared database for KV."),
      cloudflare: native("cloudflare", "Workers KV", "Cloudflare Workers KV binding."),
      deno: native("deno-kv", "Deno KV", "Native Deno KV through Deno.openKv()."),
      dev: native("fs-lite", "fs-lite", "Local filesystem-backed KV for development.", "single-host"),
      netlify: explicit("kv.driver", "Upstash / Redis", "Set `kv.driver` (or `kv.stores.default.driver` when using multiple stores) to `upstash`, `redis`, or `database`, or set Upstash REST credentials at build time. No Netlify-native KV output is provided. Without them, KV uses a Postgres Default Database, else `fs-lite` files that other function instances cannot read."),
      node: native("fs-lite", "Redis / Postgres / fs-lite", "A table in a Postgres Default Database, else local files. Redis requires kv: { driver: 'redis' }; REDIS_URL supplies its URL on every server. Upstash with REST credentials at build time.", "single-host"),
      vercel: native("upstash", "Upstash", "Upstash Redis with KV REST credentials."),
    },
    packages: ["@vite-hub/kv"],
    providerPackages: { driver: { upstash: ["@upstash/redis"] } },
    summary: "Key-value storage with one API on every host.",
    title: "KV",
  },
  mcp: {
    docs: "/docs/mcp",
    hosts: everywhere("nitro", "Nitro"),
    packages: ["@vite-hub/mcp"],
    requiredOptions: [{ option: "mcp.auth", detail: "Choose an access mode when Auth is disabled. With Auth enabled, MCP requires sign-in by default. The optional mode requires Auth and lets anyone call public tools. Set false only when anyone may call every tool." }],
    summary: "The app's own MCP server, with one tool per file in `server/mcp/tools/`.",
    title: "MCP server",
  },
  observability: {
    docs: "/docs/agents/observability",
    hosts: everywhere("evlog", "Evlog"),
    packages: ["evlog"],
    summary: "Request logs through Evlog, the logs that the Console reads, and Agent telemetry with a service name.",
    title: "Observability",
  },
  payments: {
    definition: paymentsStarter,
    docs: "/docs/payments",
    discovery: { entries: ["payments.ts", "payments.mts", "payments.js", "payments.mjs"] },
    hosts: everywhere("stripe", "Stripe Checkout", "Runs on every host with a ViteHub Database. Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Payments table, then set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in `.env`. The dev server takes payments without a key."],
    packages: ["@vite-hub/payments"],
    summary: "One-time Stripe Checkout payments, stored in a ViteHub Database, with a paid hook that runs until it succeeds.",
    title: "Payments",
  },
  webPush: {
    docs: "/docs/web-push",
    hosts: everywhere("database", "Database", "Keeps the subscriptions and the VAPID keys in the Database of the app."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Web Push tables. The dev server applies it on start."],
    packages: ["@vite-hub/web-push"],
    summary: "Notifications to the browsers and native apps of a user with Web Push.",
    title: "Web Push",
  },
  queue: {
    definition: starter("server/queues", name => `import { defineQueue } from "vite-hub/queue"

export default defineQueue<{ id: string }>({
  run: async ({ payload }) => {
    console.log("${name}", payload.id)
  },
})
`, { suffix: "queue" }),
    docs: "/docs/queue",
    discovery: { entries: ["queues"] },
    hosts: {
      "aws-lambda": unsupported("ViteHub has no AWS Lambda Queue driver."),
      cloudflare: native("cloudflare", "Queues", "Cloudflare Queues bindings and consumers."),
      deno: unsupported("No Deno Queue driver is provided."),
      dev: native("local", "Local driver", "The local driver stores jobs in .vitehub/data/queue and runs them in the dev server process.", "single-host"),
      netlify: native("netlify", "Async Workloads", "Netlify Async Workloads events and one generated workload function for each Queue Definition. A person turns on the Async Workloads extension."),
      node: native("local", "Postgres / local driver", "With a Postgres Default Database, the postgres driver keeps jobs in Postgres and every instance runs them. Else the local driver keeps jobs on the disk of one host.", "single-host"),
      vercel: native("vercel", "Vercel Queues", "Vercel Queues callbacks and runtime client."),
    },
    packages: ["@vite-hub/queue"],
    providerPackages: { driver: { postgres: ["postgres"] } },
    service: "queue",
    summary: "Background jobs in `server/queues/` with retries and delivery on every supported host.",
    title: "Queue",
  },
  rateLimit: {
    developmentOverrides: ["cloudflare"],
    docs: "/docs/rate-limit",
    hosts: {
      "aws-lambda": unsupported("ViteHub has no native AWS Lambda Rate Limit driver."),
      cloudflare: native("durable-object", "Durable Object", "Counts in the `ViteHubRateLimit` Durable Object. Every Worker isolate and location shares one exact counter for each Rate Limit ID and key."),
      deno: unsupported("ViteHub has no native Deno Rate Limit driver."),
      dev: native("memory", "memory", "Process-local memory driver for development and tests.", "process-local"),
      netlify: unsupported("ViteHub has no native Netlify Rate Limit driver."),
      node: native("memory", "memory, or KV", "Without KV, each process counts alone. With KV on, ViteHub selects the kv provider, which shares the counts when KV uses Redis or a Postgres Database.", "process-local"),
      vercel: native("kv", "KV (Upstash)", "Counts in the default KV store, which is Upstash Redis on Vercel, with one atomic increment for each request. Every function instance shares the counts. `rateLimit: true` turns KV on, which reads `KV_REST_API_URL` and `KV_REST_API_TOKEN`."),
    },
    packages: ["@vite-hub/rate-limit"],
    service: "rateLimit",
    summary: "Rate limits in `server/rate-limits/` that protect routes and Agent tools.",
    title: "Rate Limit",
  },
  realtime: {
    definition: starter("server/realtime", name => `import { defineRealtime } from "vite-hub/realtime"

export default defineRealtime({
  authorize: true,
  document: { workspace: "${name}" },
})
`),
    developmentOverrides: ["aws-lambda", "cloudflare", "deno", "netlify", "vercel"],
    docs: "/docs/realtime",
    discovery: { entries: ["realtime"] },
    hosts: {
      "aws-lambda": unsupported("Lambda functions cannot keep a shared room in memory."),
      cloudflare: native("cloudflare", "Durable Objects", "Cloudflare Durable Objects run the production rooms."),
      deno: unsupported("Realtime has no distributed Deno driver, and process memory is rejected for the Deno host."),
      dev: native("memory", "memory", "Process-memory driver for local development.", "process-local"),
      netlify: unsupported("Realtime has no distributed Netlify driver, and process memory is rejected for the Netlify host."),
      node: native("node", "Postgres or Redis", "Each instance keeps its rooms in memory and shares them through Redis with REDIS_URL or a Redis KV_URL, else Postgres on a Postgres Default Database. Without either, rooms stay in one process."),
      vercel: native("node", "Redis or Postgres", "Vercel Functions serve the WebSockets, and each function instance shares its rooms through Redis with REDIS_URL or the Redis KV_URL of Upstash, else Postgres with REALTIME_POSTGRES_URL or a Postgres Default Database. Without either, the server fails instead of keeping rooms in one instance. A connection closes at the maximum duration of the function, and the client reconnects."),
    },
    packages: ["@vite-hub/realtime"],
    service: "realtime",
    summary: "Shared rooms with presence and Yjs documents.",
    title: "Realtime",
  },
  sandbox: {
    developmentOverrides: ["cloudflare", "vercel"],
    docs: "/docs/sandbox",
    hosts: {
      "aws-lambda": unsupported("AWS Lambda has no built-in Sandbox driver."),
      cloudflare: native("cloudflare", "CF Sandbox", "Cloudflare Sandbox execution provider."),
      deno: unsupported("No Deno Sandbox driver is provided."),
      dev: native("container", "Docker", "`vite dev` runs each Sandbox Task in a local Docker container. Without Docker, the run fails with a fix. `sandbox: { tasks: { remote: true } }` uses the host's Sandbox instead, and `tasks.unsafeHostProcess: true` runs trusted tasks on this machine with no isolation.", "single-host"),
      netlify: explicit("sandbox.tasks.driver", "Vercel Sandbox", "The Netlify host has no Sandbox, so `sandbox: { tasks: true }` fails. Set `sandbox: { tasks: { driver: \"vercel\" } }` and Vercel credentials to use Vercel Sandbox."),
      node: native("container", "Docker", "Each run starts a Docker container on the daemon that the `docker` CLI reaches. In the generated Docker image, mount `/var/run/docker.sock` or set `DOCKER_HOST`. `sandbox: { tasks: { driver: \"vercel\" } }` uses Vercel Sandbox instead.", "single-host"),
      vercel: native("vercel", "Vercel Sandbox", "Vercel Sandbox execution provider."),
    },
    packages: ["@vite-hub/sandbox"],
    service: "sandbox",
    summary: "Sandbox Tasks in `server/sandbox-tasks/`. Each run starts an isolated Cloudflare Sandbox, Vercel Sandbox, or Docker container.",
    title: "Sandbox",
  },
  schedule: {
    definition: starter("server/schedules", name => `import { defineSchedule } from "vite-hub/schedule"

export default defineSchedule({
  cron: "0 * * * *",
  run: () => {
    console.log("${name}")
  },
})
`, { suffix: "schedule" }),
    developmentOverrides: ["aws-lambda", "cloudflare", "netlify", "vercel"],
    docs: "/docs/schedule",
    discovery: { entries: ["schedules"] },
    hosts: {
      "aws-lambda": unsupported("ViteHub does not configure EventBridge to wake Lambda functions."),
      cloudflare: native("cloudflare", "Cron triggers", "Cloudflare scheduled events and Nitro Provider Wake."),
      deno: native("deno", "Deno.cron", "`Deno.cron` output that the generated `.output/main.ts` loads before the Nitro server."),
      dev: native("local", "Local / process", "Local development runner and the explicit process runtime.", "single-host"),
      netlify: native("netlify", "Scheduled fn", "One generated Netlify scheduled function per static Schedule."),
      node: native("process", "process", "Process runtime in the server process. `schedule: true` uses it. Set `providerOutput: false` to wake Schedules yourself. With a Postgres or remote libSQL Default Database, servers claim occurrences in `vitehub_leases`. A run can repeat if its lease expires. Without a shared lease store, run one server.", "single-host"),
      vercel: native("vercel", "Vercel Cron", "Vercel Cron Jobs provider output."),
    },
    packages: ["@vite-hub/schedule"],
    summary: "Cron Schedules in `server/schedules/` that run on the host's scheduler.",
    title: "Schedule",
  },
  search: {
    definition: starter("server/search", () => `import { defineSearch } from "vite-hub/search"

// Return at most \`limit\` rows after \`after\`, in id order.
export default defineSearch({ fields: ["title", "text"], rows: async () => [] })
`, { defaultName: "posts" }),
    docs: "/docs/search",
    discovery: { entries: ["search"], layout: "flat" },
    hosts: everywhere("database", "Database", "Runs on every host with a ViteHub Database: SQLite FTS5 on SQLite, libSQL, and D1, and tsvector on Postgres."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the search tables, then fill the index with `vitehub search-index rebuild posts`."],
    packages: ["@vite-hub/search"],
    summary: "Full-text search in `server/search/` that the app joins to its own tables, on SQLite and Postgres.",
    title: "Search",
  },
  shell: {
    docs: "/docs/shell",
    hosts: everywhere("just-bash", "Just Bash / Sandbox", "Just Bash runs in the server process on every host with no OS processes. Pass a Sandbox to `sandboxShell()` on hosts that support Sandbox."),
    nextSteps: ["Call `useShell({ workspace, commands })` from `vite-hub/shell` with an explicit command allowlist and limits."],
    packages: ["@vite-hub/shell"],
    summary: "Bounded server shell execution over Workspaces with explicit command, output, and timeout limits.",
    title: "Shell",
  },
  source: {
    definition: starter("server/sources", name => `import { glob } from "vite-hub/source"

export default glob({ include: ${JSON.stringify(`${name}/**/*.md`)} })
`, { defaultName: "docs" }),
    docs: "/docs/source",
    discovery: { entries: ["sources"] },
    hosts: everywhere("source", "Source", "Runs on every host. Local file and glob loaders bundle literal matches at build time; GitHub and MCP loaders read over the network."),
    packages: [],
    summary: "Read-only file, GitHub, and MCP Sources in `server/sources/` with typed retrieval.",
    title: "Source",
  },
  sync: {
    definition: starter("server/sync", (name) => {
      const camelName = name.replace(/-+([a-z0-9])?/gu, (_, char?: string) => char?.toUpperCase() ?? "")
      const varName = /^(?:\d|(?:arguments|await|break|case|catch|class|const|continue|debugger|default|defineSync|delete|do|else|enum|eval|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|sqliteTable|static|super|switch|text|this|throw|true|try|typeof|var|void|while|with|yield)$)/u.test(camelName)
        ? `_${camelName}`
        : camelName
      const tableName = name.replaceAll("-", "_")
      return `import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineSync } from "vite-hub/sync"

export const ${varName} = sqliteTable("${tableName}", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
})

export default defineSync({
  table: ${varName},
  where: ({ user }) => user ? {} : false,
})
`
    }, { defaultName: "todos" }),
    docs: "/docs/sync",
    discovery: { entries: ["sync"], layout: "flat" },
    hosts: everywhere("database", "SQLite / libSQL / D1", "Requires a SQLite, libSQL, or D1 Default Database. Postgres tables are not supported."),
    implies: [{ feature: "database" }],
    nextSteps: ["Run `vitehub database generate` to write the migration, then `vitehub database migrate` to apply it."],
    packages: ["@vite-hub/sync"],
    summary: "Local-first synced SQLite tables in `server/sync/` with offline writes and server-enforced row scope.",
    title: "Sync",
  },
  webhooks: {
    definition: starter("server/webhooks", (name) => {
      const envPrefix = `${/^\d/u.test(name) ? "_" : ""}${name.replaceAll("-", "_").toUpperCase()}`
      return `import { defineWebhook } from "vite-hub/webhooks"

export default defineWebhook({
  url: "${envPrefix}_WEBHOOK_URL",
  secret: "${envPrefix}_WEBHOOK_SECRET",
})
`
    }, { defaultName: "notify" }),
    docs: "/docs/webhooks",
    discovery: { entries: ["webhooks"], layout: "flat" },
    hosts: {
      ...everywhere("queue", "Queue + Database", "Stores deliveries in a SQLite Default Database and sends them through Queue."),
      "aws-lambda": unsupported("Outgoing Webhooks require a Queue driver."),
      deno: unsupported("Webhooks requires Queue. No Deno Queue driver is provided."),
    },
    implies: [{ feature: "database" }, { feature: "queue" }],
    nextSteps: ["Run `vitehub database generate` to write the migration for the Webhooks tables. The dev server applies it on start."],
    packages: ["@vite-hub/webhooks"],
    summary: "Signed outgoing webhooks in `server/webhooks/` with retries and durable debounce.",
    title: "Webhooks",
  },
  workflow: {
    definition: starter("server/workflows", () => `import { defineWorkflow } from "vite-hub/workflow"

export default defineWorkflow<{ id: string }>({
  async run(event, step) {
    return await step.do("load", async () => ({ id: event.payload.id }))
  },
})
`, { folder: "index", suffix: "workflow" }),
    docs: "/docs/workflow",
    discovery: { entries: ["workflows"] },
    hosts: {
      "aws-lambda": explicit("workflow.driver", "OpenWorkflow", "Configure OpenWorkflow with Postgres and run its worker in a separate process."),
      cloudflare: native("cloudflare", "CF Workflows", "Cloudflare Workflows provider."),
      deno: explicit("workflow.driver", "OpenWorkflow", "Set `workflow.driver` to \"openworkflow\" with `workflow.postgres.url`, and start its worker. The Postgres URL alone also selects OpenWorkflow."),
      dev: native("openworkflow", "OpenWorkflow", "The Node host runs OpenWorkflow and its worker in the dev server, on .vitehub/data/openworkflow.sqlite.db. workflow.remote lets it use the Postgres Default Database or OPENWORKFLOW_POSTGRES_URL."),
      netlify: explicit("workflow.driver", "OpenWorkflow", "Use OpenWorkflow explicitly. No Netlify-native Workflow driver is provided."),
      node: {
        ...native("openworkflow", "OpenWorkflow", "OpenWorkflow is the default, and each server runs its worker. It uses OPENWORKFLOW_POSTGRES_URL or the Postgres Default Database. Without them, runs use a SQLite file on one host.", "single-host"),
        envOverrides: ["OPENWORKFLOW_POSTGRES_URL"].map(env => ({
          env,
          support: native("openworkflow", "OpenWorkflow (Postgres)", `${env} selects Postgres. Several servers can run the worker on the same database, and each run executes once.`),
        })),
      },
      vercel: native("vercel", "Vercel Workflow", "Vercel Workflow provider and Workflow DevKit output."),
    },
    packages: ["@vite-hub/workflow"],
    summary: "Durable Workflows in `server/workflows/` with steps and driver retries.",
    title: "Workflow",
  },
  workspace: {
    developmentOverrides: ["aws-lambda", "cloudflare", "deno", "netlify", "vercel"],
    docs: "/docs/workspace",
    discovery: { entries: ["workspaces"] },
    hosts: {
      "aws-lambda": explicit("workspace.store", "GitHub", "Select the GitHub Workspace Store explicitly for durable state."),
      cloudflare: native("memory", "Artifacts / GitHub", "Memory by default, or Cloudflare Artifacts beta and GitHub for durable state.", "process-local"),
      deno: explicit("workspace.store", "GitHub", "Select the GitHub Workspace Store explicitly for durable state."),
      dev: native("local", "local / memory", "Local filesystem or in-memory Workspace Store.", "single-host"),
      netlify: explicit("workspace.store", "GitHub", "Select the GitHub Workspace Store explicitly for durable state."),
      node: native("local", "local / GitHub", "Local filesystem, memory, or GitHub Workspace Store.", "single-host"),
      vercel: {
        ...native("memory", "memory / Blob / GitHub", "Process-local memory by default. BLOB_READ_WRITE_TOKEN selects Vercel Blob; GitHub can be selected explicitly for durable state.", "process-local"),
        envOverrides: [{
          env: "BLOB_READ_WRITE_TOKEN",
          support: native("vercel", "Blob / GitHub", "BLOB_READ_WRITE_TOKEN selects durable Vercel Blob storage by default."),
        }],
      },
    },
    packages: ["@vite-hub/workspace"],
    summary: "File workspaces that Agents read and edit, backed by local, Blob, or GitHub stores.",
    title: "Workspace",
  },
}

type FeatureCatalog = { readonly [K in FeatureId]: FeatureDefinition<K> }

export function featureDiscovery(id: FeatureId): FeatureDiscovery | undefined {
  return definitions[id].discovery
}

// SAFETY: Each feature ID is paired with the definition at the same key, and the defaults fill its optional fields.
export const features: FeatureCatalog = Object.fromEntries(featureIds.map((id) => {
  const { discovery, ...definition } = definitions[id]
  return [id, {
    devPackages: [],
    enabledByDefault: false,
    implies: [],
    packages: [],
    ...definition,
    id,
    ...(discovery && { enabledByDiscovery: discovery.entries }),
    ...(unkeyedFeatures.some(key => key === id) && { configKey: false }),
  }]
})) as FeatureCatalog

/** Packages needed by a feature, its provider, and its enabled feature integrations. */
export function featurePackages(id: FeatureId, value: unknown, host: ViteHubHost | "unknown", enabled: readonly FeatureId[] = []): string[] {
  const definition = features[id]
  const options = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const stores = options?.stores
  const values = (id === "blob" || id === "kv") && stores && typeof stores === "object" && !Array.isArray(stores)
    ? [value, ...Object.values(stores)]
    : [value]
  const selected = values.flatMap(value => Object.entries(definition.providerPackages ?? {}).flatMap(([key, choices]) => {
    const choice: unknown = value && typeof value === "object" && !Array.isArray(value) ? Reflect.get(value, key) : undefined
    return typeof choice === "string" ? choices[choice] ?? [] : []
  }))
  if (id === "observability" && typeof options?.service === "string") selected.push("@vite-hub/agent")
  if (id === "observability" && options?.posthog) selected.push("posthog-node")
  const sandboxTasks: unknown = options?.tasks
  const sandboxTaskDriver = sandboxTasks && typeof sandboxTasks === "object" ? Reflect.get(sandboxTasks, "driver") : undefined
  const sandboxDriver = typeof sandboxTaskDriver === "string" ? sandboxTaskDriver : host
  if (id === "sandbox" && (sandboxDriver === "vercel" || sandboxDriver === "cloudflare")) selected.push(sandboxDriverPackages[sandboxDriver])
  if ((id === "queue" || id === "workflow") && host === "vercel" && (options?.driver ?? "vercel") === "vercel") selected.push(...vercelProviderPackages[id])
  if (id === "queue" && host === "netlify" && (options?.driver ?? "netlify") === "netlify") selected.push("@netlify/async-workloads")
  if (id === "email" && options?.driver === "smtp" && host !== "cloudflare") selected.push(...ownerCheckedPackages.email ?? [])
  if (id === "console" && enabled.includes("agent")) selected.push(...consoleFeaturePackages.agents)
  return [...new Set([...definition.packages, ...selected])]
}

const ownerCheckedPackages: Partial<Record<FeatureId, readonly string[]>> = { email: ["nodemailer"], queue: ["@netlify/async-workloads"] }

/**
 * Whether `vitehub add` installs `name` for feature `id`, but the feature's owner package checks it itself, because only
 * the owner knows when the app loads it. `vite-hub` does not require such a package before the owner runs.
 */
export function isOwnerCheckedPackage(id: FeatureId, name: string): boolean {
  return ownerCheckedPackages[id]?.includes(name) ?? false
}

const sandboxDriverPackages = { cloudflare: "@cloudflare/sandbox", vercel: "@vercel/sandbox" } as const

const vercelProviderPackages = {
  queue: ["@vercel/queue", "@vercel/functions"],
  workflow: ["@vercel/functions"],
} as const

export { formatInstallArgument, installSpecifier, quoteSupportedInstallSpecifier } from "./install-specifier.ts"

/** Additional Console owners selected by its enabled Agent integration. */
export const consoleFeaturePackages = {
  agents: ["@libsql/client", "drizzle-orm"],
} as const

/** How `host` supports `id`. Development requires the app's configured (or detected) ViteHub host. */
export function featureSupport(id: FeatureId, host: ViteHubHost): HostSupport
export function featureSupport(id: FeatureId, host: FeatureHost, appHost: ViteHubHost): HostSupport
export function featureSupport(id: FeatureId, host: FeatureHost, appHost?: ViteHubHost): HostSupport {
  const definition = features[id]
  if (host !== "dev") return definition.hosts[host]
  invariant(appHost, "every caller of featureSupport() for the dev host passes the configured ViteHub host")
  if (id === "workflow" && (appHost === "deno" || appHost === "aws-lambda")) return native("vercel", "Inline", "Development runs each Workflow inline unless OpenWorkflow storage or a provider is configured.", "process-local")
  return definition.hosts[appHost === "node" || definition.developmentOverrides?.includes(appHost) ? "dev" : appHost]
}

/**
 * The features that `enabled` turn on through implications, without the ones already in `enabled`.
 * This follows implications transitively.
 * `disabled` lists features that the app sets to `false`; an implication never turns them on.
 */
export function impliedFeatures(enabled: readonly FeatureId[], disabled: readonly FeatureId[] = []): FeatureId[] {
  const on = new Set(enabled)
  const implied: FeatureId[] = []
  const pending = [...enabled]
  while (pending.length) {
    const id = pending.shift()!
    for (const implication of features[id].implies) {
      if (on.has(implication.feature) || disabled.includes(implication.feature)) continue
      on.add(implication.feature)
      implied.push(implication.feature)
      pending.push(implication.feature)
    }
  }
  return implied
}
