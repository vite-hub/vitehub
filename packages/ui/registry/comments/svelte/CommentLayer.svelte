<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { LayerOptions } from "../layer-view.ts";
  import type { CommentsState } from "./comments.svelte.ts";
  import type { CommentThreadProps } from "./CommentThread.svelte";

  export interface CommentLayerProps extends LayerOptions, Pick<CommentThreadProps, "actions" | "status"> {
    comments?: CommentsState;
    children?: Snippet<[{ comments: CommentsState }]>;
  }
</script>

<script lang="ts">
  import { commentThreadKey, layerPointStyle, missingCommentLayerSubject, pinShape } from "@vite-hub/ui/comments/core";
  import { setContext, untrack } from "svelte";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import { createLayerView, layerRoot } from "../layer-view.ts";
  import { deliveryAttributes } from "../status.ts";
  import CommentCard from "./CommentCard.svelte";
  import CommentCardComposer from "./CommentCardComposer.svelte";
  import CommentComposer from "./CommentComposer.svelte";
  import CommentList from "./CommentList.svelte";
  import CommentPin from "./CommentPin.svelte";
  import CommentRow from "./CommentRow.svelte";
  import CommentThread from "./CommentThread.svelte";
  import CommentToolbar from "./CommentToolbar.svelte";
  import CommentTrigger from "./CommentTrigger.svelte";
  import { provideComments, useComments } from "./comments.svelte.ts";
  import { threadPortals, type ThreadPortal } from "./portals.ts";
  import { styleText } from "./style.ts";

  let props: CommentLayerProps = $props();
  let root = $state<HTMLDivElement>();
  const comments = provideComments(untrack(() => props.comments ?? useComments({
    client: props.client,
    get subject() {
      if (!props.subject) throw missingCommentLayerSubject();
      return props.subject;
    },
    get hotkey() { return props.hotkey ?? "c"; },
    get user() { return props.user; },
    get subjectUrl() { return props.subjectUrl; },
    get uiRoot() { return layerRoot(root); },
  })));
  const portals = new Set<ThreadPortal>();
  setContext(threadPortals, portals);
  let revision = $state(0);
  let updates = 0;
  const layer = createLayerView({
    state: () => comments, props: () => props, root: () => root, update: () => { revision = ++updates; },
    portals: () => [...portals].map(portal => portal()),
  });
  const view = $derived.by(() => {
    void revision;
    return layer.view();
  });
  const page = $derived(view.page);
  const drawing = $derived(view.drawing);
  $effect(() => props.readOnly ? untrack(() => comments.suspendCommenting()) : undefined);
  $effect(() => untrack(layer.connect));
  $effect(() => {
    const current = view;
    untrack(() => layer.sync(current));
  });
</script>

