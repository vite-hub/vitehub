import { Buffer } from "node:buffer"

import { CRC32C } from "@google-cloud/storage"

export const LEAKED_BODY = "provider-body-with-secret"

interface StoredObject {
  body: Uint8Array
  cacheControl?: string
  contentType: string
  generation: number
  metadata: Record<string, string>
  metageneration: number
  updated: Date
}

type Handler = (request: Request) => Promise<Response>

class ObjectTable {
  objects = new Map<string, StoredObject>()
  generation = 0

  put(key: string, body: Uint8Array, fields: Omit<StoredObject, "body" | "generation" | "metageneration" | "updated">): StoredObject {
    const object = { ...fields, body, generation: ++this.generation, metageneration: 1, updated: new Date() }
    this.objects.set(key, object)
    return object
  }

  list(url: URL, names: { after: string, delimiter: string, limit: string, prefix: string }) {
    const prefix = url.searchParams.get(names.prefix) ?? ""
    const delimiter = url.searchParams.get(names.delimiter)
    const limit = Number(url.searchParams.get(names.limit) ?? 1000)
    const after = url.searchParams.get(names.after) ?? ""
    const keys: string[] = []
    const prefixes = new Set<string>()
    for (const key of [...this.objects.keys()].sort()) {
      if (!key.startsWith(prefix) || key <= after) continue
      const rest = key.slice(prefix.length)
      const folder = delimiter && rest.includes(delimiter) ? prefix + rest.slice(0, rest.indexOf(delimiter) + 1) : undefined
      if (folder) prefixes.add(folder)
      else keys.push(key)
    }
    const page = keys.slice(0, limit)
    return { keys: page, next: keys.length > limit ? page.at(-1) : undefined, prefixes: [...prefixes] }
  }
}

function rangeResponse(object: StoredObject, request: Request, headers: Record<string, string>): Response {
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "")
  if (!range) return new Response(request.method === "HEAD" ? null : object.body.slice(), { headers: { ...headers, "content-length": String(object.body.byteLength) } })
  const start = Number(range[1])
  if (start >= object.body.byteLength) return new Response(null, { headers: { "content-range": `bytes */${object.body.byteLength}` }, status: 416 })
  const end = Math.min(range[2] ? Number(range[2]) : object.body.byteLength - 1, object.body.byteLength - 1)
  const body = object.body.slice(start, end + 1)
  return new Response(body, { headers: { ...headers, "content-length": String(body.byteLength), "content-range": `bytes ${start}-${end}/${object.body.byteLength}` }, status: 206 })
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

/** An in-memory S3 bucket at `https://<bucket>.s3.<region>.amazonaws.com`. */
export function fakeS3(bucket: string, region: string, options: { sessionToken?: () => string | undefined } = {}) {
  const table = new ObjectTable()
  const host = `${bucket}.s3.${region}.amazonaws.com`
  const requests: Request[] = []
  const error = (status: number, code: string) => new Response(`<Error><Code>${code}</Code><Message>${LEAKED_BODY}</Message></Error>`, { status })

  const handle: Handler = async (request) => {
    requests.push(request.clone())
    const url = new URL(request.url)
    if (url.host !== host) return error(400, "WrongHost")
    const expected = options.sessionToken?.()
    if (expected && (request.headers.get("x-amz-security-token") ?? url.searchParams.get("X-Amz-Security-Token")) !== expected) return error(403, "InvalidToken")
    const key = decodeURIComponent(url.pathname.slice(1))
    if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
      const page = table.list(url, { after: "continuation-token", delimiter: "delimiter", limit: "max-keys", prefix: "prefix" })
      const contents = page.keys.map((name) => {
        const object = table.objects.get(name)!
        return `<Contents><Key>${xml(name)}</Key><Size>${object.body.byteLength}</Size><ETag>"${object.generation}"</ETag><LastModified>${object.updated.toISOString()}</LastModified></Contents>`
      }).join("")
      const prefixes = page.prefixes.map(prefix => `<CommonPrefixes><Prefix>${xml(prefix)}</Prefix></CommonPrefixes>`).join("")
      const next = page.next ? `<IsTruncated>true</IsTruncated><NextContinuationToken>${xml(page.next)}</NextContinuationToken>` : "<IsTruncated>false</IsTruncated>"
      return new Response(`<ListBucketResult>${next}${contents}${prefixes}</ListBucketResult>`)
    }
    const current = table.objects.get(key)
    if (request.method === "PUT") {
      const source = request.headers.get("x-amz-copy-source")
      if (source) {
        const from = table.objects.get(decodeURIComponent(source.slice(bucket.length + 2)))
        if (!from) return error(404, "NoSuchKey")
        const copy = table.put(key, from.body, { cacheControl: from.cacheControl, contentType: from.contentType, metadata: { ...from.metadata } })
        return new Response(`<CopyObjectResult><ETag>"${copy.generation}"</ETag></CopyObjectResult>`)
      }
      if (request.headers.get("if-none-match") === "*" && current) return error(412, "PreconditionFailed")
      const ifMatch = request.headers.get("if-match")
      if (ifMatch && !current) return error(404, "NoSuchKey")
      if (ifMatch && ifMatch.replaceAll("\"", "") !== String(current?.generation)) return error(412, "PreconditionFailed")
      const metadata = Object.fromEntries([...request.headers].filter(([name]) => name.startsWith("x-amz-meta-")).map(([name, value]) => [name.slice(11), value]))
      const object = table.put(key, new Uint8Array(await request.arrayBuffer()), {
        cacheControl: request.headers.get("cache-control") ?? undefined,
        contentType: request.headers.get("content-type") ?? "application/octet-stream",
        metadata,
      })
      return new Response(null, { headers: { etag: `"${object.generation}"` } })
    }
    if (request.method === "DELETE") {
      table.objects.delete(key)
      return new Response(null, { status: 204 })
    }
    if (!current) return request.method === "HEAD" ? new Response(null, { status: 404 }) : error(404, "NoSuchKey")
    return rangeResponse(current, request, {
      "content-type": current.contentType,
      "etag": `"${current.generation}"`,
      "last-modified": current.updated.toUTCString(),
      ...(current.cacheControl ? { "cache-control": current.cacheControl } : {}),
      ...Object.fromEntries(Object.entries(current.metadata).map(([name, value]) => [`x-amz-meta-${name}`, value])),
    })
  }
  return { handle, host, requests, table }
}

