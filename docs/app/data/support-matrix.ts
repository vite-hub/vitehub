import { featureSupport, features, impliedFeatures } from "@vite-hub/internal/features";
import type { FeatureHost, FeatureId, HostSupport } from "@vite-hub/internal/features";

export const supportHosts = [
  "local",
  "cloudflare",
  "vercel",
  "netlify",
  "deno",
  "aws-lambda",
  "nitro",
  "node",
] as const;

export type SupportHost = (typeof supportHosts)[number];

export type SupportLevel = "available" | "package" | "local" | "none";

export type SupportMatrixCell = {
  detail: string;
  display?: string;
  status: SupportLevel;
};

export type SupportMatrixHost = {
  icon: string;
  id: SupportHost;
  label: string;
  to?: string;
};

export type SupportMatrixRow = {
  description: string;
  id: string;
  label: string;
  values: Record<SupportHost, SupportMatrixCell>;
};

export type SupportMatrixGroup = {
  anchor?: string;
  label: string;
  rows: SupportMatrixRow[];
};

export const supportMatrixHosts: SupportMatrixHost[] = [
  { id: "local", label: "Local Vite", icon: "i-simple-icons-vite" },
  {
    id: "cloudflare",
    label: "Cloudflare",
    icon: "i-simple-icons-cloudflare",
    to: "/docs/hosts/cloudflare",
  },
  {
    id: "vercel",
    label: "Vercel",
    icon: "i-simple-icons-vercel",
    to: "/docs/hosts/vercel",
  },
  {
    id: "netlify",
    label: "Netlify",
    icon: "i-simple-icons-netlify",
    to: "/docs/hosts/netlify",
  },
  {
    id: "deno",
    label: "Deno",
    icon: "i-simple-icons-deno",
    to: "/docs/hosts/deno",
  },
  {
    id: "aws-lambda",
    label: "AWS Lambda",
    icon: "i-simple-icons-awslambda",
    to: "/docs/hosts#aws-lambda",
  },
  {
    id: "nitro",
    label: "Nitro / UnJS",
    icon: "i-unjs-nitro-mark",
    to: "/docs/frameworks/nitro",
  },
  {
    id: "node",
    label: "Node / self-hosted",
    icon: "i-simple-icons-nodedotjs",
    to: "/docs/hosts/node-self-hosted",
  },
];

const cell = (status: SupportLevel, detail: string, display?: string): SupportMatrixCell => ({
  detail,
  display,
  status,
});

export const supportMatrixCatalogHosts: Record<Exclude<SupportHost, "nitro">, FeatureHost> = {
  local: "dev",
  cloudflare: "cloudflare",
  vercel: "vercel",
  netlify: "netlify",
  deno: "deno",
  "aws-lambda": "aws-lambda",
  node: "node",
};

export function supportLevel(support: HostSupport): SupportLevel {
  if (support.level === "native") return support.guarantee === "process-local" ? "local" : "available";
  return support.level === "explicit" ? "package" : "none";
}

function catalogCell(feature: FeatureId, host: FeatureHost): SupportMatrixCell {
  const support = featureSupport(feature, host, "node");
  const display = support.level === "unsupported" ? "—" : support.display;
  const requirements = impliedFeatures([feature])
    .map((id) => ({ id, support: featureSupport(id, host, "node") }))
    .filter((entry) => entry.support.level !== "native");
  if (!requirements.length || support.level === "unsupported") {
    return cell(supportLevel(support), support.detail, display);
  }
  const unsupported = requirements.some((entry) => entry.support.level === "unsupported");
  const details = requirements.map(({ id, support }) =>
    `Requires ${features[id].title}${support.level === "explicit" ? ` (${support.option})` : ""}: ${support.detail}`);
  const displays = requirements.flatMap(({ id, support }) =>
    support.level !== "explicit" ? [] : [(feature === "webhooks" || feature === "sync") && id === "database" ? "libSQL / D1" : support.display]);
  return cell(
    unsupported ? "none" : "package",
    [support.detail, ...details].join(" "),
    unsupported ? "—" : [feature === "sync" && displays.length ? undefined : display, ...displays].filter(Boolean).join(" + "),
  );
}

