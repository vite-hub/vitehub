export const playgroundConsoleContributions = [
  {
    id: "auth",
    label: "Auth",
    icon: "i-vitehub-auth",
    description: "Manage users, sessions, organizations, and approved OAuth clients.",
    view: {
      kind: "auth-management",
      notice: "Better Auth owns user data and runs each change through its APIs.",
    },
  },
  {
    description: "Inspect messages that the development outbox captured.",
    icon: "i-vitehub-email",
    id: "email",
    label: "Email",
    view: {
      columns: [
        { key: "subject", label: "Subject" },
        { key: "to", label: "To" },
        { key: "provider", label: "Provider" },
        { filter: true, key: "delivery", label: "Delivery" },
        { key: "captured", label: "Captured" },
      ],
      kind: "record-table",
      notice: "Messages come from the in-memory development outbox of this server runtime on each request. The outbox exists only in `vite dev`, keeps the newest messages up to its limit, and a restart clears it. HTML is shown as escaped source and is never rendered. Use `vitehub email outbox get <id> --html` for the full source.",
    },
  },
  {
    description: "Inspect discovered Rate Limit policies and their source locations.",
    icon: "i-vitehub-rate-limit",
    id: "rate-limits",
    label: "Rate limits",
    view: {
      kind: "definition-catalog",
      notice: "The page lists the policies. Enter a key to read its live counter or to reset it. Counters depend on the driver: the durable-object counter on Cloudflare is one exact counter that every Worker isolate shares, a cloudflare-binding counter checks a local cached count, shares updates asynchronously within each location, and cannot be read or reset, a memory counter exists only in this server process, and a kv counter is one atomic counter that every process and isolate that uses the KV store shares.",
    },
  },
  {
    description: "Inspect discovered Sandbox Task Definitions without starting runtime resources.",
    icon: "i-vitehub-sandbox",
    id: "sandbox-tasks",
    label: "Sandbox tasks",
    view: {
      kind: "definition-catalog",
      notice: "Running Sandbox Tasks, files, processes, logs, ports, and lifecycle state are not included in this build-time catalog.",
    },
  },
  {
    description: "Inspect discovered Workspace Definitions and their source roots.",
    icon: "i-vitehub-workspace",
    id: "workspaces",
    label: "Workspaces",
    view: {
      kind: "definition-catalog",
      notice: "Workspace files, Sources, collections, sync state, and processes are not opened or initialized by this build-time catalog.",
    },
  },
  {
    description: "Inspect discovered Workflow Definitions and their source metadata.",
    icon: "i-vitehub-workflow",
    id: "workflows",
    label: "Workflows",
    view: {
      kind: "definition-catalog",
      notice: "Workflow run history is not exposed by ViteHub's provider-independent Workflow contract yet.",
    },
  },
  {
    description: "Inspect discovered Queue Definitions and their source metadata.",
    icon: "i-vitehub-queue",
    id: "queues",
    label: "Queues",
    view: {
      kind: "definition-catalog",
      notice: "Cloudflare and Vercel do not expose Queue backlog or delivery history through ViteHub. The local provider reports its job directory and job counts in `vitehub queue list`.",
    },
  },
  {
    description: "Inspect Schedule Definitions.",
    icon: "i-vitehub-schedule",
    id: "schedules",
    label: "Schedules",
    view: {
      columns: [
        { key: "schedule", label: "Schedule" },
        { key: "timing", label: "Cron" },
        { key: "manual", label: "Manual" },
      ],
      kind: "record-table",
      notice: "The host runs each Schedule on its cron, in its time zone (UTC by default). A Definition without cron runs when code starts it with `useSchedule(name).start()`; each started Schedule has its own row. Static Definitions can also run from the Console or `vitehub schedule run`, unless they set `manual: false`. A development server allows this. A deployed app allows it only when you set `console: { invoke: true }`.",
    },
  },
] as const

export const playgroundCommentsSection = {
  description: "Read the comment threads of the site and jump to the page.",
  icon: "i-vitehub-comments",
  id: "comments",
  label: "Comments",
  view: {
    columns: [
      { key: "n", label: "#" },
      { key: "subject.id", label: "Subject" },
      { key: "status", label: "Status", format: "status", tones: { open: "info", resolved: "success" } },
      { key: "author.name|author.id", label: "Author" },
      { key: "messages.0.body", label: "Comment", format: "excerpt" },
      { key: "updatedAt", label: "Updated", format: "datetime" },
    ],
    detail: { kind: "comment-thread" },
    filters: [
      { id: "all", input: {}, label: "All" },
      { id: "open", input: { status: "open" }, label: "Open" },
      { id: "resolved", input: { status: "resolved" }, label: "Resolved" },
      { id: "mine", input: { mine: true }, label: "Mine" },
      { id: "mentions", input: { mentions: true }, label: "Mentions" },
    ],
    kind: "operation-view",
    link: { label: "Open on page", template: "{subject.id:path}?comment={n}", when: { equals: "page", path: "subject.kind" } },
    notice: "The list comes from the comments.list operation with your sign-in, so it shows only the threads that authorize lets you read. Without an authorize policy, everyone the Console admits to Comments reads every thread. `vitehub comments list` lists the same threads.",
    operation: "comments.list",
    pagination: { limit: 200, cursor: { id: "id", updatedAt: "updatedAt" } },
  },
} as const

export const playgroundWebhooksSection = {
  description: "See, test, flush, and redeliver the webhooks that the app sends.",
  icon: "i-vitehub-webhooks",
  id: "webhooks",
  label: "Webhooks",
  view: {
    kind: "webhooks",
    notice: "Application lists the destinations defined in code, their triggers and deliveries. The Console shows the host and variable names and hides URL paths and secrets. Admins can disable member endpoints. Only the owner can redeliver to one. When the app enables personal subscriptions, users can manage their own from Personal or the Console MCP.",
  },
} as const

export const playgroundAnalyticsSection = {
  description: "See visitors, page views, and events.",
  icon: "i-vitehub-analytics",
  id: "analytics",
  label: "Analytics",
  view: {
    kind: "analytics",
    notice: "Visitors are counted for each day in UTC, without cookies. A person who returns on another day counts again.",
  },
} as const
