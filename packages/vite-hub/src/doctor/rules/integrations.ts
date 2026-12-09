import { resolve } from "node:path"

import { locateViteHubConfig, staticViteHubConfigObject } from "@vite-hub/internal/config-edit"
import { findOwnerPlugin } from "@vite-hub/internal/owner-plugins"
import type { OwnerPlugin } from "@vite-hub/internal/owner-plugins"
import { createRule } from "vite-doctor/extension"
import type { DoctorRule, RuleContext } from "vite-doctor/extension"

import { callArguments, defaultExport, isFunctionNode, isIdentifier, isNode, isNodeType, moduleSourceVisitors, numberValue, objectProperties, objectProperty, objectValue, propertyName, resolver, semanticParent, stringValue, unwrap, vitehubModule, walkScript } from "../ast.ts"
import type { AstNode, Resolver } from "../ast.ts"
import { diagnostics } from "../diagnostics.ts"
import { checkErrorCode, checkNumberDurations, checkOptions, checkRemovedCall, checkRemovedImports, contextFieldVisitors, handleFieldVisitors, renamedMethodVisitors, resultFieldVisitors, tupleResultVisitors, workspaceOptionCall } from "./renames.ts"
import { requireCallerVisitors } from "./require-caller.ts"
import { viteHubInventory } from "../inventory.ts"
import { frameworkConfig, highestConfigLayer, standaloneConfig, workspacePrefix } from "../config-object.ts"
import { closestViteHubOptionKey, isViteHubOptionKey, viteHubNestedOptionKeys } from "../../option-checks.ts"

const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]

/** True when the project `package.json` lists `name` in any dependency field. */
export function dependsOn(ctx: RuleContext, name: string): boolean {
  const manifest = ctx.fs.readJson("package.json")
  if (!manifest || typeof manifest !== "object") return false
  return dependencyFields.some((field) => {
    const dependencies: unknown = Reflect.get(manifest, field)
    return Boolean(dependencies && typeof dependencies === "object" && Reflect.has(dependencies, name))
  })
}

function programBody(ctx: RuleContext): unknown[] {
  const program = ctx.file.scriptAst
  return isNode(program) && Array.isArray(program.body) ? program.body : []
}

function importsOf(ctx: RuleContext): { source: string, node: AstNode, specifiers: { imported: string, local: string, typeOnly: boolean, node: AstNode }[], typeOnly: boolean }[] {
  return programBody(ctx).flatMap((statement) => {
    if (!isNodeType(statement, "ImportDeclaration") || !isNode(statement.source) || typeof statement.source.value !== "string") return []
    const specifiers = (Array.isArray(statement.specifiers) ? statement.specifiers : []).flatMap((specifier) => {
      if (!isNode(specifier) || !isIdentifier(specifier.local)) return []
      const imported = specifier.type === "ImportDefaultSpecifier" ? "default"
        : specifier.type === "ImportNamespaceSpecifier" ? "*"
          : isIdentifier(specifier.imported) ? specifier.imported.name : stringValue(specifier.imported) ?? specifier.local.name
      return [{ imported, local: specifier.local.name, typeOnly: specifier.importKind === "type", node: specifier }]
    })
    return [{ source: statement.source.value, node: statement, specifiers, typeOnly: statement.importKind === "type" }]
  })
}

function calls(r: Resolver, node: unknown, modules: readonly string[], name: string): boolean {
  const reference = r.callee(node)
  return Boolean(reference && reference.path.length === 0 && modules.includes(reference.module) && reference.name === name)
}

function isViteHubPluginCall(r: Resolver, node: unknown): boolean {
  const target = unwrap(node)
  if (!isNodeType(target, "CallExpression")) return false
  const origin = r.binding(target.callee)?.origin
  return origin?.source === "vite-hub" && origin.name === "vitehub"
}

const nuxtConfigFile = /(?:^|\/)nuxt\.config\.[cm]?[jt]s$/
const viteConfigFile = /(?:^|\/)vite\.config\.[cm]?[jt]s$/
const vitehubConfigFile = /(?:^|\/)vitehub\.config\.m?[jt]s$/

function configObject(ctx: RuleContext): AstNode | undefined {
  const exported = unwrap(defaultExport(ctx)?.value)
  const value = isNodeType(exported, "CallExpression") ? unwrap(callArguments(exported)[0]) : exported
  return isNodeType(value, "ObjectExpression") ? value : undefined
}

function nuxtModules(config: AstNode, importedViteHub = new Set<string>()): { name: string, options?: unknown, node: unknown }[] {
  const modules = unwrap(objectValue(config, "modules"))
  if (!isNodeType(modules, "ArrayExpression") || !Array.isArray(modules.elements)) return []
  const moduleName = (value: unknown) => {
    const target = unwrap(value)
    return isIdentifier(target) && importedViteHub.has(target.name) ? "vite-hub/nuxt" : stringValue(target)
  }
  return modules.elements.flatMap((element) => {
    const name = moduleName(element)
    if (name) return [{ name, node: element }]
    const entry = unwrap(element)
    if (!isNodeType(entry, "ArrayExpression") || !Array.isArray(entry.elements)) return []
    const tupleName = moduleName(entry.elements[0])
    return tupleName ? [{ name: tupleName, options: entry.elements[1], node: element }] : []
  })
}

function arrayElements(node: unknown): unknown[] {
  const target = unwrap(node)
  return isNodeType(target, "ArrayExpression") && Array.isArray(target.elements) ? target.elements : []
}

