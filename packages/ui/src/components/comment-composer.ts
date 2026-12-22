import type { CommentUser } from "@vite-hub/comments/client";
import type { FileUIPart } from "ai";
import {
  computed,
  defineComponent,
  Fragment,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  type PropType,
  ref,
  shallowRef,
  type SlotsType,
  useId,
  type VNode,
  watch,
} from "vue";
import {
  consumedPointerEvents,
  pathOf,
  shakeEventName,
  swallowNextClick,
  useDocumentPointerDown,
} from "../internal/comment-outside.ts";
import { commentPasteBody, commentPasteText } from "../headless/comment-card.ts";
import { mentionQuery, rankPeople } from "../internal/comment-mentions.ts";
import { shake as shakeBox } from "../motion/helpers/shake.ts";
import { displayName, toPerson } from "../../registry/comments/person.ts";
import { injectComments } from "../internal/comments-context.ts";
import { matchesAccept } from "../internal/prompt-files.ts";
import { CommentImageEditor } from "../internal/comment-image-editor.ts";
import { CommentImageStack, type CommentStackImage } from "../internal/comment-image-stack.ts";
import { useViteHubUIIcons } from "../config.ts";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "./attachment.ts";
import { AvatarStack } from "./avatar-stack.ts";
import { PromptInput, PromptInputAttach, PromptInputSubmit, type PromptInputSubmitEvent, PromptInputTextarea, PromptInputToolbar } from "./prompt-input.ts";
import { ViteHubButton, ViteHubIcon } from "../ui-sdk/components.ts";

export type CommentComposerVariant = "comment" | "reply" | "edit";

/** `md` fits a panel. `sm` is for a small floating card: 14px text, a shorter field, and smaller buttons. */
export type CommentComposerSize = "sm" | "md";

/** `field` draws the field's edge while it has the focus. `none` leaves the frame and its focus to the parent. */
export type CommentComposerFrame = "field" | "none";

/** What `submit` sends: the text, the ids of the people mentioned in it, and the attached files. */
export interface CommentComposerSubmit {
  body: string;
  mentions: string[];
  files: File[];
}

/** The scope of the `mention-item` slot: one person of the mention menu, and whether the arrow keys are on it. */
export interface CommentMentionItemScope {
  person: CommentUser;
  active: boolean;
}

/** The scope of the `mention-empty` slot: the text after `@`, and whether the lookup failed or found nobody. */
export interface CommentMentionEmptyScope {
  query: string;
  failed: boolean;
}

export type CommentComposerSlots = {
  /** Above the text field, such as a field for a suggested change. */
  extra?: () => VNode[];
  /** Actions after the send button, such as a close button. */
  actions?: () => VNode[];
  /** One person of the mention menu. */
  "mention-item"?: (scope: CommentMentionItemScope) => VNode[];
  /** The line of the mention menu when it has no one to show. */
  "mention-empty"?: (scope: CommentMentionEmptyScope) => VNode[];
};

interface MentionMenu {
  start: number;
  before: string;
  items: CommentUser[];
  index: number;
  query: string;
  failed: boolean;
}

const emptyLineQuery = /^\S{2,}$/u;

const placeholders: Record<CommentComposerVariant, string> = {
  comment: "Add a comment",
  edit: "Edit your comment",
  reply: "Reply",
};

const sendLabels: Record<CommentComposerVariant, string> = {
  comment: "Comment",
  edit: "Save",
  reply: "Reply",
};

const labels: Record<CommentComposerVariant, string> = {
  comment: "Comment",
  edit: "Edit comment",
  reply: "Reply",
};

const pastedFiles = (clipboard: DataTransfer): File[] => {
  const hasText = clipboard.getData("text/plain").length > 0;
  return Array.from(clipboard.files).filter((file) => file.type.startsWith("image/") || !hasText);
};

const escapeWindow = 2000;
const revokeDelay = 1000;

