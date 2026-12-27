import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { features, impliedFeatures } from "../../packages/internal/src/features.ts";
import { optionalFeaturePackages } from "../../packages/vite-hub/src/internal/optional-owners.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

export const installTablePaths = ["packages/vite-hub/README.md", "docs/content/docs/reference/packages.md"];

const tableStart = "<!-- install-table:start -->";
const tableEnd = "<!-- install-table:end -->";

export async function readDrizzleVersion() {
  const workspace = await readFile(join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const [, orm] = workspace.match(/^\s+drizzle-orm:\s*(\S+)\s*$/m) ?? [];
  const [, kit] = workspace.match(/^\s+drizzle-kit:\s*(\S+)\s*$/m) ?? [];
  if (!orm || orm !== kit) throw new Error(`pnpm-workspace.yaml needs one version for drizzle-orm and drizzle-kit, found ${orm} and ${kit}`);
  return orm;
}

const labels = {
  "console agents": "Console with Agents",
  "console ui": "`vite-hub/console/ui`",
  "choices": "`vite-hub/choices`",
  "comments": "`server/comments.ts`",
  "content": "`server/content.ts`",
  "database": "`database`, and a Database Definition, Connections, or Comments, which turn Database on",
  "device": "`vite-hub/device`",
  "flags": "`server/flags.ts`",
  "forge": "`vite-hub/forge`",
  "forms": "Forms",
  "gateways": "`vite-hub/gateways`",
  "kv": '`kv`, and `cache: { driver: "kv" }`',
  "markdown-template": "`.template.md` imports",
  "payments": "`server/payments.ts`",
  "presets": "`vite-hub/presets/*`",
  "quotas": "`server/quotas.ts`",
  "search": "`server/search/`",
  "sync": "Sync",
  "ui": "`vite-hub/ui`",
  "webContainer": "`vite-hub/web-container`",
  "webhooks": "Webhooks",
};

function installPackages(key, packages) {
  const feature = features[key];
  if (!feature?.definition || !feature.implies.length) return packages;
  return [...packages, ...impliedFeatures([key]).flatMap(id => features[id].packages), ...feature.packages];
}

const notes = {
  channels: ", and `@vite-hub/agent` for built-in adapters from `vite-hub/channels/adapters`",
  content: ", and `@vite-hub/cms` for the store of `collections`. Content uses the app's `comark`, `@comark/html`, and `comark-ui`, which pnpm and npm install with it",
  mcp: ", and with `auth` also `@better-auth/oauth-provider`",
  workspace: ", and `@vite-hub/shell` for shell commands",
};

const merged = new Set(["cms", "shell"]);

const extraRows = [{ label: "`vite-hub/docs/*`", packages: ["@vite-hub/docs"] }];

function row(label, packages, note, drizzle) {
  const specifiers = [...new Set(packages)].map(name => name === "drizzle-orm" ? `drizzle-orm@${drizzle}` : name);
  return `| ${label} | \`${specifiers.join(" ")}\`${note} |`;
}

export function renderInstallTable(drizzle) {
  const rows = Object.entries(optionalFeaturePackages)
    .filter(([key, packages]) => !merged.has(key) && packages.length > 0)
    .map(([key, packages]) => row(labels[key] ?? `\`${key}\``, installPackages(key, packages), notes[key] ?? "", drizzle));
  rows.push(...extraRows.map(item => row(item.label, item.packages, "", drizzle)));

  return [
    "For example, `pnpm vitehub add forms` creates a starter file in `server/forms/` and installs the packages for Forms and Database.",
    "",
    "For features outside the CLI catalog, such as Presets, install the packages by hand. The table lists the packages for each feature.",
    "",
    "| Feature | Add these packages |",
    "| --- | --- |",
    ...rows,
    "",
    `If you use Database, including for Connections, Comments, Forms, Sync, or Webhooks, run \`pnpm add -D drizzle-kit@${drizzle}\` to generate migrations. With npm, pass \`--save-exact\` for pinned Drizzle RC packages so \`package.json\` keeps the exact version instead of a \`^\` range. For example, run \`npm install --save-exact drizzle-orm@${drizzle}\` and \`npm install -D --save-exact drizzle-kit@${drizzle}\`.`,
  ].join("\n");
}

export function replaceInstallTable(source, drizzle, path = "the file") {
  const start = source.indexOf(tableStart);
  const end = source.indexOf(tableEnd);
  if (start === -1 || end === -1) throw new Error(`${path} needs the ${tableStart} and ${tableEnd} markers`);
  return `${source.slice(0, start)}${tableStart}\n${renderInstallTable(drizzle)}\n${source.slice(end)}`;
}

async function main() {
  const check = process.argv.includes("--check");
  const drizzle = await readDrizzleVersion();
  const stale = [];
  for (const path of installTablePaths) {
    const current = await readFile(join(repoRoot, path), "utf8");
    const next = replaceInstallTable(current, drizzle, path);
    if (next === current) continue;
    stale.push(path);
    if (!check) await writeFile(join(repoRoot, path), next);
  }
  if (check && stale.length > 0) {
    console.error(`Out of date: ${stale.join(", ")}. Run node docs/scripts/install-table.mjs`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
