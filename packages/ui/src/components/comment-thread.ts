import { draftModel } from "../internal/comment-draft.ts";
import type { CommentDelivery, CommentMessage, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
import { type Component, computed, defineComponent, type FunctionalComponent, h, inject, nextTick, onBeforeUnmount, onMounted, type PropType, provide, proxyRefs, ref, type Ref, type SlotsType, type VNode } from "vue";
import { RollNumber } from "./motion.ts";
import { commentThreadPortals, shakeDirtyComposers } from "../internal/comment-outside.ts";
import {
  commentAttachmentItems,
  commentMentionedNames,
  commentReplySnapshot,
  commentReplyUnchanged,
  commentSavedMentions,
  commentThreadMenu,
  commentThreadParticipants,
  commentThreadPeople,
  commentVia,
  createCommentTask,
  runCommentAction,
  watchThreadOutsidePress,
} from "../internal/comment-thread-core.ts";
import { mentionPlugin, mentionTag } from "../internal/comment-mentions.ts";
import { writerName, writerPerson } from "../../registry/comments/person.ts";
import { commentHeading, commentTitle, deliveryAttributes, messagesSinceResolved } from "../../registry/comments/status.ts";
import { injectComments } from "../internal/comments-context.ts";
import { type CommentCan, type CommentThreadAction, defaultCommentCan } from "../headless/comments.ts";
import { ImageGallery } from "../internal/image-gallery.ts";
import { Attachment, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "./attachment.ts";
import { AvatarStack } from "./avatar-stack.ts";
import { CommentComposer, type CommentComposerSize, type CommentComposerSlots, type CommentComposerSubmit } from "./comment-composer.ts";
import type { CommentAttachmentUrl, CommentReplySlots, CommentThreadMenuItem, CommentThreadSlots } from "../../registry/comments/index.ts";
import { Markdown } from "./markdown.ts";
import { Marker, MarkerContent } from "./marker.ts";
import { MotionList } from "./motion-list.ts";
import type { MotionRenderProps } from "./motion.ts";
import { RelativeTime } from "./relative-time.ts";
import { useViteHubUIIcons } from "../internal/config-base.ts";
import { ViteHubButton, ViteHubDropdownMenu, ViteHubIcon, ViteHubModal } from "../ui-sdk/components.ts";

type Done = Promise<unknown> | void;

export type {
  CommentAttachmentLink,
  CommentAttachmentUrl,
  CommentReplySlotScope,
  CommentReplySlots,
  CommentStatusSlotScope,
  CommentThreadMenuItem,
  CommentThreadSlotScope,
  CommentThreadSlots,
} from "../../registry/comments/index.ts";

function viaOf(message: CommentMessage, compact: boolean): VNode | null {
  const via = commentVia(message, compact);
  if (!via) return null;
  return h("span", { "data-slot": "comment-reply-via" }, via.href ? h("a", { href: via.href, rel: "noreferrer", target: "_blank" }, via.text) : via.text);
}

function attachmentList(message: CommentMessage, url: CommentAttachmentUrl | undefined, icon: Component, fileIcon: string) {
  if (message.attachments.length === 0) return null;
  const { images, files } = commentAttachmentItems(message, url);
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
    /** The signed-in user. A mention of them looks different. Defaults to the user of the comments state. */
    user: { type: Object as PropType<CommentUser> },
    /** The signed-in user may edit this message. */
    editable: { default: false, type: Boolean },
    /** The signed-in user may delete this message. Defaults to `editable`. */
    deletable: { default: undefined, type: Boolean },
    /** The message, and its author, show in one line without actions. */
    compact: { default: false, type: Boolean },
    /** Deleting asks first. Deleting the first message of a thread deletes the whole thread, so a thread sets it there. */
    confirmDelete: { default: false, type: Boolean },
    /** `sm` sets 14px text and shows Edit and Delete over the end of the name's row. The edit box gets the same size. */
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    size: { default: "md", type: String as PropType<CommentComposerSize> },
    /** People whose `@name` the message may hold, so an edit keeps their mentions and the body marks them. */
    people: { default: () => [], type: Array as PropType<CommentUser[]> },
    users: { type: Function as PropType<(query: string) => Promise<CommentUser[]>> },
    /** Gives the URL of an attachment key. With it, image attachments show as thumbnails. */
    attachmentUrl: { type: Function as PropType<CommentAttachmentUrl> },
    /** Saves an edit. Gets `(messageId, body, mentions)`. */
    onEdit: { type: Function as PropType<(messageId: string, body: string, mentions: string[], mentionNames?: Record<string, string>) => Done> },
    /** Deletes the message. Gets `(messageId)`. */
    onDelete: { type: Function as PropType<(messageId: string) => Done> },
  },
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<CommentReplySlots & Pick<CommentComposerSlots, "mention-item" | "mention-empty">>,
  setup(props, { slots }) {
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
    const mentionedNames = computed(() =>
      props.message.mentions.length === 0
        ? []
        : commentMentionedNames(props.message, [...(comments?.people.value ?? []), ...props.people, ...(props.user ? [props.user] : [])]),
    );
    const bodyPlugins = computed(() => (mentionedNames.value.length > 0 ? [mentionPlugin(mentionedNames.value)] : undefined));

    const run = createCommentTask(proxyRefs({ busy, error }));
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
      const savedMentions = commentSavedMentions(props.message, submit, mentionedNames.value);
      if (await run(() => props.onEdit?.(props.message.id, submit.body, savedMentions, ...(submit.mentionNames ? [submit.mentionNames] : [])))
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
              viaOf(message, props.compact),
              h(RelativeTime, { at: message.createdAt, "data-slot": "comment-reply-time" }),
              message.editedAt ? h("span", { "data-slot": "comment-reply-edited" }, "edited") : null,
            ]),
            editing.value
              ? h(CommentComposer, {
                  autofocus: true,
                  busy: busy.value,
                  error: error.value,
                  layout: "row",
                  initialMentionNames: message.mentionNames,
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
                  key: mentionedNames.value.length > 0 ? JSON.stringify(mentionedNames.value) : "[]",
                  "data-slot": "comment-reply-body",
                  plugins: bodyPlugins.value,
                  value: message.body,
                })),
            editing.value || props.compact ? null : (slots.attachments?.({ message }) ?? attachmentList(message, props.attachmentUrl, ViteHubIcon, icons.value.file)),
            editing.value || props.compact || !slots.footer ? null : h("div", { "data-slot": "comment-reply-footer" }, slots.footer({ message })),
            !editing.value && message.delivery ? statusOf(message, message.delivery) : null,
            confirming.value
              ? h("div", { "aria-label": "Confirm delete", "data-slot": "comment-reply-confirm", role: "group" }, [
                  h("p", "Delete this comment and every reply to it?"),
                  h(ViteHubButton, { color: "error", label: "Delete thread", loading: busy.value, onClick: remove, size: "xs" }),
                  h(ViteHubButton, { color: "neutral", label: "Cancel", onClick: () => (confirming.value = false), size: "xs", variant: "ghost" }),
                ])
              : null,
            !editing.value && error.value ? h("p", { "data-slot": "comment-reply-error", role: "alert" }, error.value) : null,
          ]),
          (canEdit() || canDelete()) && !editing.value && !confirming.value && !props.compact
            ? h("div", { "data-slot": "comment-reply-actions" }, [
                canEdit() ? h(ViteHubButton, { "aria-label": "Edit", color: "neutral", icon: icons.value.edit, onClick: startEdit, size: "xs", variant: "ghost" }) : null,
                canDelete() ? h(ViteHubButton, {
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
    /** The signed-in user. Their messages can be edited and deleted. */
    user: { type: Object as PropType<CommentUser> },
    /** A read-only card for hovering a pin. */
    preview: { default: false, type: Boolean },
    /** Keep the full thread readable without reply, edit, delete, or status controls. */
    readOnly: { default: false, type: Boolean },
    /** What the signed-in user may do: reply, resolve, edit, or delete. Defaults to the `can` of the comments state. */
    can: { type: Function as PropType<CommentCan> },
    /** Show a reply as being sent, on top of the thread's own tracking. */
    busy: { default: false, type: Boolean },
    /** An error to show, on top of the ones from the handlers. */
    error: { type: String },
    /** The thread is no longer on the page, so no pin shows where it was. */
    detached: { default: false, type: Boolean },
    /** People that messages may mention, on top of the authors of the thread. Their mentions show as chips. */
    people: { default: () => [], type: Array as PropType<CommentUser[]> },
    /** Finds people for `@mentions`. Defaults to the comments state, searching the people who may be mentioned in this thread. */
    users: { type: Function as PropType<(query: string) => Promise<CommentUser[]>> },
    /** The reply box takes files. `onReply` gets them. */
    attachments: { default: true, type: Boolean },
    /** The file types that the reply box takes, such as `image/*`. */
    accept: { type: String },
    /** Gives the URL of an attachment key. With it, image attachments show as thumbnails. */
    attachmentUrl: { type: Function as PropType<CommentAttachmentUrl> },
    /** `"back"` shows a Back button at the start of the header instead of Close, for a thread inside a list. Both emit `close`. */
    // SAFETY: Vue's String constructor cannot express the navigation literal union ("close" | "back").
    navigation: { default: "close", type: String as PropType<"close" | "back"> },
    /** A click outside the thread closes it. Turn it off when the thread is part of a panel. */
    dismissible: { default: true, type: Boolean },
    /** `sm` is a compact thread for a small floating card: 14px text, tighter rows, and a compact reply box. */
    // SAFETY: Vue's String constructor cannot express the CommentComposerSize literal union.
    size: { default: "md", type: String as PropType<CommentComposerSize> },
    reply: { type: String },
    defaultReply: { default: "", type: String },
    mentions: { type: Array as PropType<string[]> },
    defaultMentions: { default: () => [], type: Array as PropType<string[]> },
    files: { type: Array as PropType<File[]> },
    defaultFiles: { default: () => [], type: Array as PropType<File[]> },
    /** Sends a reply. Gets `(body, mentions, files)`. */
    onReply: { type: Function as PropType<(body: string, mentions: string[], files: File[], mentionNames?: Record<string, string>) => Done> },
    /** Saves an edited message. Gets `(messageId, body, mentions)`. */
    onEdit: { type: Function as PropType<(messageId: string, body: string, mentions: string[], mentionNames?: Record<string, string>) => Done> },
    /** Deletes a message. Gets `(messageId)`. Deleting the first message deletes the thread. */
    onDelete: { type: Function as PropType<(messageId: string) => Done> },
    /** Adds Copy link to More actions. */
    onCopyLink: { type: Function as PropType<() => void | Promise<void>> },
    /** Asks before deleting the thread. Requires delete permission on the first message. */
    onDeleteThread: { type: Function as PropType<() => void | Promise<void>> },
    /** Host actions after Copy link. */
    menu: { type: Array as PropType<CommentThreadMenuItem[]> },
    onResolve: { type: Function as PropType<() => Done> },
    onReopen: { type: Function as PropType<() => Done> },
  },
  emits: ["close", "update:reply", "update:mentions", "update:files"],
  // SAFETY: Vue uses Object as the runtime marker for typed CommentThreadSlots.
  slots: Object as SlotsType<CommentThreadSlots>,
  setup(props, { emit, expose, slots }) {
    const icons = useViteHubUIIcons();
    const comments = injectComments();
    const root = ref<HTMLElement | null>(null);
    const reply = draftModel(() => props.reply, props.defaultReply, (value) => emit("update:reply", value));
    const mentions = draftModel(() => props.mentions, props.defaultMentions, (value) => emit("update:mentions", value));
    const files = draftModel(() => props.files, props.defaultFiles, (value) => emit("update:files", value));
    const sending = ref(false);
    const failure = ref<string | undefined>();
    const composer = ref<{ focus: () => void } | null>(null);
    const portals = inject(commentThreadPortals, undefined) ?? new Set<Ref<HTMLElement | undefined>>();
    provide(commentThreadPortals, portals);
    const confirmation = ref<HTMLElement>();
    portals.add(confirmation);
    onBeforeUnmount(() => portals.delete(confirmation));
    const confirmingThread = ref<string>();

    const user = computed(() => props.user ?? comments?.user.value);
    const users = computed(() => props.users ?? (comments ? (query: string) => comments.users(query, props.thread.id) : undefined));
    const allowed = (action: CommentThreadAction, message?: CommentMessage) =>
      !props.readOnly && (props.can ?? comments?.can ?? defaultCommentCan(user.value))(action, { message, thread: props.thread });
    const people = computed(() => commentThreadPeople(props.thread, props.people, user.value));
    const participants = computed(() => commentThreadParticipants(props.thread));

    let stopOutsidePress: (() => void) | undefined;
    onMounted(() => {
      stopOutsidePress = watchThreadOutsidePress({
        close: () => emit("close"),
        enabled: () => !props.preview && props.dismissible,
        portals: () => [...portals].map((portal) => portal.value),
        root: () => root.value,
      });
    });
    onBeforeUnmount(() => stopOutsidePress?.());

    const view = proxyRefs({ busy: sending, error: failure });
    const runReply = createCommentTask(view);
    async function send(submit: CommentComposerSubmit) {
      const { onReply } = props;
      if (!onReply) return;
      const snapshot = commentReplySnapshot({ files: files.value, mentions: mentions.value, reply: reply.value });
      await runReply(() => onReply(submit.body, [...submit.mentions], [...submit.files], ...(submit.mentionNames ? [submit.mentionNames] : [])), () => {
        if (commentReplyUnchanged(snapshot, { files: files.value, mentions: mentions.value, reply: reply.value })) {
          reply.value = "";
          mentions.value = [];
          files.value = [];
        }
        void nextTick(() => composer.value?.focus());
      });
    }
    const act = (task: (() => Done) | undefined) => runCommentAction(view, task);

    function askToDelete(thread: CommentThreadModel) {
      if (root.value && shakeDirtyComposers(root.value)) {
        failure.value = "Send or clear your draft before deleting this thread.";
        return;
      }
      failure.value = undefined;
      confirmingThread.value = thread.id;
    }

    function deleteDialog(thread: CommentThreadModel) {
      const title = "Delete this thread?";
      const cancel = () => { confirmingThread.value = undefined; };
      const remove = () => {
        if (confirmingThread.value !== thread.id) return;
        cancel();
        void act(props.onDeleteThread);
      };
      return h(ViteHubModal, {
        open: confirmingThread.value === thread.id,
        title,
        ui: { content: "vh-comment-confirm", overlay: "vh-comment-backdrop" },
        "onUpdate:open": cancel,
      }, {
        content: () => h("div", { ref: confirmation }, [
          h("header", [
            h("strong", title),
            h("p", "The comment and every reply to it go away for everyone."),
            h(ViteHubButton, { "aria-label": "Close", color: "neutral", icon: icons.value.close, onClick: cancel, size: "xs", variant: "ghost" }),
          ]),
          h("footer", [
            h(ViteHubButton, { color: "neutral", label: "Cancel", onClick: cancel, variant: "ghost" }),
            h(ViteHubButton, { color: "error", label: "Delete thread", onClick: remove }),
          ]),
        ]),
      });
    }

    function close() {
      if (root.value && shakeDirtyComposers(root.value)) return;
      emit("close");
    }
    expose({ close });

    const pickSlots = (names: readonly (keyof typeof slots)[]) =>
      Object.fromEntries(names.flatMap(name => slots[name] ? [[name, slots[name]]] : []));
    const replySlots = () => pickSlots(["body", "attachments", "footer", "status", "mention-item", "mention-empty"]);
    const composerSlots = () => pickSlots(["extra", "mention-item", "mention-empty"]);

    const ReplyComposer: FunctionalComponent = (_, { slots }) => h(CommentComposer, {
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
    }, slots);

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
      const deletable = Boolean(props.onDeleteThread && first && allowed("delete", first));
      const items = commentThreadMenu({ askToDelete: () => askToDelete(thread), deletable, deleteIcon: icons.value.delete, menu: props.menu, onCopyLink: props.onCopyLink });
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
            back ? h(ViteHubButton, { "aria-label": "Back to comments", color: "neutral", icon: icons.value.arrowLeft, onClick: close, size: "xs", variant: "ghost" }) : null,
            h("span", { "data-slot": "comment-thread-title" }, commentHeading(thread)),
            h("span", { "data-slot": "comment-thread-spacer" }),
            slots.actions ? h("div", { "data-slot": "comment-thread-actions" }, slots.actions({ thread })) : null,
            items.length ? h(ViteHubDropdownMenu, {
              content: { align: "end", sideOffset: 8 },
              items,
              ui: { content: deletable ? "vh-comment-menu vh-comment-menu-delete" : "vh-comment-menu" },
            }, () =>
              h(ViteHubButton, { "aria-label": "More actions", color: "neutral", icon: "i-lucide-ellipsis", size: "xs", variant: "ghost" }),
            ) : null,
            !allowed("resolve") ? null : h(ViteHubButton, {
              "aria-label": resolved ? "Reopen" : "Resolve",
              color: "neutral",
              icon: resolved ? icons.value.reopen : icons.value.check,
              onClick: () => {
                if (!root.value || !shakeDirtyComposers(root.value)) void act(resolved ? props.onReopen : props.onResolve);
              },
              size: "xs",
              variant: "ghost",
            }),
            back ? null : h(ViteHubButton, { "aria-label": "Close", color: "neutral", icon: icons.value.close, onClick: close, size: "xs", variant: "ghost" }),
          ]),
          deletable ? deleteDialog(thread) : null,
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
          !allowed("reply") ? null : h(ReplyComposer, null, composerSlots()),
        ],
      );
    };
  },
});
