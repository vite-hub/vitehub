/*
 * The overlay that edits one picture of a comment box: the picture on the left with a pill of drawing tools, the comment
 * text on the right, and below the picture on a phone. It is a UI SDK dialog, so it traps the focus and keeps the page
 * behind it inert. Leaving it by Esc, the close button, a click outside or Done keeps what was typed and drawn: the
 * drawing goes onto the picture as a new file, which the parent puts in place of the old one. Only Cancel drops the
 * drawing. The tool, the ink and the width stay while the box lives. The overlay sends nothing itself: Send tells the
 * parent, which runs its own submit.
 */
import { markerColors, markerTips, type MarkerColor, type MarkerTip } from "@vite-hub/comments/anchor";
import { defineComponent, h, inject, nextTick, onBeforeUnmount, type PropType, reactive, ref, type VNode, watch } from "vue";
import { useViteHubUIIcons } from "./config-base.ts";
import { ViteHubButton, ViteHubIcon, ViteHubModal } from "../ui-sdk/components.ts";
import { type CommentImageInkHandle, CommentImageInk, inkDots, inkSizes, inkTips } from "./comment-image-ink.ts";
import { commentThreadPortals } from "./comment-outside.ts";
import { matchesAccept } from "./prompt-files.ts";

const pillIcons: Record<MarkerTip | "undo", string[]> = {
  marker: ["M164 44l48 48-96 96-56 8 8-56z", "M140 68l48 48", "M40 220h88"],
  pen: ["M180 36l40 40L92 204l-52 12 12-52z"],
  arrow: ["M60 196 192 64", "M96 64h96v96"],
  text: ["M56 72V56h144v16", "M128 56v144", "M100 200h56"],
  undo: ["M88 152 40 104l48-48", "M40 104h112a64 64 0 0 1 0 128h-40"],
};
const pillIcon = (name: keyof typeof pillIcons) => h("svg", { "aria-hidden": "true", viewBox: "0 0 256 256" }, pillIcons[name].map((d) => h("path", { d })));
const savedTypes = ["image/png", "image/jpeg", "image/webp"];
// SAFETY: markerColors is a const object, so its keys are exactly the MarkerColor names.
const inkColors = Object.keys(markerColors) as MarkerColor[];

/** The picture that the overlay edits. */
export interface CommentEditedImage {
  file: File;
  url: string;
}

function savedFile(blob: Blob, original: File): File {
  if (blob.type === original.type) return new File([blob], original.name, { type: blob.type });
  const extension = blob.type.slice("image/".length);
  return new File([blob], `${original.name.replace(/\.[^.]+$/, "")}.${extension}`, { type: blob.type });
}

