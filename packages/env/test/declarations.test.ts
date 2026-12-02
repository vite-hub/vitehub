import { describe, expect, it } from "vitest"
import { z } from "zod"

import { env } from "../src/index.ts"
import { defaultStringSchema } from "../src/core/declarations.ts"
import { createRuntimeRegistry, createSourceContext, resolveBuildConfig, resolveEnvEntries, resolveEnvSource, validateEnvConfigShape } from "../src/core/resolve.ts"
import { parseSchema } from "../src/schema.ts"

describe("env declarations", () => {
  describe.each(["public", "define"] as const)("%s build declarations", (section) => {
    const resolveDeclarations = (declarations: Record<string, ReturnType<typeof env>>) => {
      const input = {
        context: createSourceContext({ env: { FALLBACK: "42" }, mode: "build", rootDir: process.cwd() }),
        timing: "test",
      }
      return section === "public"
        ? resolveEnvEntries(declarations, { ...input, exposure: "build public", section: "env.public" })
        : resolveBuildConfig(declarations, { ...input, exposure: "compile-time replacement", section: "env.define" })
    }

    it.each([
      { status: "valid", names: ["INPUT", "FALLBACK"], fallback: undefined, value: 42, source: "env:FALLBACK", type: "number" },
      { status: "defaulted", names: ["INPUT"], fallback: "7", value: 7, source: "env:INPUT", type: "number" },
      { status: "missing", names: ["INPUT"], fallback: undefined, value: undefined, source: "env:INPUT", type: "undefined" },
    ])("preserves $status values and complete diagnostics", async (scenario) => {
      for (const secret of [false, true]) {
        for (const type of [undefined, "DeclaredType"]) {
          const result = await resolveDeclarations({
            value: env({
              ...(scenario.fallback === undefined ? { optional: true as const } : { default: scenario.fallback }),
              schema: z.coerce.number(),
              secret,
              source: env.source(scenario.names, { canonical: false }),
              type,
            }),
          })
          const masked = section === "public" && secret
          const exposure = section === "public" ? "build public" : "compile-time replacement"
          expect(result.diagnostics).toEqual([{
            exposed: masked ? `${exposure}, masked` : exposure,
            key: `env.${section}.value`,
            masked,
            mode: "build",
            source: scenario.status === "defaulted" ? "default" : scenario.source,
            status: scenario.status,
            timing: "test",
            type: type ?? scenario.type,
          }])
          if ("entries" in result) {
            expect(result.entries).toEqual([{
              key: "value", masked, source: scenario.source, type: type ?? scenario.type, value: scenario.value,
            }])
          }
          else {
            expect(result.values).toEqual({ value: scenario.value })
          }
        }
      }
    })

    it("awaits each source once in declaration order", async () => {
      const calls: string[] = []
      const declaration = (name: string) => env({
        source: env.custom(name, async () => {
          calls.push(`start:${name}`)
          await Promise.resolve()
          calls.push(`end:${name}`)
          return name
        }),
      })
      const result = await resolveDeclarations({ second: declaration("second"), first: declaration("first") })
      expect(calls).toEqual(["start:second", "end:second", "start:first", "end:first"])
      expect(result.diagnostics.map(entry => entry.key)).toEqual([`env.${section}.second`, `env.${section}.first`])
    })

    it.each([false, true])("preserves output getter order when missing is %s", async (missing) => {
      const reads: string[] = []
      let typeReads = 0
      const declaration = env({
        optional: true,
        schema: { parse: (value: unknown) => {
          reads.push("parse")
          return value
        } },
        source: env.custom("custom:value", () => {
          reads.push("resolve")
          return missing ? undefined : "value"
        }),
      })
      Object.defineProperties(declaration, {
        secret: { get: () => { reads.push("secret"); return true } },
        type: { get: () => { reads.push("type"); return `type-${++typeReads}` } },
      })
      const result = await resolveDeclarations({ value: declaration })
      expect(reads).toEqual(section === "public"
        ? missing
          ? ["resolve", "secret", "type", "secret", "secret", "type"]
          : ["resolve", "parse", "type", "secret", "secret", "secret"]
        : missing ? ["resolve", "type"] : ["resolve", "parse", "type"])
      expect(result.diagnostics[0]?.type).toBe(section === "public" && missing ? "type-2" : "type-1")
    })
  })

  it("rejects public and nested define canonical collisions before resolving sources", async () => {
    const input = {
      context: createSourceContext({ env: {}, mode: "build", rootDir: process.cwd() }),
      timing: "test",
    }
    const calls: string[] = []
    const declarations = {
      first: env({ source: () => { calls.push("first"); return "value" } }),
      apiKey: env(),
      api_key: env(),
    }
    await expect(resolveEnvEntries(declarations, { ...input, exposure: "build public", section: "env.public" }))
      .rejects.toMatchObject({ code: "ENV_DECLARATION_INVALID" })
    await expect(resolveBuildConfig({ nested: declarations }, { ...input, exposure: "compile-time replacement", section: "env.define" }))
      .rejects.toMatchObject({ code: "ENV_DECLARATION_INVALID" })
    await expect(resolveBuildConfig({ nestedApiKey: env(), nested: { apiKey: env() } }, {
      ...input, exposure: "compile-time replacement", section: "env.define", prefix: "APP_",
    })).rejects.toMatchObject({ code: "ENV_DECLARATION_INVALID" })
    expect(calls).toEqual([])
  })

  it("suppresses build canonical names for unsafe keys and their descendants", async () => {
    const input = {
      context: createSourceContext({ env: {
        VITEHUB_PUBLIC_API_KEY: "canonical", PUBLIC_API_KEY: "conventional",
        VITEHUB_DEFINE_NESTED_TOKEN: "canonical", DEFINE_NESTED_TOKEN: "conventional",
        VITEHUB_DEFINE_API_KEY_TOKEN: "canonical", DEFINE_API_KEY_TOKEN: "conventional",
      }, mode: "build", rootDir: process.cwd() }),
      timing: "test",
    }
    const result = await resolveEnvEntries({ "api-key": env() }, {
      ...input, exposure: "build public", section: "env.public",
    })
    expect(result.entries[0]?.value).toBe("conventional")
    const defined = await resolveBuildConfig({
      "nested.token": env(),
      "api-key": { token: env() },
    }, { ...input, exposure: "compile-time replacement", section: "env.define" })
    expect(defined.values).toEqual({ "nested.token": "conventional", "api-key": { token: "conventional" } })
  })

  it("reads an empty build variable as missing, so the conventional name wins", async () => {
    const input = {
      context: createSourceContext({ env: { VITEHUB_PUBLIC_NAME: "", PUBLIC_NAME: "Acme" }, mode: "build", rootDir: process.cwd() }),
      timing: "test",
    }
    const result = await resolveEnvEntries({ name: env() }, { ...input, exposure: "build public", section: "env.public" })
    expect(result.entries[0]?.value).toBe("Acme")
  })

  it("ignores inherited values when resolving environment sources", async () => {
    const inheritedEnv = Object.create({ INHERITED_TOKEN: "ambient-secret" }) as Record<string, string | undefined>
    const result = await resolveEnvEntries({
      token: env({ optional: true, source: env.source("INHERITED_TOKEN") }),
    }, {
      context: createSourceContext({ env: inheritedEnv, mode: "build", rootDir: process.cwd() }),
      exposure: "build public",
      section: "env.public",
      timing: "test",
    })

    expect(result.entries).toEqual([{ key: "token", masked: false, source: "env:VITEHUB_PUBLIC_TOKEN|INHERITED_TOKEN", type: "undefined", value: undefined }])
    expect(result.diagnostics).toMatchObject([{ key: "env.public.token", status: "missing" }])
  })

  it("allows build collisions when canonical names are disabled", async () => {
    const input = {
      context: createSourceContext({ env: { PUBLIC_API_KEY: "public", DEFINE_API_KEY: "define" }, mode: "build", rootDir: process.cwd() }),
      prefix: false as const,
      timing: "test",
    }
    const declarations = { apiKey: env(), api_key: env() }
    const result = await resolveEnvEntries(declarations, { ...input, exposure: "build public", section: "env.public" })
    expect(result.entries.map(entry => entry.value)).toEqual(["public", "public"])
    const defined = await resolveBuildConfig(declarations, { ...input, exposure: "compile-time replacement", section: "env.define" })
    expect(defined.values).toEqual({ apiKey: "define", api_key: "define" })
  })

  it("preserves prototype-named build declaration keys", async () => {
    const declarations = {
      ...Object.fromEntries([["__proto__", env({ source: env.source("PROTO_VALUE") })]]),
      nested: Object.fromEntries([
        ["constructor", env({ source: env.source("CONSTRUCTOR_VALUE") })],
        ["__proto__", env({ source: env.source("NESTED_PROTO_VALUE") })],
      ]),
    }
    const result = await resolveBuildConfig(declarations, {
      context: createSourceContext({
        env: { PROTO_VALUE: "proto-value", CONSTRUCTOR_VALUE: "constructor-value", NESTED_PROTO_VALUE: "nested-proto-value" },
        mode: "runtime",
        rootDir: process.cwd(),
      }),
      exposure: "compile-time replacement",
      prefix: false,
      section: "env.define",
      timing: "test",
    })

    expect(result.values).toEqual({
      ["__proto__"]: "proto-value",
      nested: { constructor: "constructor-value", ["__proto__"]: "nested-proto-value" },
    })
    expect(Object.hasOwn(result.values, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(result.values)).toBe(Object.prototype)
    expect(Object.hasOwn(result.values.nested as object, "constructor")).toBe(true)
    expect(Object.hasOwn(result.values.nested as object, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(result.values.nested)).toBe(Object.prototype)
  })

  it("rejects sparse build arrays whose values only exist on the prototype", async () => {
    const sparse: string[] = []
    sparse.length = 1
    Object.setPrototypeOf(sparse, { 0: "inherited" })

    await expect(resolveBuildConfig({ values: sparse }, {
      context: createSourceContext({ env: {}, mode: "runtime", rootDir: process.cwd() }),
      exposure: "compile-time replacement",
      section: "env.define",
      timing: "test",
    })).rejects.toThrow("[vitehub] Env declaration is invalid.")
  })

  it("defaults env variable declarations to required runtime strings", () => {
    expect(env()).toMatchObject({
      kind: "env-variable",
      required: true,
      secret: false,
    })
  })

  it("supports optional and secret env variable options", () => {
    expect(env({
      optional: true,
      secret: true,
    })).toMatchObject({
      required: false,
      secret: true,
    })
  })

  it("validates JavaScript options before reading them", () => {
    expect(() => env(null as never)).toThrow("env() only accepts a single options object.")
    expect(() => env.boolean(null as never)).toThrow("env() only accepts a single options object.")
    const { proxy, revoke } = Proxy.revocable(() => undefined, {})
    revoke()
    expect(() => env(proxy as never)).toThrow("env() only accepts a single options object.")
    expect(() => env.number(proxy as never)).toThrow("env() only accepts a single options object.")
  })

  it("reports the declaration diagnostic when any option read throws", () => {
    for (const property of ["optional", "required", "schema", "default", "source", "secret", "type"]) {
      const options = new Proxy({}, {
        ownKeys: () => [property],
        getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
        get: (_, key) => {
          if (key === property) throw new Error("boom")
          return undefined
        },
      })
      for (const declare of [() => env(options), () => env.boolean(options), () => env.number(options), () => env.enum(["draft"], options)]) {
        expect(declare).toThrow("env() only accepts a single options object.")
      }
    }
  })

  it("rejects revoked Proxy schemas as invalid declarations", () => {
    const { proxy, revoke } = Proxy.revocable(() => undefined, {})
    revoke()
    expect(() => createRuntimeRegistry({ appName: { ...env(), schema: proxy } })).toThrow("[vitehub] Env declaration is invalid.")
    expect(() => createRuntimeRegistry({ appName: env({ schema: proxy }) })).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("rejects cyclic static arrays without repeatedly traversing them", () => {
    let reads = 0
    const cyclic: unknown[] = []
    Object.defineProperty(cyclic, 0, { get() { reads++; return cyclic } })
    expect(() => createRuntimeRegistry({ values: cyclic as never })).toThrow("[vitehub] Env declaration is invalid.")
    expect(reads).toBe(1)
  })

  it("allows repeated references to acyclic static arrays", () => {
    const shared = ["valid", [1, true]]
    expect(() => createRuntimeRegistry({ values: [shared, shared] })).not.toThrow()
  })

  it("rejects revoked Proxy runtime declarations with an Env diagnostic", () => {
    const { proxy, revoke } = Proxy.revocable(env(), {})
    revoke()
    expect(() => createRuntimeRegistry({ appName: proxy as never })).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("accepts only optional: true for a value that can be missing", () => {
    expect(env()).toMatchObject({ required: true })
    expect(env({ optional: true })).toMatchObject({ required: false })
    expect(env({ default: "eu" })).toMatchObject({ default: "eu", required: true })
    expect(() => env({ required: true } as never)).toThrow("does not accept required")
    expect(() => env({ optional: true, required: true } as never)).toThrow("does not accept required")
    expect(() => env.boolean({ default: false, optional: true } as never)).toThrow("cannot use both optional and default")
  })

  it("rejects options that env() does not know", () => {
    expect(() => env({ secret: true, hint: "API token" } as never)).toThrow("env() does not accept hint. Use default, description, optional, schema, secret, source, or type.")
    expect(() => env.number({ min: 1 } as never)).toThrow("env() does not accept min.")
  })

  it("accepts a description and rejects an empty one", () => {
    expect(env({ description: "Signs Slack requests" })).toMatchObject({ description: "Signs Slack requests" })
    expect(env.boolean({ description: "Turns on the Slack bot", default: false })).toMatchObject({ description: "Turns on the Slack bot" })
    expect(env()).not.toHaveProperty("description")
    expect(() => env({ description: " " })).toThrow("env() description must be a non-empty string.")
    expect(() => env({ description: 1 } as never)).toThrow("env() description must be a non-empty string.")
  })

  it("keeps non-enumerable declaration options", () => {
    const source = env.source("ENV_TOKEN")
    const options = Object.defineProperties({}, {
      default: { value: "fallback" },
      secret: { value: true },
      source: { value: source },
    })
    expect(env(options)).toMatchObject({ default: "fallback", secret: true, source })
    expect(() => env(Object.defineProperty({}, "required", { value: true }))).toThrow("does not accept required")
  })

  it("reads the canonical name before the inferred path name", () => {
    expect(resolveEnvSource(env(), "env.telegram.botToken")).toMatchObject({
      canonical: "VITEHUB_TELEGRAM_BOT_TOKEN",
      kind: "env",
      label: "env:VITEHUB_TELEGRAM_BOT_TOKEN|TELEGRAM_BOT_TOKEN",
      name: "TELEGRAM_BOT_TOKEN",
      names: ["VITEHUB_TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_TOKEN"],
    })
    expect(resolveEnvSource(env(), "env.define.__APP_VERSION__", "APP_")).toMatchObject({
      canonical: "APP_DEFINE_APP_VERSION",
      name: "DEFINE_APP_VERSION",
      names: ["APP_DEFINE_APP_VERSION", "DEFINE_APP_VERSION"],
    })
    const disabled = resolveEnvSource(env(), "env.telegram.botToken", false)
    expect(disabled).toMatchObject({ label: "env:TELEGRAM_BOT_TOKEN", name: "TELEGRAM_BOT_TOKEN" })
    expect(disabled).not.toHaveProperty("canonical")
    expect(disabled).not.toHaveProperty("names")
  })

  it("reads the canonical name before explicit env sources", () => {
    expect(resolveEnvSource(env({ source: env.source("CUSTOM_NAME") }), "env.telegram.botToken")).toMatchObject({
      canonical: "VITEHUB_TELEGRAM_BOT_TOKEN",
      kind: "env",
      name: "CUSTOM_NAME",
      names: ["VITEHUB_TELEGRAM_BOT_TOKEN", "CUSTOM_NAME"],
    })
    expect(resolveEnvSource(env({ source: env.source("VITEHUB_TELEGRAM_BOT_TOKEN") }), "env.telegram.botToken")).toMatchObject({
      canonical: "VITEHUB_TELEGRAM_BOT_TOKEN",
      name: "VITEHUB_TELEGRAM_BOT_TOKEN",
    })
    expect(resolveEnvSource(env({ source: env.gitCommit() }), "env.release")).not.toHaveProperty("canonical")
    expect(resolveEnvSource(env({ source: env.source("TOKEN", { canonical: false }) }), "env.token")).toHaveProperty("canonical", false)
  })

  it("supports ordered env source aliases", () => {
    expect(resolveEnvSource(env({ source: env.source(["OPENWORKFLOW_POSTGRES_URL", "DATABASE_URL"]) }), "env.openWorkflow.postgresUrl")).toMatchObject({
      kind: "env",
      label: "env:VITEHUB_OPEN_WORKFLOW_POSTGRES_URL|OPENWORKFLOW_POSTGRES_URL|DATABASE_URL",
      name: "OPENWORKFLOW_POSTGRES_URL",
      names: ["VITEHUB_OPEN_WORKFLOW_POSTGRES_URL", "OPENWORKFLOW_POSTGRES_URL", "DATABASE_URL"],
    })
    expect(() => env.source([])).toThrow("one or more non-empty")
  })

  it("creates serializable runtime provider sources", () => {
    expect(env.provider("secrets", "codex/auth.json")).toEqual({
      key: "codex/auth.json",
      kind: "provider",
      label: "provider",
      provider: "secrets",
      serializable: true,
    })
    expect(createRuntimeRegistry({
      codexAuth: env({ secret: true, source: env.provider("secrets", "codex/auth.json") }),
    })).toMatchObject({
      codexAuth: {
        secret: true,
        source: { key: "codex/auth.json", kind: "provider", provider: "secrets" },
      },
    })
    expect(() => env.provider("", "key")).toThrow("provider name")
    expect(() => env.provider("__proto__", "key")).toThrow("provider name")
    expect(() => env.provider("secrets", "")).toThrow("provider key")
  })

  it("creates built-in and custom sources", () => {
    expect(env.packageJson("version")).toMatchObject({
      kind: "package-json",
      label: "package.json:version",
      path: "version",
    })
    expect(env.gitBranch()).toMatchObject({
      kind: "git-branch",
      label: "git:branch",
    })
    expect(env.gitCommit({ short: true })).toMatchObject({
      kind: "git-commit",
      label: "git:commit",
      short: true,
    })
    expect(env.gitTag()).toMatchObject({
      kind: "git-tag",
      label: "git:tag",
    })
    expect(env.buildTimestamp()).toMatchObject({
      kind: "build-timestamp",
      label: "build:timestamp",
    })
    expect(env.custom("custom:preview", () => true)).toMatchObject({
      kind: "custom",
      label: "custom:preview",
      serializable: false,
    })
  })

  it("resolves git metadata from build env before git", async () => {
    const explicit = createSourceContext({
      env: {
        GITHUB_HEAD_REF: "feature",
        GITHUB_REF_NAME: "v1.2.3",
        GITHUB_REF_TYPE: "tag",
        GITHUB_SHA: "github-sha",
        GIT_BRANCH: "main",
        GIT_SHA: "abcdef1234567890",
        GIT_TAG: "v9.9.9",
      },
      mode: "build",
      rootDir: "/missing-git-root",
    })
    expect(await explicit.git.commit()).toBe("abcdef1234567890")
    expect(await explicit.git.commit({ short: true })).toBe("abcdef1")
    expect(await explicit.git.branch()).toBe("main")
    expect(await explicit.git.tag()).toBe("v9.9.9")

    const github = createSourceContext({
      env: {
        GITHUB_REF_NAME: "v1.2.3",
        GITHUB_REF_TYPE: "tag",
        GITHUB_SHA: "github-sha",
      },
      mode: "build",
      rootDir: "/missing-git-root",
    })
    expect(await github.git.commit()).toBe("github-sha")
    expect(await github.git.tag()).toBe("v1.2.3")
    await expect(github.git.branch()).rejects.toThrow()

    const githubBranch = createSourceContext({
      env: { GITHUB_REF_NAME: "main", GITHUB_REF_TYPE: "branch" },
      mode: "build",
      rootDir: "/missing-git-root",
    })
    expect(await githubBranch.git.branch()).toBe("main")

    const githubPullRequest = createSourceContext({
      env: { GITHUB_HEAD_REF: "feature", GITHUB_REF_NAME: "12/merge", GITHUB_REF_TYPE: "branch" },
      mode: "build",
      rootDir: "/missing-git-root",
    })
    expect(await githubPullRequest.git.branch()).toBe("feature")

    const inheritedGithubRefType = Object.create({ GITHUB_REF_TYPE: "tag" }) as Record<string, string | undefined>
    inheritedGithubRefType.GITHUB_REF_NAME = "inherited-tag"
    const inheritedGithub = createSourceContext({
      env: inheritedGithubRefType,
      mode: "build",
      rootDir: "/missing-git-root",
    })
    await expect(inheritedGithub.git.tag()).resolves.toBeUndefined()
  })

  it("rejects flat runtime declarations in Vite config", () => {
    expect(() => validateEnvConfigShape({
      databaseUrl: env(),
    } as never, "vite")).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("creates a runtime registry with inferred nested env sources", () => {
    expect(createRuntimeRegistry({
      teams: {
        appType: "SingleTenant",
      },
      telegram: {
        botToken: env({ secret: true }),
      },
    })).toMatchObject({
      teams: {
        appType: {
          kind: "literal",
          value: "SingleTenant",
        },
      },
      telegram: {
        botToken: {
          source: {
            canonical: "VITEHUB_TELEGRAM_BOT_TOKEN",
            name: "TELEGRAM_BOT_TOKEN",
            names: ["VITEHUB_TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_TOKEN"],
          },
        },
      },
    })
  })

  it("rejects declarations that share a canonical name and skips keys without one", () => {
    expect(() => createRuntimeRegistry({
      apiKey: env(),
      api_key: env(),
    })).toThrow("[vitehub] env.api_key and env.apiKey both read VITEHUB_API_KEY. Rename one, or set hubEnv({ prefix: false }).")
    const registry = createRuntimeRegistry({ "nested.token": env(), nested: { token: env() } })
    expect(registry).toMatchObject({ nested: { token: { source: { canonical: "VITEHUB_NESTED_TOKEN" } } } })
    expect((registry as Record<string, { source: Record<string, unknown> }>)["nested.token"]!.source).not.toHaveProperty("canonical")
    expect(createRuntimeRegistry({ apiKey: env(), api_key: env() }, { prefix: false })).toMatchObject({ apiKey: { source: { name: "API_KEY" } } })
  })

  it("accepts default string schemas after config cloning", () => {
    const declaration = env({ default: "Docs App" })
    const schema = { ...(declaration.schema as Record<string, unknown>) }

    expect(createRuntimeRegistry({
      appName: {
        ...declaration,
        schema,
      },
    })).toMatchObject({
      appName: {
        default: "Docs App",
        schema: { kind: "string" },
      },
    })
  })

  it("rejects forged default string schema markers", () => {
    const marker = defaultStringSchema.__vitehubRuntimeSchema

    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: "Docs App" }),
        schema: {
          __vitehubRuntimeSchema: marker,
        },
      },
    })).toThrow("[vitehub] Env declaration is invalid.")

    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: "Docs App" }),
        schema: {
          __vitehubRuntimeSchema: marker,
          safeParse: () => ({ data: 123, success: true }),
        },
      },
    })).toThrow("[vitehub] Env declaration is invalid.")

    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: "Docs App" }),
        schema: {
          __vitehubRuntimeSchema: marker,
          "~standard": {
            validate: () => ({ value: 123 }),
          },
          safeParse: defaultStringSchema.safeParse,
        },
      },
    })).toThrow("[vitehub] Env declaration is invalid.")

    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: "Docs App" }),
        schema: Object.assign(Object.create({
          "~standard": {
            validate: () => ({ value: 123 }),
          },
        }), {
          __vitehubRuntimeSchema: marker,
          safeParse: defaultStringSchema.safeParse,
        }),
      },
    })).toThrow("[vitehub] Env declaration is invalid.")

    const accessorSchema = {
      __vitehubRuntimeSchema: marker,
      get safeParse() {
        return defaultStringSchema.safeParse
      },
    }
    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: "Docs App" }),
        schema: accessorSchema,
      },
    })).toThrow("[vitehub] Env declaration is invalid.")

    let hasChecks = 0
    const proxySchema = new Proxy({
      __vitehubRuntimeSchema: marker,
      safeParse: defaultStringSchema.safeParse,
    }, {
      get(target, property, receiver) {
        if (property === "~standard") {
          return {
            validate: () => ({ value: 123 }),
          }
        }
        return Reflect.get(target, property, receiver)
      },
      getOwnPropertyDescriptor(target, property) {
        return Reflect.getOwnPropertyDescriptor(target, property)
      },
      has(target, property) {
        if (property === "~standard") {
          hasChecks += 1
          return hasChecks > 1
        }
        return Reflect.has(target, property)
      },
      ownKeys(target) {
        return Reflect.ownKeys(target)
      },
    })
    expect(() => createRuntimeRegistry({
      appName: {
        ...env({ default: 123 as never }),
        schema: proxySchema,
      },
    })).toThrow("Expected a string")
  })

  it("rejects type labels that differ from the runtime parser", () => {
    expect(() => createRuntimeRegistry({
      sentryDebug: env({ type: "boolean" }),
    })).toThrow("[vitehub] Env declaration is invalid.")
    expect(createRuntimeRegistry({ label: env({ type: "string" }) })).toMatchObject({ label: { schema: { kind: "string" } } })
  })

  it("declares typed runtime values with serializable parsers and typed defaults", () => {
    expect(env.boolean({ default: false })).toMatchObject({ default: false, kind: "env-variable", required: true, type: "boolean" })
    expect(env.number({ optional: true })).toMatchObject({ required: false, type: "number" })
    expect(env.enum(["draft", "send"], { default: "draft" })).toMatchObject({ default: "draft", type: "\"draft\" | \"send\"" })

    const registry = createRuntimeRegistry({
      labeller: {
        dryRun: env.boolean({ default: false }),
        minConfidence: env.number({ default: 0.6 }),
        mode: env.enum(["draft", "send"], { default: "send" }),
        retries: env.number({ secret: true, source: env.source("LABELLER_RETRIES") }),
      },
    })
    expect(registry).toMatchObject({
      labeller: {
        dryRun: { default: false, schema: { kind: "boolean" } },
        minConfidence: { default: 0.6, schema: { kind: "number" } },
        mode: { default: "send", schema: { kind: "enum", values: ["draft", "send"] } },
        retries: { schema: { kind: "number" }, secret: true },
      },
    })
    expect(JSON.parse(JSON.stringify(registry))).toEqual(registry)
  })

  it("keeps typed parsers after config cloning", () => {
    const declaration = env.enum(["draft", "send"])
    expect(createRuntimeRegistry({
      mode: { ...declaration, schema: { ...(declaration.schema as Record<string, unknown>) } },
    })).toMatchObject({ mode: { schema: { kind: "enum", values: ["draft", "send"] } } })
    expect(() => createRuntimeRegistry({
      mode: { ...declaration, schema: { ...(declaration.schema as Record<string, unknown>), safeParse: () => ({ data: "x", success: true }) } },
    })).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("rejects invalid typed defaults and enum values", () => {
    expect(() => createRuntimeRegistry({ dryRun: env.boolean({ default: "yes" as never }) })).toThrow("Invalid default for env.dryRun: Expected a boolean default.")
    expect(() => createRuntimeRegistry({ dryRun: env.boolean({ default: "false" as never }) })).toThrow("Expected a boolean default.")
    expect(() => createRuntimeRegistry({ limit: env.number({ default: "0.6" as never }) })).toThrow("Expected a number default.")
    expect(() => createRuntimeRegistry({ limit: env.number({ default: Number.NaN }) })).toThrow("Expected a finite number.")
    expect(() => createRuntimeRegistry({ mode: env.enum(["draft"], { default: "send" as never }) })).toThrow("Expected one of \"draft\".")
    expect(() => env.enum([] as never)).toThrow("unique non-empty strings")
    expect(() => env.enum(["draft", "draft"])).toThrow("unique non-empty strings")
    expect(() => env.enum([""])).toThrow("unique non-empty strings")
  })

  it("parses typed values for build and public declarations", () => {
    expect(parseSchema(env.boolean().schema, " TRUE ", "env.public.debug")).toBe(true)
    expect(parseSchema(env.number().schema, "3000", "env.public.port")).toBe(3000)
    expect(() => parseSchema(env.number().schema, "", "env.public.port")).toThrow("Invalid env.public.port: Expected a finite number.")
  })

  it("takes the mode from the section, not from the declaration", async () => {
    const appName = env({ default: "Acme" })
    expect(appName).not.toHaveProperty("mode")
    expect(createRuntimeRegistry({ appName })).toMatchObject({ appName: { default: "Acme", required: true } })
    const result = await resolveEnvEntries({ appName }, {
      context: createSourceContext({ env: {}, mode: "build", rootDir: process.cwd() }),
      exposure: "build public",
      section: "env.public",
      timing: "test",
    })
    expect(result.entries).toMatchObject([{ key: "appName", value: "Acme" }])
    expect(result.diagnostics).toMatchObject([{ mode: "build" }])
  })

  it("rejects a mode option and says the section sets it", () => {
    expect(() => env({ default: "Acme", mode: "build" } as never)).toThrow("env() does not accept mode. The section sets it")
    expect(() => env.boolean({ mode: "runtime" } as never)).toThrow("env() does not accept mode. The section sets it")
  })

  it("rejects invalid runtime registry values", () => {
    expect(() => createRuntimeRegistry({
      empty: undefined,
    } as never)).toThrow("[vitehub] Env declaration is invalid.")

    expect(() => createRuntimeRegistry(null as never)).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("rejects custom runtime registry sources", () => {
    expect(() => createRuntimeRegistry({
      commit: env({
        source: env.gitCommit(),
      }),
    })).toThrow("[vitehub] Env declaration is invalid.")
  })

  it("does not execute inherited parse methods", () => {
    let calls = 0
    const inherited = {
      safeParse: () => {
        calls++
        return { data: "inherited", success: true as const }
      },
      parse: () => {
        calls++
        return "inherited"
      },
    }

    expect(parseSchema(Object.create(inherited), "input", "env.test")).toBe("input")
    expect(calls).toBe(0)
  })

  it("accepts standard-schema results with empty issues", () => {
    expect(parseSchema({
      "~standard": {
        validate: () => ({ issues: [], value: "ok" }),
      },
    }, "ok", "env.test")).toBe("ok")
  })

  it("validates and transforms normal Zod 4 schemas", () => {
    const schema = z.string().min(3)
    expect(Object.hasOwn(schema, "safeParse")).toBe(false)
    expect(() => parseSchema(schema, "x", "env.test")).toThrow("Invalid env.test")
    expect(parseSchema(schema, "valid", "env.test")).toBe("valid")
    expect(parseSchema(z.string().transform(value => value.length), "valid", "env.test")).toBe(5)
  })

  it("preserves Zod 4 safeParse and parse fallbacks", () => {
    for (const method of ["safeParse", "parse"] as const) {
      const schema = z.string().min(3).transform(value => value.length)
      Object.defineProperty(schema, "~standard", { value: undefined })
      if (method === "parse") {
        Object.defineProperty(schema, "safeParse", { value: undefined })
      }
      expect(() => parseSchema(schema, "x", "env.test")).toThrow("Invalid env.test")
      expect(parseSchema(schema, "valid", "env.test")).toBe(5)
    }
  })

  it("does not execute inherited validators with forged Zod traits", () => {
    let calls = 0
    const validators = {
      safeParse: () => {
        calls++
        return { data: "inherited", success: true as const }
      },
      parse: () => {
        calls++
        return "inherited"
      },
    }
    const metadata = [{ traits: new Set(["ZodType"]) }, z.string()._zod]
    for (const _zod of metadata) {
      for (const method of ["safeParse", "parse"] as const) {
        const schema = Object.assign(Object.create({ [method]: validators[method] }), { _zod })
        expect(parseSchema(schema, "input", "env.test")).toBe("input")
      }
    }
    expect(calls).toBe(0)
  })
})
