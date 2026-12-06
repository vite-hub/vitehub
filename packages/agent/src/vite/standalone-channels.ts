import { resolve } from "node:path"

import { discoverChannelDefinitions } from "@vite-hub/channels/vite"
import { argumentExpression, objectProperties, scanSourceFile, staticString, unwrapExpression } from "@vite-hub/internal/build/scan-module"
import { discoverServerChannelModules, mergeDefinitions } from "@vite-hub/internal/definition-catalog"

import { agentDiagnostics } from "../agent-diagnostics.ts"

import type { Expression, Node } from "@vite-hub/internal/build/scan-module"

/** A Channel module in `server/channels`, with the webhook routes that ViteHub reads from its source. */
export interface StandaloneChannel {
  /**
   * The Agent that hosts the Channel's webhook route when no Agent lists the Channel, `channel-<name>`. It is not a
   * public Agent Definition. An Agent that lists the Channel by name hosts it instead.
   */
  agent: string
  /**
   * Whether the Channel needs the Discord Gateway: its adapter is `discord()` and `on` has a `mention` handler. ViteHub
   * generates a Daemon that keeps the Gateway open for it.
   */
  gateway: boolean
  handler: string
  /**
   * Whether the Channel receives webhooks without an Agent: its adapter is `webhook()` or `stripe()`, or it is a chat
   * adapter with `on` handlers.
   */
  inbound: boolean
  /** The Channel name from the shared discovery catalog. */
  name: string
  /** `/_vitehub/channels/<name>`, then the adapter's declared paths and aliases. */
  paths: string[]
}

/** Every Channel module in `server/channels`, for the registry that resolves `defineAgent({ channels: [name] })`. */
export function discoverAgentChannelModules(serverDirs: string[]): Array<{ handler: string, name: string }> {
  return discoverChannelDefinitions({ mode: "server-channels", scanDirs: serverDirs }).map(({ handler, name }) => ({ handler, name }))
}

const channelModules = new Set(["vite-hub/channels", "@vite-hub/channels", "vite-hub/channels/adapters", "@vite-hub/channels/adapters", "@vite-hub/agent/channels"])
const webhookAdapterFactories = new Set(["stripe", "webhook"])
const chatAdapterFactories = new Set(["discord", "slack", "teams", "telegram"])

/** The webhook route that every Channel with an HTTP sender adapter gets, next to its own `path`. */
export function channelWebhookRoute(name: string): string {
  return `/_vitehub/channels/${name}`
}

function exportName(node: { type: "Identifier", name: string } | { type: "Literal", value: string }): string {
  return node.type === "Identifier" ? node.name : node.value
}

function standaloneChannelError(file: string, message: string): Error {
  return agentDiagnostics.AGENT_B0024({ message: `[vitehub] Channel ${file}: ${message}` })
}