function featureRow(
  feature: FeatureId,
  description: string,
  nitro: SupportMatrixCell,
  id: string = feature,
): SupportMatrixRow {
  const catalog = (host: keyof typeof supportMatrixCatalogHosts) =>
    catalogCell(feature, supportMatrixCatalogHosts[host]);
  return {
    description,
    id,
    label: features[feature].title,
    values: {
      local: catalog("local"),
      cloudflare: catalog("cloudflare"),
      vercel: catalog("vercel"),
      netlify: catalog("netlify"),
      deno: catalog("deno"),
      "aws-lambda": catalog("aws-lambda"),
      nitro,
      node: catalog("node"),
    },
  };
}

const serverPrimitives: SupportMatrixGroup = {
  anchor: "server-primitives",
  label: "Server primitives",
  rows: [
    featureRow("browser", "Provider-backed browser operations", cell(
      "package",
      "Browser Definitions start a local Chromium on a Node.js server preset, or connect to the Chromium at `BROWSER_CDP_URL`.",
      "Local Chromium",
    )),
    featureRow("blob", "Object storage", cell(
      "package",
      "Uses the Blob driver selected for the deployment host.",
      "Host driver",
    )),
    featureRow("compress", "Response compression and weak body ETags", cell(
      "package",
      "Compresses with node:zlib on Node presets, delegates coding to the edge on Cloudflare, Vercel, Netlify, and Deno, and returns uncompressed responses with weak ETag and 304 validation on AWS Lambda.",
      "Node zlib / Host edge",
    )),
    featureRow("cache", "Nitro cache storage", cell(
      "package",
      "Uses the cache driver selected for the deployment host.",
      "Host driver",
    )),
    featureRow("daemon", "Long-running server work", cell(
      "package",
      "ViteHub generates a Nitro startup plugin for Node servers and a Durable Object for Cloudflare.",
      "Nitro plugin",
    )),
    featureRow("database", "Named SQL databases", cell(
      "available",
      "Nuxt can wire one Cloudflare D1 host resource for Nuxt Content and Nitro.",
      "Nuxt D1",
    )),
    featureRow("device", "Stored browser reads in IndexedDB", cell(
      "available",
      "Runs in the browser using IndexedDB with an in-memory fallback. No Nitro host limit.",
      "IndexedDB",
    )),
    featureRow("email", "Transactional email delivery", cell(
      "package",
      "Uses the explicit ViteHub Email driver selected for the deployment host.",
      "Host driver",
    )),
    featureRow("kv", "Key-value storage", cell(
      "package",
      "Uses the KV driver selected for the deployment host.",
      "Host driver",
    )),
    featureRow("queue", "Message delivery", cell(
      "package",
      "Cloudflare Queue bindings, Netlify Async Workloads, or the Vercel Queues runtime client can be composed through Nitro output.",
      "Cloudflare / Netlify / Vercel",
    )),
    featureRow("quotas", "Plan limits for each user", cell(
      "package",
      "Counters and holds live in the app's Database: SQLite, libSQL, D1, or Postgres. Reserve and commit run in its transactions.",
      "Host database",
    )),
    featureRow("rateLimit", "Atomic request budgets", cell(
      "package",
      "Cloudflare Nitro presets count in a Durable Object. Vercel Nitro presets count in the KV store of the app.",
      "Cloudflare / KV",
    ), "rate-limit"),
    featureRow("realtime", "Authoritative collaborative rooms", cell(
      "package",
      "Cloudflare Nitro output uses Durable Objects. Node servers and Vercel Functions share rooms through Postgres or Redis.",
      "Host driver",
    )),
    featureRow("sandbox", "Isolated command execution", cell(
      "package",
      "Uses Cloudflare Sandbox or Vercel Sandbox on those Nitro hosts, and a Docker container on the Node host.",
      "Cloudflare / Vercel / Docker",
    )),
    featureRow("schedule", "Static schedules and schedules that code starts", cell(
      "available",
      "Nitro Provider Wake, or the process runtime on a long-lived host. `useSchedule(name).start()` needs Workflow.",
      "Provider Wake",
    )),
    featureRow("shell", "Bounded server shell execution", cell(
      "available",
      "Just Bash runs in the server process on every Nitro host with no OS processes.",
      "Just Bash / Sandbox",
    )),
    featureRow("source", "Read-only file, GitHub, and MCP Sources", cell(
      "available",
      "Local file and glob loaders bundle literal matches at build time; GitHub and MCP loaders read over the network.",
      "Source",
    )),
    featureRow("sync", "Local-first synced SQLite tables", cell(
      "package",
      "Sync routes run through generated Nitro handlers backed by a SQLite, libSQL, or D1 Default Database.",
      "SQLite / libSQL / D1",
    )),
    featureRow("webhooks", "Signed outgoing webhooks with retries", cell(
      "package",
      "Stores deliveries in a SQLite Default Database and sends them through the host Queue.",
      "Queue + Database",
    )),
    featureRow("workflow", "Durable execution", cell(
      "package",
      "Uses the Workflow provider selected for the deployment host.",
      "Host provider",
    )),
    featureRow("workspace", "Agent file-tree state", cell(
      "package",
      "Runtime setup uses the Workspace Store selected for the host.",
      "Host store",
    )),
  ],
};

