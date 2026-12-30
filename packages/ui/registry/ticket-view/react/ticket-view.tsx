"use client";

import "../../core/vitehub.css";
import "../ticket-view.css";
import { Circle, CircleCheck, ExternalLink, GitPullRequest, Signal, Tag, User } from "lucide-react";
import { useId } from "react";
import type { CSSProperties, HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import { Avatar } from "../../avatar/react/index.ts";
import { initials } from "../../avatar-stack/initials.ts";
import { Skeleton } from "../../skeleton/react/index.ts";
import { pullName, pullStateLabel } from "../core.ts";
import type { TicketViewEmits, TicketViewProps as TicketViewContract, TicketViewSlots } from "../types.ts";

export type TicketViewProps = ReactProps<TicketViewContract, TicketViewEmits, TicketViewSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;

const labelColour = (colour: string | undefined): (CSSProperties & { "--vh-label-color": string }) | undefined => (colour ? { "--vh-label-color": `#${colour}` } : undefined);

export function TicketView({ ticket, loading, canSetState, canCheck, busy, stateLabel = "Ticket state", onMove, onCheck, onOpen, before, description, children, ...rest }: TicketViewProps) {
  const titleId = useId();
  const states = ticket?.states?.length ? ticket.states : ticket ? [ticket.state] : [];

  return (
    <section {...rest} data-slot="ticket-view" data-loading={loading ? "" : undefined} aria-busy={loading ? "true" : undefined} aria-labelledby={ticket && !loading ? titleId : undefined}>
      {ticket && !loading && (
        <div data-slot="ticket-view-bar">
          {canSetState
            ? (
              <div data-slot="ticket-view-states" role="group" aria-label={stateLabel}>
                {states.map((state) => (
                  <button
                    key={state.id}
                    type="button"
                    data-slot="ticket-view-state"
                    data-type={state.type}
                    aria-pressed={state.id === ticket.state.id ? "true" : "false"}
                    disabled={busy}
                    onClick={() => state.id !== ticket.state.id && onMove?.({ state })}
                  >{state.name}</button>
                ))}
              </div>
            )
            : (
              <ol data-slot="ticket-view-states" aria-label={stateLabel}>
                {states.map((state) => <li key={state.id} data-slot="ticket-view-state" data-type={state.type} aria-current={state.id === ticket.state.id ? "step" : undefined}>{state.name}</li>)}
              </ol>
            )}
        </div>
      )}

      <div data-slot="ticket-view-body">
        {before}

        {loading
          ? <div data-slot="ticket-view-skeleton">{[1, 2, 3, 4].map((line) => <Skeleton key={line} />)}</div>
          : ticket && (
            <>
              <header data-slot="ticket-view-head">
                <div data-slot="ticket-view-top">
                  <span data-slot="ticket-view-source">{ticket.sourceName}</span>
                  {ticket.url
                    ? <a data-slot="ticket-view-key" href={ticket.url} target="_blank" rel="noopener" aria-label={`Open ${ticket.ref.key} in ${ticket.sourceName}`}>{ticket.ref.key}<ExternalLink aria-hidden="true" /></a>
                    : <span data-slot="ticket-view-key">{ticket.ref.key}</span>}
                </div>
                <h2 id={titleId} data-slot="ticket-view-title">{ticket.title}</h2>
              </header>

              {description !== undefined && <div data-slot="ticket-view-description">{description}</div>}

              {(ticket.assignees.length || ticket.priority || ticket.labels.length || ticket.pullRequests.length) ? (
                <dl data-slot="ticket-view-meta">
                  {ticket.assignees.length ? (
                    <div data-slot="ticket-view-assignees">
                      <dt><User aria-hidden="true" />{ticket.assignees.length === 1 ? "Assignee" : "Assignees"}</dt>
                      <dd>
                        <ul>
                          {ticket.assignees.map((person) => (
                            <li key={person.id} data-slot="ticket-view-person">
                              <Avatar size="xs" src={person.avatarUrl} fallback={initials(person.name ?? person.login)} aria-hidden="true" />
                              <span data-slot="ticket-view-person-name">{person.name ?? person.login}</span>
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {ticket.priority ? (
                    <div data-slot="ticket-view-priority" data-level={ticket.priority.level}>
                      <dt><Signal aria-hidden="true" />Priority</dt>
                      <dd>{ticket.priority.name}</dd>
                    </div>
                  ) : null}
                  {ticket.labels.length ? (
                    <div data-slot="ticket-view-labels">
                      <dt><Tag aria-hidden="true" />Labels</dt>
                      <dd>
                        <ul>
                          {ticket.labels.map((label) => <li key={label.name} data-slot="ticket-view-label" title={label.description} style={labelColour(label.colour)}>{label.name}</li>)}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {ticket.pullRequests.length ? (
                    <div data-slot="ticket-view-pull-requests">
                      <dt><GitPullRequest aria-hidden="true" />{ticket.pullRequests.length === 1 ? "Pull request" : "Pull requests"}</dt>
                      <dd>
                        <ul>
                          {ticket.pullRequests.map((pullRequest, index) => {
                            const name = pullName(pullRequest);
                            const content = (
                              <>
                                {name ? <span data-slot="ticket-view-pull-request-name">{name}</span> : null}
                                <span data-slot="ticket-view-pull-request-title">{pullRequest.title}</span>
                              </>
                            );
                            return (
                              <li key={index} data-slot="ticket-view-pull-request" data-pull={pullRequest.state}>
                                {pullRequest.url
                                  ? <a data-slot="ticket-view-pull-request-link" href={pullRequest.url} onClick={(click) => onOpen?.({ pullRequest, event: click.nativeEvent })}>{content}</a>
                                  : <button type="button" data-slot="ticket-view-pull-request-link" onClick={(click) => onOpen?.({ pullRequest, event: click.nativeEvent })}>{content}</button>}
                                {pullStateLabel(pullRequest.state) ? <span data-slot="ticket-view-pull-request-state">{pullStateLabel(pullRequest.state)}</span> : null}
                              </li>
                            );
                          })}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}

              {ticket.checklist.length ? (
                <ul data-slot="ticket-view-checklist">
                  {ticket.checklist.map((item) => (
                    <li key={item.id} data-slot="ticket-view-checklist-item" data-done={item.done ? "" : undefined}>
                      {canCheck
                        ? (
                          <label>
                            <input type="checkbox" checked={item.done} disabled={busy} onChange={(change) => onCheck?.({ item, done: change.target.checked })} />
                            <span>{item.text}</span>
                          </label>
                        )
                        : (
                          <>
                            {item.done ? <CircleCheck role="img" aria-label="Done" /> : <Circle role="img" aria-label="Not done" />}
                            <span>{item.text}</span>
                          </>
                        )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}

        {children}
      </div>
    </section>
  );
}
