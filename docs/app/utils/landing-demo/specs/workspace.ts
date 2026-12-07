import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "workspace",
  "type": "rule",
  "label": "Node · local files",
  "summary": "The Workspace lists docs/intro.md from your docs folder. A draft write to drafts/hello.md is allowed. A write to docs/intro.md is denied. diff() shows the one new file.",
  "files": [
    {
      "path": "server/workspaces/docs.ts",
      "code": "import { defineWorkspace, glob } from 'vite-hub/workspace'\n\n// This file defines the docs Workspace.\nexport default defineWorkspace({\n  sources: {\n    // Markdown from your docs folder\n    docs: glob({ cwd: 'docs', include: '**/*.md' }),\n  },\n  rules: {\n    // Your files stay read-only\n    'docs/**': { write: false },\n  },\n})"
    },
    {
      "path": "server/api/drafts.post.ts",
      "code": "import { defineEventHandler } from 'vite-hub/server'\nimport { useWorkspace } from 'vite-hub/workspace'\n\n// Write a draft, return the change\nexport default defineEventHandler(async () => {\n  const docs = useWorkspace('docs', { mode: 'write' })\n\n  const [writeError] = await docs.fs.writeFile('drafts/hello.md', '# Hello')\n  if (writeError) throw writeError\n\n  const [diffError, changes] = await docs.diff()\n  if (diffError) throw diffError\n  return changes\n})"
    }
  ],
  "code": [
    {
      "path": "server/workspaces/docs.ts",
      "lines": [
        "docs: glob({ cwd: 'docs', include: '**/*.md' }),",
        "'docs/**': { write: false },"
      ]
    },
    {
      "path": "server/api/drafts.post.ts",
      "lines": [
        "const docs = useWorkspace('docs', { mode: 'write' })",
        "const [writeError] = await docs.fs.writeFile('drafts/hello.md', '# Hello')",
        "const [diffError, changes] = await docs.diff()"
      ]
    }
  ],
  "rows": [
    {
      "id": "glob",
      "req": "docs.fs.glob('**/*.md')",
      "status": "read",
      "tone": "ok",
      "verdict": "allow",
      "body": "[\"docs/intro.md\"]"
    },
    {
      "id": "draft",
      "req": "writeFile('drafts/hello.md')",
      "status": "write",
      "tone": "ok",
      "verdict": "allow",
      "body": "# Hello"
    },
    {
      "id": "deny",
      "req": "writeFile('docs/intro.md')",
      "status": "write",
      "tone": "err",
      "verdict": "deny",
      "body": "WORKSPACE_SOURCE_READ_ONLY"
    },
    {
      "id": "diff",
      "req": "docs.diff()",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "+ drafts/hello.md"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "glob",
      "hot": "glob"
    },
    {
      "at": 1500,
      "line": [
        2,
        3
      ],
      "show": "draft",
      "hot": "draft"
    },
    {
      "at": 2800,
      "line": 1,
      "show": "deny",
      "hot": "deny"
    },
    {
      "at": 4100,
      "line": 4,
      "show": "diff",
      "hot": "diff"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "local files"
    ],
    [
      "Cloudflare",
      "Artifacts or GitHub"
    ],
    [
      "Vercel",
      "Blob or GitHub"
    ]
  ],
  "off": []
};

export default spec;
