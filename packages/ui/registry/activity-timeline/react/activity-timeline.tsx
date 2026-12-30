"use client";

import "../../core/vitehub.css";
import "../activity-timeline.css";
import { Activity, CircleCheck, GitPullRequest, MessageSquare, Ticket } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ComponentType, HTMLAttributes, MouseEvent } from "react";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Empty } from "../../empty/react/index.ts";
import { RelativeTime } from "../../relative-time/react/index.ts";
import { Skeleton } from "../../skeleton/react/index.ts";
import { activityDayFormatter, groupActivityByDay, mergeActivity } from "../merge.ts";
import type { ActivityTimelineEmits, ActivityTimelineEvent, ActivityTimelineProps as ActivityTimelineContract, ActivityTimelineSlots } from "../types.ts";

export type ActivityTimelineProps = ReactProps<ActivityTimelineContract, ActivityTimelineEmits, ActivityTimelineSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "onSelect">;

const icons: Record<string, ComponentType> = { pull_request: GitPullRequest, ticket: Ticket, comment: MessageSquare, check: CircleCheck };

export function ActivityTimeline({ events, order = "oldest", timeZone, locale = "en", loading, label = "Activity", emptyLabel = "No activity yet", onSelect, icon, empty, ...rest }: ActivityTimelineProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const zone = timeZone ?? (mounted ? undefined : "UTC");
  const days = useMemo(() => groupActivityByDay(mergeActivity([events], order), zone), [events, order, zone]);
  const dayLabel = useMemo(() => activityDayFormatter(locale), [locale]);

  function content(event: ActivityTimelineEvent) {
    return (
      <>
        {event.actor ? <span data-slot="activity-timeline-actor">{event.actor.name ?? event.actor.login}</span> : null}
        <span data-slot="activity-timeline-summary">{event.summary}</span>
        <RelativeTime at={event.at} locale={locale} data-slot="activity-timeline-time" />
      </>
    );
  }
  const select = (event: ActivityTimelineEvent) => (click: MouseEvent) => onSelect?.({ item: event, event: click.nativeEvent });

  return (
    <section {...rest} data-slot="activity-timeline" data-order={order} aria-label={label} aria-busy={loading ? "true" : undefined}>
      {loading
        ? <div data-slot="activity-timeline-skeleton">{[1, 2, 3, 4].map((line) => <Skeleton key={line} />)}</div>
        : !events.length
          ? <div data-slot="activity-timeline-empty">{empty === undefined ? <Empty size="sm" title={emptyLabel} /> : renderSlot(empty, undefined)}</div>
          : days.map((group) => (
            <div key={group.day} data-slot="activity-timeline-day">
              <h3 data-slot="activity-timeline-date"><time dateTime={group.day}>{dayLabel.format(new Date(group.day))}</time></h3>
              <ol>
                {group.events.map((event) => {
                  const Mark = Object.hasOwn(icons, event.source) ? icons[event.source]! : Activity;
                  return (
                    <li key={event.id} data-slot="activity-timeline-event" data-source={event.source} data-kind={event.kind}>
                      <span data-slot="activity-timeline-icon" aria-hidden="true">{icon === undefined ? <Mark /> : renderSlot(icon, { event })}</span>
                      {event.url
                        ? <a data-slot="activity-timeline-text" href={event.url} onClick={select(event)}>{content(event)}</a>
                        : event.selectable
                          ? <button data-slot="activity-timeline-text" type="button" onClick={select(event)}>{content(event)}</button>
                          : <span data-slot="activity-timeline-text">{content(event)}</span>}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
    </section>
  );
}
