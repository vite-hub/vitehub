import { table } from "@vite-hub/internal/operations"
import { defineOperation } from "@vite-hub/runtime/operations"
import * as v from "valibot"

import type { AnyOperation } from "@vite-hub/internal/operations"
import type { ChannelCursorInfo } from "./runtime/state.ts"

/** What `channels.cursors` returns. */
export interface ChannelCursorsResult {
  channels: ChannelCursorInfo[]
}

export function formatChannelCursors({ channels }: ChannelCursorsResult): string {
  if (channels.length === 0) return "No Channels.\n"
  const yes = (flag: boolean) => flag ? "yes" : "no"
  const cursor = (value: string | undefined, supported: boolean, local: boolean) => value ?? (supported && local ? "?" : "-")
  const rows = table([
    ["CHANNEL", "DRIVER", "FIREHOSE", "PULL", "FIREHOSE CURSOR", "PULL CURSOR"],
    ...channels.map(({ channel, cursorScope, cursors, driver, firehose, pull }) => {
      const local = cursorScope === "runtime"
      return [channel, driver, yes(firehose), yes(pull), cursor(cursors.firehose, firehose, local), cursor(cursors.pull, pull, local)]
    }),
  ])
  const hasUnknown = channels.some(({ cursorScope, cursors, firehose, pull }) => cursorScope === "runtime"
    && ((firehose && cursors.firehose === undefined) || (pull && cursors.pull === undefined)))
  return `${rows}\n${hasUnknown ? "? = No cursor in this runtime; another runtime may have kept one.\n" : ""}`
}

const cursors = defineOperation<{ name?: string }, ChannelCursorsResult>({
  cli: { format: formatChannelCursors, positional: ["name"] },
  description: "Show the driver, supported methods, and kept firehose and pull cursors of the Channels of `server/channels`. Pass `name` to read one Channel. No Agent is needed. A `runtime` cursor scope means the operation can only see cursors in its own runtime; an absent cursor may have been kept elsewhere.",
  input: v.object({ name: v.optional(v.pipe(v.string(), v.minLength(1))) }),
  kind: "read",
  name: "channels.cursors",
  run: async input => ({ channels: await (await import("./runtime/state.ts")).inspectChannelCursors(input.name) }),
  section: "channels",
})

/** The `channels.cursors` operation of `vitehub channels cursors`, the Console, and MCP. */
export const channelOperations: readonly AnyOperation[] = [cursors]
