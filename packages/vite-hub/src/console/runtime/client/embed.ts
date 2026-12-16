/**
 * The editor embed of the Console: the page that a pill window of the app shows in a frame. The address of the page
 * asks for it with `?embed=editor&project=<app URL>`; the Console may rewrite the address while it opens the project,
 * so the page reads it once, at boot, before anything else.
 *
 * A framed page with `embed=editor` is the embed, whatever its other parameters are: the server frames it only for a
 * registered project and a document editor path (`@vite-hub/console`, editor-embed.ts), and the embed never shows the
 * rest of the Console. The embed tells its parent with `postMessage` to the origin of `project` only, the one origin
 * that the server allowed to frame the page. It never sends document data, and it has no sign-in of its own.
 */
import { consoleEditorEmbedQuery, consoleEmbedMessage, isConsoleEditorEmbedPath } from "@vite-hub/runtime/internal/console"

import type { ConsoleEmbedEvent } from "@vite-hub/runtime/internal/console"

export interface ConsoleEmbedParent {
  postMessage: (message: unknown, targetOrigin: string) => void
}

let embed = false
let parent: ConsoleEmbedParent | undefined
let parentOrigin: string | undefined

function projectOrigin(project: string): string | undefined {
  if (!URL.canParse(project)) return undefined
  const url = new URL(project)
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined
}

/** Reads the address of the page. Call it before the Console opens a project. `frameParent` is the page that frames this one, if any. */
export function startConsoleEmbed(search: string, frameParent: ConsoleEmbedParent | undefined): void {
  const query = new URLSearchParams(search)
  embed = frameParent !== undefined && query.get(consoleEditorEmbedQuery.name) === consoleEditorEmbedQuery.value
  parentOrigin = embed ? projectOrigin(query.get("project") ?? "") : undefined
  parent = parentOrigin ? frameParent : undefined
}

/** Whether this page is the editor embed. */
export function isConsoleEmbed(): boolean {
  return embed
}

/**
 * Whether the page may show the Console path `path`, such as the target of a router navigation. The embed shows document
 * editor paths only (`isConsoleEditorEmbedPath()`), so a link, a shortcut, or a redirect in the frame cannot open another
 * section. A page that is not the embed may show any path.
 */
export function consoleEmbedAllows(path: string): boolean {
  return !embed || isConsoleEditorEmbedPath(path)
}

/** Tells the page that frames the embed what happened. */
export function tellConsoleEmbedParent(event: ConsoleEmbedEvent): void {
  if (parent && parentOrigin) parent.postMessage(consoleEmbedMessage(event), parentOrigin)
}
