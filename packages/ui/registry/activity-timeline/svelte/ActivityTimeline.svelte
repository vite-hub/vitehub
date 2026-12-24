<script lang="ts">
  import "../../core/vitehub.css";
  import "../activity-timeline.css";
  import Activity from "@lucide/svelte/icons/activity";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import GitPullRequest from "@lucide/svelte/icons/git-pull-request";
  import MessageSquare from "@lucide/svelte/icons/message-square";
  import Ticket from "@lucide/svelte/icons/ticket";
  import { onMount } from "svelte";
  import type { Component } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Empty } from "../../empty/svelte/index.ts";
  import { RelativeTime } from "../../relative-time/svelte/index.ts";
  import { Skeleton } from "../../skeleton/svelte/index.ts";
  import { groupActivityByDay, mergeActivity } from "../merge.ts";
  import type { ActivityTimelineEmits, ActivityTimelineEvent, ActivityTimelineProps, ActivityTimelineSlots } from "../types.ts";

  let { events, order = "oldest", timeZone, locale = "en", loading, label = "Activity", emptyLabel = "No activity yet", onSelect, icon, empty, ...rest }: SvelteProps<ActivityTimelineProps, ActivityTimelineEmits, ActivityTimelineSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "onselect"> = $props();

  const icons: Record<string, Component> = { pull_request: GitPullRequest, ticket: Ticket, comment: MessageSquare, check: CircleCheck };
  const markOf = (source: string) => (Object.hasOwn(icons, source) ? icons[source]! : Activity);
  const tag = (event: ActivityTimelineEvent) => (event.url ? "a" : event.selectable ? "button" : "span");

  let mounted = $state(false);
  onMount(() => {
    mounted = true;
  });
  const days = $derived(groupActivityByDay(mergeActivity([events], order), timeZone ?? (mounted ? undefined : "UTC")).map((group) => ({ ...group, rows: group.events.map((event) => ({ event, Mark: markOf(event.source) })) })));
  const dayLabel = $derived(new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }));
</script>

<section {...rest} data-slot="activity-timeline" data-order={order} aria-label={label} aria-busy={loading ? "true" : undefined}>
  {#if loading}
    <div data-slot="activity-timeline-skeleton">
      {#each [1, 2, 3, 4] as line (line)}<Skeleton />{/each}
    </div>
  {:else if !events.length}
    <div data-slot="activity-timeline-empty">
      {#if empty}{@render empty()}{:else}<Empty size="sm" title={emptyLabel} />{/if}
    </div>
  {:else}
    {#each days as group (group.day)}
      <div data-slot="activity-timeline-day">
        <h3 data-slot="activity-timeline-date"><time datetime={group.day}>{dayLabel.format(new Date(group.day))}</time></h3>
        <ol>
          {#each group.rows as { event, Mark } (event.id)}
            <li data-slot="activity-timeline-event" data-source={event.source} data-kind={event.kind}>
              <span data-slot="activity-timeline-icon" aria-hidden="true">{#if icon}{@render icon({ event })}{:else}<Mark />{/if}</span>
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <svelte:element
                this={tag(event)}
                data-slot="activity-timeline-text"
                href={event.url}
                type={tag(event) === "button" ? "button" : undefined}
                onclick={(click: MouseEvent) => tag(event) !== "span" && onSelect?.({ item: event, event: click })}
              >
                {#if event.actor}<span data-slot="activity-timeline-actor">{event.actor.name ?? event.actor.login}</span>{/if}<span data-slot="activity-timeline-summary">{event.summary}</span><RelativeTime at={event.at} {locale} data-slot="activity-timeline-time" />
              </svelte:element>
            </li>
          {/each}
        </ol>
      </div>
    {/each}
  {/if}
</section>
