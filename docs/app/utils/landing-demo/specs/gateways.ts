// The gateways landing demo. Ported from the landing preview (preview/demos/gateways.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Without OPENROUTER_API_KEY the request fails with GATEWAYS_R0002, which names the variable.
import type { ChatSpec } from "../types";

const spec: ChatSpec = {
  "key": "gateways",
  "type": "chat",
  "label": "Node · OpenRouter",
  "summary": "The first request fails with GATEWAYS_R0002 because OPENROUTER_API_KEY is not set. After the key is set, the same route asks Gemini through OpenRouter and returns the text.",
  "files": [
    {
      "path": "server/api/answer.get.ts",
      "code": "import { generateText } from 'ai'\nimport { defineEventHandler } from 'h3'\nimport { openrouter } from 'vite-hub/gateways'\nimport { languageModel } from 'vite-hub/gateways/ai-sdk'\n\n// Reads OPENROUTER_API_KEY when it sends the request\nconst model = languageModel(openrouter(), 'google/gemini-3.8-flash')\n\nexport default defineEventHandler(async () => {\n  const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })\n  return { text }\n})"
    }
  ],
  "code": [
    {
      "path": "server/api/answer.get.ts",
      "lines": [
        "const model = languageModel(openrouter(), 'google/gemini-3.8-flash')",
        "const { text } = await generateText({ model, prompt: 'What is a Server Primitive?' })",
        "return { text }"
      ]
    }
  ],
  "messages": [
    {
      "id": "nokey",
      "role": "tool",
      "name": "openrouter",
      "input": "GET /api/answer",
      "status": "error",
      "tone": "err",
      "output": "GATEWAYS_R0002 · OPENROUTER_API_KEY is not set"
    },
    {
      "id": "ask",
      "role": "user",
      "who": "GET /api/answer",
      "text": "What is a Server Primitive?"
    },
    {
      "id": "call",
      "role": "tool",
      "name": "openrouter",
      "input": "google/gemini-3.8-flash",
      "status": "200",
      "tone": "ok",
      "output": "text returned"
    },
    {
      "id": "reply",
      "role": "agent",
      "who": "route",
      "text": "{ \"text\": \"A Server Primitive is …\" }"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "nokey",
      "hot": "nokey"
    },
    {
      "at": 1700,
      "line": 1,
      "show": "ask",
      "hot": "ask"
    },
    {
      "at": 2800,
      "line": [
        0,
        1
      ],
      "show": "call",
      "hot": "call"
    },
    {
      "at": 4000,
      "line": 2,
      "show": "reply",
      "hot": "reply"
    }
  ],
  "hosts": [],
  "off": []
};

export default spec;
