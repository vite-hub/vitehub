interface ExampleBase {
  slug: string;
  name: string;
  description: string;
  builtWith: readonly string[];
  website?: string;
}

export type ExamplePreview =
  | { kind: "mockup"; app: "drop" | "calories"; alt: string }
  | { kind: "screenshot"; src: string; width: number; height: number; alt: string; source: string };

interface PendingProject extends ExampleBase {
  kind: "project";
  status: "pending";
  action: {
    kind: "source";
    label: "Source unavailable";
  };
  publicationNote: string;
}

interface PublishedProject extends ExampleBase {
  kind: "project";
  status: "published";
  preview: ExamplePreview;
  action: {
    kind: "source";
    label: "View source";
    to: string;
  };
}

interface PendingTemplate extends ExampleBase {
  kind: "template";
  status: "pending";
  action: {
    kind: "use";
    label: "Template unavailable";
  };
  publicationNote: string;
  startPath: string;
}

interface PublishedTemplate extends ExampleBase {
  kind: "template";
  status: "published";
  preview: ExamplePreview;
  action: {
    kind: "use";
    label: "Use template";
    to: string;
  };
  startPath: string;
}

interface BrowserTemplate extends ExampleBase {
  kind: "template";
  status: "published";
  preview: ExamplePreview;
  action: {
    kind: "open";
    label: "Open in browser";
    to: string;
  };
  source: string;
  command: string;
  startPath: string;
}

export type Example = PendingProject | PublishedProject | PendingTemplate | PublishedTemplate | BrowserTemplate;

const fyi = {
  slug: "vitehub-fyi",
  name: "vitehub.fyi",
  description: "A gallery of ViteHub sites submitted through Bluesky or a form.",
  builtWith: ["Daemon", "Queue", "Browser", "Schedule", "Channels", "Database", "Blob", "Forms", "KV", "Rate Limit", "UI"],
  status: "pending",
  publicationNote: "The source is not public yet.",
} as const;

export const examples: readonly Example[] = [
  {
    slug: "drop",
    name: "Drop",
    description: "Share a private review link and comment on documents and apps your Agent creates.",
    builtWith: ["Auth", "Database", "Blob", "KV", "Rate Limit", "Browser", "Schedule"],
    website: "https://drop.vitehub.dev",
    kind: "project",
    status: "published",
    preview: {
      kind: "mockup",
      app: "drop",
      alt: "App mockup of a document review in Drop, with a highlighted passage and a reviewer comment.",
    },
    action: {
      kind: "source",
      label: "View source",
      to: "https://github.com/vite-hub/drop",
    },
  },
  {
    ...fyi,
    kind: "project",
    action: {
      kind: "source",
      label: "Source unavailable",
    },
  },
  {
    ...fyi,
    kind: "template",
    action: {
      kind: "use",
      label: "Template unavailable",
    },
    startPath: "server/daemons/firehose.ts",
  },
  {
    slug: "agent",
    name: "Agent",
    description: "Chat with an Agent on the web, Slack or Discord. The browser demo emulates AI without an API key.",
    builtWith: ["Agent Definitions", "Auth", "Gateways", "Connections", "Channels", "Workspaces", "Blob", "Rate Limit"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/agent-template.png",
      width: 1280,
      height: 800,
      alt: "Agent template with an empty chat list, a message box with a model picker, and four suggested prompts.",
      source: "https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/agent/screenshot.png",
    },
    action: {
      kind: "open",
      label: "Open in browser",
      to: "/templates/agent",
    },
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent",
    command: "pnpm dlx vite-hub init my-agent --template agent",
    startPath: "server/agents/assistant.ts",
  },
  {
    slug: "dashboard",
    name: "Dashboard",
    description: "Triage customer feedback, publish posts and ask an Agent about trends. The browser demo emulates AI without an API key.",
    builtWith: ["Auth", "Database", "Forms", "Sync", "Agent Definitions", "MCP", "Choices", "Content", "Comments", "Webhooks"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/dashboard-template.png",
      width: 1280,
      height: 800,
      alt: "Dashboard template with an Inbox page that shows four counters and a list of customer feedback with status menus.",
      source: "https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/dashboard/screenshot.png",
    },
    action: {
      kind: "open",
      label: "Open in browser",
      to: "/templates/dashboard",
    },
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard",
    command: "pnpm dlx vite-hub init my-dashboard --template dashboard",
    startPath: "server/auth.ts",
  },
  {
    slug: "calories",
    name: "Calories",
    description: "Log meals from Telegram messages, photos or voice notes. Calorie and protein estimates are experimental and can be inaccurate.",
    builtWith: ["Agent Definitions", "Channels", "Database", "Blob"],
    kind: "template",
    status: "published",
    preview: {
      kind: "mockup",
      app: "calories",
      alt: "App mockup of the Calories meal journal with sample calorie totals, protein totals, and saved meals.",
    },
    action: {
      kind: "use",
      label: "Use template",
      to: "https://github.com/vite-hub/calories/generate",
    },
    startPath: "server/agents/calories/agent.ts",
  },
  {
    slug: "email-labeller",
    name: "Email labeller",
    description: "Apply your Gmail rules first and let Jev label the rest. Runs on Cloudflare Workers or Docker.",
    builtWith: ["Agent Definitions", "Channels", "Gateways", "Schedule", "KV"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/email-labeller.svg",
      width: 1280,
      height: 400,
      alt: "Email labeller banner: labels new Gmail with your rules first and Jev for the rest.",
      source: "https://github.com/vite-hub/email-labeller/blob/main/.github/banner.svg",
    },
    action: {
      kind: "use",
      label: "Use template",
      to: "https://github.com/vite-hub/email-labeller/generate",
    },
    startPath: "labeller.config.ts",
  },
  {
    slug: "my-pull-requests",
    name: "My Pull Requests",
    description: "Track your public GitHub pull requests and issues. Get a monthly recap by email.",
    builtWith: ["Sources", "Collections", "Schedule", "Workflow", "KV", "Email"],
    kind: "template",
    status: "published",
    website: "https://prs.onmax.me",
    preview: {
      kind: "screenshot",
      src: "/examples/my-pull-requests.jpg",
      width: 1280,
      height: 720,
      alt: "My Pull Requests app showing contribution totals and a list of recent GitHub pull requests.",
      source: "https://github.com/vite-hub/my-pull-requests/blob/main/.github/assets/landing.jpg",
    },
    action: {
      kind: "use",
      label: "Use template",
      to: "https://github.com/vite-hub/my-pull-requests/generate",
    },
    startPath: "app/pages/index.vue",
  },
  {
    slug: "nuxt-agent",
    name: "Nuxt Agent",
    description: "Ask about Nuxt by text or voice on Telegram. The Agent uses Nuxt’s MCP server and public docs.",
    builtWith: ["Agent Definitions", "MCP", "Workspaces", "Channels", "Rate Limit", "Workflow"],
    kind: "template",
    status: "pending",
    action: {
      kind: "use",
      label: "Template unavailable",
    },
    publicationNote: "Requires a license and Node 24 support locally and on Vercel.",
    startPath: "server/agents/nuxt/agent.ts",
  },
  {
    slug: "babysitter",
    name: "Babysitter",
    description: "Schedule Agent work on pull requests in trusted-host worktrees.",
    builtWith: ["Agent Definitions", "Schedule"],
    kind: "project",
    status: "pending",
    action: {
      kind: "source",
      label: "Source unavailable",
    },
    publicationNote: "Requires a public repository and a license.",
  },
];
