"use client";

import "../../core/vitehub.css";
import "../comments.css";
import type { CommentsClient, CommentStatus, CommentSubject, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
import {
  commentPanelEmpty,
  commentPanelFocusTarget,
  commentPanelGroups,
  commentPanelRowIndex,
  commentPanelRows,
  commentThreadKey,
  createCommentAttachments,
  createCommentPanelSend,
  isCommentPanelArrow,
  selectComment,
  shakeDirtyComposers,
  toggledCommentSources,
} from "@vite-hub/ui/comments/core";
import type { CommentComposerSubmit, CommentPanelDraft, CommentSelection } from "@vite-hub/ui/comments/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactNode, SVGProps } from "react";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { RollNumber } from "../../motion/react/index.ts";
import { rowSlotScope } from "../row.ts";
import { commentTitle, deliveryAttributes } from "../status.ts";
import type { CommentPanelEmits, CommentPanelProps as CommentPanelContract, CommentPanelSlots } from "../types.ts";
import { CommentComposer, CommentRow, CommentThread } from "./comments.tsx";
import type { CommentThreadProps } from "./comments.tsx";
import { Button } from "./parts.tsx";
import { CommentsProvider, useComments, useOptionalComments } from "./state.ts";
import type { CommentsState } from "./state.ts";

type PanelIcon = ComponentType<SVGProps<SVGSVGElement>>;

export type CommentPanelProps = ReactProps<CommentPanelContract<PanelIcon>, CommentPanelEmits, Omit<CommentPanelSlots<ReactNode>, "attachments" | "status">> & {
  messageStatus?: CommentThreadProps["status"];
  comments?: CommentsState;
  client?: CommentsClient;
  subject?: CommentSubject;
  user?: CommentUser;
  replyAttachments?: CommentThreadProps["replyAttachments"];
};

const none: never[] = [];

export function CommentPanel(props: CommentPanelProps) {
  const inherited = useOptionalComments();
  const state = props.comments ?? inherited;
  if (state) return <PanelView {...props} state={state} />;
  if (!props.subject) throw new Error("CommentPanel needs a comments state: put it inside CommentLayer, pass `comments`, or pass a `subject`.");
  return <OwnPanel {...props} subject={props.subject} />;
}

function OwnPanel(props: CommentPanelProps & { subject: CommentSubject }) {
  const state = useComments({ client: props.client, hotkey: false, subject: props.subject, user: props.user });
  return <PanelView {...props} state={state} />;
}

function useAfterRender() {
  const queue = useRef<Array<() => void>>([]);
  useEffect(() => {
    const waiting = queue.current.splice(0);
    for (const run of waiting) run();
  });
  return (run: () => void) => queue.current.push(run);
}

interface PanelComposerProps {
  visible: boolean;
  accept?: string;
  allowEmpty: boolean;
  attachments: ReturnType<typeof createCommentAttachments>;
  attachmentsOn: boolean;
  extra?: CommentPanelProps["extra"];
  "mention-empty"?: CommentPanelProps["mention-empty"];
  "mention-item"?: CommentPanelProps["mention-item"];
  people: CommentUser[];
  state: CommentsState;
}

function PanelComposer(props: PanelComposerProps) {
  const { accept, allowEmpty, attachments, attachmentsOn, extra, people, state } = props;
  const [draft, setDraftValue] = useState<CommentPanelDraft>({ body: "", files: none, mentions: none });
  const [busy, setBusyValue] = useState(false);
  const [failure, setFailure] = useState<string>();
  const latest = useRef({ attachments, busy, draft, state });
  latest.current = { attachments, busy, draft, state };
  const [sender] = useState(() => createCommentPanelSend({
    attachments: {
      prepare: (files) => latest.current.attachments.prepare(files),
      queued: (files) => latest.current.attachments.queued(files),
    },
    busy: () => latest.current.busy,
    create: (input) => latest.current.state.create(input),
    draft: () => latest.current.draft,
    setBusy: (value) => {
      latest.current.busy = value;
      setBusyValue(value);
    },
    setDraft: (value) => {
      latest.current.draft = value;
      setDraftValue(value);
    },
    setFailure,
  }));

  const subjectKey = `${state.subject.kind}\u0000${state.subject.id}`;
  const shownSubject = useRef(subjectKey);
  useEffect(() => {
    if (shownSubject.current === subjectKey) return;
    shownSubject.current = subjectKey;
    sender.reset();
  }, [sender, subjectKey]);

  function setDraft(value: CommentPanelDraft) {
    latest.current.draft = value;
    setDraftValue(value);
  }

  if (!props.visible) return null;
  return (
    <div data-slot="comment-panel-composer">
      <CommentComposer
        accept={accept}
        allowEmpty={allowEmpty}
        attachments={attachmentsOn}
        autofocus={false}
        busy={busy}
        error={failure}
        files={draft.files}
        guard={false}
        layout="row"
        mentions={draft.mentions}
        value={draft.body}
        onSubmit={(submit: CommentComposerSubmit) => void sender.send(submit)}
        onFilesChange={(files) => setDraft({ ...latest.current.draft, files })}
        onMentionsChange={(mentions) => setDraft({ ...latest.current.draft, mentions })}
        onValueChange={(body) => setDraft({ ...latest.current.draft, body })}
        people={people}
        placeholder="Comment on this page"
        user={state.user}
        extra={extra}
        mention-item={props["mention-item"]}
        mention-empty={props["mention-empty"]}
      />
    </div>
  );
}

function PanelView(props: CommentPanelProps & { state: CommentsState }) {
  const {
    state, variant = "docked", title = "Comments", heading = true, composer = true, readOnly = false, accept, attachmentUrl, allowEmpty = false, people = none, can, group, inline = false,
    unnumbered = false, sources, row: rowSlot, preview, "group-header": groupHeader, "list-actions": listActions, replyAttachments,
  } = props;
  const root = useRef<HTMLElement>(null);
  const after = useAfterRender();
  const [threadId, setThreadValue] = useModel<string | null>(props.thread, null, props.onThreadChange);
  const [status, setStatusValue] = useModel<CommentStatus>(props.status, "open", props.onStatusChange);
  const [localSources, setLocalSources] = useState(props.defaultActiveSources);
  const activeSources = props.activeSources ?? localSources ?? sources?.map((source) => source.id) ?? none;
  const selection = useRef<CommentSelection>({ id: null, thread: undefined });
  selection.current = selectComment(state.threads, threadId, selection.current);
  const opened = selection.current.thread;
  const pinned = inline ? opened : undefined;
  const pinnedId = pinned?.id;
  const rows = useMemo(
    () => commentPanelRows(state.threads, { pinned: pinnedId, scope: state.scope, status, subject: state.subject }),
    [state.threads, pinnedId, state.scope, status, state.subject],
  );
  const groups = useMemo(() => commentPanelGroups(rows, group), [rows, group]);
  const single = inline ? undefined : opened;

  const latest = useRef({ props, state, threadId });
  latest.current = { props, state, threadId };
  const [attachments] = useState(() => createCommentAttachments({
    outboxEnabled: () => latest.current.state.outbox.enabled,
    queueFiles: () => latest.current.props.queueFiles ?? false,
    supportsAttachments: () => latest.current.state.client.transport.supportsAttachments,
    upload: () => latest.current.props.upload,
  }));

  const openedId = opened?.id;
  useEffect(() => (openedId ? latest.current.state.retainMark(openedId) : undefined), [openedId]);

  function setThread(id: string | null) {
    latest.current.threadId = id;
    setThreadValue(id);
  }
  const expandedIndex = useRef(-1);
  const removedRow = useRef({ focused: false, at: -1 });
  const trackExpandedRow = useCallback((row: HTMLLIElement | null) => {
    if (!row) return;
    return () => {
      removedRow.current = { focused: row.contains(document.activeElement), at: expandedIndex.current };
    };
  }, []);
  useLayoutEffect(() => {
    if (inline && openedId) expandedIndex.current = commentPanelRowIndex(root.current, openedId);
  });
  const shownOpened = useRef(opened);
  useEffect(() => {
    const previous = shownOpened.current;
    shownOpened.current = opened;
    if (previous === opened) return;
    if (opened && opened.id !== latest.current.threadId) setThread(opened.id);
    if (inline && !opened && previous && latest.current.threadId === previous.id) {
      close(previous.id, removedRow.current.focused, removedRow.current.at);
    }
  });

  function expandedHasDraft() {
    const expanded = inline ? root.current?.querySelector<HTMLElement>("[data-slot='comment-thread']") : null;
    return expanded ? shakeDirtyComposers(expanded) : false;
  }
  function setStatus(value: CommentStatus) {
    if (inline && opened && opened.status !== value) {
      if (expandedHasDraft()) return;
      setThread(null);
    }
    setStatusValue(value);
  }
  function toggleSource(id: string) {
    if (expandedHasDraft()) return;
    const next = toggledCommentSources(sources, activeSources, id);
    setLocalSources(next);
    props.onActiveSourcesChange?.(next);
  }
  function select(thread: CommentThreadModel) {
    if (expandedHasDraft()) return;
    props.onSelect?.(thread);
    setThread(thread.id);
    after(() => root.current?.querySelector<HTMLElement>("[data-slot='comment-thread']")?.focus());
  }
  const indexOf = (id: string | undefined) => commentPanelRowIndex(root.current, id);
  const returnFocus = useRef<{ id: string | undefined; at: number }>(undefined);
  useEffect(() => {
    const target = returnFocus.current;
    if (!target || (target.id !== undefined && opened?.id === target.id)) return;
    returnFocus.current = undefined;
    commentPanelFocusTarget(root.current, target.id, target.at)?.focus();
  });
  function close(id = opened?.id, focus = true, at = indexOf(id)) {
    if (latest.current.threadId !== null) setThread(null);
    if (focus) returnFocus.current = { id, at };
  }

  const attachmentsOn = attachments.enabled();

  const threadView = (thread: CommentThreadModel) => (
    <CommentThread
      accept={accept}
      attachmentUrl={attachmentUrl}
      attachments={attachmentsOn}
      can={can}
      detached={state.positions.get(thread.id)?.detached === true}
      dismissible={false}
      key={commentThreadKey(thread)}
      navigation={inline ? "close" : "back"}
      onClose={() => close()}
      onDelete={async (messageId) => {
        const at = indexOf(thread.id);
        if (!(await state.remove(thread.id, messageId)) && latest.current.threadId === thread.id) close(thread.id, true, at);
      }}
      onEdit={(messageId, text, ids) => state.edit(thread.id, messageId, text, ids)}
      onReopen={() => state.reopen(thread.id)}
      onReply={async (text, ids, list) => {
        const prepared = await attachments.prepare(list);
        return state.reply(thread.id, text, ids, prepared.attachments, prepared.files);
      }}
      onResolve={() => state.resolve(thread.id)}
      people={people}
      readOnly={readOnly}
      thread={thread}
      user={state.user}
      body={props.body}
      replyAttachments={replyAttachments}
      footer={props.footer}
      status={props.messageStatus}
      extra={props.extra}
      actions={props.actions}
      anchor={props.anchor}
      after={props.after}
      mention-item={props["mention-item"]}
      mention-empty={props["mention-empty"]}
    />
  );

  const item = (thread: CommentThreadModel) => {
    const scope = rowSlotScope(thread);
    return (
      <li ref={pinned?.id === thread.id ? trackExpandedRow : undefined} {...(inline ? { "data-thread-id": thread.id } : {})} key={commentThreadKey(thread)}>
        {pinned?.id === thread.id ? threadView(thread) : (
          <button
            {...(inline ? { "aria-expanded": "false" as const } : {})}
            data-focus-inset=""
            data-slot="comment-panel-item"
            data-status={thread.status}
            {...deliveryAttributes(thread.delivery)}
            data-thread-id={thread.id}
            onClick={() => select(thread)}
            type="button"
          >
            {rowSlot !== undefined ? renderSlot(rowSlot, scope) : (
              <CommentRow
                detached={state.positions.get(thread.id)?.detached === true}
                preview={preview !== undefined ? renderSlot(preview, scope) : undefined}
                site={state.scope === "site"}
                thread={thread}
                unnumbered={unnumbered}
              />
            )}
          </button>
        )}
      </li>
    );
  };
  const items = (threads: CommentThreadModel[], label: string, key?: string) => <ol aria-label={label} data-slot="comment-panel-items" key={key}>{threads.map(item)}</ol>;

  const list = () => {
    const filter = (value: CommentStatus, label: string, count: number) => (
      <Button
        aria-checked={status === value}
        color="neutral"
        data-slot="comment-panel-filter"
        data-state={status === value ? "on" : "off"}
        onClick={() => setStatus(value)}
        onKeyDown={(event) => {
          if (!isCommentPanelArrow(event.key)) return;
          event.preventDefault();
          const radios = event.currentTarget.closest("[role=radiogroup]");
          setStatus(value === "open" ? "resolved" : "open");
          after(() => radios?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus());
        }}
        role="radio"
        size="xs"
        tabIndex={status === value ? 0 : -1}
        variant={status === value ? "soft" : "ghost"}
      >
        {`${label} `}<RollNumber value={count} />
      </Button>
    );
    const empty = commentPanelEmpty({ failed: state.status === "error", loading: state.status === "loading" && state.threads.length === 0, status });
    return (
      <>
        <header data-slot="comment-panel-header">
          {heading ? <h2 data-slot="comment-panel-title">{title}</h2> : null}
          <div aria-label="Filter comments" data-slot="comment-panel-filters" role="radiogroup">
            {filter("open", "Open", state.counts.open)}
            {filter("resolved", "Resolved", state.counts.resolved)}
          </div>
          {sources?.length ? (
            <div aria-label="Sources" data-slot="comment-panel-sources" role="group">
              {sources.map((source) => {
                const on = activeSources.includes(source.id);
                const Icon = source.icon;
                return (
                  <Button
                    aria-pressed={on}
                    color="neutral"
                    data-slot="comment-panel-source"
                    icon={typeof Icon === "string" ? Icon : undefined}
                    key={source.id}
                    onClick={() => toggleSource(source.id)}
                    size="xs"
                    variant={on ? "soft" : "ghost"}
                  >
                    {Icon && typeof Icon !== "string" ? <Icon aria-hidden="true" data-slot="icon" /> : null}
                    <span>{source.label}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}
          {listActions !== undefined ? <div data-slot="comment-panel-actions">{listActions}</div> : null}
        </header>
        {rows.length === 0 ? (
          <p data-slot="comment-panel-empty" role="status">{empty}</p>
        ) : group || groups.some((entry) => entry.label !== undefined) ? (
          <div data-slot="comment-panel-groups">
            {groups.map(({ label, threads }) => label === undefined ? items(threads, title, "ungrouped") : (
              <section aria-label={label} data-slot="comment-panel-group" key={label}>
                <h3 data-slot="comment-panel-group-header">{groupHeader !== undefined ? renderSlot(groupHeader, { group: label, threads }) : label}</h3>
                {items(threads, label)}
              </section>
            ))}
          </div>
        ) : items(rows, title)}
      </>
    );
  };

  return (
    <CommentsProvider value={state}>
      <section
        aria-label={single ? commentTitle(single) : title}
        data-comments-ui=""
        data-slot="comment-panel"
        data-variant={variant}
        data-view={single ? "thread" : "list"}
        ref={root}
      >
        {single ? threadView(single) : list()}
        {readOnly || !composer ? null : (
          <PanelComposer
            visible={!single}
            accept={accept}
            allowEmpty={allowEmpty}
            attachments={attachments}
            attachmentsOn={attachmentsOn}
            extra={props.extra}
            mention-empty={props["mention-empty"]}
            mention-item={props["mention-item"]}
            people={people}
            state={state}
          />
        )}
      </section>
    </CommentsProvider>
  );
}
