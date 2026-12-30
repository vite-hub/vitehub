"use client";

import "../../core/vitehub.css";
import "@vite-hub/ui/comment-marks.css";
import "../comments.css";
import type { CommentThread } from "@vite-hub/comments/client";
import { commentFilterItems, commentListEmpty, commentPinLabel, commentScopes, commentSelectionActions, commentTriggerName, createPinHover, selectCommentRow } from "@vite-hub/ui/comments/core";
import { List, Pencil, SquarePen } from "lucide-react";
import { createElement, Fragment, useRef, useState } from "react";
import type { ComponentProps, ComponentType, MouseEvent, ReactNode, Ref } from "react";
import { AvatarStack } from "../../avatar-stack/react/index.ts";
import type { AvatarStackPerson } from "../../avatar-stack/types.ts";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { MotionList, RollNumber } from "../../motion/react/index.ts";
import { toPerson } from "../person.ts";
import { rowSlotScope } from "../row.ts";
import { deliveryAttributes } from "../status.ts";
import type {
  CommentListEmits,
  CommentPinEmits,
  CommentPinProps as CommentPinContract,
  CommentRowSlots,
  CommentSelectionBarEmits,
  CommentSelectionBarProps as CommentSelectionBarContract,
  CommentSelectionBarSlots,
  CommentSelectionHintProps,
  CommentToolbarSlots,
  CommentTriggerProps as CommentTriggerContract,
  CommentTriggerSlots,
} from "../types.ts";
import { CommentRow } from "./comments.tsx";
import { CommentIcon } from "./parts.tsx";
import { useCommentsContext } from "./state.ts";
import type { CommentsState } from "./state.ts";

export type CommentPinProps = ReactProps<CommentPinContract, CommentPinEmits> & { "data-thread-id"?: string; "data-shape"?: string; "data-pending"?: string; "data-failed"?: string };

export function CommentPin({ number, author, status = "open", excerpt, active = false, draft = false, onSelect, onHover, onLeave, ...attributes }: CommentPinProps) {
  const label = commentPinLabel({ author, draft, excerpt, number, status });
  const latest = useRef({ onHover, onLeave });
  latest.current = { onHover, onLeave };
  const [hover] = useState(() => createPinHover({ hover: () => latest.current.onHover?.(), leave: () => latest.current.onLeave?.() }));
  return (
    <button
      aria-expanded={draft ? undefined : active}
      aria-label={label}
      data-active={active ? "true" : undefined}
      data-draft={draft ? "true" : undefined}
      data-slot="comment-pin"
      {...attributes}
      data-status={status}
      onBlur={hover.blur}
      onClick={() => onSelect?.()}
      onFocus={hover.focus}
      onPointerEnter={hover.pointerenter}
      onPointerLeave={hover.pointerleave}
      type="button"
    >
      {author ? <AvatarStack aria-hidden="true" people={[toPerson(author)]} size="sm" /> : null}
      {!draft && number !== undefined ? <span data-slot="comment-pin-number">{number}</span> : null}
    </button>
  );
}

type TriggerAttributes = Omit<ComponentProps<"button">, "children" | "ref" | "type">;

export type CommentTriggerProps = ReactProps<CommentTriggerContract, NoEmits, Omit<CommentTriggerSlots, "count">> & TriggerAttributes & {
  countBadge?: ReactNode | ((scope: { count: number }) => ReactNode);
  ref?: Ref<HTMLElement>;
};

export function CommentTrigger({ active, count, unseen, iconOnly, href, icon, children, countBadge, ref, ...rest }: CommentTriggerProps) {
  const { fresh, name } = commentTriggerName({ active, count, unseen });
  return createElement(
    href ? "a" : "button",
    {
      "aria-label": name,
      "aria-pressed": href || rest["aria-expanded"] !== undefined ? undefined : active,
      "data-chosen": active ? "" : undefined,
      "data-comment-trigger": "",
      "data-slot": "comment-trigger",
      href,
      ref,
      type: href ? undefined : "button",
      ...rest,
    },
    icon ?? <CommentIcon active={active} leading={!!href} />,
    iconOnly ? null : (children ?? <span data-slot="label">Comments</span>),
    count ? (countBadge === undefined ? <span className="count" data-slot="comment-count">{count}</span> : renderSlot(countBadge, { count })) : null,
    fresh ? <span data-slot="comment-count" data-unseen="">{`${fresh} new`}</span> : null,
  );
}

export type CommentSelectionBarProps = ReactProps<CommentSelectionBarContract, CommentSelectionBarEmits, CommentSelectionBarSlots> & {
  tooltip?: ComponentType<CommentSelectionHintProps & { children: ReactNode }>;
};

export function CommentSelectionBar({ suggest = false, side = "top", tooltip: Tooltip, onComment, onSuggest, "comment-icon": commentIcon, "suggest-icon": suggestIcon }: CommentSelectionBarProps) {
  return (
    <div aria-label="Selected text" data-side={side} data-slot="comment-selection-bar" onMouseDown={(event) => event.preventDefault()} role="group">
      {commentSelectionActions(suggest).map((action) => {
        const button = (
          <button
            aria-keyshortcuts={action.key}
            data-action={action.name}
            data-slot="comment-selection-bar-action"
            onClick={() => (action.name === "comment" ? onComment?.() : onSuggest?.())}
            title={Tooltip ? undefined : `${action.hint} (${action.key})`}
            type="button"
          >
            {action.name === "comment"
              ? (commentIcon ?? <CommentIcon />)
              : (suggestIcon ?? <Pencil aria-hidden="true" data-slot="comment-icon" />)}
            {action.label}
          </button>
        );
        return Tooltip ? <Tooltip hint={action.hint} key={action.name} shortcut={action.key} side={side}>{button}</Tooltip> : <Fragment key={action.name}>{button}</Fragment>;
      })}
    </div>
  );
}

