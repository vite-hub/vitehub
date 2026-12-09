/*
 * The Vercel output of Daemons: the `daemons` entries of vercel.json and Dockerfile.vitehub, which `vitehub prepare`
 * writes and a production build compares. Each Daemon is one Vercel Daemon with `instances` (1 or 0) in the first region of
 * vercel.json, the smallest Vercel memory size that fits `memory`, and a grace period of `shutdownTimeout` plus 5 s.
 * The image runs the server Function of the Vercel build with `VITEHUB_DAEMON=<name>`. It keeps the entries of
 * vercel.json that ViteHub did not write.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { isRecord } from "@vite-hub/internal/object"
import { parseDuration } from "@vite-hub/runtime"

import { daemonErrors } from "./errors.ts"
import { daemonMemoryBytes, defaultDaemonShutdownTimeout } from "./index.ts"

import type { Duration } from "@vite-hub/runtime"

/** The Dockerfile that builds the image of each Vercel Daemon, next to `vercel.json`. */
export const vercelDaemonDockerfile = "Dockerfile.vitehub"

const vercelMemory = ["1Gi", "2Gi", "4Gi", "8Gi"] as const

const defaultRegion = "iad1"

/** One Daemon of the app, with the literals that the build reads. */
export interface VercelDaemonInput {
  name: string
  memory?: string
  shutdownTimeout?: string
  /** `0` keeps the entry and runs no instance. Default: `1`. */
  instances?: 0 | 1
}

/** A `daemons` entry of `vercel.json`. */
export interface VercelDaemonEntry {
  root: "./"
  entrypoint: string
  instances: Record<string, 0 | 1>
  resources: { requests: { memory: (typeof vercelMemory)[number] } }
  terminationGracePeriodSeconds: number
}

/** The name of a Daemon in `vercel.json` and in the Dockerfile: `feeds/poller` becomes `feeds-poller`. */
export function vercelDaemonName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "")
}

function vercelDaemonMemory(daemon: VercelDaemonInput): VercelDaemonEntry["resources"]["requests"]["memory"] {
  const bytes = daemon.memory ? daemonMemoryBytes(daemon.memory)! : 0
  const size = vercelMemory.find(size => Number.parseInt(size) * 1024 ** 3 >= bytes)
  if (!size) throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${daemon.name} sets \`memory\` to ${daemon.memory}. A Vercel Daemon has at most 8GB.` })
  return size
}

/** The `daemons` entries that ViteHub writes to `vercel.json`, by Vercel name. */
export function vercelDaemonEntries(daemons: readonly VercelDaemonInput[], region: string): Record<string, VercelDaemonEntry> {
  const entries = new Map<string, VercelDaemonEntry>()
  for (const daemon of daemons) {
    const name = vercelDaemonName(daemon.name)
    if (!/^[a-z][a-z-]{0,63}$/.test(name)) throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${daemon.name} has the invalid Vercel name ${JSON.stringify(name)}. Use at most 64 lowercase letters and hyphens, starting with a letter.` })
    if (entries.has(name) || name === "vitehub-build" || name === "vitehub-daemon") throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${daemon.name} has the Vercel name ${JSON.stringify(name)}, which is reserved or used by another Daemon. Rename its file.` })
    // SAFETY: parseDuration validates the syntax and unit of the discovered string before using it.
    const grace = Math.ceil(parseDuration((daemon.shutdownTimeout ?? defaultDaemonShutdownTimeout) as Duration, "shutdownTimeout") / 1000) + 5
    if (grace > 3600) throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${daemon.name} needs ${grace} seconds of shutdown grace, above Vercel's limit of 3600 seconds. Shorten its shutdownTimeout.` })
    entries.set(name, {
      root: "./",
      entrypoint: `${vercelDaemonDockerfile}#${name}`,
      instances: { [region]: daemon.instances ?? 1 },
      resources: { requests: { memory: vercelDaemonMemory(daemon) } },
      terminationGracePeriodSeconds: grace,
    })
  }
  return Object.fromEntries(entries)
}

function buildCommands(projectRoot: string): { install: string, build: string } {
  if (existsSync(join(projectRoot, "pnpm-lock.yaml"))) return { install: "corepack enable && pnpm install --frozen-lockfile", build: "pnpm run build" }
  if (existsSync(join(projectRoot, "yarn.lock"))) return { install: "corepack enable && yarn install --immutable", build: "yarn run build" }
  if (existsSync(join(projectRoot, "bun.lock"))) return { install: "npm install -g bun && bun install --frozen-lockfile", build: "bun run build" }
  return { install: existsSync(join(projectRoot, "package-lock.json")) ? "npm ci" : "npm install", build: "npm run build" }
}

/** The command that writes the files, for the package manager of the project. It selects Vercel even if `vitehub()` sets a different host. */
export function vercelPrepareCommand(projectRoot: string): string {
  const run = existsSync(join(projectRoot, "pnpm-lock.yaml")) ? "pnpm exec" : existsSync(join(projectRoot, "yarn.lock")) ? "yarn" : existsSync(join(projectRoot, "bun.lock")) ? "bunx" : "npx"
  return `VITEHUB_HOST=vercel VITEHUB_HOST_SOURCE=cli ${run} vitehub prepare`
}