function multipartParts(body: Uint8Array, boundary: string): Uint8Array[] {
  const text = Buffer.from(body).toString("latin1")
  return text.split(`--${boundary}`).slice(1, -1).map((part) => {
    const content = part.slice(part.indexOf("\r\n\r\n") + 4, -2)
    return new Uint8Array(Buffer.from(content, "latin1"))
  })
}

/** An in-memory GCS bucket behind the Cloud Storage JSON API at `https://storage.googleapis.com`. */
export function fakeGcs(bucket: string, options: { accessToken?: () => string | undefined } = {}) {
  const table = new ObjectTable()
  const requests: Request[] = []
  const base = `/storage/v1/b/${bucket}/o`
  const error = (status: number) => Response.json({ error: { code: status, message: LEAKED_BODY } }, { status })
  const checksum = (body: Uint8Array) => {
    const crc32c = new CRC32C()
    crc32c.update(Buffer.from(body))
    return crc32c.toString()
  }
  const resource = (name: string, object: StoredObject) => ({
    bucket,
    contentType: object.contentType,
    crc32c: checksum(object.body),
    etag: `etag-${object.generation}`,
    generation: String(object.generation),
    metageneration: String(object.metageneration),
    name,
    size: String(object.body.byteLength),
    updated: object.updated.toISOString(),
    ...(object.cacheControl ? { cacheControl: object.cacheControl } : {}),
    ...(Object.keys(object.metadata).length ? { metadata: object.metadata } : {}),
  })

  const handle: Handler = async (request) => {
    requests.push(request.clone())
    const url = new URL(request.url)
    if (url.host !== "storage.googleapis.com") return error(400)
    if (!url.pathname.replace(/^\/upload/, "").startsWith(base)) return Response.json({ error: { code: 404, message: "The specified bucket does not exist." } }, { status: 404 })
    const expected = options.accessToken?.()
    if (expected && request.headers.get("authorization") !== `Bearer ${expected}`) return error(401)
    if (request.method === "POST" && url.pathname === `/upload${base}`) {
      const boundary = /boundary=(.+)$/.exec(request.headers.get("content-type") ?? "")?.[1] ?? ""
      const [meta, media] = multipartParts(new Uint8Array(await request.arrayBuffer()), boundary)
      const fields = JSON.parse(new TextDecoder().decode(meta)) as { cacheControl?: string, contentType: string, metadata?: Record<string, string>, name?: string }
      const name = fields.name ?? url.searchParams.get("name")
      if (!name) return error(400)
      const match = url.searchParams.get("ifGenerationMatch")
      const current = table.objects.get(name)
      if (match !== null && String(current?.generation ?? 0) !== match) return error(412)
      const metaMatch = url.searchParams.get("ifMetagenerationMatch")
      if (metaMatch !== null && String(current?.metageneration) !== metaMatch) return error(412)
      const object = table.put(name, media!, { cacheControl: fields.cacheControl, contentType: fields.contentType, metadata: fields.metadata ?? {} })
      return Response.json(resource(name, object))
    }
    if (request.method === "GET" && url.pathname === base) {
      const page = table.list(url, { after: "pageToken", delimiter: "delimiter", limit: "maxResults", prefix: "prefix" })
      return Response.json({
        items: page.keys.map(name => resource(name, table.objects.get(name)!)),
        ...(page.next ? { nextPageToken: page.next } : {}),
        ...(page.prefixes.length ? { prefixes: page.prefixes } : {}),
      })
    }
    const [name, rewrite] = url.pathname.slice(base.length + 1).split("/rewriteTo/b/")
    const key = decodeURIComponent(name!)
    const current = table.objects.get(key)
    if (!url.pathname.startsWith(`${base}/`)) return error(404)
    if (!current) return Response.json({ error: { code: 404, message: `No such object: ${bucket}/${key}` } }, { status: 404 })
    if (request.method === "POST" && rewrite) {
      if (!url.searchParams.get("rewriteToken")) return Response.json({ done: false, rewriteToken: "second-step" })
      const to = decodeURIComponent(rewrite.slice(bucket.length + 3))
      const copy = table.put(to, current.body, { cacheControl: current.cacheControl, contentType: current.contentType, metadata: { ...current.metadata } })
      return Response.json({ done: true, resource: resource(to, copy) })
    }
    if (request.method === "DELETE") {
      table.objects.delete(key)
      return new Response(null, { status: 204 })
    }
    if (url.searchParams.get("alt") !== "media") return Response.json(resource(key, current))
    return rangeResponse(current, request, { "content-type": current.contentType, "x-goog-generation": String(current.generation) })
  }
  return { handle, requests, table }
}

