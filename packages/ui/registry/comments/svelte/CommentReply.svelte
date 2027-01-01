<script module lang="ts">
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentComposerSlots, CommentReplyProps as CommentReplyContract, CommentReplySlots } from "../types.ts";

  export type CommentReplyProps = SvelteProps<CommentReplyContract, NoEmits, CommentReplySlots & Pick<CommentComposerSlots, "mention-item" | "mention-empty">>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { commentAttachmentItems, commentIcons, commentMentionedNames, commentSavedMentions, commentVia, mentionPlugin, mentionTag } from "@vite-hub/ui/comments/core";
  import type { CommentComposerSubmit } from "@vite-hub/ui/comments/core";
  import { untrack } from "svelte";
  import { Attachment, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "../../attachment/svelte/index.ts";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import { Markdown } from "../../markdown/svelte/index.ts";
  import { RelativeTime } from "../../relative-time/svelte/index.ts";
  import { writerName, writerPerson } from "../person.ts";
  import { deliveryAttributes } from "../status.ts";
  import CommentButton from "./CommentButton.svelte";
  import CommentComposer from "./CommentComposer.svelte";
  import CommentIcon from "./CommentIcon.svelte";
  import ImageGallery from "./ImageGallery.svelte";
  import CommentMention from "./CommentMention.svelte";
  import { useOptionalComments } from "./comments.svelte.ts";
  import { provideMentionChips } from "./mention.ts";
  import { createTask, stable } from "./reactive.svelte.ts";

  const none: never[] = [];
  const bodyComponents = { [mentionTag]: CommentMention };

  let {
    message, user, editable = false, deletable, compact = false, confirmDelete = false, size = "md", people = none, users, attachmentUrl, onEdit, onDelete,
    body, attachments, footer, status, "mention-item": mentionItem, "mention-empty": mentionEmpty,
  }: CommentReplyProps = $props();

  const comments = useOptionalComments();
  let editing = $state(false);
  let confirming = $state(false);
  let draft = $state("");
  let picked = $state.raw<string[]>(none);
  const { run, view: task } = createTask();

  const self = $derived(user?.id ?? comments?.user?.id);
  const names = stable(() => message.mentions.length === 0 ? none : commentMentionedNames(message, [...(comments?.people ?? none), ...people, ...(user ? [user] : [])]));
  const plugins = $derived(names().length > 0 ? [mentionPlugin(names())] : undefined);
  const canEdit = $derived(editable && onEdit !== undefined);
  const canDelete = $derived((deletable ?? editable) && onDelete !== undefined);
  provideMentionChips({
    get mentions() { return message.mentions; },
    get self() { return self; },
  });

  function startEdit() {
    draft = message.body;
    picked = [...message.mentions];
    task.error = undefined;
    editing = true;
  }
  async function save(submit: CommentComposerSubmit) {
    if (!onEdit) return;
    const submitted = { draft, picked };
    const saved = commentSavedMentions(message, submit, names());
    if (await run(() => onEdit(message.id, submit.body, saved, ...(submit.mentionNames ? [submit.mentionNames] : []))) && untrack(() => draft === submitted.draft && picked === submitted.picked)) editing = false;
  }
  async function remove() {
    if (!onDelete) return;
    if (await run(() => onDelete(message.id))) confirming = false;
  }

  const delivery = $derived(message.delivery);
  const outbox = $derived(comments?.outbox);
  const mayEdit = $derived(!compact && delivery !== undefined && editable);
  const mayDelete = $derived(!compact && delivery !== undefined && (deletable ?? editable));
  const via = $derived(commentVia(message, compact));
  const sorted = $derived(message.attachments.length === 0 ? { images: [], files: [] } : commentAttachmentItems(message, attachmentUrl));
</script>

<div
  data-compact={compact ? "true" : undefined}
  data-editing={editing ? "true" : undefined}
  {...deliveryAttributes(delivery)}
  data-size={size}
  data-slot="comment-reply"
>
  <div data-slot="comment-reply-content">
    <div data-slot="comment-reply-header">
      <AvatarStack aria-hidden="true" people={[writerPerson(message)]} size="sm" />
      <span data-agent={message.actor ? "true" : undefined} data-slot="comment-reply-author">{writerName(message)}</span>
      {#if via}<span data-slot="comment-reply-via">{#if via.href}<a href={via.href} rel="noreferrer" target="_blank">{via.text}</a>{:else}{via.text}{/if}</span>{/if}
      <RelativeTime at={message.createdAt} data-slot="comment-reply-time" />
      {#if message.editedAt}<span data-slot="comment-reply-edited">edited</span>{/if}
    </div>
    {#if editing}
      <CommentComposer
        autofocus
        busy={task.busy}
        error={task.error}
        layout="row"
        mention-empty={mentionEmpty}
        mention-item={mentionItem}
        initialMentionNames={message.mentionNames}
        bind:mentions={() => picked, (next) => (picked = next)}
        onCancel={() => {
          if (!task.busy) editing = false;
        }}
        onSubmit={save}
        {people}
        {size}
        {users}
        bind:value={() => draft, (next) => (draft = next)}
        variant="edit"
      />
    {:else if body}
      {@render body({ message })}
    {:else}
      {#key names()}
        <Markdown components={bodyComponents} {plugins} value={message.body} />
      {/key}
    {/if}
    {#if !editing && !compact}
      {#if attachments}
        {@render attachments({ message })}
      {:else}
        {#if sorted.images.length > 0}<ImageGallery images={sorted.images} />{/if}
        {#if sorted.files.length > 0}
        <AttachmentGroup data-slot="comment-reply-attachments">
          {#each sorted.files as item (item.key)}
            <Attachment size="xs">
              <AttachmentMedia kind="icon"><CommentIcon name={commentIcons.file} /></AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{#if item.href}<a href={item.href} rel="noreferrer" target="_blank">{item.name}</a>{:else}{item.name}{/if}</AttachmentTitle>
              </AttachmentContent>
            </Attachment>
          {/each}
        </AttachmentGroup>
        {/if}
      {/if}
      {#if footer}<div data-slot="comment-reply-footer">{@render footer({ message })}</div>{/if}
    {/if}
    {#if !editing && delivery && status}
      <div data-slot="comment-reply-status">
        {@render status({
          delivery,
          dismiss: outbox?.enabled && mayDelete ? async () => await outbox.dismiss(message.id) : undefined,
          edit: outbox?.enabled && mayEdit ? async (text: string, ids?: string[]) => await outbox.edit(message.id, text, ids) : undefined,
          message,
          retry: outbox?.enabled && mayEdit ? async () => { await outbox.retry(message.id); } : undefined,
        })}
      </div>
    {/if}
    {#if confirming}
      <div aria-label="Confirm delete" data-slot="comment-reply-confirm" role="group">
        <p>Delete this comment and every reply to it?</p>
        <CommentButton color="error" label="Delete thread" loading={task.busy} onclick={() => void remove()} size="xs" />
        <CommentButton color="neutral" label="Cancel" onclick={() => (confirming = false)} size="xs" variant="ghost" />
      </div>
    {/if}
    {#if !editing && task.error}<p data-slot="comment-reply-error" role="alert">{task.error}</p>{/if}
  </div>
  {#if (canEdit || canDelete) && !editing && !confirming && !compact}
    <div data-slot="comment-reply-actions">
      {#if canEdit}<CommentButton aria-label="Edit" color="neutral" icon={commentIcons.edit} onclick={startEdit} size="xs" variant="ghost" />{/if}
      {#if canDelete}
        <CommentButton aria-label="Delete" color="neutral" icon={commentIcons.delete} onclick={() => (confirmDelete ? (confirming = true) : void remove())} size="xs" variant="ghost" />
      {/if}
    </div>
  {/if}
</div>
