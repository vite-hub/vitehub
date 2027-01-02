import virtualConfig, { blob as virtualBlob, hosting as virtualHosting } from "#vitehub/blob/config"

import { describe, expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"
import { blob, file, image } from "../src/index.ts"
import type { BlobOptions, BlobStorage, ReadonlyBlobStorage, BlobReference, BlobReferenceInput, BlobErrorCode, BlobObject, BlobPutOptions, BlobServeAnonymousAuthorize, BlobServeAuthorize, BlobServeRequest, BlobStoreConfig, ResolvedBlobModuleOptions } from "../src/types.ts"
import type { H3Event } from "h3"
import { hubBlob } from "../src/vite.ts"

describe("types", () => {
  it("narrows Blob store configs by driver", () => {
    const store = {
      base: ".vitehub/data/blob",
      driver: "fs",
    } satisfies BlobStoreConfig

    expectTypeOf(store.base).toEqualTypeOf<string>()
  })

  it("gives every driver the same object and page shape", async () => {
    expectTypeOf<BlobObject["etag"]>().toEqualTypeOf<string | undefined>()
    expectTypeOf<BlobObject["metadata"]>().toEqualTypeOf<Record<string, string>>()
    expectTypeOf<BlobObject["cacheControl"]>().toEqualTypeOf<string | undefined>()
    expectTypeOf<BlobPutOptions["metadata"]>().toEqualTypeOf<Record<string, string> | undefined>()
    expectTypeOf<BlobPutOptions["cacheControl"]>().toEqualTypeOf<string | undefined>()

    const [, page] = await blob.list()
    expectTypeOf(page!.items).toEqualTypeOf<BlobObject[]>()
    expectTypeOf(page!.folders).toEqualTypeOf<string[]>()
    expectTypeOf(page!.cursor).toEqualTypeOf<string | null>()
    expectTypeOf(blob.capabilities.metadata).toEqualTypeOf<boolean>()
    expectTypeOf(blob.capabilities.cacheControl).toEqualTypeOf<boolean>()
  })

  it("exposes the resolved module options shape", () => {
    const config = {
      store: {
        binding: "BLOB",
        driver: "cloudflare",
      },
    } satisfies ResolvedBlobModuleOptions

    expectTypeOf(config.store.binding).toEqualTypeOf<string>()
  })

  it("types blob options", () => {
    const options: BlobOptions = {
      driver: "fs",
    }

    expectTypeOf(options).toMatchTypeOf<BlobOptions>()
  })

  it("accepts static headers for generated serving routes", () => {
    const config = {
      driver: "fs",
      serve: {
        headers: {
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
        access: "public",
      },
    } satisfies BlobOptions

    expectTypeOf(config.serve.headers).toEqualTypeOf<{
      "Cache-Control": string
      "X-Content-Type-Options": string
    }>()
  })

  it("serves a request whose Request type comes from other declarations", () => {
    type ForeignRequest = Omit<Request, "cache"> & { cache?: Request["cache"] }
    expectTypeOf(blob.serve).toBeCallableWith({} as ForeignRequest, "avatars/1")
    expectTypeOf(blob.serve).toBeCallableWith(new Request("https://app.example/avatars/1"), "avatars/1")
  })

  it("requires the serve route to say who may read the files", () => {
    // @ts-expect-error `serve: true` made every object public. Choose `access: "public"` or `authorize: true`.
    const shorthand: BlobOptions = { driver: "fs", serve: true }
    // @ts-expect-error A serve route without `access` or `authorize` would be public.
    const implicit: BlobOptions = { driver: "fs", serve: { route: "/files" } }
    // @ts-expect-error A route is public or authorized, not both.
    const both: BlobOptions = { driver: "fs", serve: { authorize: true, access: "public" } }
    // @ts-expect-error `anonymous` applies to an authorized route only.
    const anonymousPublic: BlobOptions = { driver: "fs", serve: { anonymous: true, access: "public" } }
    // @ts-expect-error `authorize: false` reads as "deny". Set `access: "public"` for a public route.
    const authorizeFalse: BlobOptions = { driver: "fs", serve: { authorize: false } }
    // @ts-expect-error A serve route is public or authorized. Use `authorize: true` for private files.
    const privateRoute: BlobOptions = { driver: "fs", serve: { access: "private" } }
    expectTypeOf([shorthand, implicit, both, anonymousPublic, authorizeFalse, privateRoute]).toMatchTypeOf<BlobOptions[]>()
    // @ts-expect-error One object cannot be private on its own.
    const putOptions: BlobPutOptions = { access: "private" }
    expectTypeOf(putOptions).toMatchTypeOf<BlobPutOptions>()
  })

  it("accepts a boolean serve authorization and types the server module callback", () => {
    const config = {
      driver: "fs",
      serve: { authorize: true, route: "/photos" },
    } satisfies BlobOptions
    expectTypeOf(config).toMatchTypeOf<BlobOptions>()

    // @ts-expect-error Vite config cannot carry the callback. Export it from server/blob.ts.
    const callbackConfig: BlobOptions = { driver: "fs", serve: { authorize: () => true } }
    expectTypeOf(callbackConfig).toMatchTypeOf<BlobOptions>()

    const authorize: BlobServeAuthorize = ({ request, user }) =>
      new URL(request.url).pathname.startsWith(`/photos/${user.id}/`)
    expectTypeOf(authorize).parameter(0).toHaveProperty("session").toEqualTypeOf<Record<string, unknown>>()
    expectTypeOf(authorize).returns.toMatchTypeOf<boolean | Response | Promise<boolean | Response>>()

    const canRead = (event: H3Event, pathname: string) => event.context.params?._ === pathname
    const withEvent: BlobServeAuthorize = ({ event, user }) => canRead(event, `${user.id}/meal.jpg`)
    expectTypeOf(withEvent).parameter(0).toHaveProperty("event").toEqualTypeOf<H3Event>()
    const anonymous: BlobServeAnonymousAuthorize = ({ event }) => canRead(event, "public/meal.jpg")
    expectTypeOf(anonymous).toBeFunction()
  })

  it("types the anonymous serve callback with a nullable user", () => {
    const config = {
      driver: "fs",
      serve: { anonymous: true, authorize: true, route: "/f" },
    } satisfies BlobOptions
    expectTypeOf(config).toMatchTypeOf<BlobOptions>()

    // @ts-expect-error A signed-out caller has no user.
    const unchecked: BlobServeAnonymousAuthorize = ({ user }) => user.id === "u1"
    expectTypeOf(unchecked).toBeFunction()
    const authorize: BlobServeAnonymousAuthorize = ({ request, user }) =>
      new URL(request.url).pathname.startsWith("/f/public/") || (user !== null && new URL(request.url).pathname.startsWith(`/f/${user.id}/`))
    expectTypeOf(authorize).parameter(0).toHaveProperty("session").toEqualTypeOf<Record<string, unknown> | null>()
  })

  it("allows MinIO to resolve common Docker env defaults", () => {
    const options: BlobOptions = {
      driver: "minio",
    }

    expectTypeOf(options).toMatchTypeOf<BlobOptions>()
  })

  it("exposes the intended Blob runtime surface", () => {
    expectTypeOf(blob.get).returns.toEqualTypeOf<Promise<Result<Blob | null, BlobErrorCode>>>()
    expectTypeOf(blob.head).returns.toEqualTypeOf<Promise<Result<BlobObject | null, BlobErrorCode>>>()
    expectTypeOf(blob.list).toBeFunction()
    expectTypeOf(blob.put).toBeFunction()
    expectTypeOf(blob.serve).returns.toEqualTypeOf<Promise<Response>>()
    expectTypeOf(blob.serve).parameter(0).toEqualTypeOf<BlobServeRequest>()
    expectTypeOf(blob.sign("private/audio.mp3", { expiresIn: 900, method: "GET" })).toEqualTypeOf<Promise<Result<{
      headers: Record<string, string>
      method: "GET" | "PUT"
      url: string
    }, BlobErrorCode>>>()
    expectTypeOf(blob.sign("private/audio.mp3", {
      contentType: "audio/mpeg",
      createOnly: true,
      expiresIn: 900,
      method: "PUT",
    })).toMatchTypeOf<Promise<Result<{ url: string }, BlobErrorCode>>>()
  })

  it("narrows Blob results by the error element", async () => {
    const [error, value] = await blob.put("proof.txt", "value")
    if (error) {
      expectTypeOf(error.code).toEqualTypeOf<BlobErrorCode>()
      expectTypeOf(value).toEqualTypeOf<undefined>()
      return
    }
    expectTypeOf(error).toEqualTypeOf<undefined>()
    expectTypeOf(value.pathname).toEqualTypeOf<string>()
  })

  it("returns a vite plugin with runtime config access", () => {
    const plugin = hubBlob()
    expectTypeOf(plugin.api.getConfig().blob).toMatchTypeOf<false | ResolvedBlobModuleOptions>()
  })

  it("exposes the generated config import types", () => {
    expectTypeOf(virtualHosting).toMatchTypeOf<string | undefined>()
    expectTypeOf(virtualBlob).toMatchTypeOf<false | ResolvedBlobModuleOptions>()
    expectTypeOf(virtualConfig.blob).toMatchTypeOf<false | ResolvedBlobModuleOptions>()
  })

  it("types Blob reference schemas as Standard Schema and Standard JSON Schema", () => {
    interface StandardSchemaV1<Input = unknown, Output = Input> {
      readonly "~standard": {
        readonly version: 1
        readonly vendor: string
        readonly validate: (value: unknown) => { readonly value: Output, readonly issues?: undefined } | { readonly issues: ReadonlyArray<{ readonly message: string, readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }> } | Promise<unknown>
        readonly types?: { readonly input: Input, readonly output: Output } | undefined
      }
    }
    interface StandardJSONSchemaV1 {
      readonly "~standard": {
        readonly jsonSchema: {
          readonly input: (options: { readonly target: "draft-2020-12" | "draft-07" | "openapi-3.0" | ({} & string), readonly libraryOptions?: Record<string, unknown> | undefined }) => Record<string, unknown>
          readonly output: (options: { readonly target: "draft-2020-12" | "draft-07" | "openapi-3.0" | ({} & string), readonly libraryOptions?: Record<string, unknown> | undefined }) => Record<string, unknown>
        }
      }
    }
    type InferOutput<T extends StandardSchemaV1> = NonNullable<T["~standard"]["types"]>["output"]
    type InferInput<T extends StandardSchemaV1> = NonNullable<T["~standard"]["types"]>["input"]

    const cover = image({ store: "media", maxSize: "8MB" })
    expectTypeOf(cover).toMatchTypeOf<StandardSchemaV1<BlobReferenceInput, BlobReference>>()
    expectTypeOf(cover).toMatchTypeOf<StandardJSONSchemaV1>()
    expectTypeOf<InferOutput<typeof cover>>().toEqualTypeOf<BlobReference>()
    expectTypeOf<InferInput<ReturnType<typeof file>>>().toEqualTypeOf<BlobReferenceInput>()
    expectTypeOf<BlobObject>().toMatchTypeOf<BlobReferenceInput>()
    expectTypeOf<BlobReference>().toEqualTypeOf<{ pathname: string, contentType?: string, size?: number }>()

    // @ts-expect-error maxSize uses the same BlobSize values as ensureBlob().
    image({ maxSize: "5MB" })
  })
  it("returns a read-only handle without write methods", () => {
    const reader = blob.store("default", { mode: "read" })
    expectTypeOf(reader).toEqualTypeOf<ReadonlyBlobStorage>()
    expectTypeOf(blob.store("assets")).toEqualTypeOf<BlobStorage>()
    expectTypeOf(blob.store("assets", { mode: "write" })).toEqualTypeOf<BlobStorage>()
    expectTypeOf(reader.get).toEqualTypeOf<BlobStorage["get"]>()
    expectTypeOf(reader.head).toEqualTypeOf<BlobStorage["head"]>()
    expectTypeOf(reader.list).toEqualTypeOf<BlobStorage["list"]>()
    expectTypeOf(reader.serve).toEqualTypeOf<BlobStorage["serve"]>()
    expectTypeOf(reader.media.get).toEqualTypeOf<BlobStorage["media"]["get"]>()
    void reader.sign("report.pdf", { expiresIn: 60, method: "GET" })

    // @ts-expect-error A read-only handle has no put().
    void reader.put("report.pdf", "text")
    // @ts-expect-error A read-only handle has no delete().
    void reader.delete("report.pdf")
    // @ts-expect-error A read-only handle has no handleUpload().
    void reader.handleUpload
    // @ts-expect-error A read-only handle has no createMultipartUpload().
    void reader.createMultipartUpload
    // @ts-expect-error A read-only handle has no media.put().
    void reader.media.put
    // @ts-expect-error A read-only handle has no media.remove().
    void reader.media.remove
    // @ts-expect-error A read-only handle signs GET requests only.
    void reader.sign("report.pdf", { expiresIn: 60, method: "PUT" })
    // @ts-expect-error A read-only handle cannot select a writable store.
    void reader.store
    // @ts-expect-error mode is "read" or "write".
    void blob.store("default", { mode: "readonly" })
  })
})
