import type { DemoConfig, DemoSpec, DemoStep, ResultRow, RowPatch, StepSpec } from "./types";
import agents from "./specs/agents";
import auth from "./specs/auth";
import kv from "./specs/kv";
import queue from "./specs/queue";
import sync from "./specs/sync";

export type * from "./types";

/** At most this many file tabs in one frame, the config tab included. */
export const MAX_DEMO_TABS = 3;
/** The last step plays at this time or before. */
export const MAX_DEMO_MS = 6000;

/** The specs load with the page, so the server renders the final frame. Each one is a few kilobytes of data. */
export const landingDemos = { agents, auth, kv, queue, sync } satisfies Record<string, DemoSpec>;

export type LandingDemoName = keyof typeof landingDemos;

export const isLandingDemoName = (name: string): name is LandingDemoName => Object.hasOwn(landingDemos, name);

/** A file tab of the frame. A config tab has one text per framework and no fixed path. */
export type DemoTab = { kind: "file"; path: string; code: string } | { kind: "config"; config: DemoConfig };

/**
 * The tabs of a demo and where each excerpt line is: `at[i]` is `[tab, line]` for excerpt line `i`, with `line` -1 when
 * the file does not have that line. The match ignores indentation and searches forward from the last match, so
 * repeated lines such as `if (error) throw error` find the right one.
 */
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
  /** Excerpt line indexes that are lit. */
  lines: number[];
  /** Result items that a step has shown. */
  shown: Set<string>;
  /** Result items that are lit. */
  hot: Set<string>;
  /** The changes that steps made to result items, merged by item. */
  patches: Map<string, Patch>;
}

/**
 * The state of a step demo at `time` ms: every step at or before `time` applied in order. `Infinity` is the final
 * frame, which the server renders and readers who turn motion off see.
 */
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

/** A result row with the patches of `state` applied. */
export function rowAt(row: ResultRow, state: DemoState<RowPatch> | undefined): ResultRow {
  return { ...row, ...state?.patches.get(row.id) };
}

/**
 * Every state that a row goes through: as written, then after each step that patches it. The frame draws them all,
 * hidden, in the cell of the row, so the row has the size of its largest state from the first frame and nothing moves
 * when a step rewrites it.
 */
export function rowStates(row: ResultRow, steps: DemoStep<RowPatch>[]): ResultRow[] {
  const states = [row];
  for (const step of steps) {
    const patch = step.set?.[row.id];
    if (patch) states.push({ ...states.at(-1)!, ...patch });
  }
  return states;
}

/** The time of the last step, or of the end of the queue scene. */
export function lastStepAt(spec: StepSpec): number {
  return Math.max(0, ...spec.steps.map((step) => step.at));
}
