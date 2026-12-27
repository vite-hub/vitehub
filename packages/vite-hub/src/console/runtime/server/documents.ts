import { operationRpcBase, operationRpcPath } from "@vite-hub/internal/operation-rpc"

import { consoleState } from "../../internal.ts"
import { consoleAccessWrites, readConsoleOperationUser, withConsoleAccess, type ConsoleAccess, type ConsoleAccessRoute } from "./access.ts"
import { assertConsoleRequest, consoleRequestError, consoleRequestJSON, consoleRequestURL } from "./request.ts"
import { loadConsoleRuntimePart } from "./runtime.ts"
import { getConsoleSections } from "./sections.ts"

import { parseConsoleDocumentSetup } from "../definitions.ts"

import type { ConsoleDocumentCollection, ConsoleDocumentSetup } from "../definitions.ts"
import type { ConsoleRequestEvent } from "./request.ts"

import { consoleDocumentActionNames, maximumConsoleDocumentRequestBytes } from "./limits.ts"

export { consoleDocumentActionNames, maximumConsoleDocumentRequestBytes }

export type ConsoleDocumentActionName = (typeof consoleDocumentActionNames)[number]

export interface ConsoleDocumentActionContext {
  /** The tenant that the editor picked. Without it, actions run in the tenant of the request. */
  tenant?: string
  user: Record<string, unknown> | null
}

type ConsoleDocumentAction = (input: unknown, context: ConsoleDocumentActionContext) => unknown

/**
 * The owner actions of one document editor section. It mirrors `ViteHubConsoleDocumentActions`, which
 * `console/contributions.ts` checks against owner contributions.
 */
export type ConsoleDocumentActions = {
  collections(context: ConsoleDocumentActionContext): readonly ConsoleDocumentCollection[] | Promise<readonly ConsoleDocumentCollection[]>
  /** What the user may do in the media library of the section. */
  mediaAccess(context: ConsoleDocumentActionContext): ConsoleMediaAccess | Promise<ConsoleMediaAccess>
  /** What the runtime lacks for some editor features, such as an access policy. */
  setup?(context: ConsoleDocumentActionContext): ConsoleDocumentSetup | Promise<ConsoleDocumentSetup>
  /** The tenants whose content the user may read. */
  tenants?(context: ConsoleDocumentActionContext): readonly string[] | Promise<readonly string[]>
} & Record<ConsoleDocumentActionName, ConsoleDocumentAction>

/** Mirrors `ViteHubConsoleMediaAccess`. */
export interface ConsoleMediaAccess {
  manage: boolean
  read: boolean
  write: boolean
}

/** Loads the owner actions of each document editor section on first use. */
export type ConsoleDocumentEditors = Readonly<Record<string, () => Promise<ConsoleDocumentActions>>>

/** What the generated Console app module installs for one document editor section. */
export type ConsoleDocumentEditorInstall =
  | {
      /** Owner factory that turns the application module into actions. */
      actions: (module: Record<string, unknown>) => ConsoleDocumentActions
      /** Imports the application module, such as `server/content.ts`. */
      load: () => Promise<Record<string, unknown>>
    }
  | {
      /** Loads the owner factory that turns the application module into actions on first use. */
      loadActions: () => Promise<(module: Record<string, unknown>) => ConsoleDocumentActions>
      /** Imports the application module, such as `server/content.ts`. */
      load: () => Promise<Record<string, unknown>>
    }

const actionFailureKey = Symbol.for("vitehub.console.action-failure")

interface ConsoleActionFailure {
  code: string
  details?: Record<string, unknown>
  message: string
  status: number
}

function readActionFailure(error: unknown): ConsoleActionFailure | undefined {
  if (error === null || Object(error) !== error) return
  const failure: unknown = Reflect.get(Object(error), actionFailureKey)
  if (failure === null || Object(failure) !== failure) return
  const code: unknown = Reflect.get(Object(failure), "code")
  const message: unknown = Reflect.get(Object(failure), "message")
  const status: unknown = Reflect.get(Object(failure), "status")
  const details: unknown = Reflect.get(Object(failure), "details")
  if (String(code) !== code || String(message) !== message || !Number.isInteger(status) || Number(status) < 400 || Number(status) > 499) return
  const result: ConsoleActionFailure = { code, message, status: Number(status) }
  if (details !== null && Object(details) === details && !Array.isArray(details)) result.details = JSON.parse(JSON.stringify(details))
  return result
}

/** A Console request error that the RPC response returns with its code and details. */
export function consoleActionError(failure: ConsoleActionFailure): Error {
  return Object.assign(consoleRequestError(failure.status, failure.message), { code: failure.code, details: failure.details, docs: undefined, fix: undefined })
}

/** Install the document editor sections of one project. Generated Console output calls this. */
export function installConsoleDocuments(projectRoot: string, editors: Readonly<Record<string, ConsoleDocumentEditorInstall>>): ConsoleDocumentEditors {
  const loaders: Record<string, () => Promise<ConsoleDocumentActions>> = {}
  for (const [section, editor] of Object.entries(editors)) {
    let loading: Promise<ConsoleDocumentActions> | undefined
    loaders[section] = () => {
      loading ??= "loadActions" in editor
        ? Promise.all([editor.loadActions(), editor.load()]).then(([actions, module]) => actions(module))
        : editor.load().then(module => editor.actions(module))
      loading.catch(() => {
        loading = undefined
      })
      return loading
    }
  }
  return consoleState().documents = Object.freeze(loaders)
}

