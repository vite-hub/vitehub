/**
 * The rules of `Workspace` that need no framework: the example and file types, which files are edited, the device of
 * the page, what the gate shows, the texts, the share link, the actions of the bar, and two small engines.
 * `createWorkspaceSession()` asks before it discards edits and opens examples. `createWorkspaceLinks()` restores the
 * files of a share link and follows the hash. Both keep no view state: the host owns it and gives getters and
 * callbacks, so each framework reads its current props. `connect()` returns its cleanup and can run again.
 */
import { decodePlaygroundLink, encodePlaygroundLink, playgroundLinkLimit, playgroundUrl, readPlaygroundHash } from "../playground/share.ts";
import type { WorkspaceLayout } from "./workspace-shell-core.ts";

/** One example of a workspace: an app that the reader can open. */
export interface WorkspaceExample {
  /** The id in share links, stored under the key `template`. */
  id: string;
  label: string;
  description?: string;
  /** The heading that the example sits under in the menu. Examples without one come first, with no heading. */
  group?: string;
  /** The files of the example. The start screen shows how many there are. */
  files?: Readonly<Record<string, string>>;
  /**
   * The paths of `files` that the reader cannot edit, such as a generated file. The editor refuses typing in them and
   * says "Read-only". Code can still change them with `setFile`.
   */
  readonly?: readonly string[];
  /**
   * Binary files, such as model weights, by path. The tree and the editor never show them. `webContainer()` mounts them
   * next to the files, and `render()` gives them to its function as `example.assets`.
   */
  assets?: Readonly<Record<string, Uint8Array>>;
  /** The file that the editor of a `Workspace` opens first. Defaults to the first file. */
  open?: string;
  /** The path that the preview of a `webContainer()` runner opens. Defaults to `/`. */
  preview?: string;
}

/** One step of a lesson. The guide shows its title over the step's text, and the steps menu lists it. */
export interface WorkspaceStep {
  title: string;
  /** A short line under the title in the steps menu. */
  description?: string;
}

/** Files by project-relative path. */
export type WorkspaceFiles = Record<string, string>;

/** The line in the bar that says what the run does now. */
export interface WorkspaceRunState {
  tone: "busy" | "ready" | "error";
  label: string;
}

/** An item of the More menu of the bar, such as "Restart dev server". */
export interface WorkspaceMenuItem {
  label: string;
  icon?: string;
  disabled?: boolean;
  onSelect: () => void;
}

/** Where the page runs: `pending` before mount, then by the viewport width. */
export type WorkspaceDevice = "pending" | "phone" | "tablet" | "desktop";

/** An action at the bottom of the sidebar. */
export type WorkspaceSidebarAction = "reset" | "download" | "copy-link" | "run-locally";

/** The files of a share link, with the example that they change. */
export interface WorkspaceLink {
  example: WorkspaceExample;
  files: WorkspaceFiles;
}

/** A question to the reader before an action discards edits. */
export interface WorkspaceConfirm {
  title: string;
  label: string;
  action: () => void;
}

export function changedFiles(base: Readonly<Record<string, string>>, files: Readonly<Record<string, string>>): string[] {
  const paths = new Set([...Object.keys(base), ...Object.keys(files)]);
  const read = (source: Readonly<Record<string, string>>, path: string) => Object.hasOwn(source, path) ? source[path] : undefined;
  return [...paths].filter(path => read(base, path) !== read(files, path)).sort();
}

/** The examples by group, in the order of their first example. Examples without a group come first. */
export function groupExamples<T extends WorkspaceExample>(examples: readonly T[]): { group?: string, examples: T[] }[] {
  const groups = new Map<string | undefined, T[]>([[undefined, []]]);
  for (const example of examples) {
    const list = groups.get(example.group) ?? [];
    list.push(example);
    groups.set(example.group, list);
  }
  return [...groups].filter(([, list]) => list.length > 0).map(([group, list]) => ({ examples: list, group }));
}

/** The tone of `Status` for each tone of a run. */
export const statusTones = { busy: "warning", error: "error", ready: "success" } as const;

export const filesOf = (example: WorkspaceExample): WorkspaceFiles => ({ ...example.files });

/** The file that the editor opens first: `example.open` when the files have it, or else the first path. */
export function firstFile(example: WorkspaceExample, files: Readonly<WorkspaceFiles>): string {
  return example.open !== undefined && files[example.open] !== undefined ? example.open : Object.keys(files).sort()[0] ?? "";
}

/** The file that a session selects first: `selected` when the files have it, or else `firstFile()`. */
export function firstSelection(selected: string | undefined, example: WorkspaceExample, files: Readonly<WorkspaceFiles>): string {
  return selected !== undefined && files[selected] !== undefined ? selected : firstFile(example, files);
}

export const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const zipName = (prefix: string, example: WorkspaceExample): string => prefix ? `${prefix}-${example.id}` : example.id;

