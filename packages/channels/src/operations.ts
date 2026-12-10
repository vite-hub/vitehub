import { defineOperation, table } from "@vite-hub/internal/operations"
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
  return `${table([
    ["CHANNEL", "DRIVER", "FIREHOSE", "PULL", "FIREHOSE CURSOR", "PULL CURSOR"],
    ...channels.map(({ channel, cursors, driver, firehose, pull }) => [channel, driver, yes(firehose), yes(pull), cursors.firehose ?? "-", cursors.pull ?? "-"]),
  ])}\n`
}

const cursors = defineOperation<{ name?: string }, ChannelCursorsResult>({
  cli: { format: formatChannelCursors, positional: ["name"] },
  description: "Show the cursors that the Channels of `server/channels` keep: the driver, whether its adapter has `firehose()` and `pull()`, and the kept firehose cursor and pull cursor, or none. Pass `name` to read one Channel. It reads the store that `useChannel()` uses, so it works without an Agent. A Channel that only an Agent defines inline is not listed.",
  input: v.object({ name: v.optional(v.pipe(v.string(), v.minLength(1))) }),
  kind: "read",
  name: "channels.cursors",
  run: async input => ({ channels: await (await import("./runtime/state.ts")).inspectChannelCursors(input.name) }),
  section: "channels",
})

/** The `channels.cursors` operation of `vitehub channels cursors`, the Console, and MCP. */
export const channelOperations: readonly AnyOperation[] = [cursors]
