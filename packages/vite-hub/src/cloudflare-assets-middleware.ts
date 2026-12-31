/*
 * Owns the generated Nitro middleware that serves Cloudflare Workers static assets after
 * application middleware when `assets.run_worker_first` routes requests through the Worker first.
 * Callers rely on `resolveCloudflareRunWorkerFirst()` returning `runWorkerFirst: false` whenever Cloudflare's edge
 * already serves matching assets before the Worker runs, so production builds drop the middleware
 * and skip `ASSETS.fetch()` on dynamic requests. Leaves the project Wrangler config unchanged. For Markdown pages it adds missing Worker routing rules to the in-memory Nitro options.
 */
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { findNearestFile } from "pkg-types"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { isPlainObject as isRecord } from "@vite-hub/internal/object"

import type { RedirectsPolicy } from "./_internal/runtime/redirects.ts"
import { readProjectWranglerConfig } from "./cloudflare-custom-domain.ts"
import { cloudflareRedirectsAssets } from "./redirects-vite.ts"

export type CloudflareRunWorkerFirst = boolean | string[]

export interface CloudflareAssetsNitroOptions {
  baseURL?: string
  cloudflare?: unknown
  publicAssets?: Array<{ baseURL?: string, fallthrough?: boolean }>
  rootDir?: string
  viteHubMarkdownPages?: boolean
  preset?: string
}

function cloudflareRunWorkerFirstPattern(pattern: string): string {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
  return `/^${escaped.replaceAll("/", "\\/")}$/`
}

function normalizeCloudflareBasePrefix(baseURL: string | undefined): string {
  if (!baseURL || baseURL === "/") return ""
  const trimmed = baseURL.replace(/^\/+|\/+$/g, "")
  return trimmed ? `/${trimmed}` : ""
}

function readCloudflareRunWorkerFirst(value: unknown): CloudflareRunWorkerFirst | undefined {
  if (typeof value === "boolean") return value
  if (!Array.isArray(value)) return undefined
  const rules = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
  return rules.some(rule => !rule.startsWith("!")) ? rules : false
}

/** Resolves whether Cloudflare Workers routes static assets through the Worker first. */
export function resolveCloudflareRunWorkerFirst(
  nitroOptions: CloudflareAssetsNitroOptions,
  fallbackRootDir: string,
  redirectsPolicy: RedirectsPolicy | undefined,
) {
  const cloudflare = isRecord(nitroOptions.cloudflare) ? nitroOptions.cloudflare : undefined
  const wrangler = isRecord(cloudflare?.wrangler) ? cloudflare.wrangler : undefined
  const wranglerAssets = isRecord(wrangler?.assets) ? wrangler.assets : undefined
  const project = readProjectWranglerConfig(typeof nitroOptions.rootDir === "string" ? nitroOptions.rootDir : fallbackRootDir)
  const projectAssets = isRecord(project?.assets) ? project.assets : undefined
  const configured = { ...projectAssets, ...wranglerAssets }
  const workerPreset = /^cloudflare[-_](module|durable)$/.test(nitroOptions.preset ?? "")
  const markdown = workerPreset && nitroOptions.viteHubMarkdownPages
  const generated: Record<string, unknown> = redirectsPolicy || markdown
    ? cloudflareRedirectsAssets(redirectsPolicy, {
        baseURL: nitroOptions.baseURL ?? "/",
        publicAssets: nitroOptions.publicAssets ?? [],
      }, configured)
    : {}
  if (markdown && generated.run_worker_first !== undefined) {
    const target = cloudflare ?? {}
    const config = wrangler ?? {}
    config.assets = { ...wranglerAssets, run_worker_first: generated.run_worker_first }
    target.wrangler = config
    nitroOptions.cloudflare = target
  }
  const assets = { ...configured, ...generated }
  return {
    workerRulesOverride: workerPreset && Array.isArray(projectAssets?.run_worker_first) && Array.isArray(wranglerAssets?.run_worker_first)
      ? wranglerAssets.run_worker_first
      : undefined,
    runWorkerFirst: readCloudflareRunWorkerFirst(assets.run_worker_first) ?? false,
    htmlHandling: typeof assets.html_handling === "string" ? assets.html_handling : "auto-trailing-slash",
  }
}