/** The layout of the shell: steps put the guide on top unless `guide` says where. */
export function workspaceLayout(steps: number, guide: "top" | "side" | undefined): WorkspaceLayout {
  if (steps) return `guide-${guide ?? "top"}`;
  return guide ? `guide-${guide}` : "side";
}

/** A step inside the list of `count` steps. */
export function clampStep(step: number, count: number): number {
  return Math.min(Math.max(0, count - 1), Math.max(0, step));
}

/**
 * Reports the device of the page now and on each change of the viewport: desktops are 64rem wide or more, and
 * tablets 48rem. Returns the function that stops it.
 */
export function watchWorkspaceDevice(report: (device: Exclude<WorkspaceDevice, "pending">) => void): () => void {
  const [desktop, tablet] = [window.matchMedia("(min-width: 64rem)"), window.matchMedia("(min-width: 48rem)")];
  const update = () => report(desktop.matches ? "desktop" : tablet.matches ? "tablet" : "phone");
  desktop.addEventListener("change", update);
  tablet.addEventListener("change", update);
  update();
  return () => {
    desktop.removeEventListener("change", update);
    tablet.removeEventListener("change", update);
  };
}

/** Whether the workspace shows a session: every device for a runner that is not `desktop`, or else a desktop, or a tablet after a tap. */
export function workspaceShown(input: { session: boolean, supported: boolean | undefined, desktop: boolean | undefined, device: WorkspaceDevice, requested: boolean }): boolean {
  if (!input.session || input.supported !== true) return false;
  if (!input.desktop) return true;
  return input.device === "desktop" || (input.device === "tablet" && input.requested);
}

/** What the gate of a `desktop` runner shows before the session. */
export function gateState(device: WorkspaceDevice, supported: boolean | undefined): "pending" | "phone" | "unsupported" | "tablet" {
  if (device === "pending") return "pending";
  if (device === "phone") return "phone";
  if (supported === false) return "unsupported";
  return device === "tablet" ? "tablet" : "pending";
}

/** The notice for a share link that has no files for this page. `opened` is the label of the example that it opened instead. */
export function invalidLinkNotice(label: string, opened: string | undefined): string {
  return `This link has no files that the ${label} can read.${opened === undefined ? "" : ` It opened the ${opened} example.`}`;
}

/** The description of the question before an action discards edits. */
export function discardDescription(share: boolean): string {
  return share
    ? "Your edits to the current files are lost. Copy a link or download them first to keep them."
    : "Your edits to the current files are lost.";
}

export const clipboardBlocked = "The browser blocked the clipboard. Download the files instead.";

/** The share link of the files, or the problem when the link would be too long. */
export async function shareLink(example: WorkspaceExample, files: WorkspaceFiles, page: { origin: string, pathname: string }): Promise<{ url: string } | { problem: string }> {
  const code = await encodePlaygroundLink({ template: example.id, files }, filesOf(example));
  const url = `${page.origin}${playgroundUrl(page.pathname, code)}`;
  if (url.length > playgroundLinkLimit) {
    return { problem: `This link would have ${(url.length / 1000).toFixed(1)} KB, and a share link can have ${playgroundLinkLimit / 1000} KB. Download the files instead.` };
  }
  return { url };
}

/** The items of the More menu of the bar. A bar with a sidebar keeps only the items of the run. */
export function barActions(input: {
  sidebar: boolean
  local: boolean
  share: boolean
  run: readonly WorkspaceMenuItem[]
  onLocal: () => void
  onDownload: () => void
  onCopyLink: () => void
}): WorkspaceMenuItem[] {
  const actions: WorkspaceMenuItem[] = [];
  if (!input.sidebar && input.local) actions.push({ icon: "i-lucide-terminal", label: "Run locally", onSelect: input.onLocal });
  if (!input.sidebar && input.share) actions.push(
    { icon: "i-lucide-download", label: "Download", onSelect: input.onDownload },
    { icon: "i-lucide-link", label: "Copy link", onSelect: input.onCopyLink },
  );
  actions.push(...input.run);
  return actions;
}

export function sidebarActions(local: boolean, share: boolean): WorkspaceSidebarAction[] {
  return ["reset", ...local ? ["run-locally" as const] : [], ...share ? ["download" as const, "copy-link" as const] : []];
}

/** What `createWorkspaceSession()` reads and calls. Each getter gives the value of now. */
export interface WorkspaceSessionHost {
  examples: () => readonly WorkspaceExample[];
  /** The open example. */
  example: () => WorkspaceExample;
  /** The files of the run, with the edits. */
  files: () => WorkspaceFiles;
  /** The edited paths. */
  edited: () => readonly string[];
  /** The `reset` prop: the files that Reset puts back. */
  resetFiles: () => ((files: WorkspaceFiles, example: WorkspaceExample) => WorkspaceFiles) | undefined;
  /** Whether the run can open `example`. */
  keeps: (example: WorkspaceExample) => boolean;
  /** Opens the files of an example in the run. */
  open: (example: WorkspaceExample, files: WorkspaceFiles) => Promise<void>;
  /** The run cannot open `example`: start a new session for it. */
  remount: (example: WorkspaceExample) => void;
  /** `example` is now the open one, and `path` is its first file. */
  opened: (example: WorkspaceExample, path: string) => void;
  /** Shows the question. */
  ask: (confirm: WorkspaceConfirm) => void;
  /** The reader accepted the files of a share link. */
  restore: (link: WorkspaceLink) => void;
}

