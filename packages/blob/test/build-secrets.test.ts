import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { IncomingMessage } from "node:http"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { nitro } from "nitro/vite"
import { createBuilder } from "vite"
import { expect, it, onTestFinished } from "vitest"

import { hubBlob } from "../src/vite.ts"
import { stubEnv } from "./support/storage.ts"
import { tempRoot } from "./support/temp-root.ts"

import type { AddressInfo } from "node:net"
import type { BlobOptions } from "../src/types.ts"

const execFileAsync = promisify(execFile)
const workspaceRoot = resolve(import.meta.dirname, "../../..")

async function cacheRoot(prefix: string) {
  const cacheDir = join(workspaceRoot, ".cache")
  await mkdir(cacheDir, { recursive: true })
  return tempRoot(prefix, cacheDir)
}

async function xmlServer(body: string, onRequest: (request: IncomingMessage) => void) {
  const server = createServer((request, response) => {
    onRequest(request)
    response.setHeader("content-type", "application/xml")
    response.end(body)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => { server.closeAllConnections(); server.close() })
  return (server.address() as AddressInfo).port
}

async function buildNitroApp(root: string, blob: BlobOptions) {
  await mkdir(join(root, "server/routes"), { recursive: true })
  await symlink(join(workspaceRoot, "node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }))
  await writeFile(join(root, "index.html"), "<main>ok</main>\n")
  await writeFile(join(root, "server/routes/list.ts"), [
    "import { blob } from '@vite-hub/blob'",
    "export default async () => {",
    "  const [error, result] = await blob.list()",
    "  return error ? { error: String(error.cause?.message ?? error.message) } : { items: result.items.length }",
    "}",
  ].join("\n"))
  const builder = await createBuilder({
    logLevel: "silent",
    nitro: { preset: "node-middleware", serverDir: "server" },
    plugins: [hubBlob(blob), nitro()],
    root,
  } as Parameters<typeof createBuilder>[0])
  await builder.buildApp()
}

async function filesContaining(directory: string, values: string[]) {
  const hits: string[] = []
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    const text = await readFile(file, "utf8")
    for (const value of values) if (text.includes(value)) hits.push(`${file.slice(directory.length + 1)}: ${value}`)
  }
  return hits
}

async function requestBuiltApp(root: string, env: Record<string, string>) {
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", `
    import { createServer } from "node:http"
    import { middleware } from "./.output/server/index.mjs"
    const server = createServer(middleware)
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    try {
      const response = await fetch("http://127.0.0.1:" + server.address().port + "/list", { signal: AbortSignal.timeout(10000) })
      console.log(await response.text())
    }
    finally {
      server.closeAllConnections()
      server.close()
    }
  `], { cwd: root, env: { PATH: process.env.PATH, ...env }, timeout: 20_000 })
  return stdout.trim()
}

it("keeps S3 credentials from env out of the server bundle and reads them at runtime", async () => {
  const accessKeyId = `TESTKEY${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`
  const secretAccessKey = `test-secret-${randomUUID()}`
  const authorizations: string[] = []
  const port = await xmlServer(
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><Name>assets</Name><KeyCount>0</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated></ListBucketResult>",
    request => authorizations.push(String(request.headers.authorization)),
  )
  const root = await cacheRoot("blob-build-secrets-")
  const env = { VITEHUB_TEST_S3_KEY: accessKeyId, VITEHUB_TEST_S3_SECRET: secretAccessKey }
  stubEnv(env)

  await buildNitroApp(root, {
    bucket: "assets",
    credentials: { accessKeyId: process.env.VITEHUB_TEST_S3_KEY!, secretAccessKey: process.env.VITEHUB_TEST_S3_SECRET! },
    driver: "s3",
    endpoint: `http://127.0.0.1:${port}`,
    forcePathStyle: true,
    region: "us-east-1",
  })

  expect(await filesContaining(join(root, ".output"), [accessKeyId, secretAccessKey])).toEqual([])
  expect(await filesContaining(join(root, ".vitehub"), [accessKeyId, secretAccessKey])).toEqual([])

  expect(await requestBuiltApp(root, env)).toBe(JSON.stringify({ items: 0 }))
  expect(authorizations).toEqual([expect.stringContaining(`Credential=${accessKeyId}/`)])

  expect(await requestBuiltApp(root, {})).toContain("Missing runtime environment variable `VITEHUB_TEST_S3_KEY`")
}, 120_000)

it("fails the build when a store has a literal credential", async () => {
  const root = await cacheRoot("blob-build-literal-")

  await expect(buildNitroApp(root, {
    bucket: "assets",
    credentials: { accessKeyId: "TESTLITERALKEY", secretAccessKey: "test-literal-secret" },
    driver: "s3",
  })).rejects.toMatchObject({ code: "BLOB_C0019" })
}, 60_000)

it("keeps an Azure endpoint with a SAS query out of the server bundle and reads it at runtime", async () => {
  const signature = `test-signature-${randomUUID()}`
  const requests: string[] = []
  const port = await xmlServer(
    "<?xml version=\"1.0\" encoding=\"utf-8\"?><EnumerationResults ContainerName=\"assets\"><Blobs /><NextMarker /></EnumerationResults>",
    request => requests.push(String(request.url)),
  )
  const root = await cacheRoot("blob-build-azure-")
  const env = { VITEHUB_TEST_AZURE_ENDPOINT: `http://127.0.0.1:${port}/acct?sv=2024-01-01&sig=${signature}` }
  stubEnv(env)

  await buildNitroApp(root, { accountName: "acct", container: "assets", driver: "azure", endpoint: process.env.VITEHUB_TEST_AZURE_ENDPOINT! })

  expect(await filesContaining(join(root, ".output"), [signature])).toEqual([])
  expect(await filesContaining(join(root, ".vitehub"), [signature])).toEqual([])

  await requestBuiltApp(root, env)
  expect(requests).toEqual([expect.stringContaining(`sig=${signature}`)])
}, 120_000)
