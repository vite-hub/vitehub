import type { CommentDelivery, CommentMessage, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
import { type Component, computed, defineComponent, h, inject, nextTick, type PropType, provide, ref, type Ref, type SlotsType, type VNode } from "vue";
import { RollNumber } from "./motion.ts";
import {
  commentThreadPortals,
  consumedPointerEvents,
  pathOf,
  shakeDirtyComposers,
  swallowNextClick,
  useDocumentPointerDown,
} from "../internal/comment-outside.ts";
import { mentionPlugin, mentionTag } from "../internal/comment-mentions.ts";
import { displayName, writerName, writerPerson } from "../../registry/comments/person.ts";
import { commentHeading, commentTitle, deliveryAttributes, messagesSinceResolved } from "../../registry/comments/status.ts";
import { injectComments } from "../internal/comments-context.ts";
import { type CommentCan, type CommentThreadAction, defaultCommentCan } from "../headless/comments.ts";
import { ImageGallery } from "../internal/image-gallery.ts";
import { Attachment, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "./attachment.ts";
import { AvatarStack } from "./avatar-stack.ts";
import { CommentComposer, type CommentComposerSize, type CommentComposerSlots, type CommentComposerSubmit } from "./comment-composer.ts";
import { Markdown } from "./markdown.ts";
import { Marker, MarkerContent } from "./marker.ts";
import { MotionList } from "./motion-list.ts";
import type { MotionRenderProps } from "./motion.ts";
import { RelativeTime } from "./relative-time.ts";
import { useUIComponent } from "../internal/nuxt-ui.ts";
import { useViteHubUIIcons } from "../config.ts";

type Done = Promise<unknown> | void;

/** An attachment as `attachmentUrl` describes it: its URL, and the file name and media type when the key does not say. */
export interface CommentAttachmentLink {
  url: string;
  name?: string;
  /** The media type, such as `image/png`. An `image/*` attachment shows as an image. */
  type?: string;
}

/**
 * Gives the URL of an attachment key, such as a Blob key, or the URL with its name and media type. `undefined` shows the
 * key as a file without a link. An image shows as a thumbnail that opens full size.
 */
export type CommentAttachmentUrl = (key: string) => string | CommentAttachmentLink | undefined;

/** The scope of the `body`, `attachments`, and `footer` slots of `CommentReply`. */
export interface CommentReplySlotScope {
  message: CommentMessage;
}

/** The scope of the `status` slot: a message that the outbox holds, and what the reader can do with it. */
export interface CommentStatusSlotScope {
  message: CommentMessage;
  /** `pending` while it waits or goes out, `failed` when the server refused it, with `error` saying why. */
  delivery: CommentDelivery;
  /** Sends it again now. Only available with edit permission. */
  retry?: () => Promise<void>;
  /** Throws it away. Only available with delete permission. `false` while it is on its way. */
  dismiss?: () => Promise<boolean>;
  /** Changes its text. Only available with edit permission. A refused one goes back in the queue. */
  edit?: (body: string, mentions?: string[]) => Promise<boolean>;
}

export type CommentReplySlots = {
  /** The text of the message. Replaces the Markdown body with its mention chips. */
  body?: (scope: CommentReplySlotScope) => VNode[];
  /** The attachments of the message. Replaces the default thumbnails. */
  attachments?: (scope: CommentReplySlotScope) => VNode[];
  /** Below the text and attachments of the message, such as actions on it. Hidden while it is edited and in previews. */
  footer?: (scope: CommentReplySlotScope) => VNode[];
  /**
   * Below a message that has not reached the server, such as "Waiting to send" or a refusal with Retry and Discard.
   * Nothing shows without it. The message also gets `data-pending` or `data-failed`.
   */
  status?: (scope: CommentStatusSlotScope) => VNode[];
};



/** The scope of the `actions`, `anchor`, and `after` slots of `CommentThread`. */
export interface CommentThreadSlotScope {
  thread: CommentThreadModel;
}

export type CommentThreadSlots = CommentReplySlots & CommentComposerSlots & {
  /** More buttons in the header, before Resolve. */
  actions?: (scope: CommentThreadSlotScope) => VNode[];
  /** What the thread is about. Replaces the default quote of the selected text. */
  anchor?: (scope: CommentThreadSlotScope) => VNode[];
  /** Below the messages and above the reply box. */
  after?: (scope: CommentThreadSlotScope) => VNode[];
};

const imageExtensions = new Set(["apng", "avif", "bmp", "gif", "heic", "jpeg", "jpg", "png", "svg", "webp"]);

function reason(error: unknown): string {
  return error instanceof Error ? error.message : "That did not work. Try again.";
}

const fileName = (key: string) => key.split(/[/\\]/).at(-1) || key;

function attachmentHref(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const { protocol } = new URL(value, "https://vitehub.invalid");
    return protocol === "http:" || protocol === "https:" || protocol === "blob:" ? value : undefined;
  } catch {
    return undefined;
  }
}

function attachmentList(message: CommentMessage, url: CommentAttachmentUrl | undefined, icon: Component, fileIcon: string) {
  if (message.attachments.length === 0) return null;
  const items = message.attachments.map((key) => {
    const found = url?.(key);
    const link = typeof found === "string" ? { url: found } : found;
    const name = link?.name || fileName(key);
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
    const href = attachmentHref(link?.url);
    const image = href !== undefined && (link?.type ? link.type.startsWith("image/") : extension === undefined || imageExtensions.has(extension));
    return { href, image, key, name };
  });
  const images = items.flatMap((item) => (item.image && item.href ? [{ key: item.key, name: item.name, src: item.href }] : []));
  const files = items.filter((item) => !item.image);
  return [
    images.length > 0
      ? h(ImageGallery, { images })
      : null,
    files.length > 0
      ? h(AttachmentGroup, { "data-slot": "comment-reply-attachments" }, () =>
          files.map((item) =>
            h(Attachment, { key: item.key, size: "xs" }, () => [
              h(AttachmentMedia, { kind: "icon" }, () => h(icon, { name: fileIcon })),
              h(AttachmentContent, () =>
                h(AttachmentTitle, () => (item.href ? h("a", { href: item.href, rel: "noreferrer", target: "_blank" }, item.name) : item.name)),
              ),
            ]),
          ),
        )
      : null,
  ];
}

export const CommentReply = defineComponent({
  name: "CommentReply",
  props: {
    message: { required: true, type: Object as PropType<CommentMessage> },
    user: { type: Object as PropType<CommentUser> },
    editable: { default: false, type: Boolean },
    deletable: { default: undefined, type: Boolean },
    compact: { default: false, type: Boolean },
    confirmDelete: { default: false, type: Boolean },
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    size: { default: "md", type: String as PropType<CommentComposerSize> },
    people: { default: () => [], type: Array as PropType<CommentUser[]> },
    users: { type: Function as PropType<(query: string) => Promise<CommentUser[]>> },
    attachmentUrl: { type: Function as PropType<CommentAttachmentUrl> },
    onEdit: { type: Function as PropType<(messageId: string, body: string, mentions: string[]) => Done> },
    onDelete: { type: Function as PropType<(messageId: string) => Done> },
  },
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<CommentReplySlots & Pick<CommentComposerSlots, "mention-item" | "mention-empty">>,
  setup(props, { slots }) {
    const UButton = useUIComponent("UButton");
    const UIcon = useUIComponent("UIcon");
    const icons = useViteHubUIIcons();
    const comments = injectComments();
    const editing = ref(false);
    const confirming = ref(false);
    const busy = ref(false);
    const error = ref<string | undefined>();
    const draft = ref("");
    const mentions = ref<string[]>([]);

    const self = () => props.user?.id ?? comments?.user.value?.id;
    const MentionChip = defineComponent({
      props: { label: { default: "", type: String }, user: { default: "", type: String } },
      setup(chip) {
        return () =>
          props.message.mentions.includes(chip.user)
            ? h("span", { "data-self": chip.user === self() ? "true" : undefined, "data-slot": "comment-mention" }, `@${chip.label}`)
            : `@${chip.label}`;
      },
    });
    const bodyComponents = { [mentionTag]: MentionChip };
    const bodyPlugins = computed(() => {
      const known = new Map<string, CommentUser>();
      for (const person of [...(comments?.people.value ?? []), ...props.people, ...(props.user ? [props.user] : [])]) known.set(person.id, person);
      const named = props.message.mentions.flatMap((id) => {
        const person = known.get(id);
        return person ? [{ id, name: displayName(person) }] : [];
      });
      return [mentionPlugin(named)];
    });

    async function run(task: () => Done): Promise<boolean> {
      if (busy.value) return false;
      busy.value = true;
      error.value = undefined;
      try {
        await task();
        return true;
      } catch (cause) {
        error.value = reason(cause);
        return false;
      } finally {
        busy.value = false;
      }
    }
    function startEdit() {
      draft.value = props.message.body;
      mentions.value = [...props.message.mentions];
      error.value = undefined;
      editing.value = true;
    }
    async function save(submit: CommentComposerSubmit) {
      if (!props.onEdit) return;
      const submitted = draft.value;
      const submittedMentions = mentions.value;
      const savedMentions = submit.body === props.message.body
        ? [...new Set([...props.message.mentions, ...submit.mentions])]
        : submit.mentions;
      if (await run(() => props.onEdit?.(props.message.id, submit.body, savedMentions))
        && draft.value === submitted && mentions.value === submittedMentions) editing.value = false;
    }
    const canEdit = () => props.editable && props.onEdit !== undefined;
    const canDelete = () => (props.deletable ?? props.editable) && props.onDelete !== undefined;
    async function remove() {
      if (!props.onDelete) return;
      if (await run(() => props.onDelete?.(props.message.id))) confirming.value = false;
    }

    const statusOf = (message: CommentMessage, delivery: CommentDelivery): VNode | null => {
      if (!slots.status) return null;
      const outbox = comments?.outbox;
      const current = () => !props.compact && props.message.id === message.id && props.message.delivery !== undefined;
      const mayEdit = () => current() && props.editable;
      const mayDelete = () => current() && (props.deletable ?? props.editable);
      return h("div", { "data-slot": "comment-reply-status" }, slots.status({
        delivery,
        dismiss: outbox?.enabled && mayDelete() ? async () => mayDelete() && await outbox.dismiss(message.id) : undefined,
        edit: outbox?.enabled && mayEdit() ? async (body, mentions) => mayEdit() && await outbox.edit(message.id, body, mentions) : undefined,
        message,
        retry: outbox?.enabled && mayEdit() ? async () => { if (mayEdit()) await outbox.retry(message.id); } : undefined,
      }));
    };

    return () => {
      const { message } = props;
      return h(
        "div",
        {
          "data-compact": props.compact ? "true" : undefined,
          "data-editing": editing.value ? "true" : undefined,
          ...deliveryAttributes(message.delivery),
          "data-size": props.size,
          "data-slot": "comment-reply",
        },
        [
          h("div", { "data-slot": "comment-reply-content" }, [
            h("div", { "data-slot": "comment-reply-header" }, [
              h(AvatarStack, { "aria-hidden": "true", people: [writerPerson(message)], size: "sm" }),
              h("span", { "data-agent": message.actor ? "true" : undefined, "data-slot": "comment-reply-author" }, writerName(message)),
              h(RelativeTime, { at: message.createdAt, "data-slot": "comment-reply-time" }),
              message.editedAt ? h("span", { "data-slot": "comment-reply-edited" }, "edited") : null,
            ]),
            editing.value
              ? h(CommentComposer, {
                  autofocus: true,
                  busy: busy.value,
                  error: error.value,
                  layout: "row",
                  mentions: mentions.value,
                  modelValue: draft.value,
                  onCancel: () => {
                    if (!busy.value) editing.value = false;
                  },
                  onSubmit: save,
                  "onUpdate:mentions": (value: string[]) => (mentions.value = value),
                  "onUpdate:modelValue": (value: string) => (draft.value = value),
                  people: props.people,
                  size: props.size,
                  users: props.users,
                  variant: "edit",
                }, {
                  ...(slots["mention-item"] ? { "mention-item": slots["mention-item"] } : {}),
                  ...(slots["mention-empty"] ? { "mention-empty": slots["mention-empty"] } : {}),
                })
              : (slots.body?.({ message }) ?? h(Markdown, {
                  components: bodyComponents,
                  "data-slot": "comment-reply-body",
                  plugins: bodyPlugins.value,
                  value: message.body,
                })),
            editing.value || props.compact ? null : (slots.attachments?.({ message }) ?? attachmentList(message, props.attachmentUrl, UIcon, icons.value.file)),
            editing.value || props.compact || !slots.footer ? null : h("div", { "data-slot": "comment-reply-footer" }, slots.footer({ message })),
            !editing.value && message.delivery ? statusOf(message, message.delivery) : null,
            confirming.value
              ? h("div", { "aria-label": "Confirm delete", "data-slot": "comment-reply-confirm", role: "group" }, [
                  h("p", "Delete this comment and every reply to it?"),
                  h(UButton, { color: "error", label: "Delete thread", loading: busy.value, onClick: remove, size: "xs" }),
                  h(UButton, { color: "neutral", label: "Cancel", onClick: () => (confirming.value = false), size: "xs", variant: "ghost" }),
                ])
              : null,
            !editing.value && error.value ? h("p", { "data-slot": "comment-reply-error", role: "alert" }, error.value) : null,
          ]),
          (canEdit() || canDelete()) && !editing.value && !confirming.value && !props.compact
            ? h("div", { "data-slot": "comment-reply-actions" }, [
                canEdit() ? h(UButton, { "aria-label": "Edit", color: "neutral", icon: icons.value.edit, onClick: startEdit, size: "xs", variant: "ghost" }) : null,
                canDelete() ? h(UButton, {
                  "aria-label": "Delete",
                  color: "neutral",
                  icon: icons.value.delete,
                  onClick: () => (props.confirmDelete ? (confirming.value = true) : void remove()),
                  size: "xs",
                  variant: "ghost",
                }) : null,
              ])
            : null,
        ],
      );
    };
  },
});

const resolvedMarker = (thread: CommentThreadModel) =>
  h(Marker, { key: "resolved", variant: "separator" }, () =>
    h(
      MarkerContent,
      () =>
        `Resolved${thread.resolvedBy ? ` by ${writerName({ author: thread.resolvedBy, ...(thread.resolvedActor ? { actor: thread.resolvedActor } : {}) })}` : ""}`,
    ),
  );

export { messagesSinceResolved } from "../../registry/comments/status.ts";

export const CommentThread = defineComponent({
  name: "CommentThread",
  props: {
    thread: { required: true, type: Object as PropType<CommentThreadModel> },
    user: { type: Object as PropType<CommentUser> },
    preview: { default: false, type: Boolean },
    readOnly: { default: false, type: Boolean },
    can: { type: Function as PropType<CommentCan> },
    busy: { default: false, type: Boolean },
    error: { type: String },
    detached: { default: false, type: Boolean },
    people: { default: () => [], type: Array as PropType<CommentUser[]> },
    users: { type: Function as PropType<(query: string) => Promise<CommentUser[]>> },
    attachments: { default: true, type: Boolean },
    accept: { type: String },
    attachmentUrl: { type: Function as PropType<CommentAttachmentUrl> },
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    navigation: { default: "close", type: String as PropType<"close" | "back"> },
    dismissible: { default: true, type: Boolean },
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    size: { default: "md", type: String as PropType<CommentComposerSize> },
    onReply: { type: Function as PropType<(body: string, mentions: string[], files: File[]) => Done> },
    onEdit: { type: Function as PropType<(messageId: string, body: string, mentions: string[]) => Done> },
    onDelete: { type: Function as PropType<(messageId: string) => Done> },
    onResolve: { type: Function as PropType<() => Done> },
    onReopen: { type: Function as PropType<() => Done> },
  },
  emits: ["close"],
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<CommentThreadSlots>,
  setup(props, { emit, expose, slots }) {
    const UButton = useUIComponent("UButton");
    const icons = useViteHubUIIcons();
    const comments = injectComments();
    const root = ref<HTMLElement | null>(null);
    const reply = ref("");
    const mentions = ref<string[]>([]);
    const files = ref<File[]>([]);
    const sending = ref(false);
    const failure = ref<string | undefined>();
    const composer = ref<{ focus: () => void } | null>(null);
    const portals = inject(commentThreadPortals, undefined) ?? new Set<Ref<HTMLElement | undefined>>();
    provide(commentThreadPortals, portals);

    const user = computed(() => props.user ?? comments?.user.value);
    const users = computed(() => props.users ?? (comments ? (query: string) => comments.users(query, props.thread.id) : undefined));
    const allowed = (action: CommentThreadAction, message?: CommentMessage) =>
      !props.readOnly && (props.can ?? comments?.can ?? defaultCommentCan(user.value))(action, { message, thread: props.thread });
    const people = computed(() => {
      const seen = new Map<string, CommentUser>();
      for (const person of [...props.people, props.thread.author, ...props.thread.messages.map((message) => message.author), ...(user.value ? [user.value] : [])]) {
        seen.set(person.id, person);
      }
      return [...seen.values()];
    });
    const participants = computed(() => [...new Set([props.thread.author.id, ...props.thread.messages.map((message) => message.author.id)])]);

    useDocumentPointerDown((event) => {
      const path = pathOf(event);
      if (props.preview || !props.dismissible || !root.value || path.includes(root.value)) return;
      for (const portal of portals) if (portal.value && path.includes(portal.value)) return;
      if (path.some((element) => element.matches("[data-slot='comment-pin']")) || consumedPointerEvents.has(event)) return;
      consumedPointerEvents.add(event);
      const where = root.value.getRootNode();
      if (shakeDirtyComposers(where instanceof ShadowRoot ? where : document)) {
        event.stopPropagation();
        swallowNextClick();
      } else emit("close");
    });

    async function send(submit: CommentComposerSubmit) {
      if (sending.value || !props.onReply) return;
      sending.value = true;
      failure.value = undefined;
      const submitted = reply.value;
      const submittedMentions = mentions.value;
      const submittedFiles = files.value;
      try {
        await props.onReply(submit.body, [...submit.mentions], [...submit.files]);
        if (reply.value === submitted && mentions.value === submittedMentions && files.value === submittedFiles) {
          reply.value = "";
          mentions.value = [];
          files.value = [];
        }
        void nextTick(() => composer.value?.focus());
      } catch (cause) {
        failure.value = reason(cause);
      } finally {
        sending.value = false;
      }
    }
    async function act(task: (() => Done) | undefined) {
      if (root.value && shakeDirtyComposers(root.value)) return;
      failure.value = undefined;
      try {
        await task?.();
      } catch (cause) {
        failure.value = reason(cause);
      }
    }

    function close() {
      if (root.value && shakeDirtyComposers(root.value)) return;
      emit("close");
    }
    expose({ close });

    const replySlots = () => ({
      ...(slots.body ? { body: slots.body } : {}),
      ...(slots.attachments ? { attachments: slots.attachments } : {}),
      ...(slots.footer ? { footer: slots.footer } : {}),
      ...(slots.status ? { status: slots.status } : {}),
      ...(slots["mention-item"] ? { "mention-item": slots["mention-item"] } : {}),
      ...(slots["mention-empty"] ? { "mention-empty": slots["mention-empty"] } : {}),
    });
    const composerSlots = () => ({
      ...(slots.extra ? { extra: slots.extra } : {}),
      ...(slots["mention-item"] ? { "mention-item": slots["mention-item"] } : {}),
      ...(slots["mention-empty"] ? { "mention-empty": slots["mention-empty"] } : {}),
    });

    return () => {
      const { thread } = props;
      const resolved = thread.status === "resolved";
      const later = messagesSinceResolved(thread);
      const first = thread.messages[0];
      const quote = thread.anchor.kind === "text" ? thread.anchor.exact : undefined;
      if (props.preview) {
        const replies = thread.messages.length - 1;
        return h("div", { ...deliveryAttributes(thread.delivery), "data-preview": "true", "data-size": props.size, "data-slot": "comment-thread", "data-status": thread.status }, [
          first ? h(CommentReply, { compact: true, message: first, people: people.value, size: props.size, user: user.value }, { ...(slots.body ? { body: slots.body } : {}), ...(slots.status ? { status: slots.status } : {}) }) : null,
          replies > 0 ? h("p", { "data-slot": "comment-thread-count" }, [h(RollNumber, { value: replies }), replies === 1 ? " reply" : " replies"]) : null,
        ]);
      }
      const back = props.navigation === "back";
      const anchor = slots.anchor ? slots.anchor({ thread }) : quote ? h("blockquote", { "data-slot": "comment-thread-quote" }, quote) : null;
      return h(
        "section",
        {
          "aria-label": commentTitle(thread),
          ...deliveryAttributes(thread.delivery),
          "data-size": props.size,
          "data-slot": "comment-thread",
          "data-status": thread.status,
          ref: root,
          role: "dialog",
          tabindex: -1,
        },
        [
          h("header", { "data-slot": "comment-thread-header" }, [
            back ? h(UButton, { "aria-label": "Back to comments", color: "neutral", icon: icons.value.arrowLeft, onClick: close, size: "xs", variant: "ghost" }) : null,
            h("span", { "data-slot": "comment-thread-title" }, commentHeading(thread)),
            h("span", { "data-slot": "comment-thread-spacer" }),
            slots.actions ? h("div", { "data-slot": "comment-thread-actions" }, slots.actions({ thread })) : null,
            !allowed("resolve") ? null : h(UButton, {
              "aria-label": resolved ? "Reopen" : "Resolve",
              color: "neutral",
              icon: resolved ? icons.value.reopen : icons.value.check,
              onClick: () => void act(resolved ? props.onReopen : props.onResolve),
              size: "xs",
              variant: "ghost",
            }),
            back ? null : h(UButton, { "aria-label": "Close", color: "neutral", icon: icons.value.close, onClick: close, size: "xs", variant: "ghost" }),
          ]),
          h(MotionList, null, { render: ({ props: list, children }: MotionRenderProps) => h("div", { ...list, "data-slot": "comment-thread-messages" }, [children]), default: () => [
            anchor,
            props.detached
              ? h("p", { "data-slot": "comment-thread-detached", role: "status" }, "The place of this comment is no longer on the page.")
              : null,
            ...thread.messages.flatMap((message, index) => [
              resolved && message === later[0] ? resolvedMarker(thread) : null,
              h(CommentReply, {
                attachmentUrl: props.attachmentUrl,
                confirmDelete: index === 0,
                deletable: allowed("delete", message),
                editable: allowed("edit", message),
                key: message.id,
                message,
                onDelete: props.onDelete,
                onEdit: props.onEdit,
                people: people.value,
                size: props.size,
                user: user.value,
                users: users.value,
              }, replySlots()),
            ]),
            resolved && later.length === 0 ? resolvedMarker(thread) : null,
            slots.after ? h("div", { "data-slot": "comment-thread-after" }, slots.after({ thread })) : null,
          ] }),
          !allowed("reply") && (failure.value ?? props.error)
            ? h("p", { role: "alert" }, failure.value ?? props.error)
            : null,
          !allowed("reply") ? null : h(CommentComposer, {
            accept: props.accept,
            attachments: props.attachments,
            autofocus: false,
            busy: props.busy || sending.value,
            error: failure.value ?? props.error,
            files: files.value,
            guard: false,
            layout: "row",
            mentions: mentions.value,
            modelValue: reply.value,
            onCancel: close,
            onSubmit: send,
            participants: participants.value,
            "onUpdate:files": (value: File[]) => (files.value = value),
            "onUpdate:mentions": (value: string[]) => (mentions.value = value),
            "onUpdate:modelValue": (value: string) => (reply.value = value),
            people: people.value,
            ref: composer,
            size: props.size,
            user: user.value,
            users: users.value,
            variant: "reply",
          }, composerSlots()),
        ],
      );
    };
  },
});