function hasValue(object: unknown, name: string): boolean {
  const property = objectProperty(object, name)
  return Boolean(property && !isIdentifier(unwrap(property.value), "undefined"))
}


const caretExtension = "@tiptap/extension-collaboration-caret"

export const realtimeCarets: DoctorRule = createRule({
  meta: {
    id: "vitehub/realtime-carets",
    title: "Use the Realtime carets option instead of CollaborationCaret",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    const usesRealtime = importsOf(ctx).some(declaration => vitehubModule(declaration.source)?.startsWith("realtime")
      && !declaration.typeOnly && declaration.specifiers.some(specifier => !specifier.typeOnly))
    if (!usesRealtime) return
    return moduleSourceVisitors((node, source) => {
      if (source.typeOnly || source.specifier !== caretExtension) return
      ctx.report(diagnostics.VHUB0024({
        why: `\`${caretExtension}\` has its own copy of y-tiptap. It cannot find the sync plugin that ViteHub Realtime installs, so it draws no carets.`,
        fix: "Remove the CollaborationCaret extension. `realtime.extensions` already draws carets. To change their markup, pass `carets: { render, selectionRender }` to `useRealtimeTiptap()`.",
      }), { range: ctx.range(node) })
    })
  },
})


const persistenceDefaults = { debounce: 2_000, maxWait: 10_000 }

export const realtimePersistence: DoctorRule = createRule({
  meta: {
    id: "vitehub/realtime-persistence",
    title: "Give Realtime persistence valid timings",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!calls(r, node, ["realtime"], "defineRealtime")) return
        const persistence = unwrap(objectValue(callArguments(node)[0], "persistence"))
        if (!isNodeType(persistence, "ObjectExpression") || objectProperties(persistence).some(property => property.type === "SpreadElement")) return
        const timings: Partial<Record<"debounce" | "maxWait", number>> = {}
        for (const name of ["debounce", "maxWait"] as const) {
          const property = objectProperty(persistence, name)
          if (!property) {
            timings[name] = persistenceDefaults[name]
            continue
          }
          const value = numberValue(property.value)
          const literal = unwrap(property.value)
          if (value !== undefined && Number.isFinite(value) && value >= 0) {
            timings[name] = value
          }
          else if (value !== undefined || isNodeType(literal, "Literal") || isNodeType(literal, "TemplateLiteral")) {
            ctx.report(diagnostics.VHUB0025({
              why: `\`persistence.${name}\` must be a number of milliseconds that is 0 or more. ViteHub Realtime throws \`REALTIME_INVALID_PERSISTENCE\` when the first room opens.`,
              fix: `Set \`${name}\` to milliseconds, for example \`${name}: ${persistenceDefaults[name]}\`.`,
            }), { range: ctx.range(property) })
          }
        }
        if (timings.debounce !== undefined && timings.maxWait !== undefined && timings.maxWait < timings.debounce) {
          ctx.report(diagnostics.VHUB0025({
            why: `\`persistence.maxWait\` (${timings.maxWait} ms) is less than \`persistence.debounce\` (${timings.debounce} ms). ViteHub Realtime throws \`REALTIME_INVALID_PERSISTENCE\` when the first room opens. Unset values use the defaults: debounce ${persistenceDefaults.debounce} ms, maxWait ${persistenceDefaults.maxWait} ms.`,
            fix: "Make `maxWait` equal to or greater than `debounce`.",
          }), { range: ctx.range(persistence) })
        }
      },
    }
  },
})


const forgeClasses = new Set(["BranchMovedError", "ForgeApiError", "ForgeTimeoutError", "MergeBlockedError", "NotFoundError", "RateLimitedError"])

export const forgeErrorImports: DoctorRule = createRule({
  meta: {
    id: "vitehub/forge-error-imports",
    title: "Import Forge error classes from @vite-hub/forge",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    if (!dependsOn(ctx, "@vite-hub/forge")) return
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return
        if (!isNode(node.source) || node.source.value !== "forges") return
        const names = (Array.isArray(node.specifiers) ? node.specifiers : []).flatMap(specifier =>
          isNode(specifier) && specifier.importKind !== "type" && isIdentifier(specifier.imported) && forgeClasses.has(specifier.imported.name) ? [specifier.imported.name] : [])
        if (!names.length) return
        ctx.report(diagnostics.VHUB0026({
          why: `\`${names.join("`, `")}\` from \`forges\` is a different class from the one that \`@vite-hub/forge\` bundles. \`forgeProvider()\` throws the bundled classes, so \`instanceof\` checks against this import are always false.`,
          fix: `Import \`${names.join("`, `")}\` from \`@vite-hub/forge\`.`,
        }), { range: ctx.range(node) })
      },
    }
  },
})


const runtimeNames = new Set(["crabbox", "trusted-host", "vercel"])
const driverNames = new Set(["cloudflare", "container", ...runtimeNames])
const runtimeKinds = new Set(["cloudflare", "container", "crabbox", "trusted-host", "vercel"])

