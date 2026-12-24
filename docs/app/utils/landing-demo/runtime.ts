import { featureIds, featureSupport } from "@vite-hub/internal/features";
import type { FeatureHost, FeatureId } from "@vite-hub/internal/features";
import type { DemoConfig, DemoSpec, DemoStep, Surface } from "./types";

export type * from "./types";

export const MAX_DEMO_TABS = 3;

const landingDemoLoaders = {
  agents: () => import("./specs/agents"),
  analytics: () => import("./specs/analytics"),
  auth: () => import("./specs/auth"),
  blob: () => import("./specs/blob"),
  browser: () => import("./specs/browser"),
  channels: () => import("./specs/channels"),
  choices: () => import("./specs/choices"),
  cms: () => import("./specs/cms"),
  comments: () => import("./specs/comments"),
  compress: () => import("./specs/compress"),
  connections: () => import("./specs/connections"),
  content: () => import("./specs/content"),
  daemon: () => import("./specs/daemon"),
  database: () => import("./specs/database"),
  device: () => import("./specs/device"),
  "docs-site": () => import("./specs/docs-site"),
  email: () => import("./specs/email"),
  env: () => import("./specs/env"),
  flags: () => import("./specs/flags"),
  forge: () => import("./specs/forge"),
  forms: () => import("./specs/forms"),
  gateways: () => import("./specs/gateways"),
  i18n: () => import("./specs/i18n"),
  kv: () => import("./specs/kv"),
  logs: () => import("./specs/logs"),
  mcp: () => import("./specs/mcp"),
  payments: () => import("./specs/payments"),
  "web-push": () => import("./specs/web-push"),
  queue: () => import("./specs/queue"),
  quotas: () => import("./specs/quotas"),
  "rate-limit": () => import("./specs/rate-limit"),
  realtime: () => import("./specs/realtime"),
  sandbox: () => import("./specs/sandbox"),
  schedule: () => import("./specs/schedule"),
  search: () => import("./specs/search"),
  shell: () => import("./specs/shell"),
  source: () => import("./specs/source"),
  sync: () => import("./specs/sync"),
  webhooks: () => import("./specs/webhooks"),
  workflow: () => import("./specs/workflow"),
  workspace: () => import("./specs/workspace"),
} satisfies Record<string, () => Promise<{ default: DemoSpec }>>;

export type LandingDemoName = keyof typeof landingDemoLoaders;

export const isLandingDemoName = (name: string): name is LandingDemoName => Object.hasOwn(landingDemoLoaders, name);

export async function loadLandingDemo(name: LandingDemoName): Promise<DemoSpec> {
  return (await landingDemoLoaders[name]()).default;
}

export type DemoTab = { kind: "file"; path: string; code: string } | { kind: "config"; config: DemoConfig };

export interface DemoPane {
  id: string;
  tab: number;
  code: string;
  path: string;
  framework?: "nuxt" | "vite";
}

export function demoPanes(tabs: DemoTab[]): DemoPane[] {
  return tabs.flatMap((tab, index): DemoPane[] => tab.kind === "file"
    ? [{ id: `${index}`, tab: index, code: tab.code, path: tab.path }]
    : (["nuxt", "vite"] as const).map((key) => ({
        id: `${index}:${key}`,
        tab: index,
        code: tab.config[key],
        path: key === "nuxt" ? "nuxt.config.ts" : "vite.config.ts",
        framework: key,
      })));
}

