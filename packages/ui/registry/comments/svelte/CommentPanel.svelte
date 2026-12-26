<script module lang="ts">
  import type { CommentsClient, CommentSubject, CommentUser } from "@vite-hub/comments/client";
  import type { Component, Snippet } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentPanelEmits, CommentPanelProps as CommentPanelContract, CommentPanelSlots, CommentThreadSlotScope } from "../types.ts";
  import type { CommentsState } from "./comments.svelte.ts";
  import type { CommentThreadProps } from "./CommentThread.svelte";

  export type CommentPanelProps = SvelteProps<CommentPanelContract<Component>, CommentPanelEmits, Omit<CommentPanelSlots, "attachments" | "status" | "actions">> & {
    comments?: CommentsState;
    client?: CommentsClient;
    subject?: CommentSubject;
    user?: CommentUser;
    actions?: Snippet<[CommentThreadSlotScope]>;
    replyAttachments?: CommentThreadProps["replyAttachments"];
    messageStatus?: CommentThreadProps["status"];
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import type { CommentStatus, CommentThread as CommentThreadModel } from "@vite-hub/comments/client";
  import {
    commentPanelEmpty,
    commentPanelFocusTarget,
    commentPanelGroups,
    commentPanelRowIndex,
    commentPanelRows,
    commentThreadKey,
    createCommentAttachments,
    createCommentPanelSend,
    isCommentPanelArrow,
    selectComment,
    shakeDirtyComposers,
    toggledCommentSources,
  } from "@vite-hub/ui/comments/core";
  import type { CommentSelection } from "@vite-hub/ui/comments/core";
  import { tick, untrack } from "svelte";
  import { RollNumber } from "../../motion/svelte/index.ts";
  import { rowSlotScope } from "../row.ts";
  import { commentTitle, deliveryAttributes } from "../status.ts";
  import CommentButton from "./CommentButton.svelte";
  import CommentComposer from "./CommentComposer.svelte";
  import CommentRow from "./CommentRow.svelte";
  import CommentThread from "./CommentThread.svelte";
  import { provideComments, useComments, useOptionalComments } from "./comments.svelte.ts";
  import { onChange } from "./reactive.svelte.ts";

  const none: never[] = [];

  let {
    comments: given, client, subject: ownSubject, user: ownUser, variant = "docked", thread: threadProp = $bindable(), status: statusProp = $bindable(), title = "Comments", heading = true,
    composer = true, readOnly = false, upload, queueFiles = false, accept, attachmentUrl, allowEmpty = false, people = none, can, group, inline = false, unnumbered = false, sources,
    activeSources: activeProp = $bindable(), defaultActiveSources, onThreadChange, onStatusChange, onActiveSourcesChange, onSelect,
    row: rowSlot, preview, "group-header": groupHeader, "list-actions": listActions, body: bodySlot, replyAttachments, footer, messageStatus, extra, actions, anchor, after,
    "mention-item": mentionItem, "mention-empty": mentionEmpty,
  }: CommentPanelProps = $props();

  const comments = untrack(() => {
    const found = given ?? useOptionalComments();
    if (found) return found;
    function currentSubject() {
      if (!ownSubject) throw new Error("CommentPanel needs a comments state: put it inside CommentLayer, pass `comments`, or pass a `subject`.");
      return ownSubject;
    }
    currentSubject();
    return useComments({
      client,
      hotkey: false,
      get subject() { return currentSubject(); },
      get user() { return ownUser; },
    });
  });
  provideComments(comments);

  let root = $state<HTMLElement | null>(null);
  let localThread = $state<string | null>(null);
  let localStatus = $state<CommentStatus>("open");
  let localSources = $state(untrack(() => defaultActiveSources));
  const threadId = $derived(threadProp === undefined ? localThread : threadProp);
  const status = $derived(statusProp ?? localStatus);
  const activeSources = $derived(activeProp ?? localSources ?? sources?.map((source) => source.id) ?? none);
  let selection: CommentSelection = { id: null, thread: undefined };
  const opened = $derived.by(() => {
    selection = selectComment(comments.threads, threadId, selection);
    return selection.thread;
  });
  const pinned = $derived(inline ? opened : undefined);
  const rows = $derived(commentPanelRows(comments.threads, { pinned: pinned?.id, scope: comments.scope, status, subject: comments.subject }));
  const single = $derived(inline ? undefined : opened);
  const groups = $derived(commentPanelGroups(rows, group));

  let body = $state("");
  let mentions = $state<string[]>([]);
  let files = $state<File[]>([]);
  let busy = $state(false);
  let failure = $state<string>();

  const attachments = createCommentAttachments({
    outboxEnabled: () => comments.outbox.enabled,
    queueFiles: () => queueFiles,
    supportsAttachments: () => comments.client.transport.supportsAttachments,
    upload: () => upload,
  });
  const attachmentsOn = $derived(attachments.enabled());
  const sender = createCommentPanelSend({
    attachments,
    busy: () => busy,
    create: (input) => comments.create(input),
    draft: () => ({ body, files, mentions }),
    setBusy: (value) => (busy = value),
    setDraft: (draft) => {
      body = draft.body;
      mentions = draft.mentions;
      files = draft.files;
    },
    setFailure: (value) => (failure = value),
  });

  const subjectKey = $derived(`${comments.subject.kind}\u0000${comments.subject.id}`);
  onChange(() => subjectKey, sender.reset);

  $effect(() => {
    const id = opened?.id;
    return id ? untrack(() => comments.retainMark(id)) : undefined;
  });

  let shownOpened: CommentThreadModel | undefined = untrack(() => opened);
  $effect.pre(() => {
    const current = opened;
    untrack(() => {
      const previous = shownOpened;
      shownOpened = current;
      if (previous === current) return;
      if (current && current.id !== threadId) setThread(current.id);
      if (inline && !current && previous && threadId === previous.id) {
        const focused = root?.querySelector("[data-slot='comment-thread']")?.contains(document.activeElement) === true;
        close(previous.id, focused);
      }
    });
  });

  function setThread(id: string | null) {
    localThread = id;
    threadProp = id;
    onThreadChange?.(id);
  }
  function expandedHasDraft() {
    const expanded = inline ? root?.querySelector<HTMLElement>("[data-slot='comment-thread']") : null;
    return expanded ? shakeDirtyComposers(expanded) : false;
  }
  function setStatus(value: CommentStatus) {
    if (inline && opened && opened.status !== value) {
      if (expandedHasDraft()) return;
      setThread(null);
    }
    localStatus = value;
    statusProp = value;
    onStatusChange?.(value);
  }
  function toggleSource(id: string) {
    if (expandedHasDraft()) return;
    const next = toggledCommentSources(sources, activeSources, id);
    localSources = next;
    activeProp = next;
    onActiveSourcesChange?.(next);
  }
  function select(thread: CommentThreadModel) {
    if (expandedHasDraft()) return;
    onSelect?.(thread);
    setThread(thread.id);
    void tick().then(() => root?.querySelector<HTMLElement>("[data-slot='comment-thread']")?.focus());
  }
  const indexOf = (id: string | undefined) => commentPanelRowIndex(root, id);
  function close(id = opened?.id, focus = true, at = indexOf(id)) {
    if (threadId !== null) setThread(null);
    if (focus) void tick().then(() => commentPanelFocusTarget(root, id, at)?.focus());
  }
  function arrow(event: KeyboardEvent, value: CommentStatus) {
    if (!isCommentPanelArrow(event.key) || !(event.currentTarget instanceof HTMLElement)) return;
    event.preventDefault();
    const radios = event.currentTarget.closest("[role=radiogroup]");
    setStatus(value === "open" ? "resolved" : "open");
    void tick().then(() => radios?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus());
  }
  const empty = $derived(commentPanelEmpty({ failed: comments.status === "error", loading: comments.status === "loading" && comments.threads.length === 0, status }));
</script>

{#snippet threadView(thread: CommentThreadModel)}
  {#key commentThreadKey(thread)}
    <CommentThread
      {accept}
      {attachmentUrl}
      attachments={attachmentsOn}
      {can}
      detached={comments.positions.get(thread.id)?.detached === true}
      dismissible={false}
      navigation={inline ? "close" : "back"}
      onClose={() => close()}
      onDelete={async (messageId) => {
        const at = indexOf(thread.id);
        if (!(await comments.remove(thread.id, messageId)) && threadId === thread.id) close(thread.id, true, at);
      }}
      onEdit={(messageId, text, ids) => comments.edit(thread.id, messageId, text, ids)}
      onReopen={() => comments.reopen(thread.id)}
      onReply={async (text, ids, list) => {
        const prepared = await attachments.prepare(list);
        return comments.reply(thread.id, text, ids, prepared.attachments, prepared.files);
      }}
      onResolve={() => comments.resolve(thread.id)}
      {people}
      {readOnly}
      {thread}
      user={comments.user}
      body={bodySlot}
      {replyAttachments}
      {footer}
      status={messageStatus}
      {extra}
      {actions}
      {anchor}
      {after}
      mention-item={mentionItem}
      mention-empty={mentionEmpty}
    />
  {/key}
{/snippet}

{#snippet items(threads: CommentThreadModel[], label: string)}
  <ol aria-label={label} data-slot="comment-panel-items">
    {#each threads as thread (commentThreadKey(thread))}
      {#snippet threadPreview()}{@render preview?.(rowSlotScope(thread))}{/snippet}
      <li data-thread-id={inline ? thread.id : undefined}>
        {#if pinned?.id === thread.id}
          {@render threadView(thread)}
        {:else}
          <button
            aria-expanded={inline ? "false" : undefined}
            data-focus-inset=""
            data-slot="comment-panel-item"
            data-status={thread.status}
            {...deliveryAttributes(thread.delivery)}
            data-thread-id={thread.id}
            onclick={() => select(thread)}
            type="button"
          >
            {#if rowSlot}{@render rowSlot(rowSlotScope(thread))}{:else}
              <CommentRow detached={comments.positions.get(thread.id)?.detached === true} preview={preview ? threadPreview : undefined} site={comments.scope === "site"} {thread} {unnumbered} />
            {/if}
          </button>
        {/if}
      </li>
    {/each}
  </ol>
{/snippet}

{#snippet filter(value: CommentStatus, label: string, count: number)}
  <CommentButton
    aria-checked={status === value}
    color="neutral"
    data-slot="comment-panel-filter"
    data-state={status === value ? "on" : "off"}
    onclick={() => setStatus(value)}
    onkeydown={(event) => arrow(event, value)}
    role="radio"
    size="xs"
    tabindex={status === value ? 0 : -1}
    variant={status === value ? "soft" : "ghost"}
  >
    {`${label} `}<RollNumber value={count} />
  </CommentButton>
{/snippet}

<section
  aria-label={single ? commentTitle(single) : title}
  data-comments-ui=""
  data-slot="comment-panel"
  data-variant={variant}
  data-view={single ? "thread" : "list"}
  bind:this={root}
>
  {#if single}
    {@render threadView(single)}
  {:else}
    <header data-slot="comment-panel-header">
      {#if heading}<h2 data-slot="comment-panel-title">{title}</h2>{/if}
      <div aria-label="Filter comments" data-slot="comment-panel-filters" role="radiogroup">
        {@render filter("open", "Open", comments.counts.open)}
        {@render filter("resolved", "Resolved", comments.counts.resolved)}
      </div>
      {#if sources?.length}
        <div aria-label="Sources" data-slot="comment-panel-sources" role="group">
          {#each sources as source (source.id)}
            <CommentButton
              aria-pressed={activeSources.includes(source.id)}
              color="neutral"
              data-slot="comment-panel-source"
              icon={typeof source.icon === "string" ? source.icon : undefined}
              onclick={() => toggleSource(source.id)}
              size="xs"
              variant={activeSources.includes(source.id) ? "soft" : "ghost"}
            >
              {#if source.icon && typeof source.icon !== "string"}<source.icon aria-hidden="true" data-slot="icon" />{/if}
              <span>{source.label}</span>
            </CommentButton>
          {/each}
        </div>
      {/if}
      {#if listActions}<div data-slot="comment-panel-actions">{@render listActions()}</div>{/if}
    </header>
    {#if rows.length === 0}
      <p data-slot="comment-panel-empty" role="status">{empty}</p>
    {:else if group || groups.some((entry) => entry.label !== undefined)}
      <div data-slot="comment-panel-groups">
        {#each groups as entry (entry.label ?? "")}
          {#if entry.label === undefined}
            {@render items(entry.threads, title)}
          {:else}
            <section aria-label={entry.label} data-slot="comment-panel-group">
              <h3 data-slot="comment-panel-group-header">{#if groupHeader}{@render groupHeader({ group: entry.label, threads: entry.threads })}{:else}{entry.label}{/if}</h3>
              {@render items(entry.threads, entry.label)}
            </section>
          {/if}
        {/each}
      </div>
    {:else}
      {@render items(rows, title)}
    {/if}
    {#if !readOnly && composer}
      <div data-slot="comment-panel-composer">
        <CommentComposer
          {accept}
          {allowEmpty}
          attachments={attachmentsOn}
          autofocus={false}
          {busy}
          error={failure}
          bind:files
          guard={false}
          layout="row"
          bind:mentions
          bind:value={body}
          onSubmit={(submit) => void sender.send(submit)}
          {people}
          placeholder="Comment on this page"
          user={comments.user}
          {extra}
          mention-item={mentionItem}
          mention-empty={mentionEmpty}
        />
      </div>
    {/if}
  {/if}
</section>
