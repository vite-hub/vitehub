import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const mcpErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/mcp/diagnostics",
  codes: {
    MCP_APP_SERVER_MISSING: {
      why: "appMcp() connects an Agent to the app MCP server, but this build has no app MCP server.",
      fix: "Set `mcp: true` in `vitehub()` and add a tool file to `server/mcp/tools/`. Run the Agent in the app server, not in a script outside the build.",
    },
    MCP_B0001: { ...dynamicError, fix: "Set `mcp.route` and `mcp.publicRoute` in `vitehub()` to two different paths without a query or `//`, such as `mcp: { route: \"/mcp/account\", publicRoute: \"/mcp\" }`." },
    MCP_B0002: { ...dynamicError, fix: "Rename the file of `server/mcp/tools/` that the message names, or move it out of its subfolder, so that the tool name has 1 to 128 letters, digits, `_`, `-`, or `.`." },
    MCP_B0003: {
      ...dynamicError,
      fix: "Remove `publicRoute`, or set `auth: true` and add `mcpOAuth()` from `vite-hub/auth/mcp` to `server/auth.ts`.",
    },
    MCP_R0001: {
      ...dynamicError,
      fix: "Set `mcp: { auth: \"optional\" }` in `vitehub()` to serve the tool without sign-in on the same route, set `mcp: { route: \"/mcp/account\", publicRoute: \"/mcp\" }` to serve it on a second route, or remove `access` from the tool.",
    },
    MCP_B0004: { ...dynamicError, fix: "Keep one `mcp.ts` with the `defineMcpHooks()` default export, in one server directory." },
    MCP_CACHE_TTL_INVALID: {
      why: ({ ttlMs }: { ttlMs: unknown }) => `mcp.cache.ttlMs is ${JSON.stringify(ttlMs)}, but MCP clients take only a whole number of milliseconds of 0 or more as a cache hint.`,
      fix: "Set `mcp.cache.ttlMs` in `vitehub()` to a whole number of milliseconds of 0 or more, such as `mcp: { cache: { ttlMs: 300_000 } }`.",
    },
    MCP_ELICITATION_CLIENT_UNSUPPORTED: {
      why: ({ tool }: { tool: string }) => `The MCP tool ${tool} asks the person for input, but this MCP client cannot ask the person: it did not declare the elicitation capability.`,
      fix: "Use an MCP client that supports elicitation in form mode. Or catch the error in the tool and take the values as tool arguments.",
    },
    MCP_ELICITATION_HOST_UNSUPPORTED: {
      why: ({ host, tool }: { host: string, tool: string }) => `The MCP tool ${tool} asks the person for input, but the app runs on ${host}. There, the answer of the client can reach another server instance than the waiting tool call.`,
      fix: "Set `VITEHUB_SECRET`, so a client with MCP 2026-07-28 can answer on each instance. For older clients, deploy the MCP server as one Node, Bun, or Deno server process. Or take the values as tool arguments.",
    },
    MCP_EVAL_RUN_INVALID: {
      ...dynamicError,
      fix: "Pass `readMcpEvalRun()` the `--out` folder of a model run, with the `run.json` and `results.jsonl` that `runMcpEval()` wrote. Run the eval again when a file is missing or was changed.",
    },
    MCP_PROMPT_MARKDOWN_INVALID: {
      ...dynamicError,
      fix: "Start the file of `server/mcp/prompts/` that the message names with a frontmatter that has only `title`, `description`, or `access: public`, and write the prompt text below it. For a prompt with arguments, use `defineMcpPrompt()` in a `.ts` file.",
    },
    MCP_TOOL_OUTPUT_INVALID: {
      ...dynamicError,
      fix: "Return a value from the tool handler that matches its `output` schema, or change the schema. A result with `isError: true` is not checked.",
    },
  },
})
