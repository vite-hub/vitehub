"use client";

import "../../core/vitehub.css";
import "../pull-request-view.css";
import { ArrowLeft, Check, ChevronRight, CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleX, ExternalLink, FileDiff, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, MessageSquare, Tag, Users } from "lucide-react";
import { useId, useState } from "react";
import type { ComponentType, CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Avatar } from "../../avatar/react/index.ts";
import { initials } from "../../avatar-stack/initials.ts";
import { Badge } from "../../badge/react/index.ts";
import { Button } from "../../button/react/index.ts";
import { RelativeTime } from "../../relative-time/react/index.ts";
import { Skeleton } from "../../skeleton/react/index.ts";
import { Textarea } from "../../textarea/react/index.ts";
import { checkState, checksSummary, mergeLabel, pullNumber, pullRepo, pullState, reviewerKey, reviewLabel } from "../core.ts";
import type { PullRequestViewStateKey } from "../core.ts";
import type { PullRequestViewCheckState, PullRequestViewEmits, PullRequestViewProps as PullRequestViewContract, PullRequestViewReviewEvent, PullRequestViewSlots } from "../types.ts";

export type PullRequestViewProps = ReactProps<PullRequestViewContract, PullRequestViewEmits, PullRequestViewSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "onSubmit">;

const stateIcons: Record<PullRequestViewStateKey, ComponentType> = {
  draft: GitPullRequestDraft,
  open: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};
const checkIcons: Record<PullRequestViewCheckState, ComponentType> = {
  success: CircleCheck,
  failure: CircleX,
  pending: CircleDot,
  neutral: CircleMinus,
  unknown: CircleDashed,
};
const labelColour = (colour: string | undefined): (CSSProperties & { "--vh-label-color": string }) | undefined => (colour ? { "--vh-label-color": `#${colour}` } : undefined);