function checkSandboxDefinition(ctx: RuleContext, definition: unknown, key: "driver" | "runtime") {
  const target = unwrap(definition)
  if (!isNodeType(target, "ObjectExpression") || objectProperties(target).some(property => property.type === "SpreadElement")) return
  const runtimeProperty = objectProperty(target, key)
  const runtime = unwrap(runtimeProperty?.value)
  const runtimeName = stringValue(runtime)
  const kind = isNodeType(runtime, "ObjectExpression") ? stringValue(objectValue(runtime, "kind")) : undefined
  if (runtimeProperty && runtimeName !== undefined && !(key === "driver" ? driverNames : runtimeNames).has(runtimeName)) {
    ctx.report(diagnostics.VHUB0027({
      why: runtimeName === "cloudflare"
        ? `\`${key}: "cloudflare"\` is not a valid Sandbox driver. Cloudflare needs its Durable Objects namespace, so it has only a tagged form. The Sandbox fails with \`SANDBOX_R0031\` when it opens.`
        : `\`${key}: "${runtimeName}"\` is not a Sandbox driver. The Sandbox fails with \`SANDBOX_R0031\` when it opens.`,
      fix: runtimeName === "cloudflare"
        ? `Use \`${key}: { kind: "cloudflare", namespace: env.SANDBOX }\`, or no \`driver\` in \`useSandbox()\` on a Worker with a \`SANDBOX\` binding.`
        : key === "driver"
          ? "Use `\"cloudflare\"`, `\"container\"`, `\"crabbox\"`, `\"trusted-host\"`, `\"vercel\"`, a tagged configuration such as `{ kind: \"vercel\", ports: [3000] }`, or a custom runtime object."
          : "Use `\"crabbox\"`, `\"trusted-host\"`, `\"vercel\"`, a tagged configuration such as `{ kind: \"cloudflare\", namespace }` or `{ kind: \"container\", image }`, or a custom runtime object.",
    }), { range: ctx.range(runtimeProperty) })
  }
  if (kind !== undefined && !runtimeKinds.has(kind)) {
    ctx.report(diagnostics.VHUB0027({
      why: `\`kind: "${kind}"\` is not a Sandbox driver kind. The Sandbox fails with \`SANDBOX_R0033\` when it opens.`,
      fix: "Use `kind: \"crabbox\"`, `\"trusted-host\"`, `\"cloudflare\"`, `\"container\"`, or `\"vercel\"`.",
    }), { range: ctx.range(runtime) })
  }
  const cwd = hasValue(target, "cwd")
  const checkout = hasValue(target, "checkout")
  if (cwd && checkout) {
    ctx.report(diagnostics.VHUB0027({
      why: "A Sandbox cannot have both `cwd` and `checkout`. The Sandbox fails with `SANDBOX_R0035` when it opens.",
      fix: "Use `cwd` for a directory that the caller owns, or `checkout` for a disposable Git checkout. Remove the other.",
    }), { range: ctx.range(target) })
  }
  if ((runtimeName === "crabbox" || kind === "crabbox") && !cwd && !checkout) {
    ctx.report(diagnostics.VHUB0027({
      why: "The `crabbox` runtime needs a working directory. It throws `SANDBOX_R0091` when the Sandbox opens.",
      fix: "Add `cwd` or `checkout` to the Sandbox definition.",
    }), { range: ctx.range(target) })
  }
}

export const sandboxRuntimeOptions: DoctorRule = createRule({
  meta: {
    id: "vitehub/sandbox-runtime-options",
    title: "Give Sandbox definitions a valid runtime",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (calls(r, node, ["sandbox"], "useSandbox")) checkSandboxDefinition(ctx, callArguments(node)[1], "driver")
        else if (calls(r, node, ["agent"], "defineAgent")) checkSandboxDefinition(ctx, objectValue(callArguments(node)[0], "sandbox"), "runtime")
      },
    }
  },
})


export const rateLimitCapabilityLimiter: DoctorRule = createRule({
  meta: {
    id: "vitehub/rate-limit-capability-limiter",
    title: "Give the rateLimit Capability a limiter",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!calls(r, node, ["agent/capabilities"], "rateLimit")) return
        const options = unwrap(callArguments(node)[0])
        if (!isNodeType(options, "ObjectExpression") || objectProperties(options).some(property => property.type === "SpreadElement")) return
        if (objectProperty(options, "limiter")) return
        const inline = ["limit", "window", "store"].filter(name => objectProperty(options, name))
        ctx.report(diagnostics.VHUB0029({
          why: inline.length
            ? `\`rateLimit()\` no longer accepts the inline \`${inline.join("`, `")}\` options. Without \`limiter\`, the Capability throws \`AGENT_R0162\` on the first Invocation.`
            : "`rateLimit()` needs a `limiter`. Without it, the Capability throws `AGENT_R0162` on the first Invocation.",
          fix: "Pass a Rate Limiter: `rateLimit({ limiter: createRateLimiter({ driver: memoryRateLimitDriver(), limit: 20, window: \"1m\" }) })`, with `createRateLimiter` from `vite-hub/rate-limit` and `memoryRateLimitDriver` from `vite-hub/rate-limit/drivers/memory`.",
        }), { range: ctx.range(node) })
      },
    }
  },
})


export const noViteHubPluginInNuxt: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-vitehub-plugin-in-nuxt",
    title: "Configure ViteHub in Nuxt through the module only",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    if (!nuxtConfigFile.test(ctx.file.relativePath)) return
    const config = configObject(ctx)
    if (!config || !nuxtModules(config).some(entry => entry.name === "vite-hub/nuxt")) return
    const r = resolver(ctx)
    for (const plugin of arrayElements(objectValue(objectValue(config, "vite"), "plugins"))) {
      if (!isViteHubPluginCall(r, plugin)) continue
      ctx.report(diagnostics.VHUB0030({
        why: "`vite-hub/nuxt` installs the `vitehub()` plugins itself. It keeps a plugin from `vite.plugins` that has the same name in place of its own, so the options of this `vitehub()` call silently replace the module options.",
        fix: "Remove `vitehub()` from `vite.plugins`. Put its options in the `vitehub` key of `nuxt.config.ts`.",
      }), { range: ctx.range(plugin) })
    }
  },
})


