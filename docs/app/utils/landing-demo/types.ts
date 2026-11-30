// The data of a landing demo: the frame beside a primitive landing hero, with real code on the left and what the
// code produces on the right. A spec is data only. `LandingDemo.vue` renders it and `useDemoPlayer` plays its steps.

export type Tone = "ok" | "err";

/** One file tab, with the full text of the file. */
export interface DemoFile {
  path: string;
  code: string;
}

/** The config file for each framework. The frame shows it as one tab with a Nuxt, Nitro, and Vite switch. */
export interface DemoConfig {
  nuxt: string;
  nitro: string;
  vite: string;
}

/** Lines copied from one file of the demo. Steps light them by index, counted across all excerpts from 0. */
export interface DemoExcerpt {
  path: string;
  lines: string[];
}

/** One step of the playback. The final frame is the state after every step. */
export interface DemoStep<Patch = never> {
  /** Milliseconds from the start. The last step is at 6000 or less. */
  at: number;
  line?: number | number[];
  show?: string | string[];
  hot?: string | string[];
  set?: Record<string, Patch>;
}

interface DemoBase {
  key: string;
  /** The label at the right of the frame header, such as "Node · fs-lite". */
  label: string;
  /** What the demo shows, read by screen readers. */
  summary: string;
  /** At most 3 tabs together with the config. */
  files: DemoFile[];
  config?: DemoConfig;
  code: DemoExcerpt[];
  /** Hosts and their provider. Hosts that share one provider show as one row. */
  hosts: [string, string?][];
  /** Hosts that do not support the primitive. */
  off: string[];
}

export interface ResultRow {
  id: string;
  req: string;
  who?: string;
  status?: string;
  tone?: Tone;
  verdict?: "allow" | "deny";
  body?: string;
  note?: string;
}

/** What a step can change in a row. A row starts as written and each patch moves it on, so it can go from an error to ok. */
export type RowPatch = Partial<Pick<ResultRow, "req" | "status" | "tone" | "body" | "note">>;

export interface CodeResultSpec extends DemoBase {
  type: "code-result";
  /** Each row as it is before any step patches it. The final frame applies every patch. */
  rows: ResultRow[];
  steps: DemoStep<RowPatch>[];
}

export interface RuleSpec extends DemoBase {
  type: "rule";
  rows: ResultRow[];
  steps: DemoStep<RowPatch>[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "tool" | "agent";
  who?: string;
  text?: string;
  name?: string;
  input?: string;
  status?: string;
  tone?: Tone;
  output?: string;
}

export interface ChatSpec extends DemoBase {
  type: "chat";
  messages: ChatMessage[];
  steps: DemoStep[];
}

export interface SurfaceLine {
  id: string;
  text: string;
  /** A checkbox: `false` is empty, `true` is checked. */
  box?: boolean;
  tag?: string;
  /** Not shown until a step shows it. It keeps its place, so nothing moves. */
  hidden?: boolean;
  cls?: "dim";
}

export interface Surface {
  id: string;
  title: string;
  meta?: string;
  lines: SurfaceLine[];
}

export interface PinsSpec extends DemoBase {
  type: "pins";
  surfaces: Surface[];
  steps: DemoStep<Partial<Pick<SurfaceLine, "box" | "tag" | "text">>>[];
}

/** A port of the queue hero figure scene. Time runs on a clock, not on steps. */
export interface QueueSpec extends DemoBase {
  type: "queue";
  /** Multiplies the times of the original scene, so it ends inside 6 s. */
  scale: number;
  routes: { path: string; y: number }[];
  heads: { routes: [string, string]; queue: string; consumer: string };
  /** The note on the final frame, long and short. */
  finalNote: [string, string];
  callLines: number[];
  runLines: number[];
  retryLines: number[];
  finalLines: number[];
}

export type DemoSpec = CodeResultSpec | RuleSpec | ChatSpec | PinsSpec | QueueSpec;
export type StepSpec = Exclude<DemoSpec, QueueSpec>;