export interface CommentFiltersProps {
  comments?: CommentsState;
}

export function CommentFilters(props: CommentFiltersProps) {
  const comments = useCommentsContext(props.comments);
  return (
    <div aria-label="Filter comments" data-slot="comment-filters" role="group">
      {commentFilterItems(comments.counts).map((filter) => {
        const on = comments.filters[filter.key];
        return (
          <button
            aria-pressed={on}
            data-active={on ? "" : undefined}
            data-comment-button=""
            data-size="xs"
            data-slot="comment-filter"
            data-variant={on ? "soft" : "ghost"}
            key={filter.key}
            onClick={() => comments.setFilters({ [filter.key]: !on })}
            type="button"
          >
            {filter.count === undefined ? <span>{filter.label}</span> : <>{`${filter.label} `}<RollNumber value={filter.count} /></>}
          </button>
        );
      })}
    </div>
  );
}

export type CommentToolbarProps = ReactProps<{ comments?: CommentsState; pageComposerOnEntry?: boolean; people?: AvatarStackPerson[] }, NoEmits, CommentToolbarSlots>;

export function CommentToolbar({ comments: given, pageComposerOnEntry, people = [], children, "mode-icon": modeIcon, "list-icon": listIcon, "page-icon": pageIcon }: CommentToolbarProps) {
  const comments = useCommentsContext(given);
  const open = comments.pageThreads.length;
  return (
    <div aria-label="Comments" data-comments-ui="" data-slot="comment-toolbar" role="toolbar">
      <CommentTrigger
        active={comments.active}
        aria-keyshortcuts="C"
        aria-label="Comment mode"
        data-comment-button=""
        data-size="sm"
        data-slot="comment-toolbar-mode"
        data-square=""
        data-variant={comments.active ? "soft" : "ghost"}
        icon={modeIcon}
        iconOnly
        onClick={() => comments.toggle()}
        title={comments.active ? "Stop commenting (Esc)" : "Comment (C)"}
      />
      <button
        aria-label={`Comment list, ${open} on this page`}
        aria-pressed={comments.listOpen}
        data-comment-button=""
        data-size="sm"
        data-slot="comment-toolbar-list"
        data-variant={comments.listOpen ? "solid" : "ghost"}
        onClick={() => comments.setListOpen(!comments.listOpen)}
        type="button"
      >
        {listIcon ?? <List aria-hidden="true" data-slot="comment-icon" />}<span>{open}</span>
      </button>
      {pageComposerOnEntry ? null : (
        <button
          aria-label="Comment on page"
          data-comment-button=""
          data-size="sm"
          data-slot="comment-toolbar-page"
          data-square=""
          data-variant="ghost"
          onClick={() => comments.startDraft("page")}
          title="Comment on the whole page"
          type="button"
        >
          {pageIcon ?? <SquarePen aria-hidden="true" data-slot="comment-icon" />}
        </button>
      )}
      {people.length > 0 ? <AvatarStack people={people} size="sm" variant="outline" /> : null}
      {children}
    </div>
  );
}

export type CommentListProps = ReactProps<{ comments?: CommentsState; navigate?: (href: string) => void }, CommentListEmits, CommentRowSlots<ReactNode>>;

export function CommentList({ comments: given, navigate, onSelect, row, preview }: CommentListProps) {
  const comments = useCommentsContext(given);
  const rows = comments.listed;
  const empty = commentListEmpty({ status: comments.status, threads: comments.threads.length });

  function select(thread: CommentThread, event: MouseEvent) {
    onSelect?.({ thread });
    selectCommentRow({ close: comments.close, link: comments.link, open: comments.open, subject: comments.subject }, thread, event, navigate);
  }

  return (
    <section aria-label="Comments" data-comments-ui="" data-slot="comment-list">
      <header data-slot="comment-list-header">
        <div aria-label="Scope" data-slot="comment-list-scopes" role="group">
          {commentScopes.map((scope) => (
            <button
              aria-pressed={comments.scope === scope.value}
              data-comment-button=""
              data-size="xs"
              data-slot="comment-list-scope"
              data-variant={comments.scope === scope.value ? "soft" : "ghost"}
              key={scope.value}
              onClick={() => comments.setScope(scope.value)}
              type="button"
            >
              <span>{scope.label}</span>
            </button>
          ))}
        </div>
        <CommentFilters comments={comments} />
      </header>
      {rows.length === 0 ? (
        <p data-slot="comment-list-empty" role="status">{empty}</p>
      ) : (
        <MotionList render={({ props: list, children }) => <ol {...list} data-slot="comment-list-items">{children}</ol>}>
          {rows.map((thread) => {
            const scope = rowSlotScope(thread);
            const detached = comments.positions.get(thread.id)?.detached === true;
            return (
              <li key={thread.id}>
                <a
                  aria-current={comments.openId === thread.id ? "true" : undefined}
                  data-detached={detached ? "true" : undefined}
                  data-focus-inset=""
                  data-slot="comment-list-item"
                  data-status={thread.status}
                  {...deliveryAttributes(thread.delivery)}
                  href={comments.link(thread)}
                  onClick={(event) => select(thread, event)}
                >
                  {row !== undefined ? renderSlot(row, scope) : (
                    <CommentRow detached={detached} preview={preview !== undefined ? renderSlot(preview, scope) : undefined} site={comments.scope === "site"} thread={thread} />
                  )}
                </a>
              </li>
            );
          })}
        </MotionList>
      )}
    </section>
  );
}