function ownerPluginFix(ctx: RuleContext, name: string, plugin: OwnerPlugin, nuxt: boolean): string {
  const remove = `Remove \`${name}()\` from ${nuxt ? "`vite.plugins`" : "the Vite plugins"}.`
  if (!plugin.key) return `${remove} \`vitehub()\` adds it when the package is installed. If it had options, run \`npx @vite-hub/codemods owner-plugins\` to see where they go.`
  const root = resolve(ctx.project.root, workspacePrefix(ctx))
  const read = (path: string) => ctx.fs.readText(resolve(root, path))
  const framework = frameworkConfig(read)
  const key = plugin.key
  const higher = framework?.config
  const override = highestConfigLayer(higher, key)
  const file = standaloneConfig(read, framework)
  const config = file && locateViteHubConfig(file.name, file.text)
  const useFile = file && config?.ok && !config.site.spread && config.site.layers.some(layer => Object.hasOwn(layer.keys, key))
    && !override && (higher?.ok || higher?.reason === "no-vitehub")
  const where = useFile ? `\`${key}\` of \`${file.name}\`, which already sets it`
    : nuxt && override ? `the highest-priority Nuxt ViteHub options that set \`${key}\` (inline module options take precedence over the \`vitehub\` key)`
    : nuxt ? `the \`vitehub\` key of \`nuxt.config.ts\`, such as \`vitehub: { ${key}: ... }\`` : `\`vitehub({ ${key}: ... })\``
  const bare = plugin.form === "off-or-object" ? `\`vitehub()\` turns ${plugin.key} on by default`
    : plugin.nested ? `set \`${plugin.key}: { ${plugin.nested}: true }\``
      : `set \`${plugin.key}: ${plugin.form === "object" ? "{}" : "true"}\``
  const caution = override || (higher && !higher.ok && higher.reason !== "no-vitehub")
    ? ` Make sure no framework value or spread overrides \`${key}\`.` : ""
  return `${remove} Pass its options in ${where}.${caution} If it had no options, ${bare}. \`npx @vite-hub/codemods owner-plugins\` moves it for you.`
}

export const noOwnerPlugins: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-owner-plugins",
    title: "Turn features on through vitehub() only",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const nuxt = nuxtConfigFile.test(ctx.file.relativePath)
    if ((!nuxt && !viteConfigFile.test(ctx.file.relativePath)) || !dependsOn(ctx, "vite-hub")) return
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        const origin = r.binding(node.callee)?.origin
        const plugin = origin && findOwnerPlugin(origin.source, origin.name)
        if (!origin || !plugin) return
        ctx.report(diagnostics.VHUB0040({
          why: `\`${origin.name}()\` from \`${origin.source}\` is a part of \`vitehub()\`. In an app, it is a second config place that \`vitehub()\` does not read, so the host checks, the Console, the CLI, and the features that depend on it do not see its options.`,
          fix: ownerPluginFix(ctx, origin.name, plugin, nuxt),
        }), { range: ctx.range(node) })
      },
    }
  },
})


const topLevelFeatureKeys = ["agent", "auth", "blob", "browser", "database", "kv", "queue", "rateLimit", "sandbox", "workflow", "workspace"]

function literalOptionProperties(options: unknown, properties = new Map<string, AstNode>()): Map<string, AstNode> {
  for (const property of objectProperties(options)) {
    if (property.type === "SpreadElement") {
      literalOptionProperties(property.argument, properties)
      continue
    }
    const name = propertyName(property)
    if (name !== undefined) properties.set(name, property)
  }
  return properties
}

function checkViteHubOptions(ctx: RuleContext, options: unknown, where: string, parent?: { name: string, keys: ReadonlySet<string> }) {
  for (const [name, property] of literalOptionProperties(options)) {
    const value = unwrap(property.value)
    if ((isIdentifier(value, "undefined") && !resolver(ctx).binding(value)) || (isNodeType(value, "UnaryExpression") && value.operator === "void")) continue
    if (parent ? parent.keys.has(name) : isViteHubOptionKey(name)) {
      const keys = parent ? undefined : viteHubNestedOptionKeys(name)
      if (keys) checkViteHubOptions(ctx, value, where, { name, keys })
      continue
    }
    const key = parent ? `${parent.name}.${name}` : name
    const suggestion = parent ? undefined : closestViteHubOptionKey(key)
    ctx.report(diagnostics.VHUB0031({
      why: `In ${where}: \`${key}\` is not a ViteHub option. The build fails if its final value is not \`undefined\`.`,
      fix: suggestion ? `Rename \`${key}\` to \`${suggestion}\`.` : `Remove \`${key}\`, or use an option from https://vitehub.dev/docs/reference/config-options.`,
    }), { range: ctx.range(property) })
  }
}

