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
  proxyRefs,
  ref,
  shallowRef,
  type SlotsType,
  useId,
  watch,
} from "vue";
import {
  commentComposerLabels,
  commentComposerPlaceholders,
  commentComposerSendLabels,
  createCommentComposerCore,
  type CommentComposerVariant,
  type CommentMentionMenu,
} from "../internal/comment-composer-core.ts";
import type { CommentComposerFrame, CommentComposerSize, CommentComposerSlots } from "../../registry/comments/index.ts";
import { displayName, toPerson } from "../../registry/comments/person.ts";
import { mentionName } from "../internal/comment-mentions.ts";
import { injectComments } from "../internal/comments-context.ts";
import { CommentImageEditor } from "../internal/comment-image-editor.ts";
import { CommentImageStack, type CommentStackImage } from "../internal/comment-image-stack.ts";
import { useViteHubUIIcons } from "../internal/config-base.ts";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "./attachment.ts";
import { AvatarStack } from "./avatar-stack.ts";
import { PromptInput, PromptInputAttach, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "./prompt-input.ts";
import { ViteHubButton, ViteHubIcon } from "../ui-sdk/components.ts";

export type { CommentComposerSubmit, CommentComposerVariant } from "../internal/comment-composer-core.ts";

export type {
  CommentComposerFrame,
  CommentComposerSize,
  CommentComposerSlots,
  CommentMentionEmptyScope,
  CommentMentionItemScope,
} from "../../registry/comments/index.ts";

export const CommentComposer = defineComponent({
  name: "CommentComposer",
  props: {
    modelValue: { default: "", type: String },
    /** The labels saved with the message at the start of an edit. */
    initialMentionNames: { type: Object as PropType<Record<string, string>> },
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
    const picked = new Map(Object.entries(props.initialMentionNames ?? {}));
    const menuId = useId();
    const view = proxyRefs({
      dragging: ref(false),
      escaped: ref(false),
      hint: ref<string | undefined>(),
      localFiles: ref<File[]>([]),
      menu: ref<CommentMentionMenu | null>(null),
      multiline: ref(false),
      pastedReply: ref<string | undefined>(),
      shaking: ref<"shake" | "flash" | null>(null),
    });

    const knownPeople = computed(() => [...props.people, ...(comments?.people.value ?? [])]);
    const search = (): ((query: string) => Promise<CommentUser[]>) | undefined => {
      if (props.users) return props.users;
      if (comments) return comments.users;
      return props.people.length > 0 ? async () => props.people : undefined;
    };
    const self = () => props.user?.id ?? comments?.user.value?.id;

    const editing = shallowRef<{ file: File, index: number }>();

    const composer = createCommentComposerCore({
      accept: () => props.accept,
      allowEmpty: () => props.allowEmpty,
      attachments: () => props.attachments,
      bubbleEscape: () => props.bubbleEscape,
      busy: () => props.busy,
      cancel: () => emit("cancel"),
      files: () => props.files,
      guard: () => props.guard && !edited.value,
      layout: () => props.layout,
      mentions: () => props.mentions,
      menuId,
      personOf: (id) => knownPeople.value.find((person) => person.id === id),
      participants: () => props.participants,
      picked,
      root: () => root.value,
      search,
      self,
      setFiles: (next) => emit("update:files", next),
      setMentions: (ids) => emit("update:mentions", ids),
      setValue: (value) => emit("update:modelValue", value),
      settled: nextTick,
      submit: (payload) => emit("submit", payload),
      value: () => props.modelValue,
      variant: () => props.variant,
      view,
    });
    const editorOn = computed(() => props.editImages && !props.previewImage && composer.attachmentsOn());
    const edited = computed(() => (editorOn.value && editing.value && composer.files()[editing.value.index] === editing.value.file ? editing.value : undefined));
    watch(edited, (current) => {
      if (!current) editing.value = undefined;
    });
    const fileParts = computed(() => composer.files().map(composer.partOf));
    watch([() => props.modelValue, composer.files], composer.sync.content);
    watch(() => [...composer.files()], composer.sync.files);
    watch([composer.shownValue, () => props.layout, () => props.size], composer.sync.lines, { flush: "post" });
    watch(() => props.busy, composer.sync.busy);
    let disconnect: (() => void) | undefined;
    onMounted(() => {
      disconnect = composer.connect();
      if (props.autofocus) void nextTick(composer.focus);
    });
    onBeforeUnmount(() => disconnect?.());
    expose({ focus: composer.focus, shake: composer.shake });

    const icons = useViteHubUIIcons();
    const removeFile = (index: number) => composer.keepParts(fileParts.value.filter((_, at) => at !== index));
    const fileList = ({ files: list, remove }: { files: readonly FileUIPart[]; remove: (index: number) => void }) => {
      const images: CommentStackImage[] = [];
      const others: Array<{ file: FileUIPart; index: number; key: string }> = [];
      const indices = new Map<string, number>();
      list.forEach((file, index) => {
        const key = indices.has(file.url) ? `${file.url}#${index}` : file.url;
        indices.set(key, index);
        if (file.mediaType.startsWith("image/")) images.push({ key, name: file.filename ?? "Picture", url: file.url });
        else others.push({ file, index, key });
      });
      return [
        h(CommentImageStack, {
          disabled: props.busy,
          editable: editorOn.value,
          images,
          onEdit: (key: string) => openEditor(indices.get(key)),
          onRemove: (key: string) => {
            const index = indices.get(key);
            if (index !== undefined) remove(index);
          },
          origin: composer.takeOrigin,
          previewImage: props.previewImage,
        }),
        others.length > 0
          ? h(AttachmentGroup, { "data-slot": "prompt-input-attachments" }, () =>
              others.map(({ file, index, key }) =>
                h(Attachment, { key, size: "xs" }, () => [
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

    const ownEvent = <E extends Event>(handler: (event: E) => void) => (event: E) => {
      if (!edited.value) handler(event);
    };
    function openEditor(index: number | undefined) {
      const file = index === undefined ? undefined : composer.files()[index];
      if (index !== undefined && file && !props.busy) editing.value = { file, index };
    }
    function closeEditor(next?: File) {
      const current = edited.value;
      editing.value = undefined;
      if (!current) return;
      const files = [...composer.files()];
      if (next) {
        files[current.index] = next;
        composer.setFiles(files);
      }
      return { index: current.index, files };
    }
    async function leaveEditor(next?: File) {
      const current = closeEditor(next);
      if (!current) return;
      await nextTick();
      const position = composer.files().slice(0, current.index).filter((file) => file.type.startsWith("image/")).length;
      const card = root.value?.querySelectorAll<HTMLElement>("[data-slot=comment-image-stack-card] > button")[position];
      const stack = root.value?.querySelector<HTMLElement>("[data-slot=comment-image-stack-toggle]");
      (card && !card.closest("[inert]") ? card : stack)?.focus({ preventScroll: true });
    }
    async function sendFromEditor(next?: File) {
      const current = closeEditor(next);
      if (!current) return;
      composer.submit({ text: props.modelValue.trim() }, current.files);
      await nextTick();
      composer.focus({ preventScroll: true });
    }
    async function removeFromEditor() {
      const current = closeEditor();
      if (current) removeFile(current.index);
      await nextTick();
      composer.focus({ preventScroll: true });
    }

    const field = () => h(PromptInputTextarea, { maxlength: props.maxlength });
    const attach = () => composer.attachmentsOn()
      ? h(PromptInputAttach, { disabled: props.busy, label: props.attachLabel, variant: props.layout === "row" ? "ghost" : "outline" }, () => h(ViteHubIcon, { name: icons.value.plus }))
      : null;

    return () =>
      h(
        "div",
        {
          "data-busy": props.busy ? "true" : undefined,
          "data-dirty": composer.hasContent() ? "true" : undefined,
          "data-dragging": view.dragging ? "true" : undefined,
          "data-frame": props.frame,
          "data-layout": props.layout,
          "data-multiline": view.multiline ? "true" : undefined,
          "data-shake": view.shaking ?? undefined,
          "data-size": props.size,
          "data-slot": "comment-composer",
          "data-variant": props.variant,
          onKeydownCapture: ownEvent(composer.on.keydownCapture),
          onKeyupCapture: ownEvent(composer.on.select),
          onClickCapture: ownEvent(composer.on.select),
          onSelectCapture: ownEvent(composer.on.select),
          onInputCapture: ownEvent(composer.on.inputCapture),
          onPasteCapture: ownEvent(composer.on.pasteCapture),
          onPaste: ownEvent(composer.on.paste),
          onDragover: composer.on.dragover,
          onDragleave: composer.on.dragleave,
          onDrop: composer.on.drop,
          onChangeCapture: composer.on.changeCapture,
          ref: root,
        },
        [
          h("div", { "data-slot": "comment-composer-box" }, [
            slots.extra ? h("div", { "data-slot": "comment-composer-extra" }, slots.extra()) : null,
            h(PromptInput, {
              accept: props.accept,
              "aria-label": props.label ?? commentComposerLabels[props.variant],
              files: fileParts.value,
              readonly: props.busy,
              filterFiles: (list: readonly File[]) => {
                composer.addFiles(list);
                return [];
              },
              modelValue: composer.shownValue(),
              placeholder: props.placeholder ?? commentComposerPlaceholders[props.variant],
              submitLabel: props.submitLabel ?? commentComposerSendLabels[props.variant],
              onSubmit: composer.submit,
              "onUpdate:files": composer.keepParts,
              "onUpdate:modelValue": (value: string) => emit("update:modelValue", value),
            }, () => [
              composer.attachmentsOn() ? fileList({ files: fileParts.value, remove: removeFile }) : null,
              props.layout === "box" ? field() : null,
              h(PromptInputToolbar, () => [
                h(Fragment, view.multiline ? [] : [attach()]),
                props.layout === "row" ? field() : null,
                h(Fragment, view.multiline ? [attach()] : []),
                h(PromptInputSubmit, { title: props.submitTitle }, () => h(ViteHubIcon, { name: icons.value.arrowUp })),
                slots.actions?.(),
              ]),
            ]),
            view.menu && view.menu.items.length === 0
              ? h(
                  "div",
                  { "data-slot": "comment-composer-mentions", "data-state": view.menu.failed ? "error" : "empty", popover: "manual", role: "status" },
                  [
                    h("p", { "data-slot": "comment-composer-mention-empty" },
                      slots["mention-empty"]?.({ failed: view.menu.failed, query: view.menu.query })
                        ?? (view.menu.failed ? "Couldn’t load people." : view.menu.query ? "No matches. You can still send as text." : "No one here to mention yet."),
                    ),
                    view.menu.failed ? h(ViteHubButton, { color: "neutral", label: "Retry", onClick: composer.retryLookup, size: "xs", type: "button", variant: "ghost" }) : null,
                  ],
                )
              : view.menu
              ? h(
                  "ul",
                  { "aria-label": "People", "data-slot": "comment-composer-mentions", id: `${menuId}-list`, popover: "manual", role: "listbox" },
                  view.menu.items.map((person, index) => {
                    const active = index === view.menu?.index;
                    return h(
                      "li",
                      {
                        "aria-selected": String(active),
                        "data-slot": "comment-composer-mention",
                        id: composer.optionId(index),
                        key: person.id,
                        onMousedown: (event: MouseEvent) => {
                          event.preventDefault();
                          composer.choose(person);
                        },
                        role: "option",
                      },
                      slots["mention-item"]?.({ active, person }) ?? [
                        h(AvatarStack, { "aria-hidden": "true", people: [toPerson(person)], size: "sm" }),
                        h("span", { "data-slot": "comment-composer-mention-label" }, [
                          h("span", { "data-slot": "comment-composer-mention-name" }, displayName(person)),
                          mentionName(person, view.menu?.items ?? []) !== displayName(person) ? h("span", { "data-slot": "comment-composer-mention-username" }, `@${person.username}`) : null,
                        ]),
                        person.kind === "agent" ? h("span", { "data-slot": "comment-composer-mention-kind" }, "Agent") : null,
                      ],
                    );
                  }),
                )
              : null,
            (props.error ?? view.hint) ? h("p", { "data-slot": "comment-composer-error", role: "alert" }, props.error ?? view.hint) : null,
            h("p", { "aria-live": "polite", "data-slot": "comment-composer-status" }, view.escaped ? "Press Esc again to discard." : ""),
          ]),
          editorOn.value
            ? h(CommentImageEditor, {
                accept: props.accept,
                busy: props.busy,
                canSend: (props.allowEmpty ?? props.variant === "reply") || props.modelValue.trim().length > 0,
                image: edited.value ? { file: edited.value.file, url: composer.partOf(edited.value.file).url } : undefined,
                maxlength: props.maxlength,
                modelValue: props.modelValue,
                onCancel: () => void leaveEditor(),
                onClose: leaveEditor,
                onRemove: removeFromEditor,
                onSend: sendFromEditor,
                "onUpdate:modelValue": (value: string) => emit("update:modelValue", value),
                open: edited.value !== undefined,
                placeholder: props.placeholder ?? commentComposerPlaceholders[props.variant],
              })
            : null,
        ],
      );
  },
});
