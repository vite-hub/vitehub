import { checkWebContainerSupport } from "@vite-hub/web-container";
import type { Connect, ConnectProviderName } from "@vite-hub/web-container/connect";
import { type UseWebContainerReturn, useWebContainer } from "@vite-hub/web-container/vue";
import { type Component, computed, getCurrentInstance, h, onMounted, onScopeDispose, ref, shallowRef, type ShallowRef, watch } from "vue";
import { useCopy } from "../../components/copy-button.ts";
import {
  connectedProviders,
  createBootQueue,
  keepsExample,
  snapshotMatch,
  webContainerRunState,
  webContainerTabs,
  type WorkspaceSnapshot,
} from "../../internal/workspace-web-container-core.ts";
import { ConnectPanel, type ConnectProviderState } from "../connect-panel.ts";
import { useConnectStore } from "../connect-store.ts";
import { WorkspaceBootStatus } from "../workspace-boot-status.ts";
import { changedFiles, type WorkspaceExample } from "../workspace-examples.ts";
import { previewScript, WorkspacePreview } from "../workspace-preview.ts";
import { WorkspaceTerminal } from "../workspace-terminal.ts";
import type { WorkspaceMenuItem, WorkspaceRun, WorkspaceRunner } from "../workspace.ts";

export type { WorkspaceSnapshot };

export interface WebContainerRunnerOptions {
  /** The port of the dev server, such as `3000` for `vite --port 3000`. Other servers do not become the preview. */
  port?: number;
  /** A trusted, bundled component to run locally while the unedited example starts. */
  initialPreview?: (example: WorkspaceExample) => Component | undefined;
  /**
   * The `node_modules` snapshot of an example. Give examples with the same dependencies the same function,
   * so the runner opens them without a new boot. If the snapshot does not match, the runner uses `npm install`.
   */
  snapshot?: (example: WorkspaceExample) => WorkspaceSnapshot | undefined;
  /**
   * Static environment variables for the install and dev server processes, such as a demo `VITEHUB_ADMIN_CLAIM` hash.
   * They are part of the page, so never put a secret here. A Connect token with the same name overrides a value.
   */
  env?: Record<string, string>;
  /** The providers of `defineConnect()`. Their tokens reach the dev server as environment variables. */
  connect?: Connect;
}

/** The runner of `webContainer()`. `workspace` is the WebContainer of the current run, for code outside the workspace. */
export interface WebContainerRunner extends WorkspaceRunner {
  readonly workspace: Readonly<ShallowRef<UseWebContainerReturn | undefined>>;
}

/**
 * Runs the files of a `Workspace` as an app in a WebContainer, with a dev server, a Preview tab, a Terminal tab, and a
 * Connect tab for `connect`. Only desktops start it on their own.
 */