export const validViteHubOptions: DoctorRule = createRule({
  meta: {
    id: "vitehub/valid-vitehub-options",
    title: "Use ViteHub options that take effect",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    if (nuxtConfigFile.test(ctx.file.relativePath)) {
      const config = configObject(ctx)
      if (!config) return
      const scopes = [{ name: "", config }, ...objectProperties(config).flatMap((item) => {
        const name = propertyName(item)
        const scope = unwrap(item.value)
        if (!name?.startsWith("$") || !isNodeType(scope, "ObjectExpression")) return []
        if (name !== "$env") return [{ name, config: scope }]
        return objectProperties(scope).flatMap((entry) => {
          const environment = propertyName(entry)
          const override = unwrap(entry.value)
          return environment && isNodeType(override, "ObjectExpression") ? [{ name: `${name}.${environment}`, config: override }] : []
        })
      })]
      const importedViteHub = new Set(importsOf(ctx)
        .filter(entry => entry.source === "vite-hub/nuxt" && !entry.typeOnly)
        .flatMap(entry => entry.specifiers.filter(specifier => specifier.imported === "default" && !specifier.typeOnly).map(specifier => specifier.local)))
      const hasBaseModule = nuxtModules(config, importedViteHub).some(entry => entry.name === "vite-hub/nuxt")
      for (const scope of scopes) {
        const module = nuxtModules(scope.config, importedViteHub).find(entry => entry.name === "vite-hub/nuxt")
        if (!hasBaseModule && !module) continue
        checkViteHubOptions(ctx, objectValue(scope.config, "vitehub"), scope.name ? `the \`${scope.name}.vitehub\` key` : "the `vitehub` key")
        checkViteHubOptions(ctx, module?.options, "the inline `vite-hub/nuxt` options")
      }
      return
    }
    if (vitehubConfigFile.test(ctx.file.relativePath)) {
      const root = resolve(ctx.project.root, workspacePrefix(ctx))
      const file = standaloneConfig(path => ctx.fs.readText(resolve(root, path)))
      if (!file || resolve(root, file.name) !== resolve(ctx.project.root, ctx.file.relativePath)) return
      const object = staticViteHubConfigObject(file.text)
      if (!object) return
      walkScript(ctx.file.scriptAst, (node) => {
        if (node.type === "ObjectExpression" && node.start === object.start && node.end === object.end) {
          checkViteHubOptions(ctx, node, `\`${ctx.file.relativePath}\``)
        }
      })
      return
    }
    if (!viteConfigFile.test(ctx.file.relativePath)) return
    const config = configObject(ctx)
    for (const name of ["env", ...topLevelFeatureKeys]) {
      const property = config ? objectProperty(config, name) : undefined
      if (!property) continue
      ctx.report(diagnostics.VHUB0031({
        why: `Vite does not read a top-level \`${name}\` key. Only \`vitehub()\` reads feature options, so this value does nothing.`,
        fix: `Move it into \`vitehub({ ${name} })\`.`,
      }), { range: ctx.range(property) })
    }
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (isViteHubPluginCall(r, node)) checkViteHubOptions(ctx, callArguments(node)[0], "`vitehub()`")
      },
    }
  },
})


const nuxtHubImport = /^(?:hub:(?:db(?::schema)?|kv|blob)|@nuxthub\/.+)$/
const nuxtHubHelpers = new Map([
  ["hubAI", "ViteHub has no AI binding helper. Call the AI SDK from a route or an Agent."],
  ["hubBlob", "Use `blob` from `vite-hub/blob`. Its methods return `[error, value]` tuples."],
  ["hubDatabase", "Use the Drizzle `db` from `vite-hub/database`."],
  ["hubKV", "Use `kv` from `vite-hub/kv`. Its methods return `[error, value]` tuples."],
])

export const noNuxtHubLeftovers: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-nuxthub-leftovers",
    title: "Finish the move from NuxtHub",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    const config = nuxtConfigFile.test(ctx.file.relativePath) ? configObject(ctx) : undefined
    const modules = config ? nuxtModules(config) : []
    const usesViteHub = dependsOn(ctx, "vite-hub") || modules.some(entry => entry.name === "vite-hub/nuxt")
    if (!usesViteHub) return
    if (config) {
      for (const entry of modules) {
        if (entry.name !== "@nuxthub/core") continue
        ctx.report(diagnostics.VHUB0032({
          why: "The Nuxt config still installs `@nuxthub/core`. NuxtHub and ViteHub both register `kv`, `blob`, and database helpers, so the app can call the wrong one.",
          fix: "Remove `@nuxthub/core` from `modules` and from `package.json`. Use `vite-hub/nuxt`.",
        }), { range: ctx.range(entry.node) })
      }
      const hub = objectProperty(config, "hub")
      if (hub) {
        ctx.report(diagnostics.VHUB0032({
          why: "`vite-hub/nuxt` does not read the NuxtHub `hub` key, so these features stay off.",
          fix: "Rename `hub` to `vitehub` and add a `host`. For example, `hub: { db: \"sqlite\" }` becomes `vitehub: { host: \"node\", database: true }`.",
        }), { range: ctx.range(hub) })
      }
      for (const dependent of viteHubInventory(ctx).nuxtHubDependents ?? []) {
        const entry = modules.find(module => module.name === dependent.name)
        ctx.report(diagnostics.VHUB0032({
          why: `\`${dependent.name}\` lists \`@nuxthub/core\` in its ${dependent.field}, so the package manager installs NuxtHub for it, and the module can start NuxtHub next to ViteHub. ViteHub does not emulate NuxtHub's module APIs.`,
          fix: `Remove \`${dependent.name}\` from \`package.json\` and \`modules\`, or replace it. See https://vitehub.dev/docs/compare/nuxthub#modules-that-expect-nuxthub.`,
        }), { range: ctx.range(entry?.node ?? objectProperty(config, "modules") ?? config) })
      }
    }
    const r = resolver(ctx)
    return {
      ...moduleSourceVisitors((node, source) => {
        if (!nuxtHubImport.test(source.specifier)) return
        ctx.report(diagnostics.VHUB0032({
          why: `\`${source.specifier}\` is a NuxtHub import. ViteHub does not provide it.`,
          fix: "Import `kv` from `vite-hub/kv`, `blob` from `vite-hub/blob`, and `db` from `vite-hub/database`. Each KV and Blob method returns an `[error, value]` tuple.",
        }), { range: ctx.range(node) })
      }),
      CallExpression(node) {
        const callee = unwrap(node.callee)
        const name = isIdentifier(callee) && !r.binding(callee) ? callee.name : undefined
        const helper = name ? nuxtHubHelpers.get(name) : undefined
        if (!helper) return
        ctx.report(diagnostics.VHUB0032({
          why: `\`${name}()\` is a NuxtHub auto-import. ViteHub does not register it, so the call fails at runtime.`,
          fix: helper,
        }), { range: ctx.range(node) })
      },
    }
  },
})


