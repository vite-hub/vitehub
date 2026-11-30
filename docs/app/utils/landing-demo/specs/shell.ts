// The shell landing demo. Ported from the landing preview (preview/demos/shell.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// curl is not in commands: the shell blocks it with exit code 126.
import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "shell",
  "type": "rule",
  "label": "Node · just-bash",
  "summary": "docsShell() can run ls, cat, and rg on the docs Workspace and nothing else. rg and ls exit 0. curl is not in the list and exits 126.",
  "files": [
    {
      "path": "server/utils/docs-shell.ts",
      "code": "import { createShellRuntime } from 'vite-hub/shell'\nimport {\n  createJustBashDriver,\n} from 'vite-hub/shell/providers/just-bash'\nimport {\n  createReadonlyWorkspaceFs,\n} from 'vite-hub/shell/workspace'\nimport { useWorkspace } from 'vite-hub/workspace'\n\n// A shell that can only read the docs Workspace\nexport function docsShell() {\n  const docs = useWorkspace('docs')\n  return createShellRuntime({\n    policy: { timeout: 10_000, maxOutputLength: 5_000 },\n    // Bash in JavaScript: no real processes\n    driver: createJustBashDriver({\n      // The only commands it can run\n      commands: ['ls', 'cat', 'rg'],\n      fs: createReadonlyWorkspaceFs(docs.fs),\n    }),\n  })\n}"
    },
    {
      "path": "server/api/search.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { docsShell } from '../utils/docs-shell'\n\n// Find every line that mentions \"auth\"\nexport default defineEventHandler(async () => {\n  const result = await docsShell().exec('rg auth .')\n\n  // Exit code 0 means the command worked\n  return {\n    exitCode: result.exitCode,\n    output: result.stdout,\n  }\n})"
    }
  ],
  "code": [
    {
      "path": "server/utils/docs-shell.ts",
      "lines": [
        "policy: { timeout: 10_000, maxOutputLength: 5_000 },",
        "driver: createJustBashDriver({",
        "commands: ['ls', 'cat', 'rg'],",
        "fs: createReadonlyWorkspaceFs(docs.fs),",
        "}),"
      ]
    },
    {
      "path": "server/api/search.get.ts",
      "lines": [
        "const result = await docsShell().exec('rg auth .')"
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
