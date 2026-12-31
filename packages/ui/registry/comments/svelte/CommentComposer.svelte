<script module lang="ts">
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentComposerEmits, CommentComposerProps as CommentComposerContract, CommentComposerSlots } from "../types.ts";

  export type CommentComposerProps = SvelteProps<CommentComposerContract, CommentComposerEmits, CommentComposerSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { commentComposerLabels, commentComposerPlaceholders, commentComposerSendLabels, commentIcons, createCommentComposerCore, mentionName } from "@vite-hub/ui/comments/core";
  import type { CommentComposerView, CommentStackImage } from "@vite-hub/ui/comments/core";
  import { tick, untrack } from "svelte";
  import type { Attachment as AttachmentFn } from "svelte/attachments";
  import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "../../attachment/svelte/index.ts";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import { PromptInput, PromptInputAttach, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../../prompt-input/svelte/index.ts";
  import { displayName, toPerson } from "../person.ts";
  import CommentButton from "./CommentButton.svelte";
  import CommentIcon from "./CommentIcon.svelte";
  import CommentImageStack from "./CommentImageStack.svelte";
  import { onChange } from "./reactive.svelte.ts";
  import { useOptionalComments } from "./comments.svelte.ts";

  const none: never[] = [];

  let {
    value = $bindable(), initialMentionNames, mentions = $bindable(), files = $bindable(), user, variant = "comment", placeholder, label, maxlength, attachLabel, submitLabel, submitTitle,
    bubbleEscape = false, busy = false, error, autofocus = true, guard = true, people = none, participants = none, users, attachments = true, accept, allowEmpty,
    layout = "box", size = "md", frame = "field", extra, actions, previewImage, "mention-item": mentionItem, "mention-empty": mentionEmpty, onValueChange, onMentionsChange, onFilesChange, onSubmit, onCancel,
  }: CommentComposerProps = $props();

  const comments = useOptionalComments();
  const id = $props.id();
  let root: HTMLElement | null = null;
  const text = $derived(value ?? "");
  const ids = $derived(mentions ?? (none as string[]));
  const picked = new Map(Object.entries(untrack(() => initialMentionNames) ?? {}));
  const view = $state<CommentComposerView>({ dragging: false, escaped: false, hint: undefined, localFiles: [], menu: null, multiline: false, pastedReply: undefined, shaking: null });

  const core = createCommentComposerCore({
    accept: () => accept,
    allowEmpty: () => allowEmpty,
    attachments: () => attachments,
    bubbleEscape: () => bubbleEscape,
    busy: () => busy,
    cancel: () => onCancel?.(),
    files: () => files,
    guard: () => guard,
    layout: () => layout,
    mentions: () => ids,
    menuId: id,
    personOf: (person) => [...people, ...(comments?.people ?? none)].find((entry) => entry.id === person),
    participants: () => participants,
    picked,
    root: () => root,
    search: () => {
      if (users) return users;
      if (comments) return comments.users;
      return people.length > 0 ? async () => people : undefined;
    },
    self: () => user?.id ?? comments?.user?.id,
    setFiles: (next) => {
      files = next;
      onFilesChange?.(next);
    },
    setMentions: (next) => {
      mentions = next;
      onMentionsChange?.(next);
    },
    setValue: setText,
    settled: tick,
    submit: (payload) => onSubmit?.(payload),
    value: () => text,
    variant: () => variant,
    view,
  });

  function setText(next: string) {
    value = next;
    onValueChange?.(next);
  }

  const shown = $derived(core.shownValue());
  const list = $derived(core.files());
  const fileParts = $derived(list.map(core.partOf));
  const removeFile = (index: number) => core.keepParts(fileParts.filter((_, at) => at !== index));
  const sorted = $derived.by(() => {
    const images: CommentStackImage[] = [];
    const others: Array<{ file: (typeof fileParts)[number]; index: number; key: string }> = [];
    const indices = new Map<string, number>();
    fileParts.forEach((file, index) => {
      const key = indices.has(file.url) ? `${file.url}#${index}` : file.url;
      indices.set(key, index);
      if (file.mediaType.startsWith("image/")) images.push({ key, name: file.filename ?? "Picture", url: file.url });
      else others.push({ file, index, key });
    });
    return { images, indices, others };
  });

  export function focus() {
    core.focus();
  }
  export function shake() {
    core.shake();
  }

  const connect: AttachmentFn<HTMLElement> = (element) => untrack(() => {
    root = element;
    const { on } = core;
    const listeners: Array<[string, (event: never) => void, boolean]> = [
      ["keydown", on.keydownCapture, true],
      ["keyup", on.select, true],
      ["click", on.select, true],
      ["select", on.select, true],
      ["paste", on.pasteCapture, true],
      ["paste", on.paste, false],
      ["dragover", on.dragover, false],
      ["dragleave", on.dragleave, false],
      ["drop", on.drop, false],
      ["change", on.changeCapture, true],
      ["input", on.inputCapture, true],
    ];
    for (const [type, handler, capture] of listeners) element.addEventListener(type, handler as EventListener, capture);
    const stop = core.connect();
    if (autofocus) core.focus();
    return () => {
      stop();
      for (const [type, handler, capture] of listeners) element.removeEventListener(type, handler as EventListener, capture);
      root = null;
    };
  });

  let previous = untrack(() => list);
  onChange(() => [text, list], () => core.sync.content());
  onChange(() => list, () => {
    core.sync.files(list, previous);
    previous = list;
  });
  onChange(() => [shown, layout, size], () => core.sync.lines());
  onChange(() => busy, () => core.sync.busy());

  const menu = $derived(view.menu);
</script>

{#snippet attach()}
  {#if core.attachmentsOn()}
    <PromptInputAttach disabled={busy} label={attachLabel} variant={layout === "row" ? "ghost" : "outline"}><CommentIcon name={commentIcons.plus} /></PromptInputAttach>
  {/if}
{/snippet}

{#snippet field()}
  <PromptInputTextarea {maxlength} />
{/snippet}

<div
  data-busy={busy ? "true" : undefined}
  data-dirty={core.hasContent() ? "true" : undefined}
  data-dragging={view.dragging ? "true" : undefined}
  data-frame={frame}
  data-layout={layout}
  data-multiline={view.multiline ? "true" : undefined}
  data-shake={view.shaking ?? undefined}
  data-size={size}
  data-slot="comment-composer"
  data-variant={variant}
  {@attach connect}
>
  <div data-slot="comment-composer-box">
    {#if extra}<div data-slot="comment-composer-extra">{@render extra()}</div>{/if}
    <PromptInput
      {accept}
      aria-label={label ?? commentComposerLabels[variant]}
      bind:files={() => fileParts, core.keepParts}
      filterFiles={(added) => {
        core.addFiles(added);
        return [];
      }}
      onSubmit={core.submit}
      placeholder={placeholder ?? commentComposerPlaceholders[variant]}
      readonly={busy}
      submitLabel={submitLabel ?? commentComposerSendLabels[variant]}
      bind:value={() => shown, setText}
    >
      {#if core.attachmentsOn()}
        <CommentImageStack
          disabled={busy}
          images={sorted.images}
          onRemove={(key) => {
            const index = sorted.indices.get(key);
            if (index !== undefined) removeFile(index);
          }}
          origin={core.takeOrigin}
          {previewImage}
        />
        {#if sorted.others.length > 0}
          <AttachmentGroup data-slot="prompt-input-attachments">
            {#each sorted.others as { file, index, key } (key)}
              <Attachment size="xs">
                <AttachmentMedia kind="icon"><CommentIcon name={commentIcons.file} /></AttachmentMedia>
                <AttachmentContent><AttachmentTitle>{file.filename ?? file.mediaType}</AttachmentTitle></AttachmentContent>
                <AttachmentActions>
                  <AttachmentAction disabled={busy} label={`Remove ${file.filename ?? "attachment"}`} onclick={() => removeFile(index)}>
                    <CommentIcon name={commentIcons.close} />
                  </AttachmentAction>
                </AttachmentActions>
              </Attachment>
            {/each}
          </AttachmentGroup>
        {/if}
      {/if}
      {#if layout === "box"}{@render field()}{/if}
      <PromptInputToolbar>
        {#if !view.multiline}{@render attach()}{/if}
        {#if layout === "row"}{@render field()}{/if}
        {#if view.multiline}{@render attach()}{/if}
        <PromptInputSubmit title={submitTitle}><CommentIcon name={commentIcons.arrowUp} /></PromptInputSubmit>
        {@render actions?.()}
      </PromptInputToolbar>
    </PromptInput>
    {#if menu && menu.items.length === 0}
      <div data-slot="comment-composer-mentions" data-state={menu.failed ? "error" : "empty"} popover="manual" role="status">
        <p data-slot="comment-composer-mention-empty">
          {#if mentionEmpty}{@render mentionEmpty({ failed: menu.failed, query: menu.query })}{:else if menu.failed}Couldn’t load people.{:else if menu.query}No matches. You can still send as text.{:else}No one here to mention yet.{/if}
        </p>
        {#if menu.failed}<CommentButton color="neutral" label="Retry" onclick={core.retryLookup} size="xs" type="button" variant="ghost" />{/if}
      </div>
    {:else if menu}
      <ul aria-label="People" data-slot="comment-composer-mentions" id={`${id}-list`} popover="manual" role="listbox">
        {#each menu.items as person, index (person.id)}
          <li
            aria-selected={index === menu.index}
            data-slot="comment-composer-mention"
            id={core.optionId(index)}
            onmousedown={(event) => {
              event.preventDefault();
              core.choose(person);
            }}
            role="option"
          >
            {#if mentionItem}{@render mentionItem({ active: index === menu.index, person })}{:else}
              <AvatarStack aria-hidden="true" people={[toPerson(person)]} size="sm" />
              <span data-slot="comment-composer-mention-label">
                <span data-slot="comment-composer-mention-name">{displayName(person)}</span>
                {#if mentionName(person, menu.items) !== displayName(person)}<span data-slot="comment-composer-mention-username">{`@${person.username}`}</span>{/if}
              </span>
              {#if person.kind === "agent"}<span data-slot="comment-composer-mention-kind">Agent</span>{/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if error ?? view.hint}<p data-slot="comment-composer-error" role="alert">{error ?? view.hint}</p>{/if}
    <p aria-live="polite" data-slot="comment-composer-status">{view.escaped ? "Press Esc again to discard." : ""}</p>
  </div>
</div>