const removedPaths = new Map([
  ["vite-hub/box", { replacement: "vite-hub/sandbox", note: "Box was renamed to Sandbox." }],
  ["vite-hub/sandbox-task", { replacement: "vite-hub/sandbox/task", note: "Sandbox Task moved into the Sandbox package." }],
  ["@vite-hub/sandbox-task", { replacement: "@vite-hub/sandbox/task", note: "Sandbox Task moved into the Sandbox package." }],
  ...["vite-hub/content/presets/cms", "@vite-hub/content/presets/cms", "vite-hub/cms", "@vite-hub/cms"].map((specifier): [string, { replacement: string, note: string }] => [specifier, { replacement: "`defineContent({ collections })` from `vite-hub/content`, and `authorize: cmsContentAuthorize` from `vite-hub/cms/access` for the CMS roles", note: "The `cms` Content preset was removed. Content keeps its collections in the default store without `extends`." }]),
  ["vite-hub/schedule/runtime/driver", { replacement: "`useSchedule(name).start()` from `vite-hub/schedule`, with a Definition without `cron` in `server/schedules/`", note: "Runtime Schedules are started with `useSchedule(name).start()`." }],
  ...["vite-hub/schedule/runtime", "vite-hub/schedule/runtime/kv", "vite-hub/schedule/runtime/process", "@vite-hub/schedule/runtime", "@vite-hub/schedule/runtime/kv", "@vite-hub/schedule/runtime/process", "@vite-hub/schedule/runtime/static"].map((specifier): [string, { replacement: string, note: string }] => [specifier, { replacement: "`useSchedule(name)` from `vite-hub/schedule`", note: "The Schedule runtime wiring is internal. Run and start Schedules through `useSchedule(name)`, and let ViteHub pick the run store." }]),
  ["vite-hub/database/drizzle", { replacement: "vite-hub/database", note: "`db`, `schema`, `useDatabase`, and `chunkParameters` moved to the Database root." }],
  ["@vite-hub/database/drizzle", { replacement: "@vite-hub/database", note: "`db`, `schema`, `useDatabase`, and `chunkParameters` moved to the Database root." }],
  ...["vite-hub/workspace/files", "@vite-hub/workspace/files"].map((specifier): [string, { replacement: string, note: string }] => [specifier, { replacement: "`useWorkspace(name, { mode })` from `vite-hub/workspace`. Each method returns `[error, data]`", note: "`useWorkspaceFiles()` was removed. `useWorkspace()` is the one way in." }]),
  ["vite-hub/email/server", { replacement: "vite-hub/email", note: "`email` moved to the Email root." }],
  ["@vite-hub/email/server", { replacement: "@vite-hub/email", note: "`email` moved to the Email root." }],
  ["vite-hub/agent/observability", { replacement: "vite-hub/observability", note: "`useObservability()` has its own entry." }],
  ["#vitehub/env/server", { replacement: "vite-hub/env", note: "`useServerEnv()` and the other Server Env helpers moved to the Env root." }],
  ...oneEntryPerConcept(),
])

function oneEntryPerConcept(): [string, { replacement: string, note: string }][] {
  const moves: [string, string][] = [
    ...["file", "files", "github", "glob", "markdown"].map((name): [string, string] => [`source/${name}`, "source"]),
    ...["presets", "provider", "schema", "secret"].map((name): [string, string] => [`env/${name}`, "env"]),
    ["env/auth", "env/bridge"],
    ["env/http", "env/bridge"],
    ["blob/content-type", "blob"],
    ["blob/ensure", "blob"],
    ["blob/reference", "blob"],
    ["browser/actions", "browser"],
    ["connections/http", "connections"],
  ]
  const note = "Each concept has one entry."
  return [
    ...moves.flatMap(([from, to]): [string, { replacement: string, note: string }][] => [
      [`vite-hub/${from}`, { replacement: `vite-hub/${to}`, note }],
      [`@vite-hub/${from}`, { replacement: `@vite-hub/${to}`, note }],
    ]),
    ["vite-hub/task", { replacement: "nitro/task", note: "`vite-hub/task` only re-exported Nitro's task API. Import `defineTask` and `runTask` from `nitro/task`, and the types from `nitro/types`." }],
  ]
}