export function PullRequestView({
  pull,
  checks,
  mergeState,
  maxChecks = 5,
  loading,
  canReview,
  busy,
  pending = 0,
  summary,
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
}: PullRequestViewProps) {
  const titleId = useId();
  const reviewId = useId();
  const checksId = useId();
  const [text, setText] = useModel(summary, defaultSummary);
  const [checksOpen, setChecksOpen] = useState(false);
  const [allChecks, setAllChecks] = useState(false);

  const body = text.trim();
  const needsText = !body && !pending;
  const change = (value: string) => {
    if (summary === undefined) setText(value);
    onSummaryChange?.(value);
  };
  const send = (event: PullRequestViewReviewEvent) => {
    onSubmit?.({ event, body });
    if (summary === undefined) setText("");
  };

  const state = pullState(pull);
  const StateIcon = state && stateIcons[state.key];
  const repo = pull && pullRepo(pull);
  const number = pull && pullNumber(pull);
  const files = pull?.stats?.changedFileCount;
  const merge = mergeState && mergeLabel(mergeState);
  const overall = checksSummary(pull, checks);
  const OverallIcon = overall && checkIcons[overall.state];
  const shownChecks = allChecks ? checks ?? [] : (checks ?? []).slice(0, maxChecks);
  const hiddenChecks = (checks?.length ?? 0) - maxChecks;

  return (
    <section {...rest} data-slot="pull-request-view" data-loading={loading ? "" : undefined} aria-busy={loading ? "true" : undefined} aria-labelledby={pull && !loading ? titleId : undefined}>
      {canReview && (
        <form data-slot="pull-request-view-review" aria-labelledby={reviewId} onSubmit={(event) => event.preventDefault()}>
          <p data-slot="pull-request-view-review-head">
            <strong id={reviewId}>{reviewTitle}</strong>
            {reviewNote}
          </p>
          <div data-slot="pull-request-view-summary">
            <Textarea value={text} onValueChange={change} rows={1} aria-label={summaryLabel} placeholder={summaryPlaceholder} disabled={busy} />
          </div>
          <div data-slot="pull-request-view-actions">
            <Button size="sm" disabled={busy || needsText} onClick={() => send("comment")} icon={<MessageSquare aria-hidden="true" />}>{commentLabel}</Button>
            <Button size="sm" disabled={busy || needsText} onClick={() => send("request_changes")} icon={<CircleX aria-hidden="true" />}>{requestChangesLabel}</Button>
            <Button size="sm" variant="solid" disabled={busy} onClick={() => send("approve")} icon={<Check aria-hidden="true" />}>{approveLabel}</Button>
          </div>
        </form>
      )}

      <div data-slot="pull-request-view-body">
        {before}

        {loading
          ? <div data-slot="pull-request-view-skeleton">{[1, 2, 3, 4, 5].map((line) => <Skeleton key={line} />)}</div>
          : pull && (
            <>
              <header data-slot="pull-request-view-head">
                <div data-slot="pull-request-view-top">
                  {repo ? <span data-slot="pull-request-view-repo">{repo}</span> : null}
                  {pull.url
                    ? <a data-slot="pull-request-view-number" href={pull.url} target="_blank" rel="noopener" aria-label={`Open pull request #${number} in a new tab`}>{`#${number}`}<ExternalLink aria-hidden="true" /></a>
                    : <span data-slot="pull-request-view-number">{`#${number}`}</span>}
                  {state && StateIcon ? <span data-slot="pull-request-view-state"><Badge size="sm" tone={state.tone} icon={<StateIcon aria-hidden="true" />}>{state.label}</Badge></span> : null}
                </div>
                <h2 id={titleId} data-slot="pull-request-view-title">{pull.title}</h2>
                {pull.author && (
                  <div data-slot="pull-request-view-author">
                    <Avatar size="xs" src={pull.author.avatarUrl} fallback={initials(pull.author.name ?? pull.author.login)} aria-hidden="true" />
                    <span data-slot="pull-request-view-author-name">{pull.author.name ?? pull.author.login}</span>
                    {pull.updatedAt ? <span data-slot="pull-request-view-updated">updated <RelativeTime at={pull.updatedAt} /></span> : null}
                  </div>
                )}
                {(pull.branches || files !== undefined) && (
                  <div data-slot="pull-request-view-refs">
                    {pull.branches && (
                      <span data-slot="pull-request-view-branches" role="group" aria-label={`${pull.branches.head.ref} into ${pull.branches.base.ref}`}>
                        <span data-slot="pull-request-view-branch">{pull.branches.base.ref}</span>
                        <ArrowLeft aria-hidden="true" />
                        <span data-slot="pull-request-view-branch">{pull.branches.head.ref}</span>
                      </span>
                    )}
                    {files !== undefined && (
                      <button type="button" data-slot="pull-request-view-stats" title="Open the diff" onClick={() => onOpen?.({ target: "diff" })}>
                        <FileDiff aria-hidden="true" />
                        <span>{`${files} ${files === 1 ? "file" : "files"}`}</span>
                        {pull.stats?.additions !== undefined ? <span data-slot="pull-request-view-additions">{`+${pull.stats.additions}`}</span> : null}
                        {pull.stats?.deletions !== undefined ? <span data-slot="pull-request-view-deletions">{`−${pull.stats.deletions}`}</span> : null}
                      </button>
                    )}
                  </div>
                )}
              </header>

              {overall && OverallIcon && (
                <div data-slot="pull-request-view-checks" data-checks={overall.state}>
                  {checks?.length
                    ? (
                      <button type="button" data-slot="pull-request-view-checks-toggle" aria-expanded={checksOpen ? "true" : "false"} aria-controls={checksId} onClick={() => setChecksOpen(!checksOpen)}>
                        <OverallIcon data-slot="pull-request-view-check-icon" data-check={overall.state} aria-hidden="true" />
                        <span>{overall.label}</span>
                        <ChevronRight data-slot="pull-request-view-checks-chevron" aria-hidden="true" />
                      </button>
                    )
                    : (
                      <OverallLink url={overall.url}>
                        <OverallIcon data-slot="pull-request-view-check-icon" data-check={overall.state} aria-hidden="true" />
                        <span>{overall.label}</span>
                      </OverallLink>
                    )}
                  {checks?.length
                    ? (
                      <div id={checksId} data-slot="pull-request-view-checks-list" hidden={!checksOpen}>
                        {checksOpen && (
                          <ul>
                            {shownChecks.map((check, index) => {
                              const CheckIcon = checkIcons[checkState(check.state).key];
                              return (
                                <li key={`${index}:${check.name}`} data-slot="pull-request-view-check">
                                  <CheckIcon data-slot="pull-request-view-check-icon" data-check={check.state} aria-hidden="true" />
                                  {check.url
                                    ? <a data-slot="pull-request-view-check-name" href={check.url} target="_blank" rel="noopener">{check.name}</a>
                                    : <span data-slot="pull-request-view-check-name">{check.name}</span>}
                                  <span data-slot="pull-request-view-check-state">{checkState(check.state).label}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {checksOpen && hiddenChecks > 0 && (
                          <button type="button" data-slot="pull-request-view-checks-more" onClick={() => setAllChecks(!allChecks)}>
                            {allChecks ? "Show fewer" : `Show ${hiddenChecks} more`}
                          </button>
                        )}
                      </div>
                    )
                    : null}
                </div>
              )}

              {description !== undefined && <div data-slot="pull-request-view-description">{description}</div>}

              {(pull.reviewers?.length || pull.labels?.length || merge) && (
                <dl data-slot="pull-request-view-meta">
                  {pull.reviewers?.length ? (
                    <div data-slot="pull-request-view-reviewers">
                      <dt><Users aria-hidden="true" />Reviewers</dt>
                      <dd>
                        <ul>
                          {pull.reviewers.map((reviewer) => (
                            <li key={reviewerKey(reviewer)} data-slot="pull-request-view-reviewer" data-review={reviewer.state}>
                              <Avatar size="xs" src={reviewer.actor.avatarUrl} fallback={initials(reviewer.actor.name ?? reviewer.actor.login)} aria-hidden="true" />
                              <span data-slot="pull-request-view-reviewer-name">{reviewer.actor.name ?? reviewer.actor.login}</span>
                              {reviewLabel(reviewer.state) ? <span data-slot="pull-request-view-reviewer-state">{reviewLabel(reviewer.state)}</span> : null}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {pull.labels?.length ? (
                    <div data-slot="pull-request-view-labels">
                      <dt><Tag aria-hidden="true" />Labels</dt>
                      <dd>
                        <ul>
                          {pull.labels.map((label) => <li key={label.name} data-slot="pull-request-view-label" title={label.description} style={labelColour(label.colour)}>{label.name}</li>)}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {merge ? (
                    <div data-slot="pull-request-view-merge" data-merge={mergeState}>
                      <dt><GitMerge aria-hidden="true" />Merge</dt>
                      <dd>{merge}</dd>
                    </div>
                  ) : null}
                </dl>
              )}
            </>
          )}

        {children}
      </div>
    </section>
  );
}

function OverallLink({ url, children }: { url?: string; children: ReactNode }) {
  return url
    ? <a data-slot="pull-request-view-checks-summary" href={url} target="_blank" rel="noopener">{children}</a>
    : <span data-slot="pull-request-view-checks-summary">{children}</span>;
}