function renderVercelDaemonDockerfile(daemons: readonly VercelDaemonInput[], commands: { install: string, build: string }, buildArgs: readonly string[]): string {
  return [
    "# Generated by `vitehub prepare`. Vercel builds one image for each Daemon in vercel.json from a stage of this file.",
    "# Run `vitehub prepare` again after you add, remove, or change a Daemon, and commit this file and vercel.json.",
    "FROM node:24-slim AS vitehub-build",
    "WORKDIR /app",
    "COPY . .",
    `RUN ${commands.install}`,
    ...buildArgs.flatMap(name => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) && name !== "VITEHUB_HOST" ? [`ARG ${name}`] : []),
    `RUN VITEHUB_HOST=vercel ${commands.build}`,
    "",
    "FROM node:24-slim AS vitehub-daemon",
    "# Vercel adds its certificate authority to this bundle, which fetch needs to reach a service binding.",
    "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
    "WORKDIR /app",
    "COPY --from=vitehub-build /app/.vercel/output/functions/__server.func server/",
    "USER node",
    "ENV NODE_ENV=production",
    "STOPSIGNAL SIGTERM",
    `CMD ${JSON.stringify(["node", "server/index.mjs"])}`,
    ...daemons.flatMap(daemon => [
      "",
      `FROM vitehub-daemon AS ${vercelDaemonName(daemon.name)}`,
      `ENV VITEHUB_DAEMON=${JSON.stringify(daemon.name)}`,
    ]),
    "",
  ].join("\n")
}

const vercelDaemonDockerignore = [
  "# Generated by `vitehub prepare` for Dockerfile.vitehub.",
  ".git",
  "**/node_modules",
  ".output",
  ".vercel",
  ".vitehub",
  ".nuxt",
  ".env*",
  "",
].join("\n")

function readVercelJson(projectRoot: string): Record<string, unknown> {
  const file = join(projectRoot, "vercel.json")
  if (!existsSync(file)) return {}
  const value: unknown = JSON.parse(readFileSync(file, "utf8"))
  return isRecord(value) ? value : {}
}

function isViteHubEntry(name: string, entry: unknown): boolean {
  return isRecord(entry) && entry.root === "./" && entry.entrypoint === `${vercelDaemonDockerfile}#${name}`
}

function nextVercelJson(projectRoot: string, daemons: readonly VercelDaemonInput[]): Record<string, unknown> {
  const json = readVercelJson(projectRoot)
  const region = Array.isArray(json.regions) && typeof json.regions[0] === "string" ? json.regions[0] : defaultRegion
  const own = Object.entries(isRecord(json.daemons) ? json.daemons : {}).filter(([name, entry]) => !isViteHubEntry(name, entry))
  const entries = Object.entries(vercelDaemonEntries(daemons, region))
  for (const [name] of entries) {
    const collision = own.find(([existing]) => vercelDaemonName(existing) === name)
    if (collision) throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The generated Vercel Daemon ${JSON.stringify(name)} collides with the existing vercel.json Daemon ${JSON.stringify(collision[0])}. Rename one before running vitehub prepare.` })
  }
  const next: Record<string, unknown> = { $schema: "https://openapi.vercel.sh/vercel.json", ...json }
  if (own.length || entries.length) next.daemons = Object.fromEntries([...own, ...entries])
  else delete next.daemons
  return next
}

function vercelDaemonFiles(projectRoot: string, daemons: readonly VercelDaemonInput[], buildArgs: readonly string[]): Record<string, string> {
  return {
    "vercel.json": `${JSON.stringify(nextVercelJson(projectRoot, daemons), null, 2)}\n`,
    [vercelDaemonDockerfile]: renderVercelDaemonDockerfile(daemons, buildCommands(projectRoot), buildArgs),
    [`${vercelDaemonDockerfile}.dockerignore`]: vercelDaemonDockerignore,
  }
}

/** Writes `vercel.json`, the Dockerfile, and its ignore file. Returns the paths that changed. */
export function prepareVercelDaemons(projectRoot: string, daemons: readonly VercelDaemonInput[], buildArgs: readonly string[] = []): string[] {
  const changed: string[] = []
  for (const [path, contents] of Object.entries(vercelDaemonFiles(projectRoot, daemons, buildArgs))) {
    const file = join(projectRoot, path)
    if (existsSync(file) && readFileSync(file, "utf8") === contents) continue
    writeFileSync(file, contents)
    changed.push(path)
  }
  return changed
}

/** The files that differ from what `vitehub prepare` writes: the `daemons` of `vercel.json` and the Dockerfile. */
export function staleVercelDaemonFiles(projectRoot: string, daemons: readonly VercelDaemonInput[], buildArgs: readonly string[] = []): string[] {
  const stale: string[] = []
  if (JSON.stringify(readVercelJson(projectRoot).daemons ?? {}) !== JSON.stringify(nextVercelJson(projectRoot, daemons).daemons ?? {})) stale.push("vercel.json")
  const dockerfile = join(projectRoot, vercelDaemonDockerfile)
  if (!existsSync(dockerfile) || readFileSync(dockerfile, "utf8") !== renderVercelDaemonDockerfile(daemons, buildCommands(projectRoot), buildArgs)) stale.push(vercelDaemonDockerfile)
  return stale
}