const renamedExports: { modules: (module: string) => boolean, renames: Map<string, string> }[] = [
  {
    modules: module => module === "ui" || module.startsWith("ui/"),
    renames: new Map([
      ["AgentChat", "Chat"],
      ["AgentChatMessage", "ChatMessage"],
      ["AgentChatPrompt", "PromptInput"],
      ["AgentSession", "ChatSession"],
      ["AgentMarkdown", "Markdown"],
      ["AgentCodeView", "CodeView"],
      ["AgentFile", "FileView"],
      ["AgentFileDiff", "FileDiff"],
      ["AgentMultiFileDiff", "MultiFileDiff"],
      ["AgentPatchDiff", "PatchDiff"],
      ["AgentUnresolvedFile", "UnresolvedFile"],
      ["AgentFileTree", "FileTree"],
      ["AgentToolList", "ToolList"],
      ["AgentTrace", "TraceRun"],
      ["useAgentFileTree", "useFileTree"],
      ["useAgentFileTreeSelection", "useFileTreeSelection"],
    ]),
  },
  {
    modules: module => module === "agent/capabilities",
    renames: new Map([["cost", "usage"]]),
  },
  {
    modules: module => module === "schedule" || module === "schedule/runtime",
    renames: new Map([["defineScheduleTarget", "defineSchedule"], ["schedules", "useSchedule"]]),
  },
]

function checkWorkflowDefinition(ctx: RuleContext, options: unknown): void {
  const run = unwrap(objectValue(options, "run") ?? objectValue(options, "handler"))
  if (!isFunctionNode(run) || !isNode(run) || !Array.isArray(run.params)) return
  const context = unwrap(run.params[0])
  if (!isIdentifier(context)) return
  walkScript(run, (node) => {
    if (!isNodeType(node, "CallExpression")) return
    const callee = unwrap(node.callee)
    if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property, "sleep") || !isIdentifier(unwrap(callee.object), context.name)) return
    ctx.report(diagnostics.VHUB0033({
      why: `\`${context.name}.sleep()\` no longer exists. The first argument of \`run\` is the event, and it has no sleep.`,
      fix: "Use `await step.sleep(name, duration)` or `await step.sleepUntil(name, date)` with the `step` argument of `run(event, step)`.",
    }), { range: ctx.range(node) })
  })
}

export const noRemovedApis: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-removed-apis",
    title: "Replace removed ViteHub APIs",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    const imported = new Set(importsOf(ctx).flatMap(entry => vitehubModule(entry.source) ?? []))
    const importsModule = (module: string): boolean => imported.has(module)
    const methods = renamedMethodVisitors(ctx, r, importsModule)
    const fields = resultFieldVisitors(ctx, r)
    const context = contextFieldVisitors(ctx, r)
    const tuples = tupleResultVisitors(ctx, r)
    const handles = handleFieldVisitors(ctx, r)
    const callers = requireCallerVisitors(ctx, r)
    return {
      AwaitExpression(node) {
        tuples.AwaitExpression?.(node)
        callers.AwaitExpression?.(node)
      },
      MemberExpression(node) {
        fields.MemberExpression?.(node)
        context.MemberExpression?.(node)
        handles.MemberExpression?.(node)
      },
      VariableDeclarator(node) {
        handles.VariableDeclarator?.(node)
      },
      Literal(node) {
        checkErrorCode(ctx, node)
      },
      Property(node) {
        methods.Property?.(node)
        context.Property?.(node)
      },
      ...moduleSourceVisitors((node, source) => {
        const removed = removedPaths.get(source.specifier)
        if (removed) {
          ctx.report(diagnostics.VHUB0033({
            why: `\`${source.specifier}\` no longer exists. ${removed.note}`,
            fix: `Use ${removed.replacement.includes("`") ? removed.replacement : `\`${removed.replacement}\``}.`,
          }), { range: ctx.range(node) })
          return
        }
        const module = vitehubModule(source.specifier)
        if (module && isNodeType(node, "ImportDeclaration") && Array.isArray(node.specifiers)) checkRemovedImports(ctx, module, node.specifiers)
        const table = module ? renamedExports.find(entry => entry.modules(module)) : undefined
        if (table && isNodeType(node, "ImportDeclaration") && Array.isArray(node.specifiers)) {
          for (const specifier of node.specifiers) {
            const imported = isNode(specifier) && isIdentifier(specifier.imported) ? specifier.imported.name : undefined
            const replacement = imported && table.renames.get(imported)
            if (!replacement || !isNode(specifier)) continue
            ctx.report(diagnostics.VHUB0033({
              why: `\`${source.specifier}\` no longer exports \`${imported}\`. It was renamed to \`${replacement}\`.`,
              fix: `Import \`${replacement}\` from \`${source.specifier}\`.`,
            }), { range: ctx.range(specifier) })
          }
        }
      }),
      CallExpression(node) {
        const options = callArguments(node)[0]
        if (checkRemovedCall(ctx, r, node)) return
        methods.CallExpression?.(node)
        checkNumberDurations(ctx, r, importsModule, node)
        const reference = r.callee(node)
        if (reference) checkOptions(ctx, reference.module, [reference.name, ...reference.path].join("."), callArguments(node))
        else {
          const call = workspaceOptionCall(r, node.callee)
          if (call) checkOptions(ctx, "workspace", call, callArguments(node))
        }
        if (calls(r, node, ["workflow"], "defineWorkflow")) {
          checkWorkflowDefinition(ctx, options)
        }
        else if (calls(r, node, ["agent/capabilities"], "gmail")) {
          const mode = objectProperty(options, "mode")
          if (mode) {
            ctx.report(diagnostics.VHUB0033({
              why: "`gmail()` no longer reads `mode`. ViteHub ignores it, so the Agent gets only the default `search` and `read` tools.",
              fix: "Use `operations`, for example `gmail({ operations: [\"search\", \"read\", \"draft\"] })`, and allow `gmail.users.drafts.create` in the Connection rules.",
            }), { range: ctx.range(mode) })
          }
        }
        else if (calls(r, node, ["content", "content/collections"], "documents")) {
          const route = objectProperty(options, "route")
          if (route) {
            ctx.report(diagnostics.VHUB0033({
              why: "`documents()` no longer reads `route`. ViteHub ignores it, so document URLs, the sitemap, and `resolve()` fall back to the document id.",
              fix: "Rename `route` to `url`.",
            }), { range: ctx.range(route) })
          }
        }
      },
    }
  },
})