const applicationFeatures: SupportMatrixGroup = {
  anchor: "application-features",
  label: "Agents and app features",
  rows: [
    featureRow("agent", "Agents with tools and Capabilities", cell(
      "package",
      "Agent chat and webhook routes run through generated Nitro handlers.",
      "Agent routes",
    )),
    featureRow("analytics", "Page views and app events", cell(
      "package",
      "Keeps events in the default Database of the app, in KV, or in Cloudflare Analytics Engine, Plausible, PostHog, or Umami.",
      "Host database",
    )),
    featureRow("auth", "Sign-in, sessions, and organizations", cell(
      "package",
      "The Auth route runs through a generated Nitro handler.",
      "Auth route",
    )),
    featureRow("channels", "Chat messages delivered to Agents", cell(
      "package",
      "Channel webhooks run through the generated Agent routes.",
      "Agent routes",
    )),
    featureRow("choices", "Validated selections from user text", cell(
      "available",
      "Runs on every Nitro host over fetch through an AI Gateway or AI SDK model.",
      "AI Gateways",
    )),
    featureRow("cms", "Editable Content collections", cell(
      "package",
      "The editable starter uses a SQLite-compatible Database and the host's Blob store, or a GitHub repository.",
      "SQLite-compatible Database + Blob",
    )),
    featureRow("comments", "Comments on app pages", cell(
      "package",
      "Comments use the Database selected for the deployment host.",
      "Host database",
    )),
    featureRow("connections", "OAuth and API key grants", cell(
      "package",
      "Connection grants use the Database selected for the deployment host.",
      "Host database",
    )),
    featureRow("console", "Inspection and operations UI", cell(
      "package",
      "The Console endpoint runs in the Nitro output of the selected host. The Console at console.vitehub.dev calls it with signed requests.",
      "Nitro routes",
    )),
    featureRow("content", "Editable Markdown documents", cell(
      "package",
      "The editable starter uses a SQLite-compatible Database and the host's Blob store. The optional GitHub store replaces Blob, not Database.",
      "SQLite-compatible Database + Blob",
    )),
    featureRow("env", "Typed variables and secrets", cell(
      "package",
      "Variables are validated at build and in the Nitro output of the selected host.",
      "Nitro runtime",
    )),
    featureRow("flags", "Feature flags with rules and user choices", cell(
      "package",
      "The flags route and its rules run through the generated Nitro handlers and Database.",
      "Host database",
    )),
    featureRow("forge", "GitHub, GitLab, Forgejo, and Gitea identities", cell(
      "available",
      "Runs on every Nitro host over HTTP using server environment credentials.",
      "GitHub / GitLab / Forgejo / Gitea",
    )),
    featureRow("forms", "Validated forms with inbox storage", cell(
      "package",
      "Form routes and inbox storage run through the generated Nitro handlers and Database.",
      "Host database",
    )),
    featureRow("gateways", "Shared AI gateway objects", cell(
      "available",
      "Runs on every Nitro host over fetch with no extra runtime requirement.",
      "HTTP",
    )),
    featureRow("i18n", "Source-text messages in the request locale", cell(
      "available",
      "Requires Nitro 3 with request async context, or Nuxt 5.",
      "Nitro 3",
    )),
    featureRow("mcp", "The app's own MCP server", cell(
      "package",
      "The MCP route runs in the Nitro output of the selected host.",
      "Nitro route",
    )),
    featureRow("search", "Full-text search over the app's own rows", cell(
      "package",
      "The index lives in the app's Database: SQLite FTS5 on SQLite, libSQL, and D1, and tsvector on Postgres.",
      "Host database",
    )),
    featureRow("observability", "Request logs, log sources, and Agent telemetry", cell(
      "package",
      "Evlog runs in the Nitro output of the selected host.",
      "Evlog",
    )),
    featureRow("payments", "One-time Stripe Checkout payments", cell(
      "package",
      "Checkout and the signed Stripe webhook run in the generated Nitro handler. Orders are rows in the host database.",
      "Stripe + host database",
    )),
    featureRow("webPush", "Web Push notifications", cell(
      "package",
      "Keeps subscriptions and keys in the default Database of the app.",
      "Host database",
    ), "web-push"),
  ],
};

