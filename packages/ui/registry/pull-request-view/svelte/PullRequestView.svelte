<script lang="ts">
  import "../../core/vitehub.css";
  import "../pull-request-view.css";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Check from "@lucide/svelte/icons/check";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import CircleMinus from "@lucide/svelte/icons/circle-minus";
  import CircleX from "@lucide/svelte/icons/circle-x";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import FileDiff from "@lucide/svelte/icons/file-diff";
  import GitMerge from "@lucide/svelte/icons/git-merge";
  import GitPullRequest from "@lucide/svelte/icons/git-pull-request";
  import GitPullRequestClosed from "@lucide/svelte/icons/git-pull-request-closed";
  import GitPullRequestDraft from "@lucide/svelte/icons/git-pull-request-draft";
  import MessageSquare from "@lucide/svelte/icons/message-square";
  import Tag from "@lucide/svelte/icons/tag";
  import Users from "@lucide/svelte/icons/users";
  import { untrack } from "svelte";
  import type { Component } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Avatar } from "../../avatar/svelte/index.ts";
  import { initials } from "../../avatar-stack/initials.ts";
  import { Badge } from "../../badge/svelte/index.ts";
  import { Button } from "../../button/svelte/index.ts";
  import { RelativeTime } from "../../relative-time/svelte/index.ts";
  import { Skeleton } from "../../skeleton/svelte/index.ts";
  import { Textarea } from "../../textarea/svelte/index.ts";
  import { checkState, checksSummary, mergeLabel, pullNumber, pullRepo, pullState, reviewLabel } from "../core.ts";
  import type { PullRequestViewStateKey } from "../core.ts";
  import type { PullRequestViewCheckState, PullRequestViewEmits, PullRequestViewProps, PullRequestViewReviewEvent, PullRequestViewSlots } from "../types.ts";

  let {
    pull,
    checks,
    mergeState,
    maxChecks = 5,
    loading,
    canReview,
    busy,
    pending = 0,
    summary = $bindable(),
    summaryMode = "local",
    defaultSummary = "",
    reviewLabel: reviewTitle = "Your review",
    summaryLabel = "Review summary",
    summaryPlaceholder = "Add a summary (optional)",
    approveLabel = "Approve",
    requestChangesLabel = "Request changes",
    commentLabel = "Comment",
    onSummaryChange,
    onSubmit,
    onOpen,
    "review-note": reviewNote,
    before,
    description,
    children,
    ...rest
  }: SvelteProps<PullRequestViewProps, PullRequestViewEmits, PullRequestViewSlots> & { summaryMode?: "local" | "bound" | "controlled" } & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const stateIcons: Record<PullRequestViewStateKey, Component> = {
    draft: GitPullRequestDraft,
    open: GitPullRequest,
    merged: GitMerge,
    closed: GitPullRequestClosed,
  };
  const checkIcons: Record<PullRequestViewCheckState, Component> = {
    success: CircleCheck,
    failure: CircleX,
    pending: CircleDot,
    neutral: CircleMinus,
    unknown: CircleDashed,
  };

  const titleId = $props.id();
  const reviewId = `${titleId}-review`;
  const checksId = `${titleId}-checks`;

  let local = $state(untrack(() => defaultSummary));
  const text = $derived(summary ?? local);
  const body = $derived(text.trim());
  const needsText = $derived(!body && !pending);

  function change(value: string) {
    if (summaryMode === "bound") summary = value;
    else if (summaryMode === "local") local = value;
    onSummaryChange?.(value);
  }

  function send(event: PullRequestViewReviewEvent) {
    onSubmit?.({ event, body });
    if (summaryMode === "local") local = "";
  }

  const badge = $derived.by(() => {
    const view = pullState(pull);
    return view && { ...view, Icon: stateIcons[view.key] };
  });
  const repo = $derived(pull && pullRepo(pull));
  const number = $derived(pull && pullNumber(pull));
  const files = $derived(pull?.stats?.changedFileCount);
  const merge = $derived(mergeState && mergeLabel(mergeState));
  const overall = $derived.by(() => {
    const summary = checksSummary(pull, checks);
    return summary && { ...summary, Icon: checkIcons[summary.state] };
  });

  let checksOpen = $state(false);
  let allChecks = $state(false);
  const shownChecks = $derived((allChecks ? checks ?? [] : (checks ?? []).slice(0, maxChecks)).map((check) => {
    const { key, label } = checkState(check.state);
    return { check, label, Icon: checkIcons[key] };
  }));
  const hiddenChecks = $derived((checks?.length ?? 0) - maxChecks);
