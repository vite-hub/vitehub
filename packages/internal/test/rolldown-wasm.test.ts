import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { expect, it } from "vitest"

import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { tempProject } from "./support/temp.ts"

const emptyWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00])

it("bundles a WebAssembly module import as its bytes", async () => {
  const dir = await tempProject("vitehub-internal-rolldown-wasm-", {
    "empty.wasm": emptyWasm,
    "entry.mjs": 'export { default } from "./empty.wasm?module"\n',
  })
  const outfile = join(dir, "bundle.mjs")

  await bundleEsmEntry(join(dir, "entry.mjs"), outfile, { format: "esm", platform: "node" })

  const { default: bytes } = await import(pathToFileURL(outfile).href) as { default: unknown }
  expect(bytes).toBeInstanceOf(Uint8Array)
  await expect(WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>)).resolves.toBeInstanceOf(WebAssembly.Module)
})

it("keeps a WebAssembly module import next to a bundle for other targets", async () => {
  const dir = await tempProject("vitehub-internal-rolldown-wasm-", {
    "empty.wasm": emptyWasm,
    "entry.mjs": 'export const load = () => import("./empty.wasm?module")\n',
  })
  const outfile = join(dir, "out/bundle.mjs")

  await bundleEsmEntry(join(dir, "entry.mjs"), outfile, { format: "esm", platform: "neutral" })

  const [file] = (await readdir(join(dir, "out"))).filter(name => name.endsWith(".wasm"))
  expect(file).toMatch(/^empty-[\da-f]{8}\.wasm$/)
  expect(await readFile(outfile, "utf8")).toContain(`import("./${file}")`)
})

it("copies a plain Worker WebAssembly import and also loads the same file as raw text", async () => {
  const wasm = Buffer.from("\0asm\x01\0\0\0\0\x09\x08raw-test")
  const dir = await tempProject("vitehub-internal-rolldown-wasm-", {
    "empty.wasm": wasm,
    "entry.mjs": 'export { default } from "./empty.wasm"\nexport { default as raw } from "./empty.wasm?raw"\n',
  })
  const outfile = join(dir, "out/bundle.mjs")

  await bundleEsmEntry(join(dir, "entry.mjs"), outfile, { conditions: ["workerd", "worker", "browser", "default"], format: "esm", platform: "neutral" })

  const [file] = (await readdir(join(dir, "out"))).filter(name => name.endsWith(".wasm"))
  expect(file).toMatch(/^empty-[\da-f]{8}\.wasm$/)
  const code = await readFile(outfile, "utf8")
  expect(code).toMatch(new RegExp(`from\\s*"\\./${file}"`))
  expect(code).toContain("raw-test")
  expect(await readFile(join(dir, "out", file))).toEqual(wasm)
})

it("lets a caught missing WebAssembly import fall back at runtime", async () => {
  const dir = await tempProject("vitehub-internal-rolldown-wasm-", {
    "entry.mjs": 'export const load = () => import("./missing.wasm").catch(() => "fallback")\n',
  })
  const outfile = join(dir, "out/bundle.mjs")

  await bundleEsmEntry(join(dir, "entry.mjs"), outfile, { platform: "neutral" })

  const { load } = await import(pathToFileURL(outfile).href) as { load: () => Promise<unknown> }
  await expect(load()).resolves.toBe("fallback")
})

it("preserves caller resolutions that do not point to local WebAssembly files", async () => {
  const dir = await tempProject("vitehub-internal-rolldown-wasm-", {
    "fallback.mjs": 'export default "js-fallback"\n',
    "entry.mjs": 'export { default as external } from "./external.wasm"\nexport { default as fallback } from "./alias.wasm"\n',
  })
  const outfile = join(dir, "out/bundle.mjs")
  const fallback = join(dir, "fallback.mjs")

  await bundleEsmEntry(join(dir, "entry.mjs"), outfile, {
    platform: "neutral",
    plugins: [{
      name: "wasm-resolutions",
      resolveId(source) {
        if (source === "./external.wasm") return { id: source, external: true }
        if (source === "./alias.wasm") return fallback
      },
    }],
  })

  expect(await readdir(join(dir, "out"))).toEqual(["bundle.mjs"])
  const code = await readFile(outfile, "utf8")
  expect(code).toContain('from "./external.wasm"')
  expect(code).toContain('"js-fallback"')
})