const syncSupportGroup: SupportMatrixGroup = {
  label: "Sync",
  rows: [{
    id: "sync",
    label: "Sync",
    description: "Offline edits for SQLite tables",
    values: {
      local: cell("available", "Uses the default local SQLite Database.", "SQLite"),
      cloudflare: cell("available", "Uses a Cloudflare D1 binding.", "D1"),
      vercel: cell("package", "Configure hosted libSQL or Cloudflare D1 over HTTP. Local SQLite is not supported in Vercel functions.", "libSQL / D1 HTTP"),
      netlify: cell("package", "Configure hosted libSQL or Cloudflare D1 over HTTP.", "libSQL / D1 HTTP"),
      deno: cell("none", "Sync does not support Deno.", "—"),
      "aws-lambda": cell("package", "Configure hosted libSQL or Cloudflare D1 over HTTP. Local SQLite does not persist across Lambda invocations.", "libSQL / D1 HTTP"),
      nitro: cell("package", "Uses the SQLite-compatible Database driver of the deployment host.", "Host driver"),
      node: cell("available", "Use local SQLite or configure hosted libSQL.", "SQLite / libSQL"),
    },
  }],
};

export const supportMatrixGroups: SupportMatrixGroup[] = [
  {
    label: "Runtime",
    rows: [
      {
        id: "runtime-helpers",
        label: "Runtime helpers",
        description: "Application imports and handlers",
        values: {
          local: cell(
            "available",
            "Active package integrations expose their application imports and generated registries.",
          ),
          cloudflare: cell(
            "package",
            "Blob, Database, KV, Queue, Rate Limit, Sandbox, Schedule, Workflow, and Workspace have Cloudflare providers. Browser and Agent add package-owned support.",
          ),
          vercel: cell(
            "package",
            "Blob, Database, KV, Queue, Sandbox, Schedule, Workflow, and Workspace have Vercel providers. Agent routes have separate package output.",
          ),
          netlify: cell(
            "package",
            "Blob uses netlify-blobs. Queue uses Netlify Async Workloads, so Netlify keeps the jobs. Agent HTTP routes and static Schedules have generated function output.",
          ),
          deno: cell(
            "package",
            "Agent chat and webhook routes, static Schedule wake output, and KV with deno-kv are supported.",
          ),
          "aws-lambda": cell(
            "package",
            "Builds a Nitro aws-lambda bundle for Node 24. Blob uses S3 with the Lambda execution role, and KV needs shared storage. Set `workflow.postgres.url` to select OpenWorkflow.",
          ),
          nitro: cell(
            "package",
            "Auth and Agent handlers, the Schedule Nitro bridge, Workspace runtime setup, and Database Nuxt D1 wiring are supported.",
          ),
          node: cell(
            "package",
            "Server APIs and handlers run when their selected driver supports Node.",
          ),
        },
      },
      {
        id: "local-providers",
        label: "Local providers",
        description: "State and execution without a cloud account",
        values: {
          local: cell(
            "available",
            "Blob fs, KV fs-lite, Rate Limit memory, and Workspace local or memory cover common local state.",
          ),
          cloudflare: cell(
            "package",
            "CI on main builds Cloudflare output and runs the primitive playground locally. Browser has output contract tests.",
          ),
          vercel: cell(
            "package",
            "CI on main builds Vercel output and runs the primitive playground against local service adapters.",
          ),
          netlify: cell("package", "CI runs the real-project fixture through Netlify CLI."),
          deno: cell(
            "package",
            "deno-kv and generated Agent or Schedule output run locally with the documented Deno permissions.",
          ),
          "aws-lambda": cell(
            "package",
            "CI builds the aws-lambda host fixture locally. Development uses local providers without AWS credentials.",
          ),
          nitro: cell(
            "none",
            "Nitro is host integration glue, not a ViteHub storage or execution provider.",
          ),
          node: cell(
            "local",
            "Blob fs, KV fs-lite, Rate Limit memory, and Workspace local or memory are single-process development providers.",
          ),
        },
      },
    ],
  },
  serverPrimitives,
  applicationFeatures,
  {
    anchor: "deployment",
    label: "Output",
    rows: [
      {
        id: "provisioning",
        label: "Provisioning",
        description: "Resources ViteHub can create",
        values: {
          local: cell("none", "Local providers do not need hosted resource provisioning."),
          cloudflare: cell(
            "package",
            "ViteHub can provision R2 buckets, D1 databases, KV namespaces, and Cloudflare Queues.",
          ),
          vercel: cell(
            "package",
            "ViteHub can create a Blob store and configure the project environment with VERCEL_TOKEN and VERCEL_PROJECT_ID.",
          ),
          netlify: cell("none", "ViteHub does not provide Netlify provisioning."),
          deno: cell("none", "ViteHub does not provide Deno provisioning."),
          "aws-lambda": cell("none", "ViteHub does not provide AWS Lambda provisioning, link, or deploy."),
          nitro: cell("none", "ViteHub does not provide Nitro provisioning."),
          node: cell("none", "ViteHub does not provide one self-hosted provisioning plan."),
        },
      },
    ],
  },
];