export const markdownFilePath: DoctorRule = createRule({
  meta: {
    id: "vitehub/markdown-file-path",
    title: "Pass renderMarkdownFile a path that does not depend on the working directory",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!calls(r, node, ["markdown-template/file"], "renderMarkdownFile")) return
        const path = callArguments(node)[0]
        const value = stringValue(path)
        if (value === undefined || !/^\.\.?\//.test(value)) return
        ctx.report(diagnostics.VHUB0034({
          why: `\`renderMarkdownFile("${value}")\` resolves the path from the working directory of the process, not from this file. It reads a different file, or none, when the server starts in another directory. Deployed bundles do not include the Markdown file.`,
          fix: `Import the template, \`import render from "${value.replace(/\.md$/, ".template.md")}"\`, so the build bundles it. To read the file at runtime, pass \`new URL("${value}", import.meta.url)\`.`,
        }), { range: ctx.range(path) })
      },
    }
  },
})


const commentsEntryFile = /(?:^|\/)server\/comments\.m?[jt]s$/

function namedExports(ctx: RuleContext): Map<string, AstNode> {
  const names = new Map<string, AstNode>()
  for (const statement of programBody(ctx)) {
    if (!isNodeType(statement, "ExportNamedDeclaration") || statement.exportKind === "type") continue
    const declaration = statement.declaration
    if (isNodeType(declaration, "VariableDeclaration") && Array.isArray(declaration.declarations)) {
      for (const declarator of declaration.declarations) {
        if (isNode(declarator) && isIdentifier(declarator.id)) names.set(declarator.id.name, declarator)
      }
    }
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.exportKind === "type") continue
      const name = isIdentifier(specifier.exported) ? specifier.exported.name : stringValue(specifier.exported)
      if (name) names.set(name, specifier)
    }
  }
  return names
}

export const commentsEntry: DoctorRule = createRule({
  meta: {
    id: "vitehub/comments-entry",
    title: "Export the live Comments API as `comments`",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    if (!commentsEntryFile.test(ctx.file.relativePath)) return
    const r = resolver(ctx)
    const exported = defaultExport(ctx)
    const hasDefault = Boolean(exported && !isNodeType(unwrap(exported.value), "TSInterfaceDeclaration"))
    const named = namedExports(ctx)
    const comments = named.get("comments")
    if (hasDefault && comments) {
      ctx.report(diagnostics.VHUB0035({
        why: "`server/comments.ts` has a default export and a `comments` export. A default export selects Comment operations, so ViteHub never installs the live `comments` API.",
        fix: "Keep one form. For the live-site API, remove the default export and keep `export const comments = defineComments({ ... })`.",
      }), { range: ctx.range(comments) })
    }
    return {
      CallExpression(node) {
        if (!calls(r, node, ["comments"], "defineComments")) return
        const { parent } = semanticParent(node)
        const declarator = isNodeType(parent, "VariableDeclarator") ? parent : undefined
        const exportedName = declarator && isIdentifier(declarator.id) && named.get(declarator.id.name) === declarator ? declarator.id.name : undefined
        if (!hasDefault && !comments && exportedName) {
          ctx.report(diagnostics.VHUB0035({
            why: `\`server/comments.ts\` exports \`defineComments()\` as \`${exportedName}\`. ViteHub installs the live API only for an export named \`comments\`. Without it, the entry selects Comment operations.`,
            fix: `Rename the export to \`comments\`: \`export const comments = defineComments({ ... })\`.`,
          }), { range: ctx.range(node) })
        }
        const database = hasDefault ? undefined : objectProperty(callArguments(node)[0], "database")
        if (database && stringValue(database.value) === undefined) {
          ctx.report(diagnostics.VHUB0035({
            why: "ViteHub reads `database` from `defineComments()` without running the file, so it must be a string literal. With any other value, ViteHub stores Comments in the default Database.",
            fix: "Write the Database name as a string, for example `database: \"analytics\"`.",
          }), { range: ctx.range(database) })
        }
      },
    }
  },
})

export const rules: DoctorRule[] = [
  realtimeCarets,
  realtimePersistence,
  forgeErrorImports,
  sandboxRuntimeOptions,
  rateLimitCapabilityLimiter,
  noViteHubPluginInNuxt,
  noOwnerPlugins,
  validViteHubOptions,
  noNuxtHubLeftovers,
  noRemovedApis,
  markdownFilePath,
  commentsEntry,
]
