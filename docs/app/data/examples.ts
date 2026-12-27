import type { InitTemplate } from "../../../packages/cli/src/setup/init-template.ts";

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
  slug: InitTemplate;
  preview: ExamplePreview;
  source: string;
  startPath: string;
  deploy: string;
  browser?: true;
}

export type Example = PendingProject | PublishedProject | PendingTemplate | PublishedTemplate;

export const packageManagers = ["pnpm", "npm", "bun"] as const;
export type PackageManager = (typeof packageManagers)[number];

export function templateCommand(slug: InitTemplate, packageManager: PackageManager = "pnpm", yes = false): string {
  const args = `${slug.startsWith("my-") ? slug : `my-${slug}`} --template ${slug}${yes ? " --yes" : ""}`;
  return packageManager === "npm" ? `npm create vitehub@latest -- ${args}` : `${packageManager} create vitehub@latest ${args}`;
}

export function templatePrompt(template: PublishedTemplate): string {
  return [
    `Create a ViteHub app from the ${template.name} template. Run \`${templateCommand(template.slug, "pnpm", true)}\`.`,
    `Open \`${template.startPath}\` first, and read \`README.md\` for the setup.`,
    `To deploy, run \`${template.deploy}\`.`,
    `https://vitehub.dev/raw/templates/${template.slug}.md has the details.`,
  ].join(" ");
}

export const publishedTemplates = (): PublishedTemplate[] => examples.filter((example): example is PublishedTemplate => example.kind === "template" && example.status === "published");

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
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent",
    startPath: "server/agents/assistant.ts",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
    browser: true,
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
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard",
    startPath: "server/auth.ts",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
    browser: true,
  },
  {
    slug: "jobs",
    name: "Jobs",
    description: "Review your repositories every night. Run their tests in a Sandbox, post a commit status and email a digest.",
    builtWith: ["Schedule", "Workflow", "Queue", "Sandbox", "Forge", "Realtime", "Email", "Database", "Auth"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/jobs-template.png",
      width: 1280,
      height: 720,
      alt: "Jobs template with two repositories, the result of their last review, and a list of recent runs.",
      source: "https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/jobs/.github/screenshot.png",
    },
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/jobs",
    startPath: "server/workflows/review.ts",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
  },
  {
    slug: "cms",
    name: "CMS",
    description: "Edit the pages of a website in a local Console. Compare a draft with the published page, then publish.",
    builtWith: ["Content", "CMS", "Comments", "Database", "Blob", "Workspaces"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/cms-template.png",
      width: 1280,
      height: 800,
      alt: "CMS template with the home page of the Northping example site.",
      source: "https://github.com/vite-hub/vitehub/blob/main/templates/nuxt/cms/screenshot.png",
    },
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/cms",
    startPath: "server/content.ts",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
  },
  {
    slug: "starter",
    name: "Starter",
    description: "Count page visits in KV from two API routes. The smallest app, with Vite and Nitro.",
    builtWith: ["KV"],
    kind: "template",
    status: "published",
    preview: {
      kind: "screenshot",
      src: "/examples/starter-template.png",
      width: 1280,
      height: 800,
      alt: "Starter template with the server status, the number of visits in KV, and a button that records a visit.",
      source: "https://github.com/vite-hub/vitehub/blob/main/templates/vite/starter/screenshot.png",
    },
    source: "https://github.com/vite-hub/vitehub/tree/main/templates/vite/starter",
    startPath: "server/api/visits.post.ts",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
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
    source: "https://github.com/vite-hub/calories",
    startPath: "server/agents/calories/agent.ts",
    deploy: "pnpm run deploy",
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
    source: "https://github.com/vite-hub/email-labeller",
    startPath: "labeller.config.ts",
    deploy: "pnpm run deploy",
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
    source: "https://github.com/vite-hub/my-pull-requests",
    startPath: "app/pages/index.vue",
    deploy: "pnpm exec vitehub deploy --host cloudflare",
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