function readStandaloneChannelPaths(file: string, name: string): { gateway: boolean, inbound: boolean, paths: string[] } | undefined {
  const module = scanSourceFile(file)
  if (module.errors.length) throw standaloneChannelError(file, `cannot parse the module: ${module.errors[0]!.message}`)

  const bindings = new Map<string, Expression>()
  const channelFactories = new Set<string>()
  const channelNamespaces = new Set<string>()
  const adapterFactories = new Set<string>()
  const chatFactories = new Set<string>()
  const discordFactories = new Set<string>()
  let defaultExport: Expression | undefined
  for (const statement of module.program.body) {
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue
      const source = statement.source.value
      if (channelModules.has(source)) {
        for (const specifier of statement.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") channelNamespaces.add(specifier.local.name)
          if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
          const imported = exportName(specifier.imported)
          if (imported === "defineChannel") channelFactories.add(specifier.local.name)
          if (webhookAdapterFactories.has(imported)) adapterFactories.add(specifier.local.name)
          if (chatAdapterFactories.has(imported)) chatFactories.add(specifier.local.name)
          if (imported === "discord") discordFactories.add(specifier.local.name)
        }
      }
      continue
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration
      if (declaration.type !== "FunctionDeclaration" && declaration.type !== "ClassDeclaration" && declaration.type !== "TSInterfaceDeclaration") defaultExport = unwrapExpression(declaration)
      continue
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (declaration?.type === "VariableDeclaration") {
      for (const item of declaration.declarations) {
        if (item.id.type === "Identifier" && item.init) bindings.set(item.id.name, unwrapExpression(item.init))
      }
    }
    if (statement.type === "ExportNamedDeclaration" && !statement.source) {
      for (const specifier of statement.specifiers) {
        if (exportName(specifier.exported) === "default" && specifier.local.type === "Identifier") defaultExport = specifier.local
      }
    }
  }

  function resolveValue(node: Expression | undefined): Expression | undefined {
    const seen = new Set<string>()
    while (node?.type === "Identifier" && bindings.has(node.name) && !seen.has(node.name)) {
      seen.add(node.name)
      node = bindings.get(node.name)
    }
    return node
  }

  function property(node: Expression | undefined, name: string): Expression | undefined {
    const object = resolveValue(node)
    if (object?.type !== "ObjectExpression") return
    for (const member of objectProperties(object).reverse()) {
      if (member.node.type === "SpreadElement") {
        const value = property(unwrapExpression(member.node.argument), name)
        if (value) return value
      }
      else if (member.key === name) return resolveValue(member.value)
    }
  }

  function isCall(callee: Node, locals: Set<string>, namespaceNames: Set<string>, names: Set<string>): boolean {
    if (callee.type === "Identifier") return locals.has(callee.name)
    if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier" || !namespaceNames.has(callee.object.name)) return false
    return callee.computed
      ? callee.property.type === "Literal" && typeof callee.property.value === "string" && names.has(callee.property.value)
      : callee.property.type === "Identifier" && names.has(callee.property.name)
  }

  function readPaths(registration: Expression | undefined, label: string): { aliases: string[], path?: string } {
    const result: { aliases: string[], path?: string } = { aliases: [] }
    const pathNode = property(registration, "path")
    if (pathNode) {
      const path = staticString(pathNode)
      if (path === undefined) throw standaloneChannelError(file, `${label}path must be a string literal. ViteHub reads it without running the module.`)
      result.path = path
    }
    const aliasesNode = property(registration, "aliases")
    if (!aliasesNode) return result
    const values = aliasesNode.type === "ArrayExpression"
      ? aliasesNode.elements.map(element => element && element.type !== "SpreadElement" ? staticString(resolveValue(unwrapExpression(element))) : undefined)
      : [undefined]
    if (values.some(value => value === undefined)) throw standaloneChannelError(file, `${label}aliases must be an array of string literals. ViteHub reads it without running the module.`)
    result.aliases.push(...values.filter(value => value !== undefined))
    return result
  }

  const definition = resolveValue(defaultExport)
  if (definition?.type !== "CallExpression") return
  const callee = unwrapExpression(definition.callee)
  if (isCall(callee, channelFactories, channelNamespaces, new Set(["defineChannel"]))) {
    const options = argumentExpression(definition.arguments[0])
    const adapter = resolveValue(property(options, "adapter"))
    const webhookAdapter = adapter?.type === "CallExpression" && isCall(unwrapExpression(adapter.callee), adapterFactories, channelNamespaces, webhookAdapterFactories)
    const on = property(options, "on")
    const chatHandlers = adapter?.type === "CallExpression" && on !== undefined && isCall(unwrapExpression(adapter.callee), chatFactories, channelNamespaces, chatAdapterFactories)
    const mention = on?.type !== "ObjectExpression" || property(on, "mention") !== undefined || objectProperties(on).some(member => member.node.type === "SpreadElement")
    const gateway = chatHandlers && mention && isCall(unwrapExpression(adapter.callee), discordFactories, channelNamespaces, new Set(["discord"]))
    const adapterOptions = adapter?.type === "CallExpression" ? argumentExpression(adapter.arguments.at(-1)) : adapter
    const webhooks = property(adapterOptions, "webhooks")
    const registrations = webhookAdapter
      ? [adapterOptions]
      : webhooks?.type === "ArrayExpression"
        ? webhooks.elements.flatMap(element => element && element.type !== "SpreadElement" ? [unwrapExpression(element)] : [])
        : [webhooks]
    const paths = [channelWebhookRoute(name)]
    for (const registration of registrations) {
      const { aliases, path } = readPaths(registration, webhookAdapter ? "the adapter " : "webhooks.")
      paths.push(...(path === undefined ? [] : [path]), ...aliases)
    }
    return { gateway, inbound: webhookAdapter || chatHandlers, paths: [...new Set(paths)] }
  }
}

/**
 * Finds the Channel modules in `server/channels` that default-export `defineChannel()`, with their webhook routes.
 * An inbound Channel that no Agent lists gets its routes without an Agent Definition. A folder with an `index` module
 * is one Channel named after the folder, and its other files are helpers.
 */
export function discoverStandaloneChannels(rootDir: string, serverDirs: string[] = [resolve(rootDir, "server")]): StandaloneChannel[] {
  const registry = discoverChannelDefinitions({ rootDir, serverDirs })
  const registryNames = new Set(registry.map(channel => channel.name))
  const modules = mergeDefinitions("channel", discoverServerChannelModules(serverDirs), registry)
  return modules.flatMap((module) => {
    const read = readStandaloneChannelPaths(module.handler, module.name)
    if (!read && !registryNames.has(module.name)) return []
    return [{ agent: `channel-${module.name}`, gateway: read?.gateway ?? false, handler: module.handler, inbound: read?.inbound ?? false, name: module.name, paths: read?.paths ?? [] }]
  })
}

/** Adds a webhook alias for each path of each standalone Channel. A path that already selects another target is an error. */
export function standaloneChannelWebhookAliases(
  channels: readonly StandaloneChannel[],
  aliases: Record<string, { agent: string, webhook: string }> = {},
): Record<string, { agent: string, webhook: string }> {
  const result = { ...aliases }
  const normalized = new Map(Object.entries(aliases).map(([path, target]) => [normalizeAliasPath(path), { path, target }]))
  for (const channel of channels) {
    for (const path of channel.paths) {
      const existing = normalized.get(normalizeAliasPath(path))
      if (existing) {
        if (aliases[existing.path]) continue
        if (existing.target?.agent === channel.agent && existing.target?.webhook === channel.name) continue
        throw agentDiagnostics.AGENT_CHANNEL_WEBHOOK_PATH_TAKEN({ channel: channel.handler, path, target: `${existing.target?.agent}/${existing.target?.webhook}` })
      }
      const target = { agent: channel.agent, webhook: channel.name }
      normalized.set(normalizeAliasPath(path), { path, target })
      result[path] = target
    }
  }
  return result
}

function normalizeAliasPath(path: string): string {
  return `/${path.replace(/^\/+/, "")}`.replace(/\/+$/, "") || "/"
}
