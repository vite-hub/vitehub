import { describe, expect, it } from "vitest"
import { vitehub, type ViteHubOptions } from "../src/index.ts"

describe("unknown vitehub() options", () => {
  it.each([
    ["rate-limit", "Rename `rate-limit` to `rateLimit`."],
    ["kvv", "Rename `kvv` to `kv`."],
    ["databse", "Rename `databse` to `database`."],
    ["stripe", "Remove `stripe`, or use an option from https://vitehub.dev/docs/reference/config-options."],
  ])("fails on `%s` instead of ignoring it", (key, fix) => {
    const options = { host: "node", env: false, [key]: true } as ViteHubOptions
    expect(() => vitehub(options)).toThrow(expect.objectContaining({
      code: "VITE_HUB_UNKNOWN_OPTION",
      message: expect.stringContaining(`\`${key}\` in \`vitehub()\` is not a ViteHub option.`),
      fix,
    }))
  })

  it("accepts an unknown key set to undefined", () => {
    expect(() => vitehub({ host: "node", env: false, extra: undefined } as ViteHubOptions)).not.toThrow()
  })

  it.each([
    ["observability.logs", { observability: { logs: false } }, "Rename `observability.logs` to `logs`."],
    ["logs.evlog", { logs: { evlog: { enabled: false } } }, "Rename `logs.evlog` to `observability.evlog`."],
    ["cloudflare.secretsFile", { cloudflare: { vars: true, secretsFile: ".env" } }, "Remove `cloudflare.secretsFile`"],
    ["analytics.token", { analytics: { token: "phc_1" } }, "Remove `analytics.token`"],
    ["compress.level", { compress: { level: 6 } }, "Remove `compress.level`"],
    ["logs.maxEntry", { logs: { maxEntry: 10 } }, "Remove `logs.maxEntry`"],
  ])("fails on the nested key `%s`", (key, nested, fix) => {
    const options = { host: "node", env: false, ...nested } as ViteHubOptions
    expect(() => vitehub(options)).toThrow(expect.objectContaining({
      code: "VITE_HUB_UNKNOWN_OPTION",
      message: expect.stringContaining(`\`${key}\` in \`vitehub()\` is not a ViteHub option.`),
      fix: expect.stringContaining(fix),
    }))
  })

  it("reports an empty unknown key before other unknown keys", () => {
    const options = { host: "node", env: false, "": true, "rate-limit": true } as ViteHubOptions
    expect(() => vitehub(options)).toThrow(expect.objectContaining({
      code: "VITE_HUB_UNKNOWN_OPTION",
      message: expect.stringContaining("`` in `vitehub()` is not a ViteHub option."),
    }))
  })
})

describe("vitehub() option values", () => {
  it.each([
    ["blob", 1, "`blob` in `vitehub()` is `1`, but it must be `true`, `false`, or an object of options.", "Pass an options object to configure `blob`"],
    ["email", "resend", "`email` in `vitehub()` is `\"resend\"`, but it must be `true`, `false`, or an object of options.", "Use `email: true` only if the feature's requirements are met and a default is available for your host and mode."],
    ["logs", ["dev"], "`logs` in `vitehub()` is an array, but it must be `true`, `false`, or an object of options.", "set `logs: false` to turn it off."],
    ["env", true, "`env` in `vitehub()` is `true`, but it must be `false` or an object of options.", "Pass an object to set the options of `env`, or set `env: false` to turn it off."],
    ["docker", "yes", "`docker` in `vitehub()` is `\"yes\"`, but it must be `true` or `false`.", "Set `docker: true` or `docker: false`."],
    ["cloudflare", true, "`cloudflare` in `vitehub()` is `true`, but it must be an object of options.", "Pass an object to set the options of `cloudflare`, or remove `cloudflare`."],
    ["webhooks", true, "`webhooks` in `vitehub()` is `true`, but it must be an object of options.", "Pass an object to set the options of `webhooks`, or remove `webhooks`."],
    ["name", 1, "`name` in `vitehub()` is `1`, but it must be a string.", "Set `name` to a string, such as `name: \"shop\"`, or remove it."],
    ["publicUrl", { url: "https://shop.example.com" }, "`publicUrl` in `vitehub()` is an object, but it must be a URL string or a function that returns one.", "Set `publicUrl` to the public URL of the app"],
  ])("names the accepted values of `%s` when it is %j", (key, value, why, fix) => {
    const options = { host: "node", ...(key === "env" ? {} : { env: false }), [key]: value } as ViteHubOptions
    expect(() => vitehub(options)).toThrow(expect.objectContaining({
      code: "VITE_HUB_INVALID_OPTION",
      message: expect.stringContaining(why),
      fix: expect.stringContaining(fix),
    }))
  })

  it.each([
    ["1n", 1n],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["Symbol(dev)", Symbol("dev")],
  ])("describes an invalid value of `%s`", (expected, value) => {
    const options = { host: "node", env: false, blob: value as unknown as ViteHubOptions["blob"] } satisfies ViteHubOptions
    expect(() => vitehub(options)).toThrow(expect.objectContaining({
      code: "VITE_HUB_INVALID_OPTION",
      message: expect.stringContaining(`\`blob\` in \`vitehub()\` is \`${expected}\``),
    }))
  })

  it.each([
    ["blob", true],
    ["blob", { driver: "fs" }],
    ["blob", false],
    ["analytics", { driver: "kv", retention: "30d", pageviews: false, remote: true }],
    ["compress", true],
    ["compress", false],
    ["compress", { mode: "auto", etag: true, encodings: ["zstd", "br", "gzip"], threshold: 2048, exclude: ["/api/stream"], static: true }],
    ["docker", false],
    ["name", "shop"],
    ["cloudflare", { vars: true }],
    ["observability", { evlog: { enabled: false }, logs: undefined }],
    ["logs", { maxEntries: 10, maxEntryBytes: 1024, evlog: undefined }],
    ["publicUrl", (agent: string) => `https://${agent}.example.com`],
    ["webhooks", { retention: { sent: false, dead: "30 days" } }],
  ])("accepts `%s: %j`", (key, value) => {
    const options: ViteHubOptions = { host: "node", env: false, [key]: value }
    expect(() => vitehub(options)).not.toThrow()
  })
})