<div bind:this={root} data-active={view.active ? "true" : undefined} data-comments-ui="" data-slot="comment-layer">
  {#if view.active}
    <!-- svelte-ignore a11y_no_static_element_interactions (The overlay only tracks pointer gestures. The page composer handles keyboard input.) -->
    <div data-slot="comment-layer-overlay" onpointercancel={layer.gesture.cancel} onpointerdown={layer.gesture.press} onpointermove={layer.gesture.move} onpointerup={layer.gesture.release}>
      {#if drawing}
        <div data-slot="comment-layer-area" style:left={`${drawing.left}px`} style:top={`${drawing.top}px`} style:width={`${drawing.width}px`} style:height={`${drawing.height}px`}>
          {#each ["top-left", "top-right", "bottom-left", "bottom-right"] as corner (corner)}
            <span data-corner={corner} data-slot="comment-layer-area-handle"></span>
          {/each}
          <span data-slot="comment-layer-area-size">{`${Math.round(drawing.width)} × ${Math.round(drawing.height)}`}</span>
        </div>
      {/if}
    </div>
  {/if}
  {#each view.pins as item (item.key)}
    <div data-kind={item.thread.anchor.kind} data-leaving={item.leaving ? "true" : undefined} data-slot="comment-layer-item" inert={item.leaving} style={styleText(layerPointStyle(item.spot))}>
      <CommentPin {...item.pin} />
      {#if item.preview}
        <CommentCard anchor={item.preview} data-preview="true" kind="thread" role="presentation">
          <CommentThread preview size={props.size ?? "sm"} thread={item.thread} status={props.status} />
        </CommentCard>
      {/if}
    </div>
  {/each}
  {#if view.draft && view.point}
    <div data-draft="true" data-kind={view.draft.anchor.kind} data-slot="comment-layer-item" style={styleText(layerPointStyle(view.point))}>
      <CommentPin author={comments.user} data-shape={pinShape(view.draft.anchor.kind)} draft />
      <div {...view.draftColumn} style={styleText(view.draftColumn?.style)}>
        <CommentCard anchor={view.draftAnchor} kind="composer"><CommentCardComposer {...layer.composer(view.draft, false)} /></CommentCard>
      </div>
    </div>
  {/if}
  {#if view.opened}
    <div data-slot="comment-layer-item" {...view.openedColumn} style={styleText(view.openedColumn?.style)}>
      <CommentCard anchor={view.threadAnchor} data-floating={view.floating ? "true" : undefined} kind="thread" role="presentation">
        {#key commentThreadKey(view.opened)}
          <CommentThread {...layer.threadProps(view.opened)} actions={props.actions} status={props.status} />
        {/key}
      </CommentCard>
    </div>
  {/if}
  <div data-slot="comment-page-island" data-state={page.status}>
    {#if page.status !== "none"}
      <div data-motion-appear={page.appear ? "" : undefined} data-open={page.isOpen ? "" : undefined} data-side="bottom" data-slot="comment-page-island-card">
        {#if page.status !== "compose"}
          {#snippet faces()}<span data-slot="comment-page-island-faces"><AvatarStack aria-hidden="true" max={null} people={page.people} size="sm" /></span>{/snippet}
          <CommentTrigger aria-expanded={page.isOpen} aria-label={page.name} data-motion-press="" data-slot="comment-page-island-trigger" onclick={layer.press} icon={page.count ? faces : undefined}>
            <span data-slot="comment-page-island-label"></span>
          </CommentTrigger>
        {/if}
        {#if page.isOpen}
          <div data-slot="comment-page-island-content">
            {#if page.opened}
              {#key commentThreadKey(page.opened)}
                <CommentThread {...layer.threadProps(page.opened, true)} actions={props.actions} status={props.status} />
              {/key}
            {:else}
              {#if page.status !== "compose" && page.listed.length}
                <ul data-slot="comment-page-island-items">
                  {#each page.listed as thread (thread.id)}
                    <li><button data-focus-inset="" data-slot="comment-page-island-item" data-status={thread.status} data-thread-id={thread.id} onclick={() => comments.open(thread)} type="button"><CommentRow {thread} /></button></li>
                  {/each}
                </ul>
              {/if}
              {#if page.mayComment}
                <div data-draft="true" data-slot="comment-page-island-composer"><CommentComposer {...layer.composer(page.draft, true)} frame="none" layout="row" /></div>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
  {#if view.cards}
    <div data-slot="comment-margin">
      {#each view.cards as card (card.thread.id)}
        <button aria-label={card.label} data-margin-key={card.thread.id} data-slot="comment-margin-card" data-status={card.thread.status} {...deliveryAttributes(card.thread.delivery)}
          onclick={() => comments.open(card.thread)} onpointerenter={card.enter} onpointerleave={card.leave} style:top={card.top} type="button"><CommentRow thread={card.thread} /></button>
      {/each}
    </div>
  {/if}
  {#if props.children}
    {@render props.children({ comments })}
  {:else}
    <CommentToolbar {comments} pageComposerOnEntry people={props.people} />
    {#if comments.listOpen}<CommentList {comments} navigate={props.navigate} />{/if}
  {/if}
</div>