/** Keeps inline routing rules after Nitro joins arrays and points Wrangler at the generated file. */
export async function finalizeCloudflareDeployment(rootDir: string, serverDir: string, workerRulesOverride?: unknown[]) {
  const config = await findNearestFile(["wrangler.json", "wrangler.jsonc", "wrangler.toml"], { startingFrom: rootDir }).catch(() => undefined)
  const generated = config && join(serverDir, "wrangler.json")
  if (!config || !generated || !existsSync(generated)) return
  if (workerRulesOverride) {
    const output: unknown = JSON.parse(await readFile(generated, "utf8"))
    if (isRecord(output) && isRecord(output.assets)) {
      output.assets.run_worker_first = workerRulesOverride
      await writeFile(generated, JSON.stringify(output, null, 2))
    }
  }
  const redirect = join(dirname(config), ".wrangler/deploy/config.json")
  await mkdir(dirname(redirect), { recursive: true })
  await writeFile(redirect, `${JSON.stringify({ configPath: relative(dirname(redirect), generated) })}\n`)
}

/** Writes the generated Cloudflare assets middleware scoped to `runWorkerFirst` rules. */
export async function writeCloudflareAssetsMiddleware(
  projectRoot: string,
  runWorkerFirst: CloudflareRunWorkerFirst = true,
  baseURL?: string,
  htmlHandling = "auto-trailing-slash",
): Promise<string> {
  const file = join(projectRoot, ".vitehub/nitro/cloudflare-assets.mjs")
  const internalPrefix = `${normalizeCloudflareBasePrefix(baseURL)}/_vitehub`
  const include: string[] = []
  const exclude: string[] = []
  if (Array.isArray(runWorkerFirst)) {
    for (const rule of runWorkerFirst) {
      if (rule.startsWith("!")) {
        const pattern = rule.slice(1)
        if (pattern) exclude.push(pattern)
      }
      else {
        include.push(rule)
      }
    }
  }
  const matchesAll = !Array.isArray(runWorkerFirst) || include.includes("/*")
  await writeFileIfChanged(
    file,
    [
      'import { defineHandler } from "nitro"',
      'import { hasAsset } from "#nitro/virtual/public-assets"',
      ...(!matchesAll ? [`const include = [${include.map(cloudflareRunWorkerFirstPattern).join(", ")}]`] : []),
      ...(exclude.length > 0 ? [`const exclude = [${exclude.map(cloudflareRunWorkerFirstPattern).join(", ")}]`] : []),
      "function requestPathname(url) {",
      '  const schemeEnd = url.indexOf("://")',
      "  const hostStart = schemeEnd === -1 ? 0 : schemeEnd + 3",
      '  const queryStart = url.indexOf("?", hostStart)',
      "  const end = queryStart === -1 ? url.length : queryStart",
      '  const pathStart = url.indexOf("/", hostStart)',
      '  return pathStart === -1 || pathStart >= end ? "/" : url.slice(pathStart, end)',
      "}",
      "export default defineHandler(async event => {",
      "  const request = event.req",
      '  if (request.method !== "GET" && request.method !== "HEAD") return',
      "  const pathname = requestPathname(request.url)",
      `  if (pathname === ${JSON.stringify(internalPrefix)} || pathname.startsWith(${JSON.stringify(`${internalPrefix}/`)})) return`,
      ...(!matchesAll ? ["  if (!include.some(pattern => pattern.test(pathname))) return"] : []),
      ...(exclude.length > 0 ? ["  if (exclude.some(pattern => pattern.test(pathname))) return"] : []),
      "  let id = pathname",
      '  if (id.includes("%")) {',
      "    try { id = decodeURIComponent(id) } catch { return }",
      "  }",
      ...(htmlHandling === "none" ? ["  if (!hasAsset(id)) return"] : [
        '  const path = id.endsWith("/") ? id.slice(0, -1) : id',
        '  const page = path.endsWith(".html") ? path.slice(0, -5) : path',
        '  if (!hasAsset(id) && !hasAsset(page + "/index.html") && !hasAsset(page + ".html") && !(page.endsWith("/index") && hasAsset(page.slice(0, -6) + ".html"))) return',
      ]),
      "  const assets = request.runtime?.cloudflare?.env.ASSETS",
      "  if (!assets) return",
      "  const response = await assets.fetch(request)",
      "  if (response.status !== 404) return response",
      "})",
      "",
    ].join("\n"),
  )
  return file
}
