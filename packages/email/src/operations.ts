import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { EmailPreview } from "./preview.ts"
import type { EmailOutboxList, EmailOutboxMessage } from "./runtime/console.ts"

const runtime = async () => {
  await import("#vitehub/email/definition")
  return import("./runtime/operations.ts")
}

function defineEmailOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "email", user: false })
}

const outboxList = defineEmailOperation<Record<string, never>, EmailOutboxList>({
  cli: { command: ["email", "outbox", "list"] },
  description: "List the messages that the development outbox captured, newest first.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "email.outbox-list",
  run: async () => (await runtime()).listEmailOutboxMessages(),
})

const outboxShow = defineEmailOperation<{ id: string }, { message: EmailOutboxMessage }>({
  cli: { command: ["email", "outbox", "get"], positional: ["id"] },
  description: "Show one captured message with its bodies, headers, and attachment details.",
  input: v.object({ id: v.pipe(v.string(), v.minLength(1)) }),
  kind: "read",
  mcp: { catalog: true },
  name: "email.outbox-show",
  run: async input => (await runtime()).showEmailOutboxMessage(input.id),
})

const outboxClear = defineEmailOperation<Record<string, never>, { cleared: number }>({
  cli: { command: ["email", "outbox", "clear"] },
  description: "Remove every message from the development outbox.",
  input: v.object({}),
  kind: "destructive",
  mcp: { catalog: true },
  name: "email.outbox-clear",
  run: async () => (await runtime()).clearEmailOutboxMessages(),
  report: output => `Removed ${output.cleared} ${output.cleared === 1 ? "message" : "messages"} from the outbox.`,
})

const preview = defineEmailOperation<{ data?: Record<string, unknown>, template: string }, EmailPreview>({
  cli: { positional: ["template"] },
  description: "Render an Email template from server/emails without sending it.",
  input: v.object({
    data: v.optional(v.record(v.string(), v.unknown())),
    template: v.pipe(v.string(), v.minLength(1)),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "email.preview",
  run: async input => await (await runtime()).previewEmail(input.template, input.data),
})

/** The `email.*` operations: the development outbox and template previews. The Console, `vitehub email`, and agents run them. */
export const emailOperations: readonly AnyOperation[] = [outboxList, outboxShow, outboxClear, preview]

export type { EmailOutboxList, EmailOutboxMessage, EmailPreview }

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
