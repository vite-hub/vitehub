import type { DemoConfig, DemoSpec, DemoStep, ResultRow, RowPatch, StepSpec } from "./types";
import agents from "./specs/agents";
import auth from "./specs/auth";
import blob from "./specs/blob";
import browser from "./specs/browser";
import channels from "./specs/channels";
import choices from "./specs/choices";
import cms from "./specs/cms";
import comments from "./specs/comments";
import connections from "./specs/connections";
import content from "./specs/content";
import database from "./specs/database";
import device from "./specs/device";
import docsSite from "./specs/docs-site";
import email from "./specs/email";
import env from "./specs/env";
import forge from "./specs/forge";
import forms from "./specs/forms";
import gateways from "./specs/gateways";
import i18n from "./specs/i18n";
import kv from "./specs/kv";
import logs from "./specs/logs";
import mcp from "./specs/mcp";
import queue from "./specs/queue";
import rateLimit from "./specs/rate-limit";
import realtime from "./specs/realtime";
import sandbox from "./specs/sandbox";
import schedule from "./specs/schedule";
import shell from "./specs/shell";
import source from "./specs/source";
import sync from "./specs/sync";
import webhooks from "./specs/webhooks";
import workflows from "./specs/workflows";
import workspace from "./specs/workspace";

export type * from "./types";

export const MAX_DEMO_TABS = 3;
export const MAX_DEMO_MS = 6000;

export const landingDemos = {
  agents,
  auth,
  blob,
  browser,
  channels,
  choices,
  cms,
  comments,
  connections,
  content,
  database,
  device,
  "docs-site": docsSite,
  email,
  env,
  forge,
  forms,
  gateways,
  i18n,
  kv,
  logs,
  mcp,
  queue,
  "rate-limit": rateLimit,
  realtime,
  sandbox,
  schedule,
  shell,
  source,
  sync,
  webhooks,
  workflows,
  workspace,
} satisfies Record<string, DemoSpec>;

export type LandingDemoName = keyof typeof landingDemos;

export const isLandingDemoName = (name: string): name is LandingDemoName => Object.hasOwn(landingDemos, name);

export type DemoTab = { kind: "file"; path: string; code: string } | { kind: "config"; config: DemoConfig };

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