export function demoTabs(spec: DemoSpec): { tabs: DemoTab[]; at: [number, number][] } {
  const tabs: DemoTab[] = spec.files.map((file) => ({ kind: "file", path: file.path, code: file.code }));
  if (spec.config) tabs.push({ kind: "config", config: spec.config });
  const at: [number, number][] = [];
  const next = new Map<number, number>();
  for (const excerpt of spec.code) {
    const tab = spec.files.findIndex((file) => file.path === excerpt.path);
    const lines = tab < 0 ? [] : spec.files[tab]!.code.split("\n").map((line) => line.trim());
    for (const line of excerpt.lines) {
      const from = next.get(tab) ?? 0;
      let found = lines.findIndex((candidate, index) => index >= from && candidate === line.trim());
      if (found < 0) found = lines.indexOf(line.trim());
      if (found >= 0) next.set(tab, found + 1);
      at.push([tab, found]);
    }
  }
  return { tabs, at };
}

const list = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

export interface DemoFinal<Patch> {
  shown: Set<string>;
  patches: Map<string, Patch>;
}

export function demoFinal<Patch extends object>(steps: DemoStep<Patch>[]): DemoFinal<Patch> {
  const final: DemoFinal<Patch> = { shown: new Set(), patches: new Map() };
  for (const step of steps) {
    for (const id of list(step.show)) final.shown.add(id);
    for (const [id, patch] of Object.entries(step.set ?? {})) final.patches.set(id, { ...final.patches.get(id), ...patch });
  }
  return final;
}

export function demoItemIds(spec: DemoSpec): string[] {
  if (spec.type === "chat") return spec.messages.map((message) => message.id);
  if (spec.type === "pins") return spec.surfaces.flatMap((surface) => surface.lines.map((line) => line.id));
  return spec.rows.map((row) => row.id);
}

export function demoItems(spec: DemoSpec, at = demoTabs(spec).at) {
  const lines = new Map<string, Set<number>>();
  let hot: string[] = [];
  for (const step of spec.steps) {
    if (step.hot !== undefined) hot = list(step.hot);
    for (const id of hot) {
      const own = lines.get(id) ?? new Set<number>();
      for (const line of list(step.line)) own.add(line);
      lines.set(id, own);
    }
  }
  return demoItemIds(spec).filter((id) => lines.has(id)).map((id) => {
    const marked = [...lines.get(id)!].sort((a, b) => a - b);
    const places = marked.flatMap((line) => {
      const place = at[line];
      return place && place[1] >= 0 ? [place] : [];
    });
    const primaryFile = spec.primaryFiles?.[id];
    const primary = primaryFile === undefined
      ? places.find(([tab]) => places.every(([other]) => tab === other))
      : places.find(([tab]) => spec.files[tab]?.path === primaryFile);
    return { id, lines: marked, primary };
  });
}

export function demoSurfaceLabel({ title, meta }: Pick<Surface, "title" | "meta">): string {
  return meta ? `${title} · ${meta}` : title;
}

export type HostStatus = "default" | "needs configuration" | "not supported";

const demoFeatures: Partial<Record<LandingDemoName, FeatureId>> = { agents: "agent", "rate-limit": "rateLimit", "web-push": "webPush" };
const hostStatus = { native: "default", explicit: "needs configuration", unsupported: "not supported" } as const;

function featureOf(name: LandingDemoName): FeatureId | undefined {
  return demoFeatures[name] ?? featureIds.find((id) => id === name);
}

const demoHostIds = ["cloudflare", "vercel", "netlify", "deno", "node"] as const satisfies readonly FeatureHost[];

function featureHostOf(host: string) {
  const first = host.toLowerCase().split(/,\s*/)[0];
  return demoHostIds.find((id) => id === first);
}

export function demoHosts(name: LandingDemoName, spec: DemoSpec): { host: string; provider: string; status?: HostStatus }[] {
  const feature = featureOf(name);
  const statusOf = (host: string) => {
    const target = featureHostOf(host);
    return feature && target ? hostStatus[featureSupport(feature, target).level] : undefined;
  };
  return [
    ...spec.hosts.map(([host, provider, setup]) => ({ host, provider: provider ?? "", status: setup ?? statusOf(host) })),
    ...spec.off.map((host) => ({ host, provider: "", status: "not supported" as const })),
  ];
}