export const CommentImageEditor = defineComponent({
  name: "CommentImageEditor",
  props: {
    open: { default: false, type: Boolean },
    image: { type: Object as PropType<CommentEditedImage> },
    modelValue: { default: "", type: String },
    placeholder: { type: String },
    maxlength: { type: Number },
    /** The file types the comment box takes. A drawing can change the type, such as from GIF to PNG. */
    accept: { type: String },
    /** The comment can go: it has text, or it may go without. */
    canSend: { default: true, type: Boolean },
    busy: { default: false, type: Boolean },
  },
  emits: {
    "update:modelValue": (_value: string) => true,
    /** The overlay closed and kept its work. Gets the picture with the drawing, or nothing without a drawing. */
    close: (_file?: File) => true,
    /** Send. Gets the same as `close`; the overlay is closed when the parent sends. */
    send: (_file?: File) => true,
    /** Cancel: the drawing of this visit is dropped. */
    cancel: () => true,
    remove: () => true,
  },
  setup(props, { emit }) {
    const icons = useViteHubUIIcons();
    const body = ref<HTMLElement>();
    const stage = ref<CommentImageInkHandle | null>(null);
    const strokes = ref(0);
    const note = ref<string>();
    const tool = reactive<{ color: MarkerColor, sizes: Record<MarkerTip, number>, tip: MarkerTip }>({ color: "pink", sizes: { marker: 1, pen: 1, arrow: 1, text: 1 }, tip: "marker" });
    const width = () => inkSizes[tool.tip][tool.sizes[tool.tip]]!;
    const portals = inject(commentThreadPortals, undefined);
    portals?.add(body);
    onBeforeUnmount(() => portals?.delete(body));
    const saving = ref(false);
    let session = 0;
    watch(() => props.open, () => {
      session++;
      saving.value = false;
    });

    async function finish(kind: "close" | "send") {
      if (saving.value || !props.image) return;
      const started = session;
      saving.value = true;
      note.value = undefined;
      try {
        const original = props.image.file;
        const blob = await stage.value?.bake(savedTypes.includes(original.type) ? original.type : "image/png");
        if (started !== session) return;
        if (props.busy && (blob || kind === "send")) {
          note.value = "Wait for the current send to finish, then try again.";
          return;
        }
        const file = blob ? savedFile(blob, original) : undefined;
        if (file && !matchesAccept(file, props.accept)) {
          note.value = "This comment box doesn't take the picture with a drawing on it. Cancel to keep the original.";
          return;
        }
        if (kind === "close") emit("close", file);
        else emit("send", file);
      } catch (error) {
        if (started !== session) return;
        console.warn("[vitehub] The drawing could not be put on the picture:", error);
        note.value = "Couldn't save the drawing. Try again, or Cancel to drop it.";
      } finally {
        if (started === session) saving.value = false;
      }
    }

    function keydown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void finish("close");
        return;
      }
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (!saving.value) stage.value?.undo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const tip = inkTips.find((name) => markerTips[name].key === event.key.toUpperCase());
      if (!tip) return;
      event.preventDefault();
      tool.tip = tip;
    }

    function textKeydown(event: KeyboardEvent) {
      if (event.key !== "Enter" || event.shiftKey || event.altKey || event.isComposing) return;
      event.preventDefault();
      if (props.canSend && !props.busy) void finish("send");
    }

    const choice = (attributes: Record<string, string | number | boolean | undefined>, pressed: boolean, onClick: () => void, children: VNode) =>
      h("button", { ...attributes, "aria-pressed": String(pressed), onClick, type: "button" }, children);
    const separator = () => h("span", { "aria-hidden": "true", "data-slot": "comment-image-editor-separator" });

    function pill() {
      const ink = markerColors[tool.color];
      return h("div", { "aria-label": "Drawing tools", "data-slot": "comment-image-editor-pill", role: "toolbar" }, [
        ...inkTips.map((tip) => choice(
          { "aria-keyshortcuts": markerTips[tip].key, "aria-label": markerTips[tip].label, "data-tip": tip, title: `${markerTips[tip].label} (${markerTips[tip].key})` },
          tool.tip === tip,
          () => (tool.tip = tip),
          pillIcon(tip),
        )),
        separator(),
        ...inkSizes[tool.tip].map((px, index) => choice(
          { "aria-label": `Size ${index + 1} of ${inkSizes[tool.tip].length}, ${px} pixels`, "data-size": index, title: `${px}px` },
          tool.sizes[tool.tip] === index,
          () => (tool.sizes[tool.tip] = index),
          h("span", { "data-slot": "comment-image-editor-dot", style: { background: ink, height: `${inkDots[index]}px`, opacity: tool.tip === "marker" ? 0.55 : 1, width: `${inkDots[index]}px` } }),
        )),
        separator(),
        ...inkColors.map((name) => choice(
          { "aria-label": `${name[0]!.toUpperCase()}${name.slice(1)} ink`, "data-color": name, title: `${name[0]!.toUpperCase()}${name.slice(1)} ink` },
          tool.color === name,
          () => (tool.color = name),
          h("span", { "data-slot": "comment-image-editor-swatch", style: { background: markerColors[name] } }),
        )),
        separator(),
        h("button", { "aria-keyshortcuts": "Control+Z Meta+Z", "aria-label": "Undo", disabled: strokes.value === 0 || saving.value, onClick: () => stage.value?.undo(), title: "Undo", type: "button" }, pillIcon("undo")),
        h("button", { "data-slot": "comment-image-editor-cancel", disabled: saving.value, onClick: () => emit("cancel"), type: "button" }, "Cancel"),
        h("button", { "data-slot": "comment-image-editor-done", onClick: () => void finish("close"), type: "button" }, "Done"),
      ]);
    }

    function opened(element: unknown) {
      if (element === body.value) return;
      body.value = element instanceof HTMLElement ? element : undefined;
      if (!body.value) return;
      strokes.value = 0;
      note.value = undefined;
      void nextTick(() => body.value?.querySelector<HTMLElement>("[data-tip][aria-pressed=true]")?.focus({ preventScroll: true }));
    }

    function content(image: CommentEditedImage) {
      return h("div", { "data-slot": "comment-image-editor", onKeydown: keydown, ref: opened }, [
        h("div", { "data-slot": "comment-image-editor-stage" }, [
          h("div", { "data-slot": "comment-image-editor-viewport" }, [
            h(CommentImageInk, { color: tool.color, disabled: saving.value, name: image.file.name, onChange: (count: number) => (strokes.value = count), ref: stage, size: width(), src: image.url, tip: tool.tip }),
          ]),
          h(ViteHubButton, { "aria-label": "Close", color: "neutral", "data-slot": "comment-image-editor-close", icon: icons.value.close, onClick: () => void finish("close"), square: true, title: "Close (Esc)", variant: "ghost" }),
          pill(),
        ]),
        h("div", { "data-slot": "comment-image-editor-aside" }, [
          h("label", { "data-slot": "comment-image-editor-field" }, [
            h("span", "Comment"),
            h("textarea", {
              maxlength: props.maxlength,
              onInput: (event: Event) => {
                // SAFETY: this listener sits on the textarea, so the event target is that textarea.
                emit("update:modelValue", (event.target as HTMLTextAreaElement).value);
              },
              onKeydown: textKeydown,
              placeholder: props.placeholder,
              readonly: props.busy || saving.value,
              value: props.modelValue,
            }),
          ]),
          note.value ? h("p", { "data-slot": "comment-image-editor-note", role: "alert" }, note.value) : null,
          h("div", { "data-slot": "comment-image-editor-actions" }, [
            h(ViteHubButton, { color: "neutral", "data-slot": "comment-image-editor-remove", disabled: props.busy || saving.value, onClick: () => emit("remove"), variant: "ghost" }, () => [h(ViteHubIcon, { name: icons.value.delete }), "Remove picture"]),
            h(ViteHubButton, { color: "primary", "data-slot": "comment-image-editor-send", disabled: !props.canSend || props.busy, onClick: () => void finish("send") }, () => "Send"),
          ]),
        ]),
      ]);
    }

    return () => h(ViteHubModal, {
      open: props.open && props.image !== undefined,
      title: "Edit picture",
      ui: { content: "vh-comment-image-editor", overlay: "vh-comment-image-editor-overlay" },
      "onUpdate:open": (open: boolean) => {
        if (!open) void finish("close");
      },
    }, { content: () => (props.image ? content(props.image) : null) });
  },
});
