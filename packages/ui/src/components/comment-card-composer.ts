/*
 * A compact draft for a comment card. Sending and clearing the draft belong to the host.
 * Only plain text without links sends on paste. Files stay with CommentComposer.
 */
import type { CommentUser } from "@vite-hub/comments/client";
import { defineComponent, type ExtractPublicPropTypes, h, nextTick, type PropType, ref, type SlotsType } from "vue";
import { commentPasteText, commentPlaceholder, type PlaceholderContext } from "../headless/comment-card.ts";
import { draftModel } from "../internal/comment-draft.ts";
import { CommentComposer, type CommentComposerSize, type CommentComposerSlots, type CommentComposerSubmit } from "./comment-composer.ts";

function containsLink(text: string) {
  return /\b(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:|tel:|sms:)\S/i.test(text)
    || /\[[^\]\n]*\]\s*(?:\([^\n)]*\)|\[[^\]\n]*\])|<[^<>\s@]+@[^<>\s@]+>/u.test(text);
}

// SAFETY: Both mention models hold the string IDs emitted by CommentComposer.
const mentionIds = Array as PropType<string[]>;
// SAFETY: The file models receive File objects from the host or the attachment picker.
const draftFiles = Array as PropType<File[]>;

const composerProps = {
  modelValue: String,
  defaultValue: { default: "", type: String },
  mentions: mentionIds,
  defaultMentions: { default: () => [], type: mentionIds },
  files: draftFiles,
  defaultFiles: { default: () => [], type: draftFiles },
  // SAFETY: The current author uses the same CommentUser contract as CommentComposer.
  user: Object as PropType<CommentUser>,
  // SAFETY: Vue checks the array, and the mention list reads its entries as CommentUser.
  people: Array as PropType<CommentUser[]>,
  // SAFETY: Vue can check a function but cannot express the async mention lookup signature.
  users: Function as PropType<(query: string) => Promise<CommentUser[]>>,
  accept: String,
  attachments: { default: undefined, type: Boolean },
  autofocus: Boolean,
  guard: Boolean,
  // SAFETY: Vue's String constructor cannot express the CommentComposerSize literal union.
  size: { default: "sm", type: String as PropType<CommentComposerSize> },
  busy: Boolean,
  error: String,
  // SAFETY: Only the optional fields read by commentPlaceholder are part of the context.
  context: Object as PropType<PlaceholderContext>,
};

export type CommentCardComposerProps = ExtractPublicPropTypes<typeof composerProps>;
export type CommentCardComposerSlots = CommentComposerSlots;
export interface CommentCardComposerEmits {
  "update:modelValue": [value: string];
  "update:mentions": [mentions: string[]];
  "update:files": [files: File[]];
  submit: [sent: CommentComposerSubmit];
  cancel: [];
}

export const CommentCardComposer = defineComponent({
  name: "CommentCardComposer",
  props: composerProps,
  emits: ["update:modelValue", "update:mentions", "update:files", "submit", "cancel"],
  // SAFETY: Vue uses Object to mark the slots forwarded to CommentComposer.
  slots: Object as SlotsType<CommentCardComposerSlots>,
  setup(props, { emit, expose, slots }) {
    const body = draftModel(() => props.modelValue, props.defaultValue, (value) => emit("update:modelValue", value));
    const mentions = draftModel(() => props.mentions, props.defaultMentions, (value) => emit("update:mentions", value));
    const files = draftModel(() => props.files, props.defaultFiles, (value) => emit("update:files", value));
    const failure = ref<string>();

    function update(value: string) {
      failure.value = undefined;
      body.value = value;
    }

    function paste(event: ClipboardEvent) {
      const field = event.target;
      const data = event.clipboardData;
      if (event.defaultPrevented || props.busy || !(field instanceof HTMLTextAreaElement) || field.closest("[data-suggestion]") || !data || data.files.length) return;
      const pasted = data.getData("text/plain");
      const form = field.form;
      if (!form || !pasted.trim() || containsLink(pasted)) return;
      const text = commentPasteText(field, pasted);
      if (text === field.value) return;
      event.preventDefault();
      update(text);
      void nextTick(() => {
        if (form.isConnected && field.value === text) form.requestSubmit();
      });
    }

    expose({
      fail(reason?: string, text?: string) {
        if (text && !body.value) body.value = text;
        failure.value = reason ?? "Couldn't send. Try again.";
      },
    });

    return () => {
      const context = props.context ?? { pin: true };
      const count = files.value.length || context.files;
      return h("div", {
        "data-slot": "comment-card-composer",
        "data-comment-editor": "",
        "data-expanded": count || context.suggesting ? "" : undefined,
        onPasteCapture: paste,
      }, [
        h(CommentComposer, {
          accept: props.accept,
          allowEmpty: true,
          attachments: props.attachments,
          autofocus: props.autofocus,
          busy: props.busy,
          error: failure.value ?? props.error,
          files: files.value,
          frame: "none",
          guard: props.guard,
          layout: "row",
          mentions: mentions.value,
          modelValue: body.value,
          people: props.people,
          placeholder: commentPlaceholder({ ...context, files: count }),
          size: props.size,
          user: props.user,
          users: props.users,
          onCancel: () => emit("cancel"),
          onSubmit: (sent: CommentComposerSubmit) => emit("submit", sent),
          "onUpdate:files": (next: File[]) => (files.value = next),
          "onUpdate:mentions": (next: string[]) => (mentions.value = next),
          "onUpdate:modelValue": update,
        }, slots),
      ]);
    };
  },
});
