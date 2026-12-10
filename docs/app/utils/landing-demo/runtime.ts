import type { DemoConfig, DemoSpec, DemoStep, ResultRow, RowPatch, StepSpec } from "./types";

export type * from "./types";

export const MAX_DEMO_TABS = 3;
export const MAX_DEMO_MS = 6000;

const landingDemoLoaders = {
  agents: () => import("./specs/agents"),
  auth: () => import("./specs/auth"),
  blob: () => import("./specs/blob"),
  browser: () => import("./specs/browser"),
  channels: () => import("./specs/channels"),
  choices: () => import("./specs/choices"),
  cms: () => import("./specs/cms"),
  comments: () => import("./specs/comments"),
  connections: () => import("./specs/connections"),
  content: () => import("./specs/content"),
  database: () => import("./specs/database"),
  device: () => import("./specs/device"),
  "docs-site": () => import("./specs/docs-site"),
  email: () => import("./specs/email"),
  env: () => import("./specs/env"),
  forge: () => import("./specs/forge"),
  forms: () => import("./specs/forms"),
  gateways: () => import("./specs/gateways"),
  i18n: () => import("./specs/i18n"),
  kv: () => import("./specs/kv"),
  logs: () => import("./specs/logs"),
  mcp: () => import("./specs/mcp"),
  queue: () => import("./specs/queue"),
  "rate-limit": () => import("./specs/rate-limit"),
  realtime: () => import("./specs/realtime"),
  sandbox: () => import("./specs/sandbox"),
  schedule: () => import("./specs/schedule"),
  shell: () => import("./specs/shell"),
  source: () => import("./specs/source"),
  sync: () => import("./specs/sync"),
  webhooks: () => import("./specs/webhooks"),
  workflows: () => import("./specs/workflows"),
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

export interface DemoState<Patch> {
  lines: number[];
  shown: Set<string>;
  hot: Set<string>;
  patches: Map<string, Patch>;
}

export function demoState<Patch extends object>(steps: DemoStep<Patch>[], time: number): DemoState<Patch> {
  const state: DemoState<Patch> = { lines: [], shown: new Set(), hot: new Set(), patches: new Map() };
  for (const step of steps) {
    if (step.at > time) break;
    if (step.line !== undefined) state.lines = list(step.line);
    for (const id of list(step.show)) state.shown.add(id);
    if (step.hot !== undefined) state.hot = new Set(list(step.hot));
    for (const [id, patch] of Object.entries(step.set ?? {})) state.patches.set(id, { ...state.patches.get(id), ...patch });
  }
  return state;
}

export function rowAt(row: ResultRow, state: DemoState<RowPatch> | undefined): ResultRow {
  return { ...row, ...state?.patches.get(row.id) };
}

export function rowStates(row: ResultRow, steps: DemoStep<RowPatch>[]): ResultRow[] {
  const states = [row];
  for (const step of steps) {
    const patch = step.set?.[row.id];
    if (patch) states.push({ ...states.at(-1)!, ...patch });
  }
  return states;
}

export function lastStepAt(spec: StepSpec): number {
  return Math.max(0, ...spec.steps.map((step) => step.at));
}
