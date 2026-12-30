import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";

import type { KnipConfiguration, WorkspaceProjectConfig } from "knip";
import * as v from "valibot";

const root = import.meta.dirname;

function readText(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function matching(dir: string, patterns: string[]): string[] {
  return [...new Set(patterns)]
    .filter(pattern => globSync(pattern, { cwd: join(root, dir), exclude: path => /(?:^|\/)(?:node_modules|dist)(?:\/|$)/.test(path) }).length > 0)
    .sort();
}

function manifestTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(manifestTargets);
  if (value && typeof value === "object") return Object.values(value).flatMap(manifestTargets);
  return [];
}

function toSource(target: string): string | undefined {
  if (!target.startsWith("./dist/") || target.endsWith(".iife.js")) return;
  const path = target.replace(/^\.\/dist\//, "src/");
  if (/\.m?js$/.test(path)) return path.replace(/\.m?js$/, ".{ts,mts,tsx,js,mjs}");
  if (path.endsWith(".css")) return path;
}

const manifestSchema = v.object({
  bin: v.optional(v.unknown()),
  exports: v.optional(v.unknown()),
  imports: v.optional(v.record(v.string(), v.unknown())),
});

function packageManifest(dir: string) {
  return v.parse(manifestSchema, JSON.parse(readText(join(dir, "package.json"))));
}

function manifestEntries(dir: string): string[] {
  const manifest = packageManifest(dir);
  return manifestTargets([manifest.exports, manifest.imports, manifest.bin]).flatMap(target => toSource(target) ?? []);
}

function importPaths(dir: string): Record<string, string[]> {
  return Object.fromEntries(Object.entries(packageManifest(dir).imports ?? {}).flatMap(([specifier, target]) => {
    const sources = [...new Set(manifestTargets(target).flatMap(path => toSource(path) ?? []))];
    return sources.length ? [[specifier, sources]] : [];
  }));
}

function viteConfigEntries(dir: string): string[] {
  const configs = readdirSync(join(root, dir)).filter(name => name === "vite.config.ts" || name.endsWith(".vite.config.ts"));
  return configs.flatMap(name => [
    ...name === "vite.config.ts" ? [] : [name],
    ...[...readText(join(dir, name)).matchAll(/["'`]((?:\.\/)?(?:src|runtime|server)\/[^"'`\s${}]+\.(?:ts|mts|tsx|vue|js|mjs))["'`]/g)]
      .flatMap(match => match[1]!.endsWith(".d.ts") ? [] : [match[1]!]),
  ]);
}

const viteHubAppEntries = [
  "server/{api,routes,middleware,plugins,tasks}/**/*.{ts,mts,js,mjs}",
  "server/modules/*.{ts,mts,js,mjs}",
  "server/modules/*/index.{ts,mts,js,mjs}",
  "server/{agents,browsers,channels,connections,queues,realtime,schedules,workflows,workspaces}/**/*.{ts,mts,js,mjs}",
  "server/databases/*.{ts,mts,js,mjs}",
  "server/databases/**/index.{ts,mts,js,mjs}",
  "server/sandbox-tasks/**/index.{ts,mts,js,mjs}",
  "server/{auth,comments,content,flags,payments,quotas}.{ts,mts,js,mjs}",
  "server/{forms,mcp,operations,search,sync,webhooks}/**/*.{ts,mts,js,mjs}",
  "server/databases/**/seed.{ts,mts,js,mjs}",
  "server.auth.{ts,mts,js,mjs}",
  "src/database.ts",
  "src/**/*.{agent,browser,channel,connection,database,queue,sandbox-task,schedule,workflow,workspace}.{ts,mts,js,mjs}",
];

function appEntries(dir: string): string[] {
  return matching(dir, [...viteHubAppEntries, ...viteConfigEntries(dir)]);
}

const packageEntries = [
  "test/**/*.test-d.ts",
  "test/**/*.browser.mjs",
];

const bundledInternal: Record<string, string[]> = {
  agent: ["@sqlite.org/sqlite-wasm", "@valibot/to-json-schema", "@vercel/nft"],
  analytics: ["@valibot/to-json-schema"],
  blob: ["@valibot/to-json-schema"],
  bundle: ["@valibot/to-json-schema"],
  cli: ["@valibot/to-json-schema"],
  comments: ["@valibot/to-json-schema"],
  compress: ["@valibot/to-json-schema"],
  connections: ["@valibot/to-json-schema"],
  content: ["@valibot/to-json-schema"],
  daemon: ["@valibot/to-json-schema"],
  database: ["@sqlite.org/sqlite-wasm"],
  email: ["@valibot/to-json-schema"],
  env: ["@valibot/to-json-schema"],
  flags: ["@valibot/to-json-schema"],
  forms: ["@valibot/to-json-schema"],
  kv: ["@valibot/to-json-schema"],
  payments: ["@valibot/to-json-schema"],
  queue: ["@valibot/to-json-schema"],
  quotas: ["@valibot/to-json-schema"],
  "rate-limit": ["@valibot/to-json-schema"],
  runtime: ["@valibot/to-json-schema", "valibot"],
  schedule: ["@valibot/to-json-schema"],
  search: ["@valibot/to-json-schema"],
  sync: ["@valibot/to-json-schema"],
  "vite-hub": ["@valibot/to-json-schema"],
  webhooks: ["@valibot/to-json-schema"],
  workflow: ["@valibot/to-json-schema", "h3", "semver"],
  workspace: ["@valibot/to-json-schema", "@vercel/nft"],
};

const packsWithPublint = ["create-vitehub", "forge", "gateways", "presets", "runtime", "shell"];

const packageOverrides: Record<string, WorkspaceProjectConfig> = {
  agent: {
    ignoreBinaries: ["codex"],
    ignore: ["frameworks/**"],
    ignoreDependencies: ["unstorage"],
  },
  auth: { entry: ["src/AuthPermission.svelte.d.ts"], ignoreDependencies: ["@types/node"] },
  browser: { ignoreBinaries: ["openssl"] },
  codemods: {
    entry: [
      "test/real-world/run.mjs",
      "test/nuxthub-runtime.d.mts",
    ],
  },
  comments: { ignoreDependencies: ["@vite-hub/ui"] },
  compress: { ignoreDependencies: ["nitro"] },
  console: {
    entry: [...viteHubAppEntries, "scripts/build-upgrade-check.mjs", "scripts/upgrade.mjs", "src/upgrade-check.ts"],
    vite: false,
  },
  docs: {
    entry: ["runtime/**/*.{ts,vue,css}"],
    ignoreDependencies: [
      "nuxt-agent-discovery",
      "nuxt-og-image",
      "nuxt-site-config",
      "@takumi-rs/core",
      "@nuxtjs/color-mode",
      "@vite-hub/kit",
    ],
  },
  env: { ignoreDependencies: ["nuxt"] },
  i18n: { ignoreDependencies: ["@diglot/cli"] },
  internal: {
    ignoreDependencies: [
      "jiti",
      "rolldown",
    ],
  },
  lock: { entry: ["test/worker.mjs"] },
  realtime: { ignoreDependencies: ["prosemirror-transform"] },
  sandbox: { ignoreDependencies: ["@cloudflare/sandbox"] },
  schedule: { ignoreBinaries: ["systemd-analyze"] },
  ui: {
    entry: ["registry/example-*/*.vue", "registry/comments/layer-view.ts", "registry/hold-to-delete/frame.ts", "registry/chat-app/index.ts", "styles/{chat,comments,core,primitive-rail,review,workspace}.css", "test/trace-run-consumer.vue"],
    ignore: ["frameworks/**", "registry/*/{react,svelte}/**", "registry/core/contract.ts"],
    ignoreBinaries: ["ffmpeg", "ffprobe"],
    ignoreUnresolved: ["/@uploads-today"],
    ignoreDependencies: [
      "nuxt-nightly",
      "@shikijs/engine-oniguruma",
      "@shikijs/langs",
      "@shikijs/themes",
      "vega-loader",
    ],
  },
  "vite-hub": {
    entry: ["src/console/runtime/client/shiki-wasm.ts"],
    ignoreDependencies: ["pnp-peer"],
  },
};

function packageWorkspace(name: string): WorkspaceProjectConfig {
  const dir = `packages/${name}`;
  const override = packageOverrides[name] ?? {};
  const manifestPatterns = manifestEntries(dir);
  const ignoreDependencies = [
    ...bundledInternal[name] ?? [],
    ...packsWithPublint.includes(name) ? ["publint"] : [],
    ...override.ignoreDependencies ?? [],
  ];
  return {
    ...override,
    entry: matching(dir, [
      ...manifestPatterns,
      ...existsSync(join(root, dir, "vite.config.ts")) ? viteConfigEntries(dir).filter(entry =>
        !manifestPatterns.some(pattern => matchesGlob(entry, pattern)) &&
        (name !== "vite-hub" || !["src/internal/test-loader.ts", "src/internal/test-server.ts"].includes(entry))) : [],
      ...packageEntries,
      ...[override.entry ?? []].flat(),
    ]),
    ...ignoreDependencies.length ? { ignoreDependencies: [...new Set(ignoreDependencies)] } : {},
    paths: importPaths(dir),
    vitest: { config: ["vitest.config.ts", "vitest.*.config.ts"] },
  };
}

const packageWorkspaces = Object.fromEntries(
  readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(root, "packages", entry.name, "package.json")))
    .map(entry => [`packages/${entry.name}`, packageWorkspace(entry.name)]),
);

const config: KnipConfiguration = {
  include: ["files", "dependencies", "unlisted", "unresolved", "binaries", "catalog"],
  exclude: ["optionalPeerDependencies"],
  ignore: ["fixtures/**", "test/fixtures/**", "test/multi-instance/app/**", "packages/*/fixtures/**", "packages/*/test/fixtures/**", "playground/chatgpt/**", "packages/docs/playground/examples/**", "packages/docs/playground/fixtures/**", "scripts/console-weight/fixture/**"],
  compilers: {
    css: (text: string) => [...text.matchAll(/(?:@import\s+|url\(\s*)["']([^"']+)["']/g)]
      .filter(match => !/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(match[1]!))
      .map(match => `import ${JSON.stringify(match[1])};`).join("\n"),
  },
  ignoreUnresolved: [/^#vitehub\//, /^#docs\//, "#app", "#console-assets", "#console-page"],
  ignoreBinaries: ["crabbox", "java"],
  workspaces: {
    ".": {
      entry: [
        "doctor.app.config.mjs",
        "doctor.strict.config.mjs",
        "scripts/*.mjs",
        "scripts/bench/*.mjs",
        "scripts/bench/primitives/*.mjs",
        "scripts/bench-vercel-runtime-packages/*.mjs",
        "scripts/formal/*.mjs",
        "test/formal/*.tla.ts",
        "scripts/lint/delete-comments.mjs",
        "scripts/lint/update-baseline.mjs",
        "scripts/lint/update-comment-baseline.mjs",
        ".github/scripts/claim-npm-packages.mjs",
        "test/local/vercel-bridge-server.mjs",
        "test/local/vercel-bridge.d.mts",
        ...matching("playground/vite", ["vite.config.ts", ...viteConfigEntries("playground/vite"), ...viteHubAppEntries])
          .map(pattern => `playground/vite/${pattern}`),
      ],
      ignoreDependencies: [
        "oxlint",
        "@vercel/blob",
        "@vite-hub/source",
        "sharp",
        "tla",
      ],
      vitest: { config: ["vitest.config.ts", "test/consumer/vitest.config.ts", "test/output/vitest.config.ts", "test/templates/vitest.config.ts"] },
    },
    ...packageWorkspaces,
    docs: {
      entry: [
        ...matching("docs", viteHubAppEntries),
        "app/components/content/**/*.vue",
        "app/examples/**/*.vue",
        "scripts/**/*.mjs",
        "test/**/*.test.ts",
        "test/browser/*.browser.mjs",
      ],
      ignoreBinaries: ["codex"],
      ignoreDependencies: [
        /^@iconify-json\//,
        "@better-auth/cimd",
        "@chat-adapter/slack",
        "@nuxt/icon",
        "agents",
      ],
      vitest: { config: ["vitest.config.ts", "vitest.artifact.config.ts"] },
    },
    "packages/env/examples/schema-lab": { entry: ["src/type-contract.ts"] },
    "packages/flags/examples/nuxt": { entry: [...appEntries("packages/flags/examples/nuxt"), "app/pages/*.vue"] },
    "packages/search/examples/nitro": { entry: appEntries("packages/search/examples/nitro") },
    "playground/console": { entry: ["icons.ts", "console/**/*.vue"] },
    "playground/content": {
      entry: appEntries("playground/content"),
      vite: false,
    },
    "playground/docs": {
      entry: appEntries("playground/docs"),
      ignoreDependencies: [
        /^@iconify-json\//,
      ],
    },
    "packages/docs/playground": {
      entry: [
        ...appEntries("packages/docs/playground"),
        "host/app/app.vue",
        "host/app/pages/index.vue",
        "host/nuxt.config.ts",
        "app/components/**/*.vue",
        "app/utils/*.ts",
        "app/playground/*.ts",
        "scripts/*.mjs",
        "illustrations/*.mjs",
        ".claude/skills/illustration-isometric-mono/scripts/*.mjs",
      ],
      ignoreDependencies: [
        /^@iconify-json\//,
        "agents",
        "h3",
        "wrangler",
      ],
    },
    "playground/logs": { entry: appEntries("playground/logs"), vite: false },
    "templates/vite/starter": { entry: appEntries("templates/vite/starter"), ignoreBinaries: ["vite"] },
    "templates/nuxt/*": { ignoreDependencies: ["vue-tsc"] },
    "templates/nuxt/agent": { entry: matching("templates/nuxt/agent", ["app/components/*.vue", "app/composables/*.ts", ...viteHubAppEntries, "server/connections-actor.ts"]), ignoreDependencies: ["vue-tsc", "@chat-adapter/slack", "chat"], paths: { "@/*": ["app/*"], "~/*": ["app/*"] } },
    "templates/nuxt/cms": {
      entry: [...appEntries("templates/nuxt/cms"), "app/components/**/*.vue", "reader/vite.config.mjs"],
      ignoreDependencies: ["vue-tsc"],
    },
    "templates/nuxt/dashboard": { entry: [...matching("templates/nuxt/dashboard", viteHubAppEntries), "app/components/**/*.vue", "app/composables/*.ts", "server/mcp.ts"], ignoreDependencies: ["vue-tsc"], paths: { "@/*": ["app/*"], "~~/*": ["./*"] } },
    "templates/nuxt/jobs": {
      entry: [
        ...appEntries("templates/nuxt/jobs"),
        "app/{pages,layouts,components}/**/*.vue",
        "app/composables/*.ts",
      ],
      paths: { "@/*": ["./app/*"], "~/*": ["./app/*"], "#shared/*": ["./shared/*"] },
      ignoreDependencies: ["vue-tsc"],
    },
  },
  ignoreWorkspaces: [
    "fixtures/tutorials/chat-app",
    "packages/codemods/examples/*",
  ],
};

export default config;
