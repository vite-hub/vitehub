<script module lang="ts">
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentCardComposerEmits, CommentCardComposerProps as CommentCardComposerContract, CommentComposerSlots } from "../types.ts";

  export type CommentCardComposerProps = SvelteProps<CommentCardComposerContract, CommentCardComposerEmits, CommentComposerSlots>;
</script>

<script lang="ts">
  import { commentCardComposerView } from "@vite-hub/ui/comments/core";
  import { untrack } from "svelte";
  import CommentComposer from "./CommentComposer.svelte";

  const none: never[] = [];

  let {
    value = $bindable(), defaultValue = "", mentions = $bindable(), defaultMentions = none, files = $bindable(), defaultFiles = none, user, people, users, accept, attachments,
    autofocus = false, guard = false, size = "sm", busy = false, error, context, extra, actions, "mention-item": mentionItem, "mention-empty": mentionEmpty,
    onValueChange, onMentionsChange, onFilesChange, onSubmit, onCancel,
  }: CommentCardComposerProps = $props();

  let localBody = $state(untrack(() => defaultValue));
  let localMentions = $state(untrack(() => defaultMentions));
  let localFiles = $state(untrack(() => defaultFiles));
  let failure = $state<string>();
  const body = $derived(value ?? localBody);
  const ids = $derived(mentions ?? localMentions);
  const list = $derived(files ?? localFiles);
  const view = $derived(commentCardComposerView(context, list.length));

  export function fail(reason?: string, text?: string) {
    if (text && !body) setBody(text);
    failure = reason ?? "Couldn't send. Try again.";
  }

  function setBody(next: string) {
    localBody = next;
    value = next;
    onValueChange?.(next);
  }
</script>

<div data-slot="comment-card-composer" data-comment-editor="" data-expanded={view.expanded ? "" : undefined}>
  <CommentComposer
    {accept}
    allowEmpty
    {attachments}
    {autofocus}
    {busy}
    error={failure ?? error}
    files={list}
    frame="none"
    {guard}
    layout="row"
    mentions={ids}
    value={body}
    {people}
    placeholder={view.placeholder}
    {size}
    {user}
    {users}
    {extra}
    {actions}
    mention-item={mentionItem}
    mention-empty={mentionEmpty}
    onCancel={() => onCancel?.()}
    onSubmit={(sent) => onSubmit?.(sent)}
    onFilesChange={(next) => {
      localFiles = next;
      files = next;
      onFilesChange?.(next);
    }}
    onMentionsChange={(next) => {
      localMentions = next;
      mentions = next;
      onMentionsChange?.(next);
    }}
    onValueChange={(next) => {
      failure = undefined;
      setBody(next);
    }}
  />
</div>
