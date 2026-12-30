import {
  computed,
  type ComputedRef,
  defineComponent,
  type ExtractPropTypes,
  h,
  inject,
  type InjectionKey,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  type PropType,
  provide,
  reactive,
  type Ref,
  ref,
  shallowRef,
  type VNode,
  watch,
} from "vue";
import { useCopy } from "../components/copy-button.ts";
import { Status } from "../components/status.ts";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import { ring } from "../motion/helpers/ring.ts";
import {
  barActions,
  capitalize,
  changedFiles,
  clampStep,
  clipboardBlocked,
  createWorkspaceLinks,
  createWorkspaceSession,
  discardDescription,
  filesOf,
  firstSelection,
  gateState,
  invalidLinkNotice,
  shareLink,
  sidebarActions,
  statusTones,
  watchWorkspaceDevice,
  type WorkspaceConfirm,
  type WorkspaceDevice,
  type WorkspaceFiles,
  type WorkspaceLink,
  workspaceLayout,
  type WorkspaceMenuItem,
  type WorkspaceRunState,
  workspaceShown,
  zipName,
} from "../internal/workspace-core.ts";
import { downloadZip } from "../playground/download-zip.ts";
import { BrowserSupportNotice } from "./browser-support-notice.ts";
import { WorkspaceBar } from "./workspace-bar.ts";
import { WorkspaceEditor } from "./workspace-editor.ts";
import { WorkspaceEditorHead } from "./workspace-editor-head.ts";
import { type WorkspaceExample, WorkspaceExamples } from "./workspace-examples.ts";
import { provideWorkspaceFileOpener } from "./workspace-file-link.ts";
import { WorkspaceFileTree } from "./workspace-file-tree.ts";
import { WorkspaceGuide } from "./workspace-guide.ts";
import { canRunLocally, WorkspaceLocalModal } from "./workspace-local-modal.ts";
import { type WorkspacePane, WorkspaceShell, type WorkspaceTab, type WorkspaceTabItem } from "./workspace-shell.ts";
import { WorkspaceSidebar } from "./workspace-sidebar.ts";
import { WorkspaceStart } from "./workspace-start.ts";
import { type WorkspaceCursor, WorkspaceStatus } from "./workspace-status.ts";
import { type WorkspaceStep, WorkspaceSteps } from "./workspace-steps.ts";
import { ViteHubButton, ViteHubDropdownMenu, ViteHubModal } from "../ui-sdk/components.ts";

export type { WorkspaceDevice, WorkspaceFiles, WorkspaceMenuItem, WorkspaceRunState };

/** What a runner gets when the workspace starts it. */
export interface WorkspaceRunInput {
  /** The example that this run starts with. */
  example: WorkspaceExample;
  /** The files to start with: the files of the example, or of a share link. */
  files: WorkspaceFiles;
  /** Shows an output tab, such as `"terminal"`. */
  showTab: (tab: WorkspaceTab) => void;
  /** Opens a file of the run in the editor, such as the file of an issue. */
  show: (path: string) => void;
}

/**
 * One run of the files. The workspace starts one in the setup of a component, so a run can use `onScopeDispose` to
 * stop. It starts a new run when `keeps` says that an example cannot open in this one.
 */
export interface WorkspaceRun {
  /** The files of the run, with the edits of the reader. */
  files: Readonly<Ref<WorkspaceFiles>>;
  /** Writes files. `replace` removes the files that `files` does not name. */
  setFiles: (files: WorkspaceFiles, options?: { mode?: "merge" | "replace" }) => Promise<void>;
  /** Whether `example` can open in this run. `false` makes the workspace start a new run for it. */
  keeps: (example: WorkspaceExample) => boolean;
  /** Opens the files of an example that this run keeps. */
  open: (example: WorkspaceExample, files: WorkspaceFiles) => Promise<void>;
  /** The output tabs of the runner, before the tabs of the page. */
  tabs: Readonly<Ref<readonly WorkspaceTabItem[]>>;
  /** Renders the panel of one of `tabs`. */
  panel: (tab: WorkspaceTab) => VNode | VNode[] | undefined;
  /** The state line in the bar. */
  state?: Readonly<Ref<WorkspaceRunState | undefined>>;
  /** Extra items in the More menu of the bar. */
  actions?: Readonly<Ref<readonly WorkspaceMenuItem[]>>;
}

