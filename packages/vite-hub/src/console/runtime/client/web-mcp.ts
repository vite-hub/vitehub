import * as v from "valibot"

import { requestConsoleOperation } from "./request"

/** The part of the WebMCP `document.modelContext` that the Console uses. Chrome ships it as an origin trial. */
export interface WebMcpContext {
  registerTool: (tool: {
    name: string
    description: string
    inputSchema: Record<string, unknown>
    annotations: { readOnlyHint: boolean, untrustedContentHint: boolean }
    execute: (input: Record<string, unknown> | undefined, options?: { signal?: AbortSignal }) => Promise<unknown>
  }, options: { signal: AbortSignal }) => unknown
}

const projectReference = v.object({
  reference: v.array(v.object({
    name: v.string(),
    kind: v.string(),
    description: v.string(),
    input: v.record(v.string(), v.unknown()),
  })),
})

/**
 * Give the Agent of the browser one tool for each read operation of the open project. Each call goes through the same
 * request as the page, so the project checks the access of the person again. Abort `signal` to remove the tools. An app
 * from before the reference gets no tools.
 */
export async function registerConsoleWebMcp(context: WebMcpContext, signal: AbortSignal): Promise<void> {
  const project = v.safeParse(projectReference, await requestConsoleOperation("project.get", { reference: true }, { signal }))
  if (!project.success || signal.aborted) return
  await Promise.all(project.output.reference.filter(operation => operation.kind === "read").map(operation => context.registerTool({
    name: operation.name,
    description: operation.description,
    inputSchema: operation.input,
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: (input, options) => requestConsoleOperation(operation.name, input ?? {}, options?.signal ? { signal: options.signal } : {}),
  }, { signal })))
}
