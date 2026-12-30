import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "vite-plus"
import { expect, it, vi } from "vitest"

import { tempDir } from "./support/lifecycle.ts"

async function bundle(exports: string, entryPoint = "index", define?: Record<string, string>): Promise<string> {
  const scratch = fileURLToPath(new URL("../node_modules/.cache/", import.meta.url))
  await mkdir(scratch, { recursive: true })
  const root = await tempDir("runtime-tree-shaking-", scratch)
  const entry = join(root, "entry.ts")
  const runtime = fileURLToPath(new URL(`../dist/${entryPoint}.js`, import.meta.url))
  await writeFile(entry, `export { ${exports} } from ${JSON.stringify(runtime)}\n`)
  const result = await build({
    configFile: false,
    define,
    root,
    logLevel: "silent",
    build: { ssr: entry, write: false, minify: false },
    ssr: { noExternal: true },
  })
  const outputs = Array.isArray(result) ? result : [result]
  const chunks = outputs.flatMap(output => "output" in output ? output.output : [])
    .filter(output => output.type === "chunk")
  expect(chunks).toHaveLength(1)
  return chunks[0]!.code
}

it("removes unused authority descriptors and intrinsic captures from a built Runtime consumer", async () => {
  const code = await bundle("defineCapability")
  expect(code).not.toMatch(/\bcredentials\s*:/)
  expect(code).not.toMatch(/\bfilesystem\s*:/)
  expect(code).not.toMatch(/\b(?:captureWebAssemblyModule|captureFunctionToString|checkNativeFunctionToString|captureSharedBufferByteLength|captureOrdinaryBufferOperations|captureResponseChecks|prototypeGetter|prototypeMethod)\b/)
  expect(code).not.toMatch(/\b(?:WebAssembly|SharedArrayBuffer|ArrayBuffer|Blob|Response|getBuiltinModule)\b/)
  expect(code).not.toContain("Function.prototype.toString")
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`) as Pick<typeof import("../src/index.ts"), "defineCapability">
  expect(runtime.defineCapability("health", { status: "ready" })).toEqual({
    kind: "health", name: undefined, value: { status: "ready" },
  })
})

it("keeps used authority descriptors frozen in a built Runtime consumer", async () => {
  const code = await bundle("noExecutionAuthority, unknownExecutionAuthority, normalizeExecutionAuthority")
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`) as Pick<typeof import("../src/index.ts"), "noExecutionAuthority" | "unknownExecutionAuthority" | "normalizeExecutionAuthority">
  expect(runtime.noExecutionAuthority.network).toBe("none")
  expect(runtime.unknownExecutionAuthority.network).toBe("unknown")
  for (const authority of [runtime.noExecutionAuthority, runtime.unknownExecutionAuthority]) {
    expect(Object.isFrozen(authority)).toBe(true)
    expect(Object.isFrozen(authority.filesystem)).toBe(true)
    expect(runtime.normalizeExecutionAuthority(authority)).toBe(authority)
  }
  const normalized = runtime.normalizeExecutionAuthority({ ...runtime.noExecutionAuthority })
  expect(normalized).not.toBe(runtime.noExecutionAuthority)
  expect(runtime.normalizeExecutionAuthority(normalized)).toBe(normalized)
})

it("keeps host access free of Node builtins, so browser bundles can import the Runtime entry", async () => {
  const code = await bundle("detectHost, getHostBinding")
  expect(code).not.toMatch(/from\s*["']node:/)
})

it("embeds one copy of the Agent origins for the request policy and keeps the list private", async () => {
  const origin = "https://shop.example.com"
  const code = await bundle("configuredAppOrigin, configuredPublicOrigins", "internal/public-url", {
    __VITEHUB_PUBLIC_URL__: JSON.stringify({ agents: { firstAgent: origin, secondAgent: origin } }),
  })
  expect(code.match(/firstAgent/g)).toHaveLength(1)
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`) as typeof import("../src/internal/public-url.ts")
  using values = vi.spyOn(Object, "values")
  const appOrigin = runtime.configuredAppOrigin()
  expect(values).not.toHaveBeenCalled()
  expect(appOrigin).toBe(origin)
  runtime.configuredPublicOrigins().push("https://other.example.com")
  expect(runtime.configuredAppOrigin()).toBe(origin)
  expect(runtime.configuredPublicOrigins()).toEqual([origin])
})

it("indexes each built origin once and keeps the first origin for each host", async () => {
  const agents = { first: "https://shop.example.com", second: "http://shop.example.com", third: "https://shop.example.com:8443" }
  const code = await bundle("resolvePublicUrl", "index", {
    __VITEHUB_PUBLIC_URL__: JSON.stringify({ agents }),
  })
  const { resolvePublicUrl } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`) as Pick<typeof import("../src/index.ts"), "resolvePublicUrl">
  const resolve = (url: string) => resolvePublicUrl({ request: { url } })
  using host = vi.spyOn(URL.prototype, "host", "get")
  expect(resolve("http://shop.example.com/path")).toBe(agents.first)
  expect(resolve("http://shop.example.com:8443")).toBe(agents.third)
  host.mockClear()
  const results = [resolve("https://unknown.example.com"), resolve(agents.second), resolve(agents.third)]
  expect(host).toHaveBeenCalledTimes(3)
  expect(results).toEqual([undefined, agents.first, agents.third])
})