/**
 * Runs the files of a `Workspace`: `webContainer()` runs an app with a dev server, and `render()` renders the files to
 * a page with a function.
 */
export interface WorkspaceRunner {
  /** Starts a run. The workspace calls it in the setup of a component. */
  start: (input: WorkspaceRunInput) => WorkspaceRun;
  /** Whether this browser can run it. The workspace asks after mount. Without it, every browser can. */
  supported?: () => boolean;
  /** Only desktops start it on their own. Tablets start it on a tap, and phones show a card with Copy link and Download. */
  desktop?: boolean;
}

/** What `useWorkspace()` and the slots get. */
export interface WorkspaceContext {
  /** The files of the run, with the edits. */
  files: Readonly<Ref<WorkspaceFiles>>;
  /** Writes one file. */
  setFile: (path: string, contents: string) => Promise<void>;
  /** The paths whose contents differ from the files of the open example, sorted. */
  edited: ComputedRef<readonly string[]>;
  /** The open example. */
  example: ComputedRef<WorkspaceExample>;
  /** Opens `path` in the editor. */
  show: (path: string) => void;
  /** Shows an output tab, such as `"terminal"`. */
  showTab: (tab: WorkspaceTab) => void;
  /** Runs `action` at once when nothing is edited. Otherwise it asks the reader first, with `confirm` on the button. */
  guard: (title: string, confirm: string, action: () => void) => void;
  /** The runner of the workspace. */
  runner: WorkspaceRunner;
  /** The current run. */
  run: WorkspaceRun;
}

/** The slot props of `Workspace`: the context with its refs unwrapped. */
export type WorkspaceSlotProps = Omit<WorkspaceContext, "edited" | "example" | "files"> & {
  readonly edited: readonly string[];
  readonly example: WorkspaceExample;
  readonly files: WorkspaceFiles;
};

const contextKey: InjectionKey<WorkspaceContext> = Symbol("Workspace");

/** The workspace around the calling component: its files, edits, and actions. Call it in a slot of `Workspace`. */
export function useWorkspace(): WorkspaceContext {
  const context = inject(contextKey, undefined);
  if (!context) throw uiErrorDiagnostics.UI_R0002({ message: "useWorkspace() must be used in a component inside Workspace." });
  return context;
}

/**
 * The device of the page, and whether the browser can run `runner`, known after mount. Desktops are 64rem wide or
 * more, and tablets 48rem. Use it to place the workspace, as a page with a lesson next to it does.
 */
export function useWorkspaceDevice(runner?: Pick<WorkspaceRunner, "supported">) {
  const device = ref<WorkspaceDevice>("pending");
  const supported = ref<boolean>();
  let stop: (() => void) | undefined;
  onMounted(() => {
    stop = watchWorkspaceDevice((next) => { device.value = next; });
    supported.value = runner?.supported?.() ?? true;
  });
  onBeforeUnmount(() => stop?.());
  return { device, supported };
}

const workspaceProps = {
  examples: { required: true as const, type: Array as PropType<readonly WorkspaceExample[]> },
  runner: { required: true as const, type: Object as PropType<WorkspaceRunner> },
  example: { default: undefined, type: String },
  selected: { default: undefined, type: String },
  steps: { default: () => [], type: Array as PropType<readonly WorkspaceStep[]> },
  step: { default: undefined, type: Number },
  guide: { default: undefined, type: String as PropType<"top" | "side"> },
  tabs: { default: () => [], type: Array as PropType<readonly WorkspaceTabItem[]> },
  share: { default: true, type: Boolean },
  local: { default: false, type: Boolean },
  name: { default: "", type: String },
  start: { default: false, type: Boolean },
  label: { default: "workspace", type: String },
  open: { default: false, type: Boolean },
  reset: { default: undefined, type: Function as PropType<(files: WorkspaceFiles, example: WorkspaceExample) => WorkspaceFiles> },
};

