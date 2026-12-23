/**
 * The rules of the `webContainer()` runner that need no framework: the state line of a run, whether the files can use
 * the snapshot of an example, whether a run can keep the next example, the tabs, and the queue that lets one run
 * boot at a time. The WebContainer itself comes from `@vite-hub/web-container`. This module takes its values as plain
 * data, so it starts nothing and renders nothing.
 */
import { isRecord } from "@vite-hub/internal/object";
import type { ConnectProviderName } from "@vite-hub/web-container/connect";
import type { WorkspaceExample, WorkspaceFiles, WorkspaceRunState } from "./workspace-core.ts";
import type { WorkspaceTabItem } from "./workspace-shell-core.ts";

/** Loads a `node_modules` snapshot, such as `() => fetchSnapshot(parts)`. */
export type WorkspaceSnapshot = () => Promise<Uint8Array | ArrayBuffer>;

const stageLabels: Partial<Record<string, string>> = {
  checking: "Checking the browser",
  booting: "Starting WebContainer",
  mounting: "Loading files",
  installing: "Installing dependencies",
  starting: "Starting the dev server",
};

/** The state line of a WebContainer run, from its failure, its status, and its preview URL. */
export function webContainerRunState(run: { failure: { kind: string } | undefined, status: string, previewUrl: string | undefined }): WorkspaceRunState {
  if (run.failure) return { tone: "error", label: run.failure.kind === "install" ? "Install failed" : run.failure.kind === "server" ? "The dev server stopped" : "Did not start" };
  if (run.status === "ready" && run.previewUrl) return { tone: "ready", label: "Running" };
  return { tone: "busy", label: (Object.hasOwn(stageLabels, run.status) ? stageLabels[run.status] : undefined) ?? "Starting" };
}

const npmFiles = ["package-lock.json", "npm-shrinkwrap.json", ".npmrc"];

function installInputs(text: string | undefined) {
  if (!text) return;
  try {
    const manifest: unknown = JSON.parse(text);
    if (!isRecord(manifest)) return;
    delete manifest.name;
    delete manifest.description;
    delete manifest.version;
    if (isRecord(manifest.scripts)) delete manifest.scripts.dev;
    return manifest;
  } catch {
    return;
  }
}

/**
 * Whether `files` install the same packages as the example. `sameManifest`: `package.json` and the npm files are the
 * same text. `matches`: the snapshot of the example fits, because only the name, description, version, or dev script
 * of the manifest differ.
 */
export function snapshotMatch(files: WorkspaceFiles, booted: WorkspaceExample): { sameManifest: boolean, matches: boolean } {
  const bootManifest = booted.files?.["package.json"];
  const sameConfig = npmFiles.every(path => files[path] === booted.files?.[path]);
  const sameManifest = sameConfig && files["package.json"] === bootManifest;
  const manifest = sameManifest ? undefined : installInputs(files["package.json"]);
  return { matches: sameManifest || (sameConfig && !!manifest && JSON.stringify(manifest) === JSON.stringify(installInputs(bootManifest))), sameManifest };
}

/** Whether a run that booted `booted` can open `next` without a new boot. */
export function keepsExample(input: {
  next: WorkspaceExample
  booted: WorkspaceExample
  opened: WorkspaceExample
  /** `package.json` of the run now. */
  manifest: string | undefined
  sameManifest: boolean
  snapshot: WorkspaceSnapshot | undefined
  /** The snapshot of `next`. Read only when the manifest and the assets fit. */
  nextSnapshot: () => WorkspaceSnapshot | undefined
}): boolean {
  return input.sameManifest
    && input.next.assets === input.booted.assets
    && input.nextSnapshot() === input.snapshot
    && input.manifest === input.opened.files?.["package.json"]
    && (input.snapshot !== undefined || input.next.files?.["package.json"] === input.booted.files?.["package.json"]);
}

/** The providers that have a token. */
export function connectedProviders(providers: readonly { name: ConnectProviderName }[], credentials: Partial<Record<ConnectProviderName, string>>): ConnectProviderName[] {
  return providers.flatMap(provider => credentials[provider.name] ? [provider.name] : []);
}

/** The tabs of a WebContainer run. Connect shows only with providers, with the count of connected ones. */
export function webContainerTabs(providers: number, connected: number): WorkspaceTabItem[] {
  return [
    { label: "Preview", value: "preview" },
    { label: "Terminal", value: "terminal" },
    ...providers ? [{ badge: connected || undefined, label: "Connect", value: "connect" }] : [],
  ];
}

/** The WebContainer of one run, as the queue needs it. */
export interface BootTarget {
  /** Whether the container exists. */
  booted: () => boolean;
  boot: () => Promise<void>;
}

/** The place of one run in the queue. */
export interface BootTurn {
  /** Runs `action` after the runs before this one let go. Without a container it boots instead. A left turn does nothing. */
  inTurn: (action: () => Promise<void>) => Promise<void>;
  /** Leaves the queue. The next run waits until the boots of this one settle. */
  leave: () => void;
}

/** A queue of runs of one runner: a page has one WebContainer, so a new run waits for the run before it. */
export function createBootQueue(): { take: (target: BootTarget) => BootTurn } {
  let queue: Promise<void> = Promise.resolve();
  return {
    take(target) {
      let left = false;
      let release!: () => void;
      const turn = queue;
      queue = new Promise<void>((resolve) => { release = resolve; });
      const boots = new Set<Promise<void>>();
      return {
        inTurn: action => turn.then(() => {
          if (left) return;
          if (target.booted()) return action();
          const boot = target.boot();
          boots.add(boot);
          const done = () => { boots.delete(boot); };
          boot.then(done, done);
          return boot;
        }),
        leave() {
          left = true;
          void Promise.allSettled([turn, ...boots]).then(release);
        },
      };
    },
  };
}