export const CommentComposer = defineComponent({
  name: "CommentComposer",
  props: {
    modelValue: { default: "", type: String },
    /** The ids of the people mentioned so far. */
    mentions: { default: () => [], type: Array as PropType<string[]> },
    /** The attached files. Use `v-model:files` to clear them after a send. Without it the composer keeps its own list. */
    files: { type: Array as PropType<File[]> },
    /** Who writes. They are not suggested in the mention menu. */
    user: { type: Object as PropType<CommentUser> },
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    variant: { default: "comment", type: String as PropType<CommentComposerVariant> },
    placeholder: { type: String },
    label: { type: String },
    maxlength: { type: Number },
    attachLabel: { type: String },
    submitLabel: { type: String },
    submitTitle: { type: String },
    /** Open an attached picture in the parent's viewer. */
    // SAFETY: Vue checks the function and the image stack supplies the thumbnail and file name.
    previewImage: { type: Function as PropType<(image: HTMLImageElement, name: string) => void> },
    /**
     * A click on an attached picture opens it in an overlay where the person can draw on it and write the comment. Off,
     * or with `previewImage`, a click opens the picture in the viewer instead and each picture keeps its Remove button.
     */
    editImages: { default: false, type: Boolean },
    /** Leave Escape to the parent after the mention menu closes. */
    bubbleEscape: Boolean,
    /** A send is running. The box keeps its text and cannot send again. */
    busy: { default: false, type: Boolean },
    /** Why the last send failed. */
    error: { type: String },
    /** Focus the box when it appears. */
    autofocus: { default: true, type: Boolean },
    /** Treat a click outside as a close, or as a shake when there is text. Turn it off when the parent decides. */
    guard: { default: true, type: Boolean },
    /** People whose names the text may hold, such as the authors of a thread. Only mentions of a person whose `@name` is still in the text are sent. */
    people: { default: () => [], type: Array as PropType<CommentUser[]> },
    /** The ids of the people in the conversation. The mention menu shows them first. */
    participants: { default: () => [], type: Array as PropType<string[]> },
    /** Finds people for `@mentions`. Defaults to the comments state of the nearest `CommentLayer` or `CommentPanel`, else to `people`. */
    users: { type: Function as PropType<(query: string) => Promise<CommentUser[]>> },
    /** Paste, drop, or pick files. An edit never has attachments. */
    attachments: { default: true, type: Boolean },
    /** The file types to take, as the `accept` of a file input, such as `image/*`. */
    accept: { type: String },
    /** Send files without text. Default: on for a reply, off for a new comment. */
    allowEmpty: { default: undefined, type: Boolean },
    /**
     * `box` is a bordered field. `row` is one line with attach, the text and send, for a box that already sits inside a
     * card, as the reply box of a thread and the box at the bottom of a panel do.
     */
    // SAFETY: Vue's String constructor cannot express the layout literal union ("box" | "row").
    layout: { default: "box", type: String as PropType<"box" | "row"> },
    /** `sm` is a compact box for a small card: a shorter field, smaller buttons, and a focus edge without a halo. */
    // SAFETY: Vue's String constructor cannot express the CommentComposerSize literal union.
    size: { default: "md", type: String as PropType<CommentComposerSize> },
    /**
     * `none` is for a parent that is itself the frame, such as a bubble around a one-line box: the field draws no edge
     * while it has the focus, so the parent shows the focus instead.
     */
    // SAFETY: Vue's String constructor cannot express the CommentComposerFrame literal union.
    frame: { default: "field", type: String as PropType<CommentComposerFrame> },
  },
  emits: ["update:modelValue", "update:mentions", "update:files", "submit", "cancel"],
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<CommentComposerSlots>,
  setup(props, { emit, expose, slots }) {
    const comments = injectComments();
    const root = ref<HTMLElement | null>(null);
    const shaking = ref<"shake" | "flash" | null>(null);
    const menu = ref<MentionMenu | null>(null);
    const hint = ref<string | undefined>();
    const dragging = ref(false);
    const picked = new Map<string, string>();
    const menuId = useId();
    const optionId = (index: number) => `${menuId}-option-${index}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const escaped = ref(false);
    let escapeTimer: ReturnType<typeof setTimeout> | undefined;
    watch(escaped, (value) => {
      clearTimeout(escapeTimer);
      if (value) escapeTimer = setTimeout(() => (escaped.value = false), escapeWindow);
    });
    let lookup = 0;
    let mentionCaret: number | undefined;
    let dismissed: number | undefined;

    const localFiles = ref<File[]>([]);
    const files = computed(() => props.files ?? localFiles.value);
    watch([() => props.modelValue, files], () => (escaped.value = false));
    const attachmentsOn = computed(() => props.attachments && props.variant !== "edit");
    const allowEmpty = computed(() => props.allowEmpty ?? props.variant === "reply");
    const parts = new WeakMap<File, FileUIPart>();
    const urls = new Set<string>();
    const revokers = new Set<ReturnType<typeof setTimeout>>();
    const partOf = (file: File): FileUIPart => {
      let part = parts.get(file);
      if (!part) {
        part = { filename: file.name, mediaType: file.type || "application/octet-stream", type: "file", url: URL.createObjectURL(file) };
        parts.set(file, part);
        urls.add(part.url);
      }
      return part;
    };
    const fileParts = computed(() => files.value.map(partOf));
    function revokeAfterExit(removed: FileUIPart[]) {
      const revoker = setTimeout(() => {
        revokers.delete(revoker);
        for (const part of removed) {
          if (urls.delete(part.url)) URL.revokeObjectURL(part.url);
        }
      }, revokeDelay);
      revokers.add(revoker);
    }
    watch(() => [...files.value], (next, previous) => {
      const removed: FileUIPart[] = [];
      for (const file of previous) {
        const part = parts.get(file);
        if (part && !next.includes(file)) {
          parts.delete(file);
          removed.push(part);
        }
      }
      if (removed.length > 0) revokeAfterExit(removed);
    });
    function setFiles(next: File[]) {
      if (props.busy) return;
      localFiles.value = next;
      hint.value = undefined;
      emit("update:files", next);
    }
    function addFiles(list: Iterable<File>): File[] {
      if (!attachmentsOn.value) return [];
      const accepted = Array.from(list).filter((file) => matchesAccept(file, props.accept));
      if (accepted.length > 0) setFiles([...files.value, ...accepted]);
      return accepted;
    }

    const knownPeople = computed(() => [...props.people, ...(comments?.people.value ?? [])]);
    const nameOf = (id: string): string | undefined => {
      const person = knownPeople.value.find((entry) => entry.id === id);
      return picked.get(id) ?? (person ? displayName(person) : undefined);
    };
    const search = (): ((query: string) => Promise<CommentUser[]>) | undefined => {
      if (props.users) return props.users;
      if (comments) return comments.users;
      return props.people.length > 0 ? async () => props.people : undefined;
    };
    const self = () => props.user?.id ?? comments?.user.value?.id;
    const textarea = () => root.value?.querySelector<HTMLTextAreaElement>("[data-slot=prompt-input-textarea]") ?? null;
    const hasText = () => props.modelValue.trim().length > 0;
    const hasContent = () => hasText() || files.value.length > 0;
    const focus = (options?: FocusOptions) => textarea()?.focus(options);

    const pastedReply = ref<string>();
    const shownValue = () => (props.busy && pastedReply.value === props.modelValue ? "" : props.modelValue);
    const multiline = ref(false);
    const attachButton = () => root.value?.querySelector<HTMLButtonElement>("[data-slot=prompt-input-attach]");
    watch(multiline, async () => {
      const previous = attachButton();
      if (!previous || !previous.matches(":focus")) return;
      await nextTick();
      const { activeElement, body } = previous.ownerDocument;
      if (!previous.isConnected && (activeElement === body || activeElement === previous)) attachButton()?.focus({ preventScroll: true });
    });
    let buttonsWidth = 0;
    function measureLines() {
      const field = textarea();
      const group = field?.closest<HTMLElement>("[data-slot=prompt-input-group]");
      if (props.layout !== "row" || !field || !group || !shownValue()) {
        multiline.value = false;
        return;
      }
      const style = getComputedStyle(field);
      const line = Number.parseFloat(style.lineHeight);
      if (!(line > 0)) return;
      if (multiline.value) {
        field.style.boxSizing = "border-box";
        field.style.maxWidth = `${group.clientWidth - buttonsWidth}px`;
      } else buttonsWidth = group.clientWidth - field.offsetWidth;
      const text = field.scrollHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
      field.style.removeProperty("box-sizing");
      field.style.removeProperty("max-width");
      multiline.value = text > line * 1.5;
    }
    const lines = typeof ResizeObserver === "function" ? new ResizeObserver(() => measureLines()) : undefined;
    watch([shownValue, () => props.layout, () => props.size], measureLines, { flush: "post" });

    async function shake() {
      const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      shaking.value = null;
      await nextTick();
      void root.value?.offsetWidth;
      shaking.value = reduced ? "flash" : "shake";
      if (!reduced && root.value) shakeBox(root.value);
      clearTimeout(timer);
      timer = setTimeout(() => (shaking.value = null), 450);
      focus();
    }
    const onShake = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.escape === true) escaped.value = true;
      void shake();
    };
    onMounted(() => {
      root.value?.addEventListener(shakeEventName, onShake);
      const group = textarea()?.closest("[data-slot=prompt-input-group]");
      if (group) lines?.observe(group);
      measureLines();
      if (props.autofocus) void nextTick(focus);
    });
    onBeforeUnmount(() => {
      lines?.disconnect();
      root.value?.removeEventListener(shakeEventName, onShake);
      clearTimeout(timer);
      clearTimeout(escapeTimer);
      for (const revoker of revokers) clearTimeout(revoker);
      for (const url of urls) URL.revokeObjectURL(url);
    });
    expose({ focus, shake });

    watch(menu, (open) => {
      const field = textarea();
      if (!field) return;
      field.setAttribute("role", "combobox");
      field.setAttribute("aria-autocomplete", "list");
      const listed = open !== null && open.items.length > 0;
      field.setAttribute("aria-expanded", String(listed));
      if (listed) {
        field.setAttribute("aria-controls", `${menuId}-list`);
        field.setAttribute("aria-activedescendant", optionId(open.index));
      } else {
        field.removeAttribute("aria-controls");
        field.removeAttribute("aria-activedescendant");
      }
    }, { deep: true });

    useDocumentPointerDown((event) => {
      if (!props.guard || !root.value || editing.value || pathOf(event).includes(root.value)) return;
      consumedPointerEvents.add(event);
      if (hasContent()) {
        event.stopPropagation();
        swallowNextClick();
        void shake();
      } else emit("cancel");
    });

    function checkSelection() {
      const field = textarea();
      if (!field || (field.selectionStart === mentionCaret && field.selectionEnd === mentionCaret)) return;
      lookup++;
      mentionCaret = undefined;
      menu.value = null;
    }

    function choose(person: CommentUser) {
      checkSelection();
      const field = textarea();
      const current = menu.value;
      if (!field || !current) return;
      if (field.selectionStart !== field.selectionEnd || field.value.slice(0, field.selectionStart) !== current.before) {
        menu.value = null;
        return;
      }
      const caret = field.selectionStart;
      const insert = `@${displayName(person)} `;
      const next = props.modelValue.slice(0, current.start) + insert + props.modelValue.slice(caret).replace(/^ /u, "");
      picked.set(person.id, displayName(person));
      emit("update:modelValue", next);
      if (!props.mentions.includes(person.id)) emit("update:mentions", [...props.mentions, person.id]);
      menu.value = null;
      void nextTick(() => {
        const position = current.start + insert.length;
        field.setSelectionRange(position, position);
        field.focus();
      });
    }

    async function findPeople(field: HTMLTextAreaElement) {
      const run = ++lookup;
      mentionCaret = field.selectionStart;
      const find = search();
      const before = field.value.slice(0, field.selectionStart);
      const found = field.selectionStart === field.selectionEnd ? mentionQuery(field.value, field.selectionStart) : undefined;
      if (found?.start !== dismissed) dismissed = undefined;
      if (!find || !found || found.start === dismissed) {
        menu.value = null;
        return;
      }
      let results: CommentUser[] = [];
      let failed = false;
      try {
        results = await find(found.query);
      } catch (error) {
        failed = true;
        console.warn("[vitehub] The comment box could not load people to mention:", error);
      }
      const items = rankPeople(results, found.query, { exclude: self(), participants: props.participants });
      checkSelection();
      if (run !== lookup || found.start === dismissed) return;
      const sameToken = field.selectionStart === field.selectionEnd && field.value.slice(0, field.selectionStart) === before;
      const show = items.length > 0 || failed || !found.query || emptyLineQuery.test(found.query);
      menu.value = sameToken && show ? { before, failed, index: 0, items, query: found.query, start: found.start } : null;
    }

    function retryLookup() {
      const field = textarea();
      if (!field) return;
      menu.value = null;
      field.focus();
      void findPeople(field);
    }

    watch(() => props.busy, (busy) => {
      if (!busy) pastedReply.value = undefined;
    });
    function paste(event: ClipboardEvent) {
      const field = textarea();
      const data = event.clipboardData;
      if (!field || field !== event.target || !data || event.defaultPrevented || props.busy || props.variant === "edit") return;
      const pasted = commentPasteBody(data);
      const form = field.form;
      if (!pasted || !form) return;
      const text = commentPasteText(field, pasted);
      if (text === field.value) return;
      event.preventDefault();
      emit("update:modelValue", text);
      void nextTick(() => {
        if (!form.isConnected || field.value !== text) return;
        if (props.variant === "reply") pastedReply.value = text;
        form.requestSubmit();
        void nextTick(() => {
          if (!props.busy) pastedReply.value = undefined;
        });
      });
    }

    function submit(payload: PromptInputSubmitEvent) {
      if (props.busy) return;
      const sent = [...files.value];
      if (!payload.text && (sent.length === 0 || !allowEmpty.value)) {
        if (sent.length > 0) hint.value = "Write a comment to send with the files.";
        return;
      }
      const mentions = props.mentions.filter((id) => {
        const name = nameOf(id);
        if (name === undefined) return false;
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(^|[^\\p{L}\\p{N}\\p{M}_])@${escaped}(?=$|[^\\p{L}\\p{N}\\p{M}_])`, "iu").test(payload.text);
      });
      emit("submit", { body: payload.text, files: sent, mentions: [...mentions] } satisfies CommentComposerSubmit);
    }

    function keydown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.target instanceof Element && event.target.closest("[data-slot=comment-image-stack][data-fanned]")) return;
      const open = menu.value;
      const listed = open !== null && open.items.length > 0;
      if (listed && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        open.index = (open.index + step + open.items.length) % open.items.length;
        return;
      }
      if (listed && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        choose(open.items[open.index]!);
        return;
      }
      if (event.key !== "Escape" || (!open && props.bubbleEscape)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (open) {
        lookup++;
        dismissed = open.start;
        menu.value = null;
      } else if (hasContent() && !escaped.value) {
        escaped.value = true;
        void shake();
      } else void discard();
    }

    async function discard() {
      if (props.busy) return;
      escaped.value = false;
      if (hasContent()) {
        emit("update:modelValue", "");
        emit("update:mentions", []);
        setFiles([]);
        await nextTick();
      }
      emit("cancel");
    }

    const hasFiles = (event: DragEvent) => attachmentsOn.value && (event.dataTransfer?.types.includes("Files") ?? false);

    let origin: Element | null | undefined;
    const takeOrigin = () => {
      const from = origin;
      origin = undefined;
      return from;
    };
    const icons = useViteHubUIIcons();
    const removeFile = (index: number) => {
      const part = fileParts.value[index];
      setFiles(files.value.filter((file) => partOf(file) !== part));
    };
    const fileList = ({ files: list, remove }: { files: readonly FileUIPart[]; remove: (index: number) => void }) => {
      const images: CommentStackImage[] = [];
      const others: Array<{ file: FileUIPart; index: number }> = [];
      list.forEach((file, index) => {
        if (file.mediaType.startsWith("image/")) images.push({ key: file.url, name: file.filename ?? "Picture", url: file.url });
        else others.push({ file, index });
      });
      return [
        h(CommentImageStack, {
          disabled: props.busy,
          editable: editorOn.value,
          images,
          onEdit: openEditor,
          onRemove: (key: string) => remove(list.findIndex((file) => file.url === key)),
          origin: takeOrigin,
          previewImage: props.previewImage,
        }),
        others.length > 0
          ? h(AttachmentGroup, { "data-slot": "prompt-input-attachments" }, () =>
              others.map(({ file, index }) =>
                h(Attachment, { key: file.url, size: "xs" }, () => [
                  h(AttachmentMedia, { kind: "icon" }, () => h(ViteHubIcon, { name: icons.value.file })),
                  h(AttachmentContent, () => h(AttachmentTitle, () => file.filename ?? file.mediaType)),
                  h(AttachmentActions, () =>
                    h(AttachmentAction, { disabled: props.busy, label: `Remove ${file.filename ?? "attachment"}`, onClick: () => remove(index) }, () => h(ViteHubIcon, { name: icons.value.close })),
                  ),
                ]),
              ),
            )
          : null,
      ];
    };

    const editorOn = computed(() => props.editImages && !props.previewImage && attachmentsOn.value);
    const editing = shallowRef<File>();
    const edited = computed(() => (editing.value && files.value.includes(editing.value) ? editing.value : undefined));
    const editedImage = computed(() => (edited.value ? { file: edited.value, url: partOf(edited.value).url } : undefined));
    function openEditor(key: string) {
      if (!props.busy) editing.value = files.value.find((file) => partOf(file).url === key);
    }
    async function leaveEditor(next?: File) {
      const file = edited.value;
      editing.value = undefined;
      if (!file) return;
      const images = files.value.filter((entry) => entry.type.startsWith("image/"));
      const index = images.indexOf(file);
      if (next) setFiles(files.value.map((entry) => (entry === file ? next : entry)));
      await nextTick();
      const card = root.value?.querySelectorAll<HTMLElement>("[data-slot=comment-image-stack-card] > button")[index];
      const stack = root.value?.querySelector<HTMLElement>("[data-slot=comment-image-stack-toggle]");
      (card && !card.closest("[inert]") ? card : stack)?.focus({ preventScroll: true });
    }
    async function sendFromEditor(next?: File) {
      await leaveEditor(next);
      root.value?.querySelector<HTMLFormElement>("form[data-slot=prompt-input]")?.requestSubmit();
    }
    function removeFromEditor() {
      const file = edited.value;
      editing.value = undefined;
      if (file) setFiles(files.value.filter((entry) => entry !== file));
      textarea()?.focus({ preventScroll: true });
    }

    const field = () => h(PromptInputTextarea, { maxlength: props.maxlength });
    const attach = () => attachmentsOn.value
      ? h(PromptInputAttach, { disabled: props.busy, label: props.attachLabel, variant: props.layout === "row" ? "ghost" : "outline" }, () => h(ViteHubIcon, { name: icons.value.plus }))
      : null;

    return () =>
      h(
        "div",
        {
          "data-busy": props.busy ? "true" : undefined,
          "data-dirty": hasContent() ? "true" : undefined,
          "data-dragging": dragging.value ? "true" : undefined,
          "data-frame": props.frame,
          "data-layout": props.layout,
          "data-multiline": multiline.value ? "true" : undefined,
          "data-shake": shaking.value ?? undefined,
          "data-size": props.size,
          "data-slot": "comment-composer",
          "data-variant": props.variant,
          onKeydownCapture: keydown,
          onKeyupCapture: checkSelection,
          onClickCapture: checkSelection,
          onSelectCapture: checkSelection,
          onInputCapture: (event: Event) => {
            if (event.target instanceof HTMLTextAreaElement) void findPeople(event.target);
          },
          onPasteCapture: (event: ClipboardEvent) => {
            if (!attachmentsOn.value || !event.clipboardData) return;
            origin = textarea();
            if (pastedFiles(event.clipboardData).some((file) => matchesAccept(file, props.accept))) event.preventDefault();
          },
          onPaste: paste,
          onDragover: (event: DragEvent) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            dragging.value = true;
          },
          onDragleave: (event: DragEvent) => {
            if (!(event.relatedTarget instanceof Node) || !root.value?.contains(event.relatedTarget)) dragging.value = false;
          },
          onDrop: (event: DragEvent) => {
            dragging.value = false;
            if (!hasFiles(event)) return;
            event.preventDefault();
            origin = root.value?.querySelector("[data-slot=prompt-input-group]");
            addFiles(event.dataTransfer?.files ?? []);
            focus();
          },
          onChangeCapture: (event: Event) => {
            if (event.target instanceof HTMLInputElement && event.target.type === "file") {
              origin = root.value?.querySelector("[data-slot=prompt-input-attach]");
            }
          },
          ref: root,
        },
        [
          h("div", { "data-slot": "comment-composer-box" }, [
            slots.extra ? h("div", { "data-slot": "comment-composer-extra" }, slots.extra()) : null,
            h(PromptInput, {
              accept: props.accept,
              "aria-label": props.label ?? labels[props.variant],
              files: fileParts.value,
              readonly: props.busy,
              filterFiles: (list: readonly File[]) => {
                addFiles(list);
                return [];
              },
              modelValue: shownValue(),
              placeholder: props.placeholder ?? placeholders[props.variant],
              submitLabel: props.submitLabel ?? sendLabels[props.variant],
              onSubmit: submit,
              "onUpdate:files": (next: readonly FileUIPart[]) => setFiles(files.value.filter((file) => next.includes(partOf(file)))),
              "onUpdate:modelValue": (value: string) => emit("update:modelValue", value),
            }, () => [
              attachmentsOn.value ? fileList({ files: fileParts.value, remove: removeFile }) : null,
              props.layout === "box" ? field() : null,
              h(PromptInputToolbar, () => [
                h(Fragment, multiline.value ? [] : [attach()]),
                props.layout === "row" ? field() : null,
                h(Fragment, multiline.value ? [attach()] : []),
                h(PromptInputSubmit, { title: props.submitTitle }, () => h(ViteHubIcon, { name: icons.value.arrowUp })),
                slots.actions?.(),
              ]),
            ]),
            menu.value && menu.value.items.length === 0
              ? h(
                  "div",
                  { "data-slot": "comment-composer-mentions", "data-state": menu.value.failed ? "error" : "empty", role: "status" },
                  [
                    h("p", { "data-slot": "comment-composer-mention-empty" },
                      slots["mention-empty"]?.({ failed: menu.value.failed, query: menu.value.query })
                        ?? (menu.value.failed ? "Couldn’t load people." : menu.value.query ? "No matches. You can still send as text." : "No one here to mention yet."),
                    ),
                    menu.value.failed ? h(ViteHubButton, { color: "neutral", label: "Retry", onClick: retryLookup, size: "xs", type: "button", variant: "ghost" }) : null,
                  ],
                )
              : menu.value
              ? h(
                  "ul",
                  { "aria-label": "People", "data-slot": "comment-composer-mentions", id: `${menuId}-list`, role: "listbox" },
                  menu.value.items.map((person, index) => {
                    const active = index === menu.value?.index;
                    return h(
                      "li",
                      {
                        "aria-selected": String(active),
                        "data-slot": "comment-composer-mention",
                        id: optionId(index),
                        key: person.id,
                        onMousedown: (event: MouseEvent) => {
                          event.preventDefault();
                          choose(person);
                        },
                        role: "option",
                      },
                      slots["mention-item"]?.({ active, person }) ?? [
                        h(AvatarStack, { "aria-hidden": "true", people: [toPerson(person)], size: "sm" }),
                        h("span", { "data-slot": "comment-composer-mention-name" }, displayName(person)),
                      ],
                    );
                  }),
                )
              : null,
            (props.error ?? hint.value) ? h("p", { "data-slot": "comment-composer-error", role: "alert" }, props.error ?? hint.value) : null,
            h("p", { "aria-live": "polite", "data-slot": "comment-composer-status" }, escaped.value ? "Press Esc again to discard." : ""),
          ]),
          editorOn.value
            ? h(CommentImageEditor, {
                busy: props.busy,
                canSend: allowEmpty.value || hasText(),
                image: editedImage.value,
                maxlength: props.maxlength,
                modelValue: props.modelValue,
                onCancel: () => void leaveEditor(),
                onClose: leaveEditor,
                onRemove: removeFromEditor,
                onSend: sendFromEditor,
                "onUpdate:modelValue": (value: string) => emit("update:modelValue", value),
                open: edited.value !== undefined,
                placeholder: props.placeholder ?? placeholders[props.variant],
              })
            : null,
        ],
      );
  },
});
