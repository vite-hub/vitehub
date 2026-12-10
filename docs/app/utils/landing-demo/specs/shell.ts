import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "shell",
  "type": "rule",
  "label": "Node · just-bash",
  "summary": "docsShell() can run ls, cat, and rg on the docs Workspace and nothing else. rg and ls exit 0. curl is not in the list and exits 126.",
  "files": [
    {
      "path": "server/utils/docs-shell.ts",
      "code": "import { useShell } from 'vite-hub/shell'\nimport { useWorkspace } from 'vite-hub/workspace'\n\n// A shell that can only read the docs Workspace\nexport function docsShell(policy = {}) {\n  return useShell({\n    workspace: useWorkspace('docs'),\n    // The only commands it can run\n    commands: ['ls', 'cat', 'rg'],\n    policy: { timeout: '10s', maxOutputLength: 5_000, ...policy },\n  })\n}"
    },
    {
      "path": "server/api/search.get.ts",
      "code": "import { defineEventHandler } from 'vite-hub/server'\nimport { docsShell } from '../utils/docs-shell'\n\n// Find every line that mentions \"auth\"\nexport default defineEventHandler(async () => {\n  const [error, result] = await docsShell().exec('rg auth .')\n  if (error) throw error\n\n  // Exit code 0 means the command worked\n  return {\n    exitCode: result.exitCode,\n    output: result.stdout,\n  }\n})"
    }
  ],
  "code": [
    {
      "path": "server/utils/docs-shell.ts",
      "lines": [
        "workspace: useWorkspace('docs'),",
        "commands: ['ls', 'cat', 'rg'],",
        "policy: { timeout: '10s', maxOutputLength: 5_000, ...policy },"
      ]
    },
    {
      "path": "server/api/search.get.ts",
      "lines": [
        "const [error, result] = await docsShell().exec('rg auth .')"
      ]
    }
  ],
  "rows": [
    {
      "id": "rg",
      "req": "exec('rg auth .')",
      "status": "exit 0",
      "tone": "ok",
      "verdict": "allow",
      "body": "README.md:1:# ViteHub auth"
    },
    {
      "id": "ls",
      "req": "exec('ls')",
      "status": "exit 0",
      "tone": "ok",
      "verdict": "allow",
      "body": "README.md\nintro.md"
    },
    {
      "id": "curl",
      "req": "exec('curl https://example.com')",
      "status": "exit 126",
      "tone": "err",
      "verdict": "deny",
      "body": "curl is not in commands"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        2,
        5
      ],
      "show": "rg",
      "hot": "rg"
    },
    {
      "at": 1600,
      "line": [
        2,
        3
      ],
      "show": "ls",
      "hot": "ls"
    },
    {
      "at": 3000,
      "line": 2,
      "show": "curl",
      "hot": "curl"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "just-bash"
    ],
    [
      "Cloudflare",
      "just-bash"
    ]
  ],
  "off": []
};

export default spec;
