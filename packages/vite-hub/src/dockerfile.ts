import { existsSync } from "node:fs"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join, posix } from "node:path"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { shellArgument } from "@vite-hub/internal/shell-quote"
import { formatDiagnostic } from "nostics"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { systemdStopTimeoutSeconds } from "./systemd.ts"

/** The build machine. Its OS, CPU, and C library family do not establish native ABI compatibility. */
export interface BuildPlatform {
  arch: string
  libc: "glibc" | "musl" | undefined
  nodeVersion: string
  os: string
}

/** The Dockerfile settings of a build, from `vitehub()`. */
export interface DockerfileBuild {
  /** The server starts through the compile cache entry, so the image makes its folder writable for the `node` user. */
  compileCache?: boolean
  /** An absolute `dataDir` from `vitehub()`. */
  dataDir?: string
  drainMs: number
  healthRoute?: string
  /** The deployment name. */
  name: string
  /** Sandbox Tasks start Docker containers, so the image needs the Docker CLI and a daemon. */
  dockerSandbox?: boolean
}

export interface Dockerfile {
  compileCache?: boolean
  /** `node:<major>-slim`, or `-alpine` when native packages need musl. */
  baseImage: string
  /** Persistence targets in the container. */
  dataDirs: string[]
  drainMs: number
  /** The image has the Docker CLI, and the usage comment mounts the host daemon socket for Sandbox Tasks. */
  dockerSandbox?: boolean
  /** The health route, when `health` is on. */
  healthRoute?: string
  /** The image name in the usage comment. */
  imageName: string
  hasNativePackages: boolean
  /** `linux/<arch>` when the output has native packages, so the image runs them on the CPU they were built for. */
  platform?: string
}

const appDir = "/app"
const dockerCliImage = "docker:29-cli"
const dockerSocketMount = "-v /var/run/docker.sock:/var/run/docker.sock --group-add $(stat -c %g /var/run/docker.sock)"
const compileCacheDir = `${appDir}/.output/server/.compile-cache`
const defaultDataDir = `${appDir}/.vitehub`
const dockerArch: Record<string, string> = { arm: "arm/v7", arm64: "arm64", ppc64: "ppc64le", s390x: "s390x", x64: "amd64" }

export function currentBuildPlatform(): BuildPlatform {
  const header = process.platform === "linux" ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header : undefined
  return {
    arch: process.arch,
    libc: process.platform === "linux" ? header?.glibcVersionRuntime ? "glibc" : "musl" : undefined,
    nodeVersion: process.versions.node,
    os: process.platform,
  }
}

/**
 * The packages in the server output that hold code for one OS or CPU: a package.json with `os` or `cpu`, as napi-rs
 * and esbuild binaries have, or a compiled `.node` addon.
 */
