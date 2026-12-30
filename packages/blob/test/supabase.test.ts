import { once } from "node:events"
import { createServer } from "node:http"
import { text } from "node:stream/consumers"
import { describe, expect, it } from "vitest"

import { normalizeBlobOptions, resolveRuntimeBlobSecrets } from "../src/config.ts"
import { blobDeploymentEnv } from "../src/deployment-env.ts"
import { createDriver } from "../src/drivers/s3.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { AddressInfo } from "node:net"

const store = { driver: "supabase", bucket: "uploads" } as const
const env = { SUPABASE_URL: "https://myproject.supabase.co", SUPABASE_S3_REGION: "eu-west-1" }
const credentials = { SUPABASE_S3_ACCESS_KEY_ID: "test-key", SUPABASE_S3_SECRET_ACCESS_KEY: "test-secret" }

describe("Supabase Storage", () => {
  it("uses the project on any host and only reads the S3 keys at runtime", () => {
    const config = normalizeBlobOptions(store, { env: { ...env, ...credentials }, hosting: "vercel" })!
    expect(JSON.stringify(config)).not.toContain("test-")
    expect(blobDeploymentEnv(config, { host: "vercel" }).map(entry => entry.names)).toEqual([["SUPABASE_S3_ACCESS_KEY_ID"], ["SUPABASE_S3_SECRET_ACCESS_KEY"]])
    expect(() => resolveRuntimeBlobSecrets(config.store, {})).toThrow("SUPABASE_S3_ACCESS_KEY_ID")
    expect(resolveRuntimeBlobSecrets(config.store, credentials)).toMatchObject({
      credentials: { accessKeyId: "test-key", secretAccessKey: "test-secret" },
      driver: "s3",
      endpoint: "https://myproject.storage.supabase.co/storage/v1/s3",
      forcePathStyle: true,
      region: "eu-west-1",
    })
  })

  it("keeps both key references when another URL also needs masking", () => {
    const publicBaseUrl = "https://cdn.example.com/assets?token=private"
    const config = normalizeBlobOptions({ ...store, publicBaseUrl }, { env: { ...env, CDN_URL: publicBaseUrl } })!
    expect(JSON.stringify(config)).not.toContain("token=private")
    expect(resolveRuntimeBlobSecrets(config.store, { ...credentials, CDN_URL: publicBaseUrl })).toMatchObject({
      credentials: { accessKeyId: "test-key", secretAccessKey: "test-secret" },
      publicBaseUrl,
    })
  })

  it("accepts the local Supabase endpoint for a named store", () => {
    const endpoint = "http://127.0.0.1:54321/storage/v1/s3"
    const config = normalizeBlobOptions({ stores: { default: { driver: "fs" }, media: { ...store, endpoint, region: "local" } } }, { env: {} })
    expect(config?.stores?.media).toMatchObject({ driver: "s3", endpoint, region: "local" })
  })

  it("requires the Supabase endpoint and signing region before it can build", () => {
    expect(() => normalizeBlobOptions({ ...store, bucket: " " }, { env })).toThrow("bucket")
    expect(() => normalizeBlobOptions({ ...store, endpoint: "myproject.supabase.co" }, { env })).toThrow("SUPABASE_S3_ENDPOINT")
    expect(() => normalizeBlobOptions(store, { env: {} })).toThrow("SUPABASE_S3_ENDPOINT")
    expect(() => normalizeBlobOptions(store, { env: { SUPABASE_URL: env.SUPABASE_URL } })).toThrow("SUPABASE_S3_REGION")
  })

  it("writes and reads a private object through the Storage S3 endpoint", async () => {
    const requests: string[] = []
    let content = ""
    const server = createServer(async (request, response) => {
      if (request.headers.authorization?.includes("Credential=test-key/")) requests.push(`${request.method} ${request.url?.split("?")[0]}`)
      if (request.method === "PUT") content = await text(request)
      response.setHeader("ETag", '"test"')
      response.end(request.method === "GET" ? content : undefined)
    }).listen(0, "127.0.0.1")
    try {
      await once(server, "listening")
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing local endpoint")
      const endpoint = `http://127.0.0.1:${address.port}/storage/v1/s3`
      const config = normalizeBlobOptions({ ...store, endpoint }, { env })!
      const resolved = resolveRuntimeBlobSecrets(config.store, credentials)
      if (resolved.driver !== "s3") throw new Error("Expected an S3 store")
      const storage = createBlobStorage(createDriver(resolved))
      const [writeError] = await storage.put("notes/one.txt", "hello")
      expect(writeError).toBeUndefined()
      const [readError, file] = await storage.get("notes/one.txt")
      expect(readError).toBeUndefined()
      expect(await file?.text()).toBe("hello")
      expect(requests).toContain("PUT /storage/v1/s3/uploads/notes/one.txt")
      expect(requests).toContain("GET /storage/v1/s3/uploads/notes/one.txt")
    }
    finally {
      server.close()
    }
  })

  it("binds the size and create-only of a signed PUT, and refuses what Supabase Storage ignores", async () => {
    const resolved = resolveRuntimeBlobSecrets(normalizeBlobOptions(store, { env })!.store, credentials)
    if (resolved.driver !== "s3") throw new Error("Expected an S3 store")
    const storage = createBlobStorage(createDriver(resolved))
    const [error, signed] = await storage.sign("images/avatar.png", { contentLength: 5, contentType: "image/png", createOnly: true, expiresIn: 60, method: "PUT" })
    expect(error).toBeUndefined()
    expect(signed!.headers).toEqual({ "Content-Type": "image/png", "If-None-Match": "*" })
    expect(new URL(signed!.url).searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host;if-none-match")
    const [sizeError] = await storage.sign("images/avatar.png", { expiresIn: 60, maxSize: "1MB", method: "PUT" })
    expect(sizeError?.message).toContain("contentLength")
    const [matchError] = await storage.put("images/avatar.png", "new", { ifMatch: "etag" })
    expect(matchError?.message).toContain("If-Match")
  })

  it("creates an object once", async () => {
    let condition: string | undefined
    const server = createServer(async (request, response) => {
      await text(request)
      condition = request.headers["if-none-match"]
      response.statusCode = 412
      response.end("<Error><Code>PreconditionFailed</Code></Error>")
    }).listen(0, "127.0.0.1")
    try {
      await once(server, "listening")
      const { port } = server.address() as AddressInfo
      const resolved = resolveRuntimeBlobSecrets(normalizeBlobOptions({ ...store, endpoint: `http://127.0.0.1:${port}/storage/v1/s3` }, { env })!.store, credentials)
      if (resolved.driver !== "s3") throw new Error("Expected an S3 store")
      const [error] = await createBlobStorage(createDriver(resolved)).put("once.txt", "hello", { overwrite: false })
      expect(condition).toBe("*")
      expect(error?.code).toBe("BLOB_CONFLICT")
    }
    finally {
      server.close()
    }
  })

  it.each(["GET", "PUT"] as const)("signs a %s for the bucket under the Storage API path", async (method) => {
    const config = normalizeBlobOptions(store, { env })!
    const resolved = resolveRuntimeBlobSecrets(config.store, credentials)
    if (resolved.driver !== "s3") throw new Error("Expected an S3 store")
    const [error, signed] = await createBlobStorage(createDriver(resolved)).sign("images/avatar.png", { method, expiresIn: 60 })
    expect(error).toBeUndefined()
    const url = new URL(signed!.url)
    expect(url.host).toBe("myproject.storage.supabase.co")
    expect(url.pathname).toBe("/storage/v1/s3/uploads/images/avatar.png")
    expect(url.searchParams.get("X-Amz-Credential")).toContain("/eu-west-1/s3/")
    expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy()
  })
})
