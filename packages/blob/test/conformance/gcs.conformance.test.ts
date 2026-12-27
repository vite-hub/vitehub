import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { buffer } from "node:stream/consumers"

import { beforeAll, describe, expect, it, vi } from "vitest"

import { gcsCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/gcs.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { fakeGcs } from "../fixtures/keyless-providers.ts"
import { ok } from "../support/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

import type { BlobStorage } from "../../src/types.ts"

describe("GCS with a service account key", () => {
  const gcs = fakeGcs("media")
  let storage: BlobStorage
  let afterRead: (() => void) | undefined

  const openBucket = (bucket: string) => createBlobStorage(createDriver({
    bucket,
    credentials: {
      client_email: "signer@project.iam.gserviceaccount.com",
      private_key: readFileSync(new URL("../fixtures/gcs-service-account-key.pem", import.meta.url), "utf8"),
    },
    driver: "gcs",
    projectId: "project",
  }), "default", { images: false })

  beforeAll(async () => {
    const server = createServer(async (request, response) => {
      const url = new URL(request.url!.replace(/^\/b\//, "/storage/v1/b/"), "https://storage.googleapis.com")
      const body = request.method === "GET" ? undefined : new Uint8Array(await buffer(request))
      const answer = await gcs.handle(new Request(url, { body, headers: Object.entries(request.headersDistinct).map(([name, values]) => [name, values!.join(", ")]), method: request.method }))
      if (request.method === "GET") afterRead?.()
      response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(new Uint8Array(await answer.arrayBuffer()))
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("The fake server has no port.")
    vi.stubEnv("STORAGE_EMULATOR_HOST", `http://127.0.0.1:${address.port}`)
    storage = openBucket("media")
    return () => {
      vi.unstubAllEnvs()
      server.closeAllConnections()
      server.close()
    }
  })

  defineBlobConformance(gcsCapabilities, () => storage)
  defineBlobRoundTrips(gcsCapabilities, () => storage, { signedLinksReachable: false })

  it("keeps a write that lands between the ETag check and the replacement", async () => {
    const first = ok(await storage.put("race.txt", "first"))
    afterRead = () => {
      afterRead = undefined
      gcs.table.put("race.txt", new TextEncoder().encode("other"), { contentType: "text/plain", metadata: {} })
    }
    expect((await storage.put("race.txt", "stale", { ifMatch: first.etag }))[0]?.code).toBe("BLOB_CONFLICT")
    expect(afterRead).toBeUndefined()
    expect(await ok(await storage.get("race.txt"))?.text()).toBe("other")
  })

  it("keeps a metadata change that lands between the ETag check and the replacement", async () => {
    const first = ok(await storage.put("race-metadata.txt", "first"))
    afterRead = () => {
      afterRead = undefined
      gcs.table.objects.get("race-metadata.txt")!.metageneration++
    }
    expect((await storage.put("race-metadata.txt", "stale", { ifMatch: first.etag }))[0]?.code).toBe("BLOB_CONFLICT")
    expect(afterRead).toBeUndefined()
  })

  it("reports a conflict for a missing object whose path mentions a missing bucket", async () => {
    expect((await storage.put("bucket does not exist.txt", "body", { ifMatch: "etag-1" }))[0]?.code).toBe("BLOB_CONFLICT")
  })

  it("does not report a missing bucket as a conflict", async () => {
    const [error] = await openBucket("typo").put("a.txt", "body", { ifMatch: "etag-1" })
    expect(error).toBeTruthy()
    expect(error?.code).not.toBe("BLOB_CONFLICT")
  })
})
