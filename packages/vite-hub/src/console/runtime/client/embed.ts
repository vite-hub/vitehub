/**
 * The editor embed of the Console: the page that a pill window of the app shows in a frame. The address of the page
 * asks for it with `?embed=editor&project=<app URL>`; the Console may rewrite the address while it opens the project,
 * so the page reads it once, at boot, before anything else.
 *
 * The embed tells its parent with `postMessage` to the origin of `project` only, the one origin that the server allowed
 * to frame the page (`@vite-hub/console`, editor-embed.ts). It never sends document data, and it has no sign-in of its own.
 */
import { consoleEditorEmbedQuery, consoleEmbedMessage, normalizeConsoleProjectUrl } from "@vite-hub/runtime/internal/console"

import type { ConsoleEmbedEvent } from "@vite-hub/runtime/internal/console"

export interface ConsoleEmbedParent {
  postMessage: (message: unknown, targetOrigin: string) => void
}

let parent: ConsoleEmbedParent | undefined
let parentOrigin: string | undefined

/** Reads the address of the page. Call it before the Console opens a project. `frameParent` is the page that frames this one, if any. */
export function startConsoleEmbed(search: string, frameParent: ConsoleEmbedParent | undefined): void {
  const query = new URLSearchParams(search)
  const project = normalizeConsoleProjectUrl(query.get("project") ?? "")
  const embed = frameParent && project && query.get(consoleEditorEmbedQuery.name) === consoleEditorEmbedQuery.value
  parent = embed ? frameParent : undefined
  parentOrigin = embed ? new URL(project).origin : undefined
}

/** Whether this page is the editor embed. */
export function isConsoleEmbed(): boolean {
  return parentOrigin !== undefined
}

/** Tells the page that frames the embed what happened. */
export function tellConsoleEmbedParent(event: ConsoleEmbedEvent): void {
  if (parent && parentOrigin) parent.postMessage(consoleEmbedMessage(event), parentOrigin)
}