/** The actions of a session that can discard edits. */
export interface WorkspaceSession {
  /** Runs `action` at once when nothing is edited. Otherwise it asks the reader first, with `label` on the button. */
  guard: (title: string, label: string, action: () => void) => void;
  /** Opens an example, in this run or in a new session. */
  load: (next: WorkspaceExample, files?: WorkspaceFiles) => Promise<void>;
  /** Opens the example with `id` after the guard. The open example without edits stays as it is. */
  pick: (id: string) => void;
  /** Puts back the files of the open example after the guard. */
  reset: () => void;
  /** Asks to open the files of a share link. */
  offer: (link: WorkspaceLink) => void;
}

export function createWorkspaceSession(host: WorkspaceSessionHost): WorkspaceSession {
  function guard(title: string, label: string, action: () => void) {
    if (host.edited().length === 0) action();
    else host.ask({ title, label, action });
  }
  async function load(next: WorkspaceExample, files = filesOf(next)) {
    if (!host.keeps(next)) return host.remount(next);
    host.opened(next, firstFile(next, files));
    await host.open(next, files);
  }
  const many = () => host.examples().length > 1;
  return {
    guard,
    load,
    pick(id) {
      const next = host.examples().find(item => item.id === id);
      if (!next || (next.id === host.example().id && host.edited().length === 0)) return;
      guard(`Open the ${next.label} example?`, "Replace files", () => void load(next));
    },
    reset() {
      const example = host.example();
      const title = many() ? `Discard your changes to the ${example.label} example?` : "Discard your changes?";
      guard(title, "Discard changes", () => void load(example, host.resetFiles()?.(host.files(), example)));
    },
    offer(link) {
      guard(`Open the shared files${many() ? ` on the ${link.example.label} example` : ""}?`, "Replace files", () => host.restore(link));
    },
  };
}

/** What `createWorkspaceLinks()` reads and calls. Each getter gives the value of now. */
export interface WorkspaceLinksHost {
  /** The `share` prop: without it, the hash is never read. */
  share: () => boolean;
  examples: () => readonly WorkspaceExample[];
  /** Whether a session exists. */
  started: () => boolean;
  /** Whether the reader sees a session, so a new link must ask before it replaces the files. */
  visible: () => boolean;
  /** Starts a session with the files of a link. */
  open: (link: WorkspaceLink) => void;
  /** Gives a link to the visible session, which asks the reader. */
  offer: (link: WorkspaceLink) => void;
  /** Starts the first session without a link. */
  bootFirst: () => void;
  /** Whether the hash has a link that this page cannot read. */
  invalid: (value: boolean) => void;
}

/** Restores the files of a share link at the start and when the hash changes. */
export interface WorkspaceLinks {
  /** Reads the hash and starts the first session. Starts to follow the hash when `share` is on. Returns the cleanup. */
  connect: () => () => void;
  /** The reader opened an example: a link that is still being read no longer applies. */
  touch: () => void;
}

export function createWorkspaceLinks(host: WorkspaceLinksHost): WorkspaceLinks {
  let restoration = 0;
  let opening = 0;

  async function readLink() {
    const request = ++restoration;
    const code = host.share() ? readPlaygroundHash(location.hash) : undefined;
    const decoded = code ? await decodePlaygroundLink(code, host.examples().map(item => ({ files: filesOf(item), id: item.id }))) : undefined;
    if (request !== restoration) return undefined;
    const example = decoded?.template === undefined ? undefined : host.examples().find(item => item.id === decoded.template);
    return { code, link: example && decoded ? { example, files: decoded.files } : undefined };
  }
  async function restore() {
    const read = await readLink();
    if (!read) return;
    if (read.link) return host.open(read.link);
    host.invalid(!!read.code);
    host.bootFirst();
  }
  async function follow() {
    if (!readPlaygroundHash(location.hash)) return;
    if (!host.started()) return restore();
    const before = opening;
    const read = await readLink();
    if (!read || before !== opening) return;
    if (!read.link) return host.invalid(true);
    if (host.visible()) host.offer({ ...read.link });
    else host.open(read.link);
  }

  return {
    connect() {
      void restore();
      if (host.share()) window.addEventListener("hashchange", follow);
      return () => window.removeEventListener("hashchange", follow);
    },
    touch() { opening++; },
  };
}
