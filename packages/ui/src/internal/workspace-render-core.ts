/**
 * One run of the `render()` runner without a framework. It keeps the files, calls the function of the page 200 ms
 * after the last edit, and gives the host a new state after each change: the files, the HTML document of the output,
 * the issues, and whether a render runs. A result for older files never replaces a newer one, and a thrown error
 * becomes an issue. The document keeps its scroll position between renders through a message from the frame.
 * `connect()` starts the first render and the listener, returns the cleanup, and can run again. It renders nothing.
 */
import type { WorkspaceExample, WorkspaceFiles, WorkspaceRunState } from "./workspace-core.ts";
import type { WorkspaceTabItem } from "./workspace-shell-core.ts";

/**
 * A problem in the files, such as a parse error. `file` is the path of the file that it is in, and `line` the line of
 * that file, from 1.
 */
export interface WorkspaceIssue {
  message: string;
  file?: string;
  line?: number;
}

/** Where an issue is, as `file:line`, `file`, or `Line n`. Unset for an issue without a place. */
export function issueLocation(issue: WorkspaceIssue): string | undefined {
  if (issue.file === undefined) return issue.line === undefined ? undefined : `Line ${issue.line}`;
  return issue.line === undefined ? issue.file : `${issue.file}:${issue.line}`;
}

/** What `render()` gets back from its function: the HTML of the output, and the problems that it found. */
export interface WorkspaceRenderResult {
  html: string;
  issues?: readonly WorkspaceIssue[];
}

/** What `render()` gives its function with the files. */
export interface WorkspaceRenderContext {
  /** The open example. Read binary files, such as model weights, from `example.assets`. */
  example: WorkspaceExample;
}

export interface RenderRunnerOptions {
  /** Wraps the HTML in the document of the output, with its stylesheets and theme. Defaults to a plain page. */
  document?: (html: string, files: WorkspaceFiles) => string;
}

export type RenderFunction = (files: WorkspaceFiles, context: WorkspaceRenderContext) => Promise<WorkspaceRenderResult>;

/** What a render run shows now. Each change makes a new object. */
export interface RenderRunState {
  files: WorkspaceFiles;
  /** The document of the output frame. Unset before the first result. */
  html: string | undefined;
  issues: readonly WorkspaceIssue[];
  running: boolean;
}

export interface RenderRun {
  state: () => RenderRunState;
  setFiles: (files: WorkspaceFiles, options?: { mode?: "merge" | "replace" }) => Promise<void>;
  open: (example: WorkspaceExample, files: WorkspaceFiles) => Promise<void>;
  /** The output frame of now, so the run reads scroll messages of that frame only. */
  frame: (element: { contentWindow: unknown } | undefined) => void;
  connect: () => () => void;
}

const debounce = 200;

function plainDocument(html: string) {
  return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    + "<style>:root{color-scheme:light}body{margin:0;padding:1.5rem;font:1rem/1.6 system-ui,sans-serif}</style>"
    + `</head><body>${html}</body></html>`;
}

function keepScroll(document: string, top: number) {
  const script = `<script>(()=>{const y=${Math.round(top)};const go=()=>scrollTo(0,y);go();addEventListener("load",go);`
    + `addEventListener("scroll",()=>parent.postMessage({vhWorkspaceScroll:scrollY},"*"),{passive:true})})()</script>`;
  const end = document.lastIndexOf("</body>");
  return end === -1 ? document + script : document.slice(0, end) + script + document.slice(end);
}

function scrollFrom(data: unknown) {
  if (!data || typeof data !== "object" || !("vhWorkspaceScroll" in data)) return undefined;
  return typeof data.vhWorkspaceScroll === "number" ? data.vhWorkspaceScroll : undefined;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The state line of a render run. */
export function renderRunState(state: Pick<RenderRunState, "issues" | "running">): WorkspaceRunState {
  if (state.running) return { label: "Rendering", tone: "busy" };
  if (state.issues.length) return { label: state.issues.length === 1 ? "1 issue" : `${state.issues.length} issues`, tone: "error" };
  return { label: "Rendered", tone: "ready" };
}

/** The tabs of a render run: Output, and Issues with their count. */
export function renderRunTabs(issues: number): WorkspaceTabItem[] {
  return [
    { label: "Output", value: "output" },
    { badge: issues || undefined, label: "Issues", value: "issues" },
  ];
}

export function createRenderRun(input: {
  fn: RenderFunction
  options: RenderRunnerOptions
  example: WorkspaceExample
  files: WorkspaceFiles
  changed: (state: RenderRunState) => void
}): RenderRun {
  const wrap = input.options.document ?? plainDocument;
  let state: RenderRunState = { files: { ...input.files }, html: undefined, issues: [], running: true };
  let example = input.example;
  let frame: { contentWindow: unknown } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let runs = 0;
  let scrollTop = 0;
  let stopped = false;

  function set(patch: Partial<RenderRunState>) {
    state = { ...state, ...patch };
    input.changed(state);
  }

  async function run() {
    clearTimeout(timer);
    const current = ++runs;
    const snapshot = state.files;
    set({ running: true });
    try {
      const result = await input.fn(snapshot, { example });
      if (current !== runs || stopped) return;
      set({ html: keepScroll(wrap(result.html, snapshot), scrollTop), issues: result.issues ?? [] });
    }
    catch (error) {
      if (current === runs && !stopped) set({ issues: [{ message: message(error) }] });
    }
    finally {
      if (current === runs) set({ running: false });
    }
  }

  const listen = (event: MessageEvent) => {
    const top = frame && event.source === frame.contentWindow ? scrollFrom(event.data) : undefined;
    if (top !== undefined) scrollTop = top;
  };

  return {
    state: () => state,
    async setFiles(next, options = {}) {
      set({ files: options.mode === "replace" ? { ...next } : { ...state.files, ...next } });
      runs++;
      clearTimeout(timer);
      timer = setTimeout(() => void run(), debounce);
    },
    async open(opened, next) {
      example = opened;
      scrollTop = 0;
      set({ files: { ...next } });
      await run();
    },
    frame(element) { frame = element; },
    connect() {
      if (typeof window === "undefined") return () => {};
      stopped = false;
      window.addEventListener("message", listen);
      void run();
      return () => {
        stopped = true;
        clearTimeout(timer);
        window.removeEventListener("message", listen);
      };
    },
  };
}