export async function findNativePackages(serverDir: string): Promise<string[]> {
  const root = join(serverDir, "node_modules")
  if (!existsSync(root)) return []
  const packages = new Set<string>()
  const scanLimit = 32

  async function scanNodeModules(nmDir: string): Promise<void> {
    const entries = await readdir(nmDir, { withFileTypes: true }).catch(() => [])
    const pkgDirs: Array<{ dir: string, name: string }> = []
    const scopes: Array<{ dir: string, scope: string }> = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith("@")) scopes.push({ dir: join(nmDir, entry.name), scope: entry.name })
      else pkgDirs.push({ dir: join(nmDir, entry.name), name: entry.name })
    }
    if (scopes.length) {
      const scopedLists = await mapWithLimit(scopes, scanLimit, async ({ dir, scope }) => {
        const children = await readdir(dir, { withFileTypes: true }).catch(() => [])
        return children.filter(child => child.isDirectory()).map(child => ({ dir: join(dir, child.name), name: `${scope}/${child.name}` }))
      })
      for (const list of scopedLists) pkgDirs.push(...list)
    }
    await mapWithLimit(pkgDirs, scanLimit, async ({ dir, name }) => {
      if (name === ".pnpm") {
        const storeEntries = await readdir(dir, { withFileTypes: true }).catch(() => [])
        await mapWithLimit(storeEntries.filter(entry => entry.isDirectory()), scanLimit, async (entry) => {
          const nested = join(dir, entry.name, "node_modules")
          if (existsSync(nested)) await scanNodeModules(nested)
        })
        return
      }
      const children = await readdir(dir, { withFileTypes: true }).catch(() => [])
      let hasManifest = false
      let hasNestedNodeModules = false
      const subDirs: string[] = []
      for (const child of children) {
        if (child.isDirectory()) {
          if (child.name === "node_modules") hasNestedNodeModules = true
          else subDirs.push(join(dir, child.name))
        }
        else if (child.name === "package.json") hasManifest = true
        else if (child.name.endsWith(".node")) packages.add(name)
      }
      if (hasManifest && !packages.has(name)) {
        try {
          const manifest: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"))
          if (manifest && typeof manifest === "object" && ("os" in manifest || "cpu" in manifest)) packages.add(name)
        }
        catch {
          // Skip unreadable or malformed manifests so one bad dependency does not abort detection.
        }
      }
      const tasks: Array<Promise<void>> = []
      if (hasNestedNodeModules) tasks.push(scanNodeModules(join(dir, "node_modules")))
      if (!packages.has(name) && subDirs.length) {
        tasks.push((async () => {
          const queue = [...subDirs]
          while (queue.length && !packages.has(name)) {
            const subDir = queue.pop()!
            const subEntries = await readdir(subDir, { withFileTypes: true }).catch(() => [])
            for (const subEntry of subEntries) {
              if (subEntry.isDirectory()) {
                if (subEntry.name === "node_modules") await scanNodeModules(join(subDir, "node_modules"))
                else queue.push(join(subDir, subEntry.name))
              }
              else if (subEntry.name.endsWith(".node")) {
                packages.add(name)
                break
              }
            }
          }
        })())
      }
      if (tasks.length) await Promise.all(tasks)
    })
  }

  await scanNodeModules(root)
  return [...packages].sort()
}

function imageName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "") || "app"
}

export function resolveDockerfile(options: DockerfileBuild & { nativePackages: readonly string[], platform: BuildPlatform }): Dockerfile {
  const { platform } = options
  const native = options.nativePackages.length > 0 && platform.os === "linux"
  const major = platform.nodeVersion.split(".")[0]
  const arch = native ? dockerArch[platform.arch] : undefined
  const dataDir = posix.normalize(options.dataDir ?? defaultDataDir).replace(/\/$/, "") || "/"
  const coversDefault = dataDir === defaultDataDir || defaultDataDir.startsWith(dataDir === "/" ? dataDir : `${dataDir}/`)
  return {
    ...(options.compileCache ? { compileCache: true } : {}),
    baseImage: `node:${major}-${native && platform.libc === "musl" ? "alpine" : "slim"}`,
    dataDirs: coversDefault ? [dataDir] : [defaultDataDir, dataDir],
    drainMs: options.drainMs,
    ...(options.dockerSandbox ? { dockerSandbox: true } : {}),
    ...(options.healthRoute ? { healthRoute: options.healthRoute } : {}),
    hasNativePackages: options.nativePackages.length > 0,
    imageName: imageName(options.name),
    ...(arch ? { platform: `linux/${arch}` } : {}),
  }
}

