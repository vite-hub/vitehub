// The mcp landing demo. Ported from the landing preview (preview/demos/mcp.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A call with a = "2" (text) is rejected before the handler runs.
import type { ChatSpec } from "../types";

const spec: ChatSpec = {
  "key": "mcp",
  "type": "chat",
  "label": "Claude Code · my-app",
  "summary": "Claude Code calls the add tool with the text \"2\" and the input check rejects it before the handler runs. The second call sends numbers and gets { sum: 42 }.",
  "files": [
    {
      "path": "server/mcp/tools/add.ts",
      "code": "import { defineMcpTool } from 'vite-hub/mcp'\nimport { z } from 'zod'\n\n// The file name is the tool name: add\nexport default defineMcpTool({\n  description: 'Add two numbers.',\n  input: z.object({ a: z.number(), b: z.number() }),\n  handler: ({ a, b }) => ({ sum: a + b }),\n})"
    }
  ],
  "code": [
    {
      "path": "server/mcp/tools/add.ts",
      "lines": [
        "export default defineMcpTool({",
        "description: 'Add two numbers.',",
        "input: z.object({ a: z.number(), b: z.number() }),",
        "handler: ({ a, b }) => ({ sum: a + b }),",
        "})"
      ]
    }
  ],
  "messages": [
    {
      "id": "ask",
      "role": "user",
      "who": "Claude Code",
      "text": "What is 2 + 40?"
    },
    {
      "id": "bad",
      "role": "tool",
      "name": "add",
      "input": "{ \"a\": \"2\", \"b\": 40 }",
      "status": "rejected",
      "tone": "err",
      "output": "a: expected number · handler did not run"
    },
    {
      "id": "good",
      "role": "tool",
      "name": "add",
      "input": "{ \"a\": 2, \"b\": 40 }",
      "status": "ok",
      "tone": "ok",
      "output": "{ \"sum\": 42 }"
    },
    {
      "id": "reply",
      "role": "agent",
      "who": "Claude Code",
      "text": "2 + 40 is 42."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 1,
      "show": "ask",
      "hot": "ask"
    },
    {
      "at": 1400,
      "line": 2,
      "show": "bad",
      "hot": "bad"
    },
    {
      "at": 2800,
      "line": [
        2,
        3
      ],
      "show": "good",
      "hot": "good"
    },
    {
      "at": 4100,
      "show": "reply",
      "hot": "reply"
    }
  ],
  "hosts": [
    [
      "Nitro"
    ]
  ],
  "off": []
};

export default spec;
