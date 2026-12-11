import type { DocsIcons } from "@vite-hub/docs";

export const docsIcons: Partial<DocsIcons> = {
  family: ["i-lucide-", "i-vitehub-"],
  page: "i-lucide-file-text",
  section: "i-lucide-folder",
  aliases: {
    "i-simple-icons-vite": "i-lucide-zap",
    "i-simple-icons-cloudflare": "i-lucide-cloud",
    "i-simple-icons-vercel": "i-lucide-triangle",
    "i-vscode-icons-file-type-markdown": "i-lucide-file-text",
  },
  sections: {
    "ai-resources": "i-lucide-brain",
  },
  pages: {
    "/docs/agents": "i-lucide-activity",
    "/docs/agents/capabilities": "i-lucide-sliders-horizontal",
    "/docs/getting-started/how-vitehub-works": "i-lucide-book-marked",
    "/docs/frameworks": "i-lucide-layout-grid",
    "/docs/frameworks-hosts": "i-lucide-zap",
    "/docs/getting-started": "i-lucide-book-open",
    "/docs/getting-started/server-primitives": "i-lucide-box",
    "/docs/reference": "i-lucide-package",
  },
};