/** Loads the owner actions of a document editor section that the project enables. */
export async function loadConsoleDocumentActions(section: string): Promise<ConsoleDocumentActions> {
  await loadConsoleRuntimePart("documents")
  const load = getConsoleSections().includes(section) ? consoleState().documents?.[section] : undefined
  if (!load) throw consoleRequestError(404, "Document editor section not found.")
  try {
    return await load()
  }
  catch (error) {
    globalThis.console.error("[vitehub] The Console could not load the document editor actions.", error)
    throw consoleRequestError(503, "The document editor is unavailable. Check the server log.")
  }
}

/** The owner action context of a checked Console access. */
export async function consoleDocumentActionContext(access: ConsoleAccess, tenant?: string): Promise<ConsoleDocumentActionContext> {
  const user = await readConsoleOperationUser(access) ?? null
  return tenant === undefined ? { user } : { tenant, user }
}

/** Runs an owner action and returns its failures with their status, code, and details. */
export async function runConsoleDocumentAction<T>(action: () => T | Promise<T>): Promise<T> {
  try {
    return await action()
  }
  catch (error) {
    const failure = readActionFailure(error)
    if (failure) throw consoleActionError(failure)
    globalThis.console.error("[vitehub] A Console document action failed.", error)
    throw consoleRequestError(500, "The document action failed. Check the server log.")
  }
}

/**
 * Reads the collections that the signed-in user may read, for the definitions route, and the setup hints of the owner
 * runtime merged over the build-time hints.
 */
export async function readConsoleDocumentSection(section: string, access: ConsoleAccess, built?: ConsoleDocumentSetup, tenant?: string): Promise<{ collections: ConsoleDocumentCollection[], setup?: ConsoleDocumentSetup, tenants?: readonly string[] }> {
  const actions = await loadConsoleDocumentActions(section)
  const user = await consoleDocumentActionContext(access, tenant)
  const { setup: readSetup, tenants: readTenants } = actions
  const [collections, runtime, tenants] = await Promise.all([
    runConsoleDocumentAction(() => actions.collections(user)),
    readSetup ? runConsoleDocumentAction(() => readSetup.call(actions, user)) : undefined,
    readTenants ? runConsoleDocumentAction(() => readTenants.call(actions, { user: user.user })) : [],
  ])
  const setup = parseConsoleDocumentSetup({ ...built, ...runtime })
  const full = consoleAccessWrites(access, section)
  const edit = section === "content" && consoleAccessWrites(access, "content:edit")
  return {
    collections: full ? [...collections] : collections.map(collection => ({
      ...collection,
      access: { ...collection.access, write: edit && collection.access.write, publish: false },
    })),
    ...(setup ? { setup } : {}),
    ...(tenants.length ? { tenants } : {}),
  }
}

function isActionName(value: unknown): value is ConsoleDocumentActionName {
  return consoleDocumentActionNames.some(name => name === value)
}

async function consoleDocumentsHandler(event: ConsoleRequestEvent, access: ConsoleAccess): Promise<{ value: unknown }> {
  assertConsoleRequest(event, ["POST"])
  const query = consoleRequestURL(event).searchParams
  const section = query.get("section") ?? ""
  const action = query.get("action")
  if (!isActionName(action)) throw consoleRequestError(400, "A valid document action is required.")
  const actions = await loadConsoleDocumentActions(section)
  const input = await consoleRequestJSON(event, maximumConsoleDocumentRequestBytes)
  const user = await consoleDocumentActionContext(access, query.get("tenant") ?? undefined)
  return { value: await runConsoleDocumentAction(() => actions[action](input, user)) ?? null }
}

/** Runs one owner document action. The section comes from the request and must be in the access scope. */
const guardedHandler: ConsoleAccessRoute<typeof consoleDocumentsHandler> = withConsoleAccess(consoleDocumentsHandler, {
  runtime: ["documents"],
  section: event => consoleRequestURL(event).searchParams.get("section") ?? undefined,
})
export default guardedHandler

/**
 * `documents.preview`: check that the person may read the document and answer the app path of its page. The owner `get`
 * action gives the page URL, which must be a page of the app. The Console calls it as the member before it signs a
 * `preview` Site access token, and the app's `/_vitehub/site` runs the owner `preview` action as the person again.
 */
export async function checkConsoleDocumentPreview(
  context: { access: ConsoleAccess, request?: Request },
  input: { collection: string, id: string, section: string },
): Promise<{ path: string }> {
  const actions = await loadConsoleDocumentActions(input.section)
  const user = await consoleDocumentActionContext(context.access)
  const document: unknown = await runConsoleDocumentAction(() => actions.get({ collection: input.collection, id: input.id }, user))
  if (!document) throw consoleRequestError(404, "The document does not exist.")
  const url: unknown = Reflect.get(Object(document), "url")
  if (String(url) !== url || !url) throw consoleRequestError(409, "The document has no page. Set url on its collection to preview its pages.")
  const page = new URL(url, "http://vitehub.invalid")
  const rpc = context.request ? new URL(context.request.url) : undefined
  if (page.origin !== "http://vitehub.invalid" && page.origin !== rpc?.origin) throw consoleRequestError(409, "The page URL of the document is not on this app.")
  const base = rpc ? operationRpcBase(rpc.pathname)?.slice(0, -operationRpcPath.length) ?? "" : ""
  const below = base && (page.pathname === base || page.pathname.startsWith(`${base}/`)) ? page.pathname.slice(base.length) || "/" : page.pathname
  return { path: `${below}${page.search}` }
}