export function webContainer(options: WebContainerRunnerOptions = {}): WebContainerRunner {
  const current = shallowRef<UseWebContainerReturn>();
  const queue = createBootQueue();

  function start({ example: booted, files, showTab }: Parameters<WorkspaceRunner["start"]>[0]): WorkspaceRun {
    const { matches, sameManifest } = snapshotMatch(files, booted);
    const snapshot = matches ? options.snapshot?.(booted) : undefined;
    const preview = options.initialPreview?.(booted);
    const local = ref(!!preview && changedFiles(booted.files ?? {}, files).length === 0);
    let initialState: string | undefined;
    const store = useConnectStore();
    const { copy } = useCopy();
    const connected = options.connect && store.env(options.connect);
    const env = computed(() => ({ ...options.env, ...connected?.value }));
    const workspace = useWebContainer({
      files,
      assets: booted.assets,
      immediate: false,
      port: options.port,
      previewScript: previewScript(local.value),
      env,
      snapshot,
      install: snapshot ? false : "install",
    });
    current.value = workspace;

    const { inTurn, leave } = queue.take({ boot: () => workspace.boot(), booted: () => !!workspace.container.value });
    let booting: Promise<void> | undefined;
    const ownTurn = () => {
      booting ??= inTurn(() => workspace.boot());
      return booting;
    };
    const restart = () => {
      local.value = false;
      return inTurn(() => workspace.restart());
    };
    if (getCurrentInstance()) onMounted(ownTurn);
    else void ownTurn();
    onScopeDispose(() => {
      workspace.teardown();
      if (current.value === workspace) current.value = undefined;
      leave();
    });

    watch(() => store.credentials.value, () => {
      if (workspace.container.value && workspace.status.value === "ready") void restart();
    });
    const states = computed(() => {
      const result: Partial<Record<ConnectProviderName, ConnectProviderState>> = {};
      for (const name of connectedProviders(options.connect?.providers ?? [], store.credentials.value)) result[name] = { status: "connected" };
      return result;
    });

    let opened = booted;
    const previewPath = ref(booted.preview ?? "/");
    const starting = computed(() => workspace.status.value !== "ready" || !!workspace.failure.value || !workspace.previewUrl.value);

    if (local.value) watch(() => workspace.modified.value.length > 0 && (!starting.value || !!workspace.failure.value), (changed) => {
      if (changed) local.value = false;
    }, { once: true });

    const tabs = computed(() => webContainerTabs(options.connect?.providers.length ?? 0, Object.keys(states.value).length));
    const actions = computed<WorkspaceMenuItem[]>(() => [
      { disabled: !workspace.container.value, icon: "i-lucide-refresh-cw", label: "Restart dev server", onSelect: () => void restart() },
    ]);

    return {
      files: workspace.files,
      setFiles: (next, setOptions) => workspace.setFiles(next, setOptions),
      keeps: next => !preview && !options.initialPreview?.(next) && keepsExample({
        booted,
        manifest: workspace.files.value["package.json"],
        next,
        nextSnapshot: () => options.snapshot?.(next),
        opened,
        sameManifest,
        snapshot,
      }),
      async open(next, nextFiles) {
        opened = next;
        previewPath.value = next.preview ?? "/";
        try { await workspace.setFiles(nextFiles, { mode: "replace" }); }
        catch { return; }
        if (workspace.container.value) await restart();
      },
      tabs,
      panel(tab) {
        if (tab === "preview") {
          if (local.value && preview) {
            return h(preview, { local: true, onState: (value: string) => { initialState = value; } });
          }
          if (!starting.value) return h(WorkspacePreview, {
            initialState,
            onInitialStateSent: () => { initialState = undefined; },
            path: previewPath.value,
            url: workspace.previewUrl.value,
            "onUpdate:path": (path: string) => { previewPath.value = path; },
          });
          return h("div", { class: "vh-workspace-boot" }, h(WorkspaceBootStatus, {
            failure: workspace.failure.value,
            online: workspace.online.value,
            status: workspace.status.value,
            steps: workspace.steps.value,
            onRestart: () => void restart(),
            onRetry: () => void inTurn(() => workspace.boot()),
            "onRetry-install": () => void inTurn(() => workspace.install()),
            "onShow-output": () => showTab("terminal"),
          }));
        }
        if (tab === "terminal") return h(WorkspaceTerminal, { output: workspace.logs.value });
        const connect = options.connect;
        if (tab === "connect" && connect) {
          return h("div", { class: "vh-workspace-scroll" }, h(ConnectPanel, {
            connect,
            states: states.value,
            onConnect: (name: ConnectProviderName, token: string) => store.set(name, token),
            onDisconnect: (name: ConnectProviderName) => store.remove(name),
            "onRemove-all": () => store.clear(),
            "onCopy-command": (command: string) => void copy(command),
          }));
        }
        return undefined;
      },
      state: computed(() => webContainerRunState({ failure: workspace.failure.value, previewUrl: workspace.previewUrl.value, status: workspace.status.value })),
      actions,
    };
  }

  return {
    desktop: true,
    start,
    supported: () => checkWebContainerSupport().supported,
    workspace: current,
  };
}
