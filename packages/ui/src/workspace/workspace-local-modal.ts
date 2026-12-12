import { computed, defineComponent, h, onMounted, type PropType, ref, watch } from "vue";
import { useCopy } from "../components/copy-button.ts";
import { ring } from "../motion/helpers/ring.ts";
import { encodePlaygroundLink, playgroundLinkLimit, playgroundUrl } from "../playground/share.ts";
import { ViteHubButton, ViteHubModal } from "../ui-sdk/components.ts";
import type { WorkspaceExample } from "./workspace-examples.ts";

const managers = ["pnpm", "npm", "yarn", "bun"] as const;
type PackageManager = typeof managers[number];

const storageKey = "vitehub:workspace:pm";

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** Whether the example declares a local development command. */
export function canRunLocally(files: WorkspaceExample["files"]): boolean {
  const text = files?.["package.json"];
  if (!text) return false;
  try {
    const manifest: unknown = JSON.parse(text);
    if (!manifest || typeof manifest !== "object" || !("scripts" in manifest)) return false;
    const { scripts } = manifest;
    return !!scripts && typeof scripts === "object" && "dev" in scripts && typeof scripts.dev === "string" && !!scripts.dev.trim();
  } catch {
    return false;
  }
}

/** A safe folder name for the new project. */
export function localDirectory(id: string): string {
  return id.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "") || "vitehub-app";
}

/** The command that creates the project in a folder from `source`, a URL or a path. */
export function localCommand(manager: PackageManager, dir: string, source: string): string {
  if (manager === "pnpm") return `pnpm create vitehub@latest ${dir} --from ${source}`;
  if (manager === "npm") return `npm create vitehub@latest ${dir} -- --from ${source}`;
  return `${manager} create vitehub ${dir} --from ${source}`;
}

function readManager(): PackageManager {
  try {
    const stored = localStorage.getItem(storageKey);
    return managers.find(manager => manager === stored) ?? "pnpm";
  } catch {
    return "pnpm";
  }
}

/**
 * The "Run locally" dialog of `Workspace`. It shows one command that moves the open example, with the edits of the
 * reader, to a local folder. Edits that do not fit in a share link move through a zip file.
 */
export const WorkspaceLocalModal = defineComponent({
  name: "WorkspaceLocalModal",
  props: {
    open: { default: false, type: Boolean },
    example: { required: true, type: Object as PropType<WorkspaceExample> },
    files: { required: true, type: Object as PropType<Readonly<Record<string, string>>> },
    zip: { required: true, type: String },
  },
  emits: {
    "update:open": (open: boolean) => typeof open === "boolean",
    download: () => true,
  },
  setup(props, { emit }) {
    const manager = ref<PackageManager>("pnpm");
    onMounted(() => { manager.value = readManager(); });
    function choose(next: PackageManager) {
      manager.value = next;
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // The choice only lasts for this page.
      }
    }

    const edited = computed(() => {
      const base = props.example.files ?? {};
      const paths = new Set([...Object.keys(base), ...Object.keys(props.files)]);
      return [...paths].filter(path => base[path] !== props.files[path]).length;
    });
    const url = ref<string>();
    let request = 0;
    watch(() => [props.open, props.files, props.example] as const, async ([open]) => {
      const current = ++request;
      url.value = undefined;
      if (!open) return;
      if (!edited.value) {
        url.value = `${location.origin}${location.pathname}?example=${encodeURIComponent(props.example.id)}`;
        return;
      }
      const code = await encodePlaygroundLink({ template: props.example.id, files: props.files }, { ...props.example.files });
      if (current === request) url.value = `${location.origin}${playgroundUrl(location.pathname, code)}`;
    }, { immediate: true, deep: true });

    const tooLarge = computed(() => edited.value && url.value !== undefined && url.value.length > playgroundLinkLimit);
    const dir = computed(() => localDirectory(props.example.id));
    const command = computed(() => {
      if (tooLarge.value) return localCommand(manager.value, dir.value, quote(`./${props.zip}.zip`));
      return url.value === undefined ? undefined : localCommand(manager.value, dir.value, quote(url.value));
    });

    const { copy, copied } = useCopy();
    const copyCommand = async (event: MouseEvent) => {
      const button = event.currentTarget;
      if (command.value !== undefined && await copy(command.value) && button instanceof HTMLElement) ring(button);
    };

    const note = () => {
      const count = edited.value;
      if (count === 0) return undefined;
      if (tooLarge.value) return `Your ${count === 1 ? "edit exceeds" : `${count} edited files exceed`} the ${playgroundLinkLimit / 1000} KB link limit. Download the zip, then run the command in the folder that holds it.`;
      return `Includes ${count} edited ${count === 1 ? "file" : "files"}.`;
    };

    return () => h(ViteHubModal, {
      description: "Create this project on your machine. Run the command in a terminal.",
      open: props.open,
      title: "Run locally",
      "onUpdate:open": (open: boolean) => emit("update:open", open),
    }, {
      body: () => h("div", { class: "vh-workspace-local" }, [
        h("div", { "aria-label": "Package manager", class: "vh-workspace-local-managers", role: "group" }, managers.map(item =>
          h(ViteHubButton, { "aria-pressed": String(manager.value === item), color: "neutral", key: item, label: item, size: "xs", variant: manager.value === item ? "outline" : "ghost", onClick: () => choose(item) }))),
        h("pre", { class: "vh-workspace-local-command" }, h("code", command.value ?? "")),
        note() ? h("p", { class: "vh-workspace-local-note", role: "status" }, note()) : undefined,
      ]),
      footer: () => h("div", { class: "vh-workspace-modal-actions" }, [
        tooLarge.value ? h(ViteHubButton, { color: "neutral", icon: "i-lucide-download", label: "Download zip", variant: "outline", onClick: () => emit("download") }) : undefined,
        h(ViteHubButton, { color: "neutral", disabled: command.value === undefined, icon: copied.value ? "i-lucide-check" : "i-lucide-copy", label: copied.value ? "Copied" : "Copy command", onClick: copyCommand }),
      ]),
    });
  },
});
