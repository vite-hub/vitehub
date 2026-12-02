export type Tone = "ok" | "err";

export interface DemoFile {
  path: string;
  code: string;
}

export interface DemoConfig {
  nuxt: string;
  nitro: string;
  vite: string;
}

export interface DemoExcerpt {
  path: string;
  lines: string[];
}

export interface DemoStep<Patch = never> {
  at: number;
  line?: number | number[];
  show?: string | string[];
  hot?: string | string[];
  set?: Record<string, Patch>;
}

interface DemoBase {
  key: string;
  label: string;
  summary: string;
  files: DemoFile[];
  config?: DemoConfig;
  code: DemoExcerpt[];
  hosts: [string, string?][];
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

export type RowPatch = Partial<Pick<ResultRow, "req" | "who" | "status" | "tone" | "body" | "note">>;

export interface CodeResultSpec extends DemoBase {
  type: "code-result";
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
  box?: boolean;
  tag?: string;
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

export interface QueueSpec extends DemoBase {
  type: "queue";
  scale: number;
  routes: { path: string; y: number; callLines: number[]; waitMs?: number }[];
  heads: { routes: [string, string]; queue: string; consumer: string };
  finalNote: [string, string];
  runLines: number[];
  retryLines: number[];
  finalLines: number[];
}

export type DemoSpec = CodeResultSpec | RuleSpec | ChatSpec | PinsSpec | QueueSpec;
export type StepSpec = Exclude<DemoSpec, QueueSpec>;
