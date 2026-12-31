<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentThreadEmits, CommentThreadProps as CommentThreadContract, CommentThreadSlotScope, CommentThreadSlots } from "../types.ts";
  import type { CommentReplyProps } from "./CommentReply.svelte";

  export type CommentThreadProps = SvelteProps<CommentThreadContract, CommentThreadEmits, Omit<CommentThreadSlots, "attachments" | "actions">> & {
    actions?: Snippet<[CommentThreadSlotScope]>;
    replyAttachments?: CommentReplyProps["attachments"];
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import type { CommentMessage } from "@vite-hub/comments/client";
  import { commentIcons, commentReplySnapshot, commentReplyUnchanged, commentThreadMenu, commentThreadParticipants, commentThreadPeople, defaultCommentCan, runCommentAction, shakeDirtyComposers, watchThreadOutsidePress } from "@vite-hub/ui/comments/core";
  import type { CommentComposerSubmit, CommentThreadAction } from "@vite-hub/ui/comments/core";
  import { getContext, setContext, tick, untrack } from "svelte";
  import { Marker, MarkerContent } from "../../marker/svelte/index.ts";
  import { MotionList, RollNumber } from "../../motion/svelte/index.ts";
  import { writerName } from "../person.ts";
  import { commentHeading, commentTitle, deliveryAttributes, messagesSinceResolved } from "../status.ts";
  import CommentButton from "./CommentButton.svelte";
  import CommentComposer from "./CommentComposer.svelte";
  import CommentMenu from "./CommentMenu.svelte";
  import CommentModal from "./CommentModal.svelte";
  import CommentReply from "./CommentReply.svelte";
  import { useOptionalComments } from "./comments.svelte.ts";
  import { threadPortals } from "./portals.ts";
  import type { ThreadPortal } from "./portals.ts";
  import { createTask, stable } from "./reactive.svelte.ts";

  const none: never[] = [];

  let {
    thread, user: given, preview = false, readOnly = false, can, busy = false, error, detached = false, people: extra = none, users: find, attachments = true, accept, attachmentUrl,
    navigation = "close", dismissible = true, size = "md", reply = $bindable(), defaultReply = "", mentions = $bindable(), defaultMentions = none, files = $bindable(), defaultFiles = none,
    onReply, onEdit, onDelete, onCopyLink, onDeleteThread, menu, onResolve, onReopen, onClose, onReplyChange, onMentionsChange, onFilesChange,
    body, replyAttachments, footer, status, extra: composerExtra, actions, anchor: anchorSlot, after, "mention-item": mentionItem, "mention-empty": mentionEmpty,
  }: CommentThreadProps = $props();

  const comments = useOptionalComments();
  let root = $state<HTMLElement>();
  let confirmation = $state<HTMLDivElement>();
  let composer = $state<{ focus: () => void }>();
  let confirmingThread = $state<string>();
  const portals = getContext<Set<ThreadPortal> | undefined>(threadPortals) ?? new Set<ThreadPortal>();
  setContext(threadPortals, portals);
  const { run, view: task } = createTask();

  const replyText = $derived(reply ?? defaultReply);
  const picked = $derived(mentions ?? (defaultMentions as string[]));
  const fileList = $derived(files ?? (defaultFiles as File[]));
  const setReply = (next: string) => {
    reply = next;
    onReplyChange?.(next);
  };
  const setPicked = (next: string[]) => {
    mentions = next;
    onMentionsChange?.(next);
  };
  const setFiles = (next: File[]) => {
    files = next;
    onFilesChange?.(next);
  };

  const person = $derived(given ?? comments?.user);
  const users = $derived(find ?? (comments ? (query: string) => comments.users(query, thread.id) : undefined));
  const allowed = (action: CommentThreadAction, message?: CommentMessage) =>
    !readOnly && (can ?? comments?.can ?? defaultCommentCan(person))(action, { message, thread });
  const people = stable(() => commentThreadPeople(thread, extra, person));
  const participants = stable(() => commentThreadParticipants(thread));

  $effect(() => untrack(() => watchThreadOutsidePress({
    close: () => onClose?.(),
    enabled: () => !preview && dismissible,
    portals: () => [confirmation, ...[...portals].map((portal) => portal())],
    root: () => root,
  })));

  async function send(submit: CommentComposerSubmit) {
    if (!onReply) return;
    const snapshot = commentReplySnapshot({ files: fileList, mentions: picked, reply: replyText });
    await run(() => onReply(submit.body, [...submit.mentions], [...submit.files], ...(submit.mentionNames ? [submit.mentionNames] : [])), () => {
      if (commentReplyUnchanged(snapshot, { files: fileList, mentions: picked, reply: replyText })) {
        setReply("");
        setPicked([]);
        setFiles([]);
      }
      void tick().then(() => composer?.focus());
    });
  }
  const act = (action: (() => Promise<unknown> | void) | undefined) => runCommentAction(task, action);

  function askToDelete() {
    if (root && shakeDirtyComposers(root)) {
      task.error = "Send or clear your draft before deleting this thread.";
      return;
    }
    task.error = undefined;
    confirmingThread = thread.id;
  }
  export function close() {
    if (root && shakeDirtyComposers(root)) return;
    onClose?.();
  }

  const resolved = $derived(thread.status === "resolved");
  const later = $derived(messagesSinceResolved(thread));
  const first = $derived(thread.messages[0]);
  const replies = $derived(thread.messages.length - 1);
  const deletable = $derived(Boolean(onDeleteThread && first && allowed("delete", first)));
  const items = $derived(commentThreadMenu({ askToDelete, deletable, deleteIcon: commentIcons.delete, menu, onCopyLink }));
  const back = $derived(navigation === "back");
  const quote = $derived(thread.anchor.kind === "text" ? thread.anchor.exact : undefined);
  const mayReply = $derived(allowed("reply"));
  const failure = $derived(task.error ?? error);
  const cancel = () => {
    confirmingThread = undefined;
  };
  const by = $derived(thread.resolvedBy ? ` by ${writerName({ author: thread.resolvedBy, ...(thread.resolvedActor ? { actor: thread.resolvedActor } : {}) })}` : "");
</script>

{#snippet marker()}
  <Marker>
    {#snippet render({ props: part, children })}<div {...part} data-variant="separator">{@render children?.()}</div>{/snippet}
    <MarkerContent>{`Resolved${by}`}</MarkerContent>
  </Marker>
{/snippet}

{#snippet moreTrigger(trigger: Record<string, unknown>)}
  <CommentButton {...trigger} aria-label="More actions" color="neutral" icon={commentIcons.more} size="xs" variant="ghost" />
{/snippet}

{#if preview}
  <div {...deliveryAttributes(thread.delivery)} data-preview="true" data-size={size} data-slot="comment-thread" data-status={thread.status}>
    {#if first}<CommentReply {body} compact message={first} people={people()} {size} {status} user={person} />{/if}
    {#if replies > 0}<p data-slot="comment-thread-count"><RollNumber value={replies} />{replies === 1 ? " reply" : " replies"}</p>{/if}
  </div>
{:else}
  <section
    aria-label={commentTitle(thread)}
    {...deliveryAttributes(thread.delivery)}
    bind:this={root}
    data-size={size}
    data-slot="comment-thread"
    data-status={thread.status}
    role="dialog"
    tabindex="-1"
  >
    <header data-slot="comment-thread-header">
      {#if back}<CommentButton aria-label="Back to comments" color="neutral" icon={commentIcons.arrowLeft} onclick={close} size="xs" variant="ghost" />{/if}
      <span data-slot="comment-thread-title">{commentHeading(thread)}</span>
      <span data-slot="comment-thread-spacer"></span>
      {#if actions}<div data-slot="comment-thread-actions">{@render actions({ thread })}</div>{/if}
      {#if items.length}
        <CommentMenu class={deletable ? "vh-comment-menu vh-comment-menu-delete" : "vh-comment-menu"} {items} trigger={moreTrigger} />
      {/if}
      {#if allowed("resolve")}
        <CommentButton
          aria-label={resolved ? "Reopen" : "Resolve"}
          color="neutral"
          icon={resolved ? commentIcons.reopen : commentIcons.check}
          onclick={() => {
            if (!root || !shakeDirtyComposers(root)) void act(resolved ? onReopen : onResolve);
          }}
          size="xs"
          variant="ghost"
        />
      {/if}
      {#if !back}<CommentButton aria-label="Close" color="neutral" icon={commentIcons.close} onclick={close} size="xs" variant="ghost" />{/if}
    </header>
    {#if deletable}
      <CommentModal content="vh-comment-confirm" onClose={cancel} open={confirmingThread === thread.id} overlay="vh-comment-backdrop" title="Delete this thread?">
        <div bind:this={confirmation}>
          <header>
            <strong>Delete this thread?</strong>
            <p>The comment and every reply to it go away for everyone.</p>
            <CommentButton aria-label="Close" color="neutral" icon={commentIcons.close} onclick={cancel} size="xs" variant="ghost" />
          </header>
          <footer>
            <CommentButton color="neutral" label="Cancel" onclick={cancel} variant="ghost" />
            <CommentButton
              color="error"
              label="Delete thread"
              onclick={() => {
                if (confirmingThread !== thread.id) return;
                cancel();
                void act(onDeleteThread);
              }}
            />
          </footer>
        </div>
      </CommentModal>
    {/if}
    <MotionList>
      {#snippet render({ props: part, children })}<div {...part} data-slot="comment-thread-messages">{@render children?.()}</div>{/snippet}
      {#if anchorSlot}{@render anchorSlot({ thread })}{:else if quote}<blockquote data-slot="comment-thread-quote">{quote}</blockquote>{/if}
      {#if detached}<p data-slot="comment-thread-detached" role="status">The place of this comment is no longer on the page.</p>{/if}
      {#each thread.messages as message, index (message.id)}
        {#if resolved && message === later[0]}{@render marker()}{/if}
        <CommentReply
          {attachmentUrl}
          attachments={replyAttachments}
          {body}
          confirmDelete={index === 0}
          deletable={allowed("delete", message)}
          editable={allowed("edit", message)}
          {footer}
          mention-empty={mentionEmpty}
          mention-item={mentionItem}
          {message}
          {onDelete}
          {onEdit}
          people={people()}
          {size}
          {status}
          user={person}
          {users}
        />
      {/each}
      {#if resolved && later.length === 0}{@render marker()}{/if}
      {#if after}<div data-slot="comment-thread-after">{@render after({ thread })}</div>{/if}
    </MotionList>
    {#if !mayReply && failure}<p role="alert">{failure}</p>{/if}
    {#if mayReply}
      <CommentComposer
        {accept}
        {attachments}
        autofocus={false}
        busy={busy || task.busy}
        error={failure}
        extra={composerExtra}
        bind:files={() => fileList, setFiles}
        guard={false}
        layout="row"
        mention-empty={mentionEmpty}
        mention-item={mentionItem}
        bind:mentions={() => picked, setPicked}
        onCancel={close}
        onSubmit={send}
        participants={participants()}
        people={people()}
        bind:this={composer}
        {size}
        user={person}
        {users}
        bind:value={() => replyText, setReply}
        variant="reply"
      />
    {/if}
  </section>
{/if}