export function renderDockerfile(dockerfile: Dockerfile): string {
  const stopTimeout = systemdStopTimeoutSeconds(dockerfile.drainMs)
  const volumes = dockerfile.dataDirs.map((dir, index) => `-v ${shellArgument(`${dockerfile.imageName}${index === 0 ? "" : "-custom"}-data:${dir}`)}`).join(" ")
  const health = dockerfile.healthRoute
    ? [
        "const { NITRO_HOST, NITRO_PORT, HOST, PORT } = process.env",
        "const host = NITRO_HOST || HOST || '0.0.0.0'",
        "const address = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '[::1]' : host.includes(':') ? '[' + host + ']' : host",
        "const port = Number.parseInt(NITRO_PORT ?? PORT ?? '')",
        `fetch('http://' + address + ':' + (Number.isNaN(port) ? 3000 : port) + ${JSON.stringify(dockerfile.healthRoute)}).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))`,
      ].join("; ")
    : undefined
  const lines = [
    ...(dockerfile.platform ? ["# check=skip=FromPlatformFlagConstDisallowed"] : []),
    "# Generated by ViteHub. The next build replaces this file. Build the image from the build output and run it:",
    `#   docker build -t ${dockerfile.imageName} .output`,
    ...(volumes.includes("\n") || volumes.includes("\r")
      ? ["# Mount a named volume at each path listed in VOLUME."]
      : [`#   docker run --init --stop-timeout ${stopTimeout} -p 3000:3000 --env-file .env ${volumes}${dockerfile.dockerSandbox ? ` ${dockerSocketMount}` : ""} ${dockerfile.imageName}`]),
    ...(dockerfile.dockerSandbox ? [
      "# Sandbox Tasks start Docker containers. The socket mount lets the app use the host daemon, which gives it root",
      "# access to the host. To use another daemon, remove the mount and set DOCKER_HOST=tcp://sandbox-host:2376 with",
      "# DOCKER_TLS_VERIFY=1 and DOCKER_CERT_PATH set to a mounted folder with the client certificates. The image has no ssh client.",
    ] : []),
    `# --init reaps child processes. The build-time default stop timeout is ${stopTimeout} seconds.`,
    "# If VITEHUB_SHUTDOWN_DRAIN_MS is set at runtime, use --stop-timeout = ceil(budget in seconds) + 30.",
    ...(dockerfile.platform ? ["# The output has native packages for this CPU, so the image uses the same platform."] : []),
    ...(dockerfile.hasNativePackages ? [
      `# Native ABI compatibility is not inferred. Build the app in ${dockerfile.baseImage} for the target CPU, or use a compatible Linux Node base for both steps.`,
      "# To use the same exact base as the app build, pass --build-arg VITEHUB_NODE_IMAGE=<image-or-digest> to docker build.",
      `ARG VITEHUB_NODE_IMAGE=${dockerfile.baseImage}`,
    ] : []),
    `FROM ${dockerfile.platform ? `--platform=${dockerfile.platform} ` : ""}${dockerfile.hasNativePackages ? "${VITEHUB_NODE_IMAGE}" : dockerfile.baseImage}`,
    `WORKDIR ${appDir}`,
    ...(dockerfile.dockerSandbox ? [`COPY --from=${dockerCliImage} /usr/local/bin/docker /usr/local/bin/docker`] : []),
    "COPY . .output/",
    `RUN ${JSON.stringify(["install", "-d", "-o", "node", "-g", "node", ...new Set([appDir, ...dockerfile.dataDirs, ...dockerfile.compileCache ? [compileCacheDir] : []])])}`,
    "USER node",
    "ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000",
    "EXPOSE 3000",
    `VOLUME ${JSON.stringify(dockerfile.dataDirs)}`,
    "STOPSIGNAL SIGTERM",
    ...(health ? [
      "# This probe uses HTTP over TCP. For TLS or a Unix socket, use --no-healthcheck or replace the probe.",
      `HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ${JSON.stringify(["node", "-e", health])}`,
    ] : []),
    `CMD ${JSON.stringify(["node", ".output/server/index.mjs"])}`,
    "",
  ]
  return lines.join("\n")
}

/** Writes `Dockerfile` into the build output. It warns when the output has native packages that a Linux image cannot load. */
export async function writeDockerfile(build: DockerfileBuild, output: { logger: { warn(message: string): void }, outputDir: string, serverDir: string }): Promise<string> {
  const platform = currentBuildPlatform()
  const nativePackages = await findNativePackages(output.serverDir)
  if (nativePackages.length && platform.os !== "linux") {
    output.logger.warn(formatDiagnostic(viteHubErrorDiagnostics.VITE_HUB_DOCKERFILE_NATIVE_PACKAGES_NOT_LINUX({ os: platform.os, packages: nativePackages.join(", ") })))
  }
  const file = join(output.outputDir, "Dockerfile")
  await writeFile(file, renderDockerfile(resolveDockerfile({ ...build, nativePackages, platform })), "utf8")
  return file
}