type WorkspaceProps = Readonly<ExtractPropTypes<typeof workspaceProps>>;

const WorkspaceSession = defineComponent({
  name: "WorkspaceSession",
  props: {
    config: { required: true, type: Object as PropType<WorkspaceProps> },
    booted: { required: true, type: Object as PropType<WorkspaceExample> },
    files: { required: true, type: Object as PropType<WorkspaceFiles> },
    notice: { default: undefined, type: String },
    step: { default: 0, type: Number },
    shared: { default: undefined, type: Object as PropType<WorkspaceLink> },
  },
  emits: {
    "update:selected": (path: string) => typeof path === "string",
    "update:step": (step: number) => Number.isInteger(step),
    change: (example: WorkspaceExample) => !!example,
    remount: (example: WorkspaceExample) => !!example,
    restore: (link: WorkspaceLink) => !!link,
  },
  setup(props, { emit, slots }) {
    const config = props.config;

    const tab = ref<WorkspaceTab>();
    const showTab = (next: WorkspaceTab) => { tab.value = next; };
    const showFile = (path: string) => { if (run.files.value[path] !== undefined) show(path); };
    const run = config.runner.start({ example: props.booted, files: { ...props.files }, showTab, show: showFile });

    const emptyFiles: Readonly<Record<string, string>> = Object.freeze({});
    const current = shallowRef(props.booted);
    const example = computed(() => config.examples.find(item => item.id === current.value.id) ?? current.value);
    let lastEdited: string[] = [];
    const edited = computed(() => {
      const next = changedFiles(example.value.files ?? emptyFiles, run.files.value);
      if (next.length === lastEdited.length && next.every((path, index) => path === lastEdited[index])) return lastEdited;
      lastEdited = next;
      return lastEdited;
    });
    const local = computed(() => config.local && canRunLocally(run.files.value));
    let lastPaths: string[] = [];
    const paths = computed(() => {
      const files = run.files.value;
      let count = 0;
      let same = true;
      for (const key in files) {
        if (!Object.hasOwn(files, key)) continue;
        count++;
        if (count > lastPaths.length) {
          same = false;
          break;
        }
      }
      if (same && count === lastPaths.length) {
        for (let i = 0; i < lastPaths.length; i++) {
          if (!Object.hasOwn(files, lastPaths[i]!)) {
            same = false;
            break;
          }
        }
        if (same) return lastPaths;
      }
      lastPaths = Object.keys(files).sort();
      return lastPaths;
    });
    const selected = ref(firstSelection(config.selected, props.booted, props.files));
    watch(() => config.selected, (path) => { if (path !== undefined) selected.value = path; });
    watch(selected, path => emit("update:selected", path), { immediate: true });
    const wrap = ref(false);
    const cursor = ref<WorkspaceCursor>({ column: 1, line: 1 });
    const sidebar = ref(false);

    const confirm = ref<WorkspaceConfirm>();
    const { guard, offer, pick, reset } = createWorkspaceSession({
      ask: (next) => { confirm.value = next; },
      edited: () => edited.value,
      example: () => example.value,
      examples: () => config.examples,
      files: () => run.files.value,
      keeps: next => run.keeps(next),
      open: (next, files) => run.open(next, files),
      opened(next, path) {
        current.value = next;
        selected.value = path;
        emit("change", next);
      },
      remount: next => emit("remount", next),
      resetFiles: () => config.reset,
      restore: link => emit("restore", link),
    });
    function confirmAction() {
      confirm.value?.action();
      confirm.value = undefined;
    }
    watch(() => config.example, (id) => { if (id !== undefined && id !== example.value.id) pick(id); });
    watch(() => props.shared, (link) => { if (link) offer(link); });

    const { copy, copied } = useCopy();
    const problem = ref<string>();
    async function copyLink() {
      problem.value = undefined;
      const link = await shareLink(example.value, run.files.value, location);
      if ("problem" in link) problem.value = link.problem;
      else if (!await copy(link.url)) problem.value = clipboardBlocked;
    }
    const download = () => downloadZip({ ...example.value.assets, ...run.files.value }, zipName(config.name ?? "", example.value));
    const localOpen = ref(false);

    const setFile = (path: string, contents: string) => run.setFiles({ [path]: contents });
    const pane = ref<WorkspacePane>();
    const show = (path: string) => {
      selected.value = path;
      pane.value = "code";
    };
    const context: WorkspaceContext = { edited, example, files: run.files, guard, run, runner: config.runner, setFile, show, showTab };
    provide(contextKey, context);
    provideWorkspaceFileOpener({ show });
    const slotProps: WorkspaceSlotProps = reactive({ ...context, run: markRaw(run), runner: markRaw(config.runner) });

    const source = computed({
      get: () => run.files.value[selected.value] ?? "",
      set: value => void setFile(selected.value, value).catch(() => {}),
    });

    const locked = computed(() => example.value.readonly?.includes(selected.value) ?? false);

    const layout = computed(() => workspaceLayout(config.steps.length, config.guide));
    const tabItems = computed<WorkspaceTabItem[]>(() => [...run.tabs.value, ...config.tabs]);

    const soleLabel = () => config.examples.length === 1 && config.steps.length === 0 && !slots["bar-lead"]
      ? () => [h("span", { class: "vh-ws-bar-title" }, config.examples[0]?.label)]
      : undefined;

    function bar(): (VNode | undefined)[] {
      const state = run.state?.value;
      const hasSidebar = !!slots.sidebar;
      const actions = barActions({
        local: local.value,
        onCopyLink: () => void copyLink(),
        onDownload: download,
        onLocal: () => { localOpen.value = true; },
        run: run.actions?.value ?? [],
        share: config.share,
        sidebar: hasSidebar,
      });
      const examples = config.steps.length
        ? () => h(WorkspaceSteps, { step: props.step, steps: config.steps, "onUpdate:step": (step: number) => emit("update:step", step) })
        : config.examples.length > 1
          ? () => h(WorkspaceExamples, { examples: config.examples, modelValue: example.value.id, "onUpdate:modelValue": pick })
          : undefined;
      return [
        h(WorkspaceBar, {
          sidebar: hasSidebar ? sidebar.value : undefined,
          sidebarId: hasSidebar ? "vh-workspace-sidebar" : undefined,
          "onUpdate:sidebar": (open: boolean) => { sidebar.value = open; },
        }, {
          lead: slots["bar-lead"] ? () => slots["bar-lead"]?.(slotProps) ?? [] : soleLabel(),
          examples,
          default: state
            ? () => [h("span", { class: "vh-workspace-run-state", role: "status" }, h(Status, { colored: state.tone === "error", label: state.label, pulse: state.tone === "busy", tone: statusTones[state.tone] }))]
            : undefined,
          actions: () => [
            slots["bar-actions"]?.(slotProps),
            copied.value && !hasSidebar ? h("span", { class: "vh-ws-muted", role: "status" }, "Link copied") : undefined,
            hasSidebar ? undefined : h(ViteHubButton, { "aria-label": "Reset", title: "Reset", color: "neutral", disabled: edited.value.length === 0, icon: "i-lucide-rotate-ccw", variant: "ghost", onClick: reset }),
            actions.length
              ? h(ViteHubDropdownMenu, {
                  content: { align: "end" },
                  items: [actions],
                }, () => h(ViteHubButton, { "aria-label": "More actions", color: "neutral", icon: "i-lucide-ellipsis", variant: "ghost" }))
              : undefined,
          ],
        }),
        hasSidebar
          ? h(WorkspaceSidebar, {
              actions: sidebarActions(local.value, config.share),
              copied: copied.value,
              id: "vh-workspace-sidebar",
              open: sidebar.value,
              "onUpdate:open": (open: boolean) => { sidebar.value = open; },
              onReset: reset,
              onDownload: download,
              "onRun-locally": () => { localOpen.value = true; },
              "onCopy-link": () => void copyLink(),
            }, () => slots.sidebar?.(slotProps))
          : undefined,
      ];
    }

    return () => {
      const notice = problem.value ?? props.notice;
      const shellSlots = {
        bar,
        banner: notice || slots.banner
          ? () => [
              notice ? h("div", { class: "vh-workspace-notice", role: "status" }, notice) : undefined,
              ...slots.banner?.(slotProps) ?? [],
            ]
          : undefined,
        files: () => [
          h("div", { class: "vh-ws-head" }, h("span", { class: "vh-ws-muted" }, "Files")),
          h(WorkspaceFileTree, { edited: edited.value, paths: paths.value, selected: selected.value, "onUpdate:selected": show }),
          ...slots["files-footer"]?.(slotProps) ?? [],
        ],
        "editor-head": () => h(WorkspaceEditorHead, { path: selected.value, readonly: locked.value, wrap: wrap.value, "onUpdate:wrap": (next: boolean) => { wrap.value = next; } }),
        editor: () => h(WorkspaceEditor, {
          modelValue: source.value,
          path: selected.value,
          readonly: locked.value,
          wrap: wrap.value,
          onCursor: (next: WorkspaceCursor) => { cursor.value = next; },
          "onUpdate:modelValue": (value: string) => { source.value = value; },
          "onUpdate:wrap": (next: boolean) => { wrap.value = next; },
        }),
        status: () => h(WorkspaceStatus, { cursor: cursor.value, path: selected.value }),
        guide: config.steps.length
          ? () => h(WorkspaceGuide, { progressInBar: true, step: props.step, steps: config.steps, "onUpdate:step": (step: number) => emit("update:step", step) }, {
              default: () => slots.guide?.(slotProps),
            })
          : slots.guide && (() => slots.guide?.(slotProps)),
        ...Object.fromEntries(run.tabs.value.map(item => [`tab-${item.value}`, () => run.panel(item.value)])),
        ...Object.fromEntries(config.tabs.map(item => [`tab-${item.value}`, () => slots[item.value]?.(slotProps)])),
      } satisfies Record<string, (() => VNode | (VNode | undefined)[] | undefined) | undefined>;
      return h("div", { class: "vh-workspace-session" }, [
        h(WorkspaceShell, {
          label: capitalize(config.label ?? "workspace"),
          layout: layout.value,
          pane: pane.value,
          storageKey: `vitehub:workspace:${config.label}:${layout.value}`,
          tab: tab.value,
          tabs: tabItems.value,
          "onUpdate:pane": (next: WorkspacePane) => { pane.value = next; },
          "onUpdate:tab": showTab,
        }, shellSlots),
        local.value
          ? h(WorkspaceLocalModal, {
              example: example.value,
              files: run.files.value,
              open: localOpen.value,
              zip: zipName(config.name ?? "", example.value),
              "onUpdate:open": (open: boolean) => { localOpen.value = open; },
              onDownload: download,
            })
          : undefined,
        h(ViteHubModal, {
          description: discardDescription(config.share),
          open: !!confirm.value,
          title: confirm.value?.title,
          "onUpdate:open": (open: boolean) => { if (!open) confirm.value = undefined; },
        }, {
          footer: () => h("div", { class: "vh-workspace-modal-actions" }, [
            h(ViteHubButton, { color: "neutral", label: "Cancel", variant: "ghost", onClick: () => { confirm.value = undefined; } }),
            h(ViteHubButton, { color: "neutral", label: confirm.value?.label, onClick: confirmAction }),
          ]),
        }),
      ]);
    };
  },
});

