<script lang="ts">
  import "../../core/vitehub.css";
  import "../ticket-view.css";
  import Circle from "@lucide/svelte/icons/circle";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import GitPullRequest from "@lucide/svelte/icons/git-pull-request";
  import Signal from "@lucide/svelte/icons/signal";
  import Tag from "@lucide/svelte/icons/tag";
  import User from "@lucide/svelte/icons/user";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Avatar } from "../../avatar/svelte/index.ts";
  import { initials } from "../../avatar-stack/initials.ts";
  import { Skeleton } from "../../skeleton/svelte/index.ts";
  import { pullName, pullStateLabel } from "../core.ts";
  import type { TicketViewChecklistItem, TicketViewEmits, TicketViewProps, TicketViewPullRequest, TicketViewSlots } from "../types.ts";

  let { ticket, loading, canSetState, canCheck, busy, stateLabel = "Ticket state", onMove, onCheck, onOpen, before, description, children, ...rest }: SvelteProps<TicketViewProps, TicketViewEmits, TicketViewSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const titleId = $props.id();
  const states = $derived(ticket?.states?.length ? ticket.states : ticket ? [ticket.state] : []);

  function check(item: TicketViewChecklistItem, event: Event & { currentTarget: HTMLInputElement }) {
    const done = event.currentTarget.checked;
    event.currentTarget.checked = item.done;
    onCheck?.({ item, done });
  }
</script>

{#snippet pullContent(pullRequest: TicketViewPullRequest)}
  {#if pullName(pullRequest)}<span data-slot="ticket-view-pull-request-name">{pullName(pullRequest)}</span>{/if}<span data-slot="ticket-view-pull-request-title">{pullRequest.title}</span>
{/snippet}

<section {...rest} data-slot="ticket-view" data-loading={loading ? "" : undefined} aria-busy={loading ? "true" : undefined} aria-labelledby={ticket && !loading ? titleId : undefined}>
  {#if ticket && !loading}
    <div data-slot="ticket-view-bar">
      {#if canSetState}
        <div data-slot="ticket-view-states" role="group" aria-label={stateLabel}>
          {#each states as state (state.id)}
            <button
              type="button"
              data-slot="ticket-view-state"
              data-type={state.type}
              aria-pressed={state.id === ticket.state.id ? "true" : "false"}
              disabled={busy}
              onclick={() => state.id !== ticket.state.id && onMove?.({ state })}
            >{state.name}</button>
          {/each}
        </div>
      {:else}
        <ol data-slot="ticket-view-states" aria-label={stateLabel}>
          {#each states as state (state.id)}
            <li data-slot="ticket-view-state" data-type={state.type} aria-current={state.id === ticket.state.id ? "step" : undefined}>{state.name}</li>
          {/each}
        </ol>
      {/if}
    </div>
  {/if}

  <div data-slot="ticket-view-body">
    {@render before?.()}

    {#if loading}
      <div data-slot="ticket-view-skeleton">
        {#each [1, 2, 3, 4] as line (line)}<Skeleton />{/each}
      </div>
    {:else if ticket}
      <header data-slot="ticket-view-head">
        <div data-slot="ticket-view-top">
          <span data-slot="ticket-view-source">{ticket.sourceName}</span>
          {#if ticket.url}
            <a data-slot="ticket-view-key" href={ticket.url} target="_blank" rel="noopener" aria-label="Open {ticket.ref.key} in {ticket.sourceName}">{ticket.ref.key}<ExternalLink aria-hidden="true" /></a>
          {:else}
            <span data-slot="ticket-view-key">{ticket.ref.key}</span>
          {/if}
        </div>
        <h2 id={titleId} data-slot="ticket-view-title">{ticket.title}</h2>
      </header>

      {#if description}
        <div data-slot="ticket-view-description">{@render description()}</div>
      {/if}

      {#if ticket.assignees.length || ticket.priority || ticket.labels.length || ticket.pullRequests.length}
        <dl data-slot="ticket-view-meta">
          {#if ticket.assignees.length}
            <div data-slot="ticket-view-assignees">
              <dt><User aria-hidden="true" />{ticket.assignees.length === 1 ? "Assignee" : "Assignees"}</dt>
              <dd>
                <ul>
                  {#each ticket.assignees as person (person.id)}
                    <li data-slot="ticket-view-person">
                      <Avatar size="xs" src={person.avatarUrl} fallback={initials(person.name ?? person.login)} aria-hidden="true" />
                      <span data-slot="ticket-view-person-name">{person.name ?? person.login}</span>
                    </li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
          {#if ticket.priority}
            <div data-slot="ticket-view-priority" data-level={ticket.priority.level}>
              <dt><Signal aria-hidden="true" />Priority</dt>
              <dd>{ticket.priority.name}</dd>
            </div>
          {/if}
          {#if ticket.labels.length}
            <div data-slot="ticket-view-labels">
              <dt><Tag aria-hidden="true" />Labels</dt>
              <dd>
                <ul>
                  {#each ticket.labels as label (label.name)}
                    <li data-slot="ticket-view-label" title={label.description} style:--vh-label-color={label.colour ? `#${label.colour}` : undefined}>{label.name}</li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
          {#if ticket.pullRequests.length}
            <div data-slot="ticket-view-pull-requests">
              <dt><GitPullRequest aria-hidden="true" />{ticket.pullRequests.length === 1 ? "Pull request" : "Pull requests"}</dt>
              <dd>
                <ul>
                  {#each ticket.pullRequests as pullRequest, index (index)}
                    <li data-slot="ticket-view-pull-request" data-pull={pullRequest.state}>
                      {#if pullRequest.url}
                        <a data-slot="ticket-view-pull-request-link" href={pullRequest.url} onclick={(click) => onOpen?.({ pullRequest, event: click })}>{@render pullContent(pullRequest)}</a>
                      {:else}
                        <button type="button" data-slot="ticket-view-pull-request-link" onclick={(click) => onOpen?.({ pullRequest, event: click })}>{@render pullContent(pullRequest)}</button>
                      {/if}
                      {#if pullStateLabel(pullRequest.state)}<span data-slot="ticket-view-pull-request-state">{pullStateLabel(pullRequest.state)}</span>{/if}
                    </li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
        </dl>
      {/if}

      {#if ticket.checklist.length}
        <ul data-slot="ticket-view-checklist">
          {#each ticket.checklist as item (item.id)}
            <li data-slot="ticket-view-checklist-item" data-done={item.done ? "" : undefined}>
              {#if canCheck}
                <label>
                  <input type="checkbox" checked={item.done} disabled={busy} onchange={(change) => check(item, change)} />
                  <span>{item.text}</span>
                </label>
              {:else}
                {#if item.done}<CircleCheck role="img" aria-label="Done" />{:else}<Circle role="img" aria-label="Not done" />{/if}
                <span>{item.text}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}

    {@render children?.()}
  </div>
</section>