</script>

<section {...rest} data-slot="pull-request-view" data-loading={loading ? "" : undefined} aria-busy={loading ? "true" : undefined} aria-labelledby={pull && !loading ? titleId : undefined}>
  {#if canReview}
    <form data-slot="pull-request-view-review" aria-labelledby={reviewId} onsubmit={(event) => event.preventDefault()}>
      <p data-slot="pull-request-view-review-head">
        <strong id={reviewId}>{reviewTitle}</strong>
        {@render reviewNote?.()}
      </p>
      <div data-slot="pull-request-view-summary">
        <Textarea bind:value={() => text, change} rows={1} aria-label={summaryLabel} placeholder={summaryPlaceholder} disabled={busy} />
      </div>
      <div data-slot="pull-request-view-actions">
        <Button size="sm" disabled={busy || needsText} onclick={() => send("comment")}>
          {#snippet icon()}<MessageSquare aria-hidden="true" />{/snippet}{commentLabel}</Button>
        <Button size="sm" disabled={busy || needsText} onclick={() => send("request_changes")}>
          {#snippet icon()}<CircleX aria-hidden="true" />{/snippet}{requestChangesLabel}</Button>
        <Button size="sm" variant="solid" disabled={busy} onclick={() => send("approve")}>
          {#snippet icon()}<Check aria-hidden="true" />{/snippet}{approveLabel}</Button>
      </div>
    </form>
  {/if}

  <div data-slot="pull-request-view-body">
    {@render before?.()}

    {#if loading}
      <div data-slot="pull-request-view-skeleton">
        {#each [1, 2, 3, 4, 5] as line (line)}<Skeleton />{/each}
      </div>
    {:else if pull}
      <header data-slot="pull-request-view-head">
        <div data-slot="pull-request-view-top">
          {#if repo}<span data-slot="pull-request-view-repo">{repo}</span>{/if}
          {#if pull.url}
            <a data-slot="pull-request-view-number" href={pull.url} target="_blank" rel="noopener" aria-label="Open pull request #{number} in a new tab">#{number}<ExternalLink aria-hidden="true" /></a>
          {:else}
            <span data-slot="pull-request-view-number">#{number}</span>
          {/if}
          {#if badge}
            <span data-slot="pull-request-view-state">
              <Badge size="sm" tone={badge.tone}>
                {#snippet icon()}<badge.Icon aria-hidden="true" />{/snippet}{badge.label}</Badge>
            </span>
          {/if}
        </div>
        <h2 id={titleId} data-slot="pull-request-view-title">{pull.title}</h2>
        {#if pull.author}
          <div data-slot="pull-request-view-author">
            <Avatar size="xs" src={pull.author.avatarUrl} fallback={initials(pull.author.name ?? pull.author.login)} aria-hidden="true" />
            <span data-slot="pull-request-view-author-name">{pull.author.name ?? pull.author.login}</span>
            {#if pull.updatedAt}<span data-slot="pull-request-view-updated">updated <RelativeTime at={pull.updatedAt} /></span>{/if}
          </div>
        {/if}
        {#if pull.branches || files !== undefined}
          <div data-slot="pull-request-view-refs">
            {#if pull.branches}
              <span data-slot="pull-request-view-branches" role="group" aria-label="{pull.branches.head.ref} into {pull.branches.base.ref}">
                <span data-slot="pull-request-view-branch">{pull.branches.base.ref}</span>
                <ArrowLeft aria-hidden="true" />
                <span data-slot="pull-request-view-branch">{pull.branches.head.ref}</span>
              </span>
            {/if}
            {#if files !== undefined}
              <button type="button" data-slot="pull-request-view-stats" title="Open the diff" onclick={() => onOpen?.({ target: "diff" })}>
                <FileDiff aria-hidden="true" />
                <span>{files} {files === 1 ? "file" : "files"}</span>
                {#if pull.stats?.additions !== undefined}<span data-slot="pull-request-view-additions">+{pull.stats.additions}</span>{/if}
                {#if pull.stats?.deletions !== undefined}<span data-slot="pull-request-view-deletions">−{pull.stats.deletions}</span>{/if}
              </button>
            {/if}
          </div>
        {/if}
      </header>

      {#if overall}
        <div data-slot="pull-request-view-checks" data-checks={overall.state}>
          {#if checks?.length}
            <button type="button" data-slot="pull-request-view-checks-toggle" aria-expanded={checksOpen ? "true" : "false"} aria-controls={checksId} onclick={() => (checksOpen = !checksOpen)}>
              <overall.Icon data-slot="pull-request-view-check-icon" data-check={overall.state} aria-hidden="true" />
              <span>{overall.label}</span>
              <ChevronRight data-slot="pull-request-view-checks-chevron" aria-hidden="true" />
            </button>
          {:else}
            <svelte:element this={overall.url ? "a" : "span"} data-slot="pull-request-view-checks-summary" href={overall.url} target={overall.url ? "_blank" : undefined} rel={overall.url ? "noopener" : undefined}>
              <overall.Icon data-slot="pull-request-view-check-icon" data-check={overall.state} aria-hidden="true" />
              <span>{overall.label}</span>
            </svelte:element>
          {/if}
          {#if checks?.length}
            <div id={checksId} data-slot="pull-request-view-checks-list" hidden={!checksOpen}>
              {#if checksOpen}
                <ul>
                  {#each shownChecks as { check, label, Icon }, index (`${index}:${check.name}`)}
                    <li data-slot="pull-request-view-check">
                      <Icon data-slot="pull-request-view-check-icon" data-check={check.state} aria-hidden="true" />
                      {#if check.url}
                        <a data-slot="pull-request-view-check-name" href={check.url} target="_blank" rel="noopener">{check.name}</a>
                      {:else}
                        <span data-slot="pull-request-view-check-name">{check.name}</span>
                      {/if}
                      <span data-slot="pull-request-view-check-state">{label}</span>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if checksOpen && hiddenChecks > 0}
                <button type="button" data-slot="pull-request-view-checks-more" onclick={() => (allChecks = !allChecks)}>
                  {allChecks ? "Show fewer" : `Show ${hiddenChecks} more`}
                </button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      {#if description}
        <div data-slot="pull-request-view-description">{@render description()}</div>
      {/if}

      {#if pull.reviewers?.length || pull.labels?.length || merge}
        <dl data-slot="pull-request-view-meta">
          {#if pull.reviewers?.length}
            <div data-slot="pull-request-view-reviewers">
              <dt><Users aria-hidden="true" />Reviewers</dt>
              <dd>
                <ul>
                  {#each pull.reviewers as reviewer (reviewer.actor.login)}
                    <li data-slot="pull-request-view-reviewer" data-review={reviewer.state}>
                      <Avatar size="xs" src={reviewer.actor.avatarUrl} fallback={initials(reviewer.actor.name ?? reviewer.actor.login)} aria-hidden="true" />
                      <span data-slot="pull-request-view-reviewer-name">{reviewer.actor.name ?? reviewer.actor.login}</span>
                      {#if reviewLabel(reviewer.state)}<span data-slot="pull-request-view-reviewer-state">{reviewLabel(reviewer.state)}</span>{/if}
                    </li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
          {#if pull.labels?.length}
            <div data-slot="pull-request-view-labels">
              <dt><Tag aria-hidden="true" />Labels</dt>
              <dd>
                <ul>
                  {#each pull.labels as label (label.name)}
                    <li data-slot="pull-request-view-label" title={label.description} style:--vh-label-color={label.colour ? `#${label.colour}` : undefined}>{label.name}</li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
          {#if merge}
            <div data-slot="pull-request-view-merge" data-merge={mergeState}>
              <dt><GitMerge aria-hidden="true" />Merge</dt>
              <dd>{merge}</dd>
            </div>
          {/if}
        </dl>
      {/if}
    {/if}

    {@render children?.()}
  </div>
</section>