/** AWS STS, Google STS and IAM, and Microsoft Entra, which hand out numbered credentials for `oidc-token`. */
export function fakeIdentityProviders(options: { lifetimeSeconds?: number } = {}) {
  const lifetime = options.lifetimeSeconds ?? 3600
  const exchanges: string[] = []
  let issued = 0
  const latest = { awsSessionToken: undefined as string | undefined, googleAccessToken: undefined as string | undefined }

  const aws: Handler = async (request) => {
    const form = new URLSearchParams(await request.text())
    if (form.get("WebIdentityToken") !== "oidc-token") return new Response(`<ErrorResponse>${LEAKED_BODY}</ErrorResponse>`, { status: 403 })
    exchanges.push(`aws:${form.get("RoleArn")}`)
    latest.awsSessionToken = `session-${++issued}`
    const expiration = new Date(Date.now() + lifetime * 1000).toISOString()
    return new Response(`<AssumeRoleWithWebIdentityResponse><Credentials><AccessKeyId>AKIA${issued}</AccessKeyId><SecretAccessKey>secret-${issued}</SecretAccessKey><SessionToken>${latest.awsSessionToken}</SessionToken><Expiration>${expiration}</Expiration></Credentials></AssumeRoleWithWebIdentityResponse>`)
  }

  const google: Handler = async (request) => {
    const url = new URL(request.url)
    if (url.host === "sts.googleapis.com") {
      const body = await request.json() as { audience: string, subjectToken: string }
      if (body.subjectToken !== "oidc-token") return Response.json({ error: LEAKED_BODY }, { status: 400 })
      exchanges.push(`google:${body.audience}`)
      latest.googleAccessToken = `federated-${++issued}`
      return Response.json({ access_token: latest.googleAccessToken, expires_in: lifetime })
    }
    if (request.headers.get("authorization") !== `Bearer ${latest.googleAccessToken}`) return Response.json({ error: LEAKED_BODY }, { status: 403 })
    exchanges.push(`impersonate:${decodeURIComponent(url.pathname.split("/serviceAccounts/")[1]!.replace(/:generateAccessToken$/, ""))}`)
    latest.googleAccessToken = `impersonated-${++issued}`
    return Response.json({ accessToken: latest.googleAccessToken, expireTime: new Date(Date.now() + lifetime * 1000).toISOString() })
  }

  const entra: Handler = async (request) => {
    const form = new URLSearchParams(await request.text())
    if (form.get("client_assertion") !== "oidc-token") return Response.json({ error_description: LEAKED_BODY }, { status: 401 })
    exchanges.push(`entra:${form.get("client_id")}:${form.get("scope")}`)
    return Response.json({ access_token: `entra-${++issued}`, expires_in: lifetime })
  }

  return { aws, entra, exchanges, google, latest }
}

/** A `fetch` that sends each request to the handler of its host. */
export function routeFetch(routes: Record<string, Handler>): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const handler = routes[new URL(request.url).host]
    if (!handler) throw new Error(`No route for ${new URL(request.url).host}`)
    return await handler(request)
  }
}