const webhooksSupport: SupportMatrixGroup = {
  label: "Webhooks",
  rows: [{
    id: "webhooks",
    label: "Queued Webhooks",
    description: "Webhook Definitions need a Queue and a SQLite-compatible Default Database. Postgres is not supported.",
    values: {
      local: cell("local", "The dev server runs Queue jobs and stores deliveries in a local SQLite file.", "Dev Queue + SQLite"),
      node: cell("package", "Use the local Queue with a SQLite file on a lasting disk or a libSQL Default Database.", "Local Queue + SQLite or libSQL"),
      cloudflare: cell("package", "Use Cloudflare Queues with a D1 Default Database.", "Cloudflare Queues + D1"),
      vercel: cell("package", "Use Vercel Queues with a libSQL Default Database.", "Vercel Queues + libSQL"),
      netlify: cell("none", "Queued Webhooks support is not documented for Netlify."),
      deno: cell("none", "Deno has no Queue provider for Webhook Definitions."),
      "aws-lambda": cell("none", "AWS Lambda has no Queue provider for Webhook Definitions."),
      nitro: cell("package", "Use the Queue and SQLite-compatible Default Database for the deployment host.", "Depends on deployment host"),
    },
  }],
};

export function supportMatrixGroupsForRows(rows?: string, feature?: "sync" | "webhooks"): SupportMatrixGroup[] {
  const groups = feature === "sync" ? [syncSupportGroup]
    : feature === "webhooks" ? [webhooksSupport]
    : supportMatrixGroups;
  if (rows === undefined) return groups;
  const ids = new Set(rows.split(/[,\s]+/));
  return groups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => ids.has(row.id)) }))
    .filter((group) => group.rows.length > 0);
}

const markdownHostLabels: Record<SupportHost, string> = {
  local: "Local Vite",
  cloudflare: "Cloudflare",
  vercel: "Vercel",
  netlify: "Netlify",
  deno: "Deno",
  "aws-lambda": "AWS Lambda",
  nitro: "Nitro and UnJS",
  node: "Node and self-hosted",
};

const markdownTables = {
  "server-primitives": { group: serverPrimitives, heading: "Primitive" },
  "application-features": { group: applicationFeatures, heading: "Feature" },
};

export function renderSupportMatrixMarkdownTable(anchor: keyof typeof markdownTables): string {
  const { group, heading } = markdownTables[anchor];
  const lines = [
    `| ${heading} | ${supportHosts.map((host) => markdownHostLabels[host]).join(" | ")} |`,
    `| --- | ${supportHosts.map(() => "---").join(" | ")} |`,
  ];
  for (const row of group.rows) {
    const cells = supportHosts.map((host) => row.values[host].display ?? "—");
    lines.push(`| ${row.label} | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

export const supportLevels: SupportLevel[] = ["available", "package", "local", "none"];

export const supportMatrixStatuses: Record<SupportLevel, { description: string; label: string }> = {
  available: {
    label: "Available",
    description: "A built-in provider or generated output works on this host.",
  },
  package: {
    label: "Package-specific",
    description:
      "Support belongs to the named package, an explicit provider choice, or generated output, not to the host as a whole.",
  },
  local: {
    label: "Local-only",
    description: "The provider keeps state in one process. Use it for development or a single-process server.",
  },
  none: {
    label: "Not provided",
    description: "ViteHub has no provider or output for this host.",
  },
};