/**
 * A complete workspace: the bar, the file tree, the editor, the output, and with `steps` the guide of a lesson. The
 * runner runs the files: `webContainer()` runs an app in the browser, and `render()` renders the files to a page. It
 * tracks edits, asks before it discards them, copies share links, and downloads zips.
 */
export const Workspace = defineComponent({
  name: "Workspace",
  props: workspaceProps,
  emits: {
    "update:example": (id: string) => typeof id === "string",
    "update:selected": (path: string) => typeof path === "string",
    "update:step": (step: number) => Number.isInteger(step),
    "update:open": (open: boolean) => typeof open === "boolean",
  },
  setup(props, { emit, slots }) {
    const { device, supported } = useWorkspaceDevice(props.runner);
    const root = ref<HTMLElement>();
    const first = () => props.examples.find(item => item.id === props.example) ?? props.examples[0]!;

    const session = shallowRef<{ id: number, example: WorkspaceExample, files?: WorkspaceFiles }>();
    const active = computed(() => props.examples.find(item => item.id === session.value?.example.id) ?? session.value?.example ?? first());
    const invalidLink = ref(false);
    const starting = ref(props.start);
    const localStep = ref(props.step ?? 0);
    watch(() => props.step, (step) => { if (step !== undefined) localStep.value = step; });
    const step = computed(() => clampStep(localStep.value, props.steps.length));
    function setStep(next: number) {
      localStep.value = next;
      emit("update:step", next);
    }

    function boot(example: WorkspaceExample, files?: WorkspaceFiles) {
      session.value = { example, files, id: (session.value?.id ?? 0) + 1 };
    }

    const shared = shallowRef<WorkspaceLink>();
    function openLink(next: WorkspaceLink) {
      shared.value = undefined;
      invalidLink.value = false;
      starting.value = false;
      boot(next.example, next.files);
    }
    const links = createWorkspaceLinks({
      bootFirst: () => boot(first()),
      examples: () => props.examples,
      invalid: (value) => { invalidLink.value = value; },
      offer: (link) => { shared.value = link; },
      open: openLink,
      share: () => props.share,
      started: () => !!session.value,
      visible: () => shown.value && !starting.value,
    });
    let disconnect: (() => void) | undefined;
    onMounted(() => { disconnect = links.connect(); });
    onBeforeUnmount(() => disconnect?.());

    function opened(example: WorkspaceExample) {
      links.touch();
      invalidLink.value = false;
      emit("update:example", example.id);
    }

    async function startExample(id: string) {
      const example = props.examples.find(item => item.id === id);
      if (!starting.value || !example) return;
      starting.value = false;
      opened(example);
      boot(example);
      await nextTick();
      root.value?.querySelector<HTMLElement>(".vh-ws-topbar .vh-ws-examples-button, .vh-ws-topbar button[aria-label='More actions']")?.focus();
    }

    watch(() => props.example, (id) => {
      const example = props.examples.find(item => item.id === id);
      if (!starting.value || !example) return;
      starting.value = false;
      boot(example);
    });

    function chooser(): VNode {
      const text = notice();
      return h("div", { class: "vh-workspace-session" }, [
        h(WorkspaceBar, null, {
          lead: props.examples.length === 1 && !slots["bar-lead"] ? () => [h("span", { class: "vh-ws-bar-title" }, props.examples[0]?.label)] : undefined,
          examples: props.examples.length > 1
            ? () => h(WorkspaceExamples, { examples: props.examples, modelValue: null, "onUpdate:modelValue": startExample })
            : undefined,
        }),
        text ? h("div", { class: "vh-workspace-notice", role: "status" }, text) : undefined,
        h(WorkspaceStart, { examples: props.examples, onPick: startExample }),
      ]);
    }

    const requested = ref(props.open);
    watch(() => props.open, (open) => { requested.value = open; });
    const shown = computed(() => workspaceShown({
      desktop: props.runner.desktop,
      device: device.value,
      requested: requested.value,
      session: !!session.value,
      supported: supported.value,
    }));
    watch(shown, (value) => { if (value !== props.open) emit("update:open", value); });

    const { copy: copyPage, copied } = useCopy({ duration: 1500 });
    const gateFiles = computed(() => session.value?.files ?? filesOf(active.value));
    function download() {
      downloadZip({ ...active.value.assets, ...gateFiles.value }, zipName(props.name, active.value));
    }
    const downloadButton = () => h(ViteHubButton, { color: "neutral", icon: "i-lucide-download", label: "Download files", size: "sm", variant: "outline", onClick: download });
    const gateLocal = ref(false);
    const gateCanRunLocally = computed(() => props.local && canRunLocally(gateFiles.value));
    const localButton = () => gateCanRunLocally.value ? h(ViteHubButton, { color: "neutral", icon: "i-lucide-terminal", label: "Run locally", size: "sm", variant: "outline", onClick: () => { gateLocal.value = true; } }) : undefined;

    function notice(): string | undefined {
      if (!invalidLink.value || !session.value) return undefined;
      return invalidLinkNotice(props.label, props.examples.length > 1 && !starting.value ? session.value.example.label : undefined);
    }

    function gate(): VNode {
      if (!props.runner.desktop) {
        return h("div", { class: "vh-workspace-gate", "data-state": "pending" }, h("div", { class: "vh-workspace-placeholder" }, [
          h("div", { class: "vh-workspace-placeholder-bar" }),
          h("p", { class: "vh-workspace-muted" }, `Starting the ${props.label}`),
        ]));
      }
      const state = gateState(device.value, supported.value);
      const phone = h("aside", { class: "vh-workspace-card vh-workspace-phone" }, [
        h("p", { class: "vh-workspace-strong" }, `The live ${props.label} runs in a desktop browser. Open this page on a desktop to edit and run the code.`),
        h("div", { class: "vh-workspace-actions" }, [
          h(ViteHubButton, { color: "neutral", icon: copied.value ? "i-lucide-check" : "i-lucide-link", label: copied.value ? "Copied" : "Copy link", size: "sm", variant: "outline", onClick: (event: MouseEvent) => {
            const button = event.currentTarget;
            void copyPage(location.href).then(ok => ok && button instanceof HTMLElement && ring(button));
          } }),
          downloadButton(),
          localButton(),
        ]),
      ]);
      const card = state === "pending" || state === "phone"
        ? phone
        : state === "unsupported"
          ? h("div", { class: "vh-workspace-unsupported" }, [
              h(BrowserSupportNotice, {
                description: "Download the files to run the app on your machine, or open this page in Chrome, Edge, or Firefox on a desktop to edit and run it here.",
                supported: false,
              }),
              h("div", { class: "vh-workspace-actions" }, [downloadButton(), localButton()]),
            ])
          : h("div", { class: "vh-workspace-card" }, [
              h("p", { class: "vh-workspace-muted" }, "Edit and run the code in your browser. The first start downloads the dependencies of the app."),
              h("div", { class: "vh-workspace-actions" }, [
                h(ViteHubButton, { color: "neutral", icon: "i-lucide-play", label: `Open ${props.label}`, onClick: () => { requested.value = true; } }),
              ]),
            ]);
      const selection = { example: active.value };
      return h("div", { class: "vh-workspace-gate", "data-state": state }, [
        state === "pending"
          ? h("div", { class: "vh-workspace-placeholder" }, [h("div", { class: "vh-workspace-placeholder-bar" }), h("p", { class: "vh-workspace-muted" }, `Starting the ${props.label}`)])
          : undefined,
        h("div", { class: "vh-workspace-gate-content" }, [slots.intro?.(selection), card, slots.fallback?.(selection)]),
      ]);
    }

    return () => {
      const current = session.value;
      return h("div", { class: "vh-workspace", "data-runner": props.runner.desktop ? "desktop" : "any", ref: root }, [
        !shown.value || !current
          ? [gate(), gateCanRunLocally.value
              ? h(WorkspaceLocalModal, {
                  example: active.value,
                  files: gateFiles.value,
                  open: gateLocal.value,
                  zip: zipName(props.name, active.value),
                  "onUpdate:open": (open: boolean) => { gateLocal.value = open; },
                  onDownload: download,
                })
              : undefined]
          : starting.value
            ? chooser()
            : h(WorkspaceSession, {
                key: current.id,
                booted: active.value,
                config: props,
                files: current.files ?? filesOf(active.value),
                notice: notice(),
                shared: shared.value,
                step: step.value,
                onChange: opened,
                onRestore: openLink,
                onRemount: (example: WorkspaceExample) => {
                  opened(example);
                  boot(example);
                },
                "onUpdate:selected": (path: string) => emit("update:selected", path),
                "onUpdate:step": setStep,
              }, slots),
      ]);
    };
  },
});
