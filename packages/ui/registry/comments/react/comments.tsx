"use client";

import "../../core/vitehub.css";
import "../comments.css";
import type { CommentMessage, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
import {
  commentAttachmentItems,
  commentComposerLabels,
  commentComposerPlaceholders,
  commentComposerSendLabels,
  commentIcons,
  commentMentionedNames,
  commentReplySnapshot,
  commentReplyUnchanged,
  commentSavedMentions,
  commentThreadMenu,
  commentThreadParticipants,
  commentThreadPeople,
  commentVia,
  createCommentComposerCore,
  defaultCommentCan,
  mentionName,
  mentionPlugin,
  mentionTag,
  runCommentAction,
  shakeDirtyComposers,
  watchThreadOutsidePress,
} from "@vite-hub/ui/comments/core";
import type { CommentComposerSubmit, CommentComposerView, CommentThreadAction } from "@vite-hub/ui/comments/core";
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "../../attachment/react/index.ts";
import { AvatarStack } from "../../avatar-stack/react/index.ts";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Markdown } from "../../markdown/react/index.ts";
import { Marker, MarkerContent } from "../../marker/react/index.ts";
import { MotionList, RollNumber } from "../../motion/react/index.ts";
import { PromptInput, PromptInputAttach, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../../prompt-input/react/index.ts";
import { RelativeTime } from "../../relative-time/react/index.ts";
import { displayName, toPerson, writerName, writerPerson } from "../person.ts";
import { threadPreview } from "../row.ts";
import { commentHeading, commentTitle, deliveryAttributes, messagesSinceResolved } from "../status.ts";
import type {
  CommentComposerEmits,
  CommentComposerProps as CommentComposerContract,
  CommentComposerSlots,
  CommentReplyProps as CommentReplyContract,
  CommentReplySlots,
  CommentRowProps as CommentRowContract,
  CommentRowPartSlots,
  CommentThreadEmits,
  CommentThreadProps as CommentThreadContract,
  CommentThreadSlots,
} from "../types.ts";
import { CommentImageStack, ImageGallery, ThreadPortalsContext } from "./images.tsx";
import type { CommentStackImage, ThreadPortals } from "./images.tsx";
import { Button, DropdownMenu, Icon, Modal } from "./parts.tsx";
import { observe, useChange, useOptionalComments, useRerender, useStable, useTask } from "./state.ts";

const none: never[] = [];

export type CommentComposerHandle = { focus: () => void; shake: () => void };
export type CommentThreadHandle = { close: () => void };

export type CommentComposerProps = ReactProps<CommentComposerContract, CommentComposerEmits, CommentComposerSlots<ReactNode>> & { ref?: Ref<CommentComposerHandle> };
export type CommentReplyProps = ReactProps<CommentReplyContract, NoEmits, CommentReplySlots<ReactNode> & Pick<CommentComposerSlots<ReactNode>, "mention-item" | "mention-empty">>;
export type CommentThreadProps = ReactProps<CommentThreadContract, CommentThreadEmits, Omit<CommentThreadSlots<ReactNode>, "attachments">> & { replyAttachments?: CommentReplyProps["attachments"]; ref?: Ref<CommentThreadHandle> };
export type CommentRowProps = ReactProps<CommentRowContract, NoEmits, CommentRowPartSlots>;

export function CommentComposer(props: CommentComposerProps) {
  const {
    value, mentions, variant = "comment", placeholder, label, maxlength, attachLabel, submitLabel, submitTitle, busy = false, error,
    accept, layout = "box", size = "md", frame = "field", extra, actions, previewImage, "mention-item": mentionItem, "mention-empty": mentionEmpty, ref,
  } = props;
  const rerender = useRerender();
  const comments = useOptionalComments();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [text, setText] = useModel(value, "", props.onValueChange);
  const [ids, setIds] = useModel<string[]>(mentions, none, props.onMentionsChange);
  const latest = useRef({ ...props, text, ids, setText, setIds, comments });
  latest.current = { ...props, text, ids, setText, setIds, comments };
  const waiting = useRef<Array<() => void>>([]);

  const [machine] = useState(() => {
    const picked = new Map(Object.entries(props.initialMentionNames ?? {}));
    const view = observe<CommentComposerView>({ dragging: false, escaped: false, hint: undefined, localFiles: [], menu: null, multiline: false, pastedReply: undefined, shaking: null }, rerender);
    const now = () => latest.current;
    const core = createCommentComposerCore({
      accept: () => now().accept,
      allowEmpty: () => now().allowEmpty,
      attachments: () => now().attachments ?? true,
      bubbleEscape: () => now().bubbleEscape ?? false,
      busy: () => now().busy ?? false,
      cancel: () => now().onCancel?.(),
      files: () => now().files,
      guard: () => now().guard ?? true,
      layout: () => now().layout ?? "box",
      mentions: () => now().ids,
      menuId: id,
      personOf: (person) => [...(now().people ?? none), ...(now().comments?.people ?? none)].find((entry) => entry.id === person),
      participants: () => now().participants ?? none,
      picked,
      root: () => root.current,
      search: () => {
        const { comments: state, people: list = none, users: find } = now();
        if (find) return find;
        if (state) return state.users;
        return list.length > 0 ? async () => list : undefined;
      },
      self: () => now().user?.id ?? now().comments?.user?.id,
      setFiles: (next) => now().onFilesChange?.(next),
      setMentions: (next) => now().setIds(next),
      setValue: (next) => now().setText(next),
      settled: () => new Promise<void>((resolve) => {
        waiting.current.push(resolve);
        rerender();
      }),
      submit: (payload) => now().onSubmit?.(payload),
      value: () => now().text,
      variant: () => now().variant ?? "comment",
      view,
    });
    return { core, view };
  });
  const { core, view } = machine;
  const shown = core.shownValue();
  const list = core.files();
  const fileParts = list.map(core.partOf);
  const removeFile = (index: number) => core.keepParts(fileParts.filter((_, at) => at !== index));
  const stackImages: CommentStackImage[] = [];
  const others: Array<{ file: (typeof fileParts)[number]; index: number; key: string }> = [];
  const indices = new Map<string, number>();
  fileParts.forEach((file, index) => {
    const key = indices.has(file.url) ? `${file.url}#${index}` : file.url;
    indices.set(key, index);
    if (file.mediaType.startsWith("image/")) stackImages.push({ key, name: file.filename ?? "Picture", url: file.url });
    else others.push({ file, index, key });
  });

  useLayoutEffect(() => {
    for (const resolve of waiting.current.splice(0)) resolve();
    const field = root.current?.querySelector("textarea");
    if (field && field.defaultValue !== "") field.defaultValue = "";
  });
  useImperativeHandle(ref, () => ({ focus: () => core.focus(), shake: core.shake }), [core]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const { on } = core;
    const listeners: Array<[string, (event: never) => void, boolean]> = [
      ["keydown", on.keydownCapture, true],
      ["keyup", on.select, true],
      ["click", on.select, true],
      ["select", on.select, true],
      ["paste", on.pasteCapture, true],
      ["paste", on.paste, false],
      ["dragover", on.dragover, false],
      ["dragleave", on.dragleave, false],
      ["drop", on.drop, false],
      ["change", on.changeCapture, true],
    ];
    for (const [type, handler, capture] of listeners) {
      // SAFETY: the listener table holds handlers of several event types, and each one is added under its own type.
      element.addEventListener(type, handler as EventListener, capture);
    }
    const stop = core.connect();
    if (latest.current.autofocus ?? true) core.focus();
    return () => {
      stop();
      for (const [type, handler, capture] of listeners) {
        // SAFETY: the same table entry that was added.
        element.removeEventListener(type, handler as EventListener, capture);
      }
    };
  }, [core]);
  useChange([text, list], () => core.sync.content());
  // SAFETY: useChange keeps the previous dependencies as a tuple whose first item is `list`.
  useChange([list], (previous) => core.sync.files(list, previous[0] as File[]));
  useChange([shown, layout, size], () => core.sync.lines(), true);
  useChange([busy], () => core.sync.busy());

  const attach = core.attachmentsOn()
    ? <PromptInputAttach disabled={busy} label={attachLabel} variant={layout === "row" ? "ghost" : "outline"}><Icon name={commentIcons.plus} /></PromptInputAttach>
    : null;
  const field = <PromptInputTextarea maxlength={maxlength} />;
  const menu = view.menu;

  return (
    <div
      data-busy={busy ? "true" : undefined}
      data-dirty={core.hasContent() ? "true" : undefined}
      data-dragging={view.dragging ? "true" : undefined}
      data-frame={frame}
      data-layout={layout}
      data-multiline={view.multiline ? "true" : undefined}
      data-shake={view.shaking ?? undefined}
      data-size={size}
      data-slot="comment-composer"
      data-variant={variant}
      onInput={(event) => core.on.inputCapture(event.nativeEvent)}
      ref={root}
    >
      <div data-slot="comment-composer-box">
        {extra !== undefined ? <div data-slot="comment-composer-extra">{extra}</div> : null}
        <PromptInput
          accept={accept}
          aria-label={label ?? commentComposerLabels[variant]}
          files={fileParts}
          filterFiles={(added) => {
            core.addFiles(added);
            return [];
          }}
          onFilesChange={core.keepParts}
          onSubmit={core.submit}
          onValueChange={setText}
          placeholder={placeholder ?? commentComposerPlaceholders[variant]}
          readonly={busy}
          submitLabel={submitLabel ?? commentComposerSendLabels[variant]}
          value={shown}
        >
          {core.attachmentsOn() ? (
            <>
              <CommentImageStack
                disabled={busy}
                images={stackImages}
                onRemove={(key) => {
                  const index = indices.get(key);
                  if (index !== undefined) removeFile(index);
                }}
                origin={core.takeOrigin}
                previewImage={previewImage}
              />
              {others.length > 0 ? (
                <AttachmentGroup data-slot="prompt-input-attachments">
                  {others.map(({ file, index, key }) => (
                    <Attachment key={key} size="xs">
                      <AttachmentMedia kind="icon"><Icon name={commentIcons.file} /></AttachmentMedia>
                      <AttachmentContent><AttachmentTitle>{file.filename ?? file.mediaType}</AttachmentTitle></AttachmentContent>
                      <AttachmentActions>
                        <AttachmentAction disabled={busy} label={`Remove ${file.filename ?? "attachment"}`} onClick={() => removeFile(index)}>
                          <Icon name={commentIcons.close} />
                        </AttachmentAction>
                      </AttachmentActions>
                    </Attachment>
                  ))}
                </AttachmentGroup>
              ) : null}
            </>
          ) : null}
          {layout === "box" ? field : null}
          <PromptInputToolbar>
            {view.multiline ? null : attach}
            {layout === "row" ? field : null}
            {view.multiline ? attach : null}
            <PromptInputSubmit title={submitTitle}><Icon name={commentIcons.arrowUp} /></PromptInputSubmit>
            {actions}
          </PromptInputToolbar>
        </PromptInput>
        {menu && menu.items.length === 0 ? (
          <div data-slot="comment-composer-mentions" data-state={menu.failed ? "error" : "empty"} popover="manual" role="status">
            <p data-slot="comment-composer-mention-empty">
              {mentionEmpty !== undefined
                ? renderSlot(mentionEmpty, { failed: menu.failed, query: menu.query })
                : menu.failed ? "Couldn’t load people." : menu.query ? "No matches. You can still send as text." : "No one here to mention yet."}
            </p>
            {menu.failed ? <Button color="neutral" label="Retry" onClick={core.retryLookup} size="xs" type="button" variant="ghost" /> : null}
          </div>
        ) : menu ? (
          <ul aria-label="People" data-slot="comment-composer-mentions" id={`${id}-list`} popover="manual" role="listbox">
            {menu.items.map((person, index) => {
              const active = index === menu.index;
              return (
                <li
                  aria-selected={active}
                  data-slot="comment-composer-mention"
                  id={core.optionId(index)}
                  key={person.id}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    core.choose(person);
                  }}
                  role="option"
                >
                  {mentionItem !== undefined ? renderSlot(mentionItem, { active, person }) : (
                    <>
                      <AvatarStack aria-hidden="true" people={[toPerson(person)]} size="sm" />
                      <span data-slot="comment-composer-mention-label">
                        <span data-slot="comment-composer-mention-name">{displayName(person)}</span>
                        {mentionName(person, menu.items) !== displayName(person) ? <span data-slot="comment-composer-mention-username">{`@${person.username}`}</span> : null}
                      </span>
                      {person.kind === "agent" ? <span data-slot="comment-composer-mention-kind">Agent</span> : null}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {(error ?? view.hint) ? <p data-slot="comment-composer-error" role="alert">{error ?? view.hint}</p> : null}
        <p aria-live="polite" data-slot="comment-composer-status">{view.escaped ? "Press Esc again to discard." : ""}</p>
      </div>
    </div>
  );
}

const MentionContext = createContext<{ mentions: readonly string[]; self: string | undefined }>({ mentions: none, self: undefined });

function MentionChip({ label = "", user = "" }: { label?: string; user?: string }) {
  const { mentions, self } = useContext(MentionContext);
  const text = `@${label}`;
  return mentions.includes(user) ? <span data-self={user === self ? "true" : undefined} data-slot="comment-mention">{text}</span> : text;
}

const bodyComponents = { [mentionTag]: MentionChip };

function ReplyVia({ message, compact }: { message: CommentMessage; compact: boolean }) {
  const via = commentVia(message, compact);
  if (!via) return null;
  return <span data-slot="comment-reply-via">{via.href ? <a href={via.href} rel="noreferrer" target="_blank">{via.text}</a> : via.text}</span>;
}

function ReplyAttachments({ message, url }: { message: CommentMessage; url: CommentReplyProps["attachmentUrl"] }) {
  if (message.attachments.length === 0) return null;
  const { images, files } = commentAttachmentItems(message, url);
  return (
    <>
      {images.length > 0 ? <ImageGallery images={images} /> : null}
      {files.length > 0 ? (
        <AttachmentGroup data-slot="comment-reply-attachments">
          {files.map((item) => (
            <Attachment key={item.key} size="xs">
              <AttachmentMedia kind="icon"><Icon name={commentIcons.file} /></AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{item.href ? <a href={item.href} rel="noreferrer" target="_blank">{item.name}</a> : item.name}</AttachmentTitle>
              </AttachmentContent>
            </Attachment>
          ))}
        </AttachmentGroup>
      ) : null}
    </>
  );
}

export const CommentReply = memo(function CommentReply(props: CommentReplyProps) {
  const { message, user, editable = false, deletable, compact = false, confirmDelete = false, size = "md", people = none, users, attachmentUrl, onEdit, onDelete, body, attachments, footer, status } = props;
  const comments = useOptionalComments();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<string[]>(none);
  const { run, view: task } = useTask();
  const current = useRef({ draft, picked });
  current.current = { draft, picked };

  const self = user?.id ?? comments?.user?.id;
  const names = useStable(
    message.mentions.length === 0
      ? none
      : commentMentionedNames(message, [...(comments?.people ?? none), ...people, ...(user ? [user] : [])]),
  );
  const namesKeyRef = useRef<{ names: typeof names; version: number }>({ names, version: 0 });
  if (namesKeyRef.current.names !== names) {
    namesKeyRef.current = { names, version: namesKeyRef.current.version + 1 };
  }
  const namesVersion = namesKeyRef.current.version;
  const plugins = useMemo(() => (names.length > 0 ? [mentionPlugin(names)] : undefined), [names]);
  const chips = useMemo(() => ({ mentions: message.mentions, self }), [message.mentions, self]);
  const canEdit = editable && onEdit !== undefined;
  const canDelete = (deletable ?? editable) && onDelete !== undefined;

  function startEdit() {
    setDraft(message.body);
    setPicked([...message.mentions]);
    task.error = undefined;
    setEditing(true);
  }
  async function save(submit: CommentComposerSubmit) {
    if (!onEdit) return;
    const submitted = current.current;
    const saved = commentSavedMentions(message, submit, names);
    if (await run(() => onEdit(message.id, submit.body, saved, ...(submit.mentionNames ? [submit.mentionNames] : []))) && current.current.draft === submitted.draft && current.current.picked === submitted.picked) setEditing(false);
  }
  async function remove() {
    if (!onDelete) return;
    if (await run(() => onDelete(message.id))) setConfirming(false);
  }

  const delivery = message.delivery;
  const outbox = comments?.outbox;
  const mayEdit = !compact && delivery !== undefined && editable;
  const mayDelete = !compact && delivery !== undefined && (deletable ?? editable);

  return (
    <div
      data-compact={compact ? "true" : undefined}
      data-editing={editing ? "true" : undefined}
      {...deliveryAttributes(delivery)}
      data-size={size}
      data-slot="comment-reply"
    >
      <div data-slot="comment-reply-content">
        <div data-slot="comment-reply-header">
          <AvatarStack aria-hidden="true" people={[writerPerson(message)]} size="sm" />
          <span data-agent={message.actor ? "true" : undefined} data-slot="comment-reply-author">{writerName(message)}</span>
          <ReplyVia compact={compact} message={message} />
          <RelativeTime at={message.createdAt} data-slot="comment-reply-time" />
          {message.editedAt ? <span data-slot="comment-reply-edited">edited</span> : null}
        </div>
        {editing ? (
          <CommentComposer
            autofocus
            busy={task.busy}
            error={task.error}
            layout="row"
            mention-empty={props["mention-empty"]}
            mention-item={props["mention-item"]}
            initialMentionNames={message.mentionNames}
            mentions={picked}
            onCancel={() => {
              if (!task.busy) setEditing(false);
            }}
            onMentionsChange={setPicked}
            onSubmit={save}
            onValueChange={setDraft}
            people={people}
            size={size}
            users={users}
            value={draft}
            variant="edit"
          />
        ) : body !== undefined ? renderSlot(body, { message }) : (
          <MentionContext value={chips}>
            <Markdown components={bodyComponents} key={namesVersion} plugins={plugins} value={message.body} />
          </MentionContext>
        )}
        {editing || compact ? null : attachments !== undefined ? renderSlot(attachments, { message }) : <ReplyAttachments message={message} url={attachmentUrl} />}
        {editing || compact || footer === undefined ? null : <div data-slot="comment-reply-footer">{renderSlot(footer, { message })}</div>}
        {!editing && delivery && status !== undefined ? (
          <div data-slot="comment-reply-status">
            {renderSlot(status, {
              delivery,
              dismiss: outbox?.enabled && mayDelete ? async () => await outbox.dismiss(message.id) : undefined,
              edit: outbox?.enabled && mayEdit ? async (text: string, ids?: string[]) => await outbox.edit(message.id, text, ids) : undefined,
              message,
              retry: outbox?.enabled && mayEdit ? async () => { await outbox.retry(message.id); } : undefined,
            })}
          </div>
        ) : null}
        {confirming ? (
          <div aria-label="Confirm delete" data-slot="comment-reply-confirm" role="group">
            <p>Delete this comment and every reply to it?</p>
            <Button color="error" label="Delete thread" loading={task.busy} onClick={() => void remove()} size="xs" />
            <Button color="neutral" label="Cancel" onClick={() => setConfirming(false)} size="xs" variant="ghost" />
          </div>
        ) : null}
        {!editing && task.error ? <p data-slot="comment-reply-error" role="alert">{task.error}</p> : null}
      </div>
      {(canEdit || canDelete) && !editing && !confirming && !compact ? (
        <div data-slot="comment-reply-actions">
          {canEdit ? <Button aria-label="Edit" color="neutral" icon={commentIcons.edit} onClick={startEdit} size="xs" variant="ghost" /> : null}
          {canDelete ? (
            <Button aria-label="Delete" color="neutral" icon={commentIcons.delete} onClick={() => (confirmDelete ? setConfirming(true) : void remove())} size="xs" variant="ghost" />
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

function ResolvedMarker({ thread }: { thread: CommentThreadModel }) {
  const by = thread.resolvedBy ? ` by ${writerName({ author: thread.resolvedBy, ...(thread.resolvedActor ? { actor: thread.resolvedActor } : {}) })}` : "";
  return <Marker render={({ props, children }) => <div {...props} data-variant="separator">{children}</div>}><MarkerContent>{`Resolved${by}`}</MarkerContent></Marker>;
}

interface ThreadReplyComposerProps {
  accept?: string;
  attachments: boolean;
  busy: boolean;
  defaultFiles: File[];
  defaultMentions: string[];
  defaultReply: string;
  error?: string;
  extra?: CommentThreadProps["extra"];
  files?: File[];
  "mention-empty"?: CommentThreadProps["mention-empty"];
  "mention-item"?: CommentThreadProps["mention-item"];
  mentions?: string[];
  onCancel: () => void;
  onFilesChange?: CommentThreadProps["onFilesChange"];
  onMentionsChange?: CommentThreadProps["onMentionsChange"];
  onReply?: CommentThreadProps["onReply"];
  onReplyChange?: CommentThreadProps["onReplyChange"];
  participants: string[];
  people: CommentUser[];
  reply?: string;
  size: CommentThreadProps["size"];
  user?: CommentUser;
  users?: CommentComposerProps["users"];
}

function ThreadReplyComposer(props: ThreadReplyComposerProps) {
  const {
    accept, attachments, busy, defaultFiles, defaultMentions, defaultReply, error, extra,
    onCancel, onReply, participants, people, size, user, users,
  } = props;
  const composer = useRef<CommentComposerHandle>(null);
  const [reply, setReply] = useModel(props.reply, defaultReply, props.onReplyChange);
  const [picked, setPicked] = useModel<string[]>(props.mentions, defaultMentions, props.onMentionsChange);
  const [files, setFiles] = useModel<File[]>(props.files, defaultFiles, props.onFilesChange);
  const [refocus, setRefocus] = useState(0);
  const { run, view: task } = useTask();
  const draft = useRef({ files, mentions: picked, reply });
  draft.current = { files, mentions: picked, reply };
  const latest = useRef({ onReply, setFiles, setPicked, setReply });
  latest.current = { onReply, setFiles, setPicked, setReply };

  useChange([refocus], () => composer.current?.focus());

  async function send(submit: CommentComposerSubmit) {
    const replyHandler = latest.current.onReply;
    if (!replyHandler) return;
    const snapshot = commentReplySnapshot(draft.current);
    await run(() => replyHandler(submit.body, [...submit.mentions], [...submit.files], ...(submit.mentionNames ? [submit.mentionNames] : [])), () => {
      if (commentReplyUnchanged(snapshot, draft.current)) {
        latest.current.setReply("");
        latest.current.setPicked([]);
        latest.current.setFiles([]);
      }
      setRefocus((count) => count + 1);
    });
  }

  return (
    <CommentComposer
      accept={accept}
      attachments={attachments}
      autofocus={false}
      busy={busy || task.busy}
      error={task.error ?? error}
      extra={extra}
      files={files}
      guard={false}
      layout="row"
      mention-empty={props["mention-empty"]}
      mention-item={props["mention-item"]}
      mentions={picked}
      onCancel={onCancel}
      onFilesChange={setFiles}
      onMentionsChange={setPicked}
      onSubmit={send}
      onValueChange={setReply}
      participants={participants}
      people={people}
      ref={composer}
      size={size}
      user={user}
      users={users}
      value={reply}
      variant="reply"
    />
  );
}

export function CommentThread(props: CommentThreadProps) {
  const {
    thread, user: given, preview = false, readOnly = false, can, busy = false, error, detached = false, people: extra = none, users: find, attachments = true, accept, attachmentUrl, navigation = "close",
    size = "md", defaultReply = "", defaultMentions = none, defaultFiles = none, onReply, onEdit, onDelete, onCopyLink, onDeleteThread, menu, onResolve, onReopen, ref,
    body, replyAttachments, footer, status, extra: composerExtra, actions, anchor: anchorSlot, after,
  } = props;
  const comments = useOptionalComments();
  const root = useRef<HTMLElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const inherited = useContext(ThreadPortalsContext);
  const [own] = useState<ThreadPortals>(() => new Set());
  const portals = inherited ?? own;
  const [confirmingThread, setConfirmingThread] = useState<string>();
  const { view: task } = useTask();
  const latest = useRef(props);
  latest.current = props;

  const person = given ?? comments?.user;
  const commentsUsers = comments?.users;
  const users = useMemo(
    () => find ?? (commentsUsers ? (query: string) => commentsUsers(query, thread.id) : undefined),
    [find, commentsUsers, thread.id],
  );
  const allowed = (action: CommentThreadAction, message?: CommentMessage) =>
    !readOnly && (can ?? comments?.can ?? defaultCommentCan(person))(action, { message, thread });
  const people = useStable(commentThreadPeople(thread, extra, person));
  const participants = useStable(commentThreadParticipants(thread));

  useEffect(() => watchThreadOutsidePress({
    close: () => latest.current.onClose?.(),
    enabled: () => !latest.current.preview && (latest.current.dismissible ?? true),
    portals: () => [confirmation.current ?? undefined, ...[...portals].map((portal) => portal.current ?? undefined)],
    root: () => root.current,
  }), [portals]);

  const act = (action: (() => Promise<unknown> | void) | undefined) => runCommentAction(task, action);

  function askToDelete() {
    if (root.current && shakeDirtyComposers(root.current)) {
      task.error = "Send or clear your draft before deleting this thread.";
      return;
    }
    task.error = undefined;
    setConfirmingThread(thread.id);
  }
  const close = useCallback(() => {
    if (root.current && shakeDirtyComposers(root.current)) return;
    latest.current.onClose?.();
  }, []);
  useImperativeHandle(ref, () => ({ close }), [close]);

  const resolved = thread.status === "resolved";
  const later = messagesSinceResolved(thread);
  const first = thread.messages[0];

  if (preview) {
    const replies = thread.messages.length - 1;
    return (
      <div {...deliveryAttributes(thread.delivery)} data-preview="true" data-size={size} data-slot="comment-thread" data-status={thread.status}>
        {first ? <CommentReply body={body} compact message={first} people={people} size={size} status={status} user={person} /> : null}
        {replies > 0 ? <p data-slot="comment-thread-count"><RollNumber value={replies} />{replies === 1 ? " reply" : " replies"}</p> : null}
      </div>
    );
  }

  const deletable = Boolean(onDeleteThread && first && allowed("delete", first));
  const items = commentThreadMenu({ askToDelete, deletable, deleteIcon: commentIcons.delete, menu, onCopyLink });
  const back = navigation === "back";
  const quote = thread.anchor.kind === "text" ? thread.anchor.exact : undefined;
  const lead = anchorSlot !== undefined ? renderSlot(anchorSlot, { thread }) : quote ? <blockquote data-slot="comment-thread-quote">{quote}</blockquote> : null;
  const cancel = () => setConfirmingThread(undefined);
  const mayReply = allowed("reply");
  const failure = task.error ?? error;

  return (
    <ThreadPortalsContext value={portals}>
      <section
        aria-label={commentTitle(thread)}
        {...deliveryAttributes(thread.delivery)}
        data-size={size}
        data-slot="comment-thread"
        data-status={thread.status}
        ref={root}
        role="dialog"
        tabIndex={-1}
      >
        <header data-slot="comment-thread-header">
          {back ? <Button aria-label="Back to comments" color="neutral" icon={commentIcons.arrowLeft} onClick={close} size="xs" variant="ghost" /> : null}
          <span data-slot="comment-thread-title">{commentHeading(thread)}</span>
          <span data-slot="comment-thread-spacer" />
          {actions !== undefined ? <div data-slot="comment-thread-actions">{renderSlot(actions, { thread })}</div> : null}
          {items.length ? (
            <DropdownMenu
              className={deletable ? "vh-comment-menu vh-comment-menu-delete" : "vh-comment-menu"}
              items={items}
              trigger={(trigger) => <Button {...trigger} aria-label="More actions" color="neutral" icon={commentIcons.more} size="xs" variant="ghost" />}
            />
          ) : null}
          {allowed("resolve") ? (
            <Button
              aria-label={resolved ? "Reopen" : "Resolve"}
              color="neutral"
              icon={resolved ? commentIcons.reopen : commentIcons.check}
              onClick={() => {
                if (!root.current || !shakeDirtyComposers(root.current)) void act(resolved ? onReopen : onResolve);
              }}
              size="xs"
              variant="ghost"
            />
          ) : null}
          {back ? null : <Button aria-label="Close" color="neutral" icon={commentIcons.close} onClick={close} size="xs" variant="ghost" />}
        </header>
        {deletable ? (
          <Modal content="vh-comment-confirm" onClose={cancel} open={confirmingThread === thread.id} overlay="vh-comment-backdrop" title="Delete this thread?">
            <div ref={confirmation}>
              <header>
                <strong>Delete this thread?</strong>
                <p>The comment and every reply to it go away for everyone.</p>
                <Button aria-label="Close" color="neutral" icon={commentIcons.close} onClick={cancel} size="xs" variant="ghost" />
              </header>
              <footer>
                <Button color="neutral" label="Cancel" onClick={cancel} variant="ghost" />
                <Button
                  color="error"
                  label="Delete thread"
                  onClick={() => {
                    if (confirmingThread !== thread.id) return;
                    cancel();
                    void act(onDeleteThread);
                  }}
                />
              </footer>
            </div>
          </Modal>
        ) : null}
        <MotionList render={({ props: part, children }) => <div {...part} data-slot="comment-thread-messages">{children}</div>}>
          {lead}
          {detached ? <p data-slot="comment-thread-detached" role="status">The place of this comment is no longer on the page.</p> : null}
          {thread.messages.map((message, index) => (
            <Fragment key={message.id}>
              {resolved && message === later[0] ? <ResolvedMarker thread={thread} /> : null}
              <CommentReply
                attachmentUrl={attachmentUrl}
                attachments={replyAttachments}
                body={body}
                confirmDelete={index === 0}
                deletable={allowed("delete", message)}
                editable={allowed("edit", message)}
                footer={footer}
                mention-empty={props["mention-empty"]}
                mention-item={props["mention-item"]}
                message={message}
                onDelete={onDelete}
                onEdit={onEdit}
                people={people}
                size={size}
                status={status}
                user={person}
                users={users}
              />
            </Fragment>
          ))}
          {resolved && later.length === 0 ? <ResolvedMarker thread={thread} /> : null}
          {after !== undefined ? <div data-slot="comment-thread-after">{renderSlot(after, { thread })}</div> : null}
        </MotionList>
        {!mayReply && failure ? <p role="alert">{failure}</p> : null}
        {mayReply ? (
          <ThreadReplyComposer
            accept={accept}
            attachments={attachments}
            busy={busy || task.busy}
            defaultFiles={defaultFiles}
            defaultMentions={defaultMentions}
            defaultReply={defaultReply}
            error={failure}
            extra={composerExtra}
            files={props.files}
            mention-empty={props["mention-empty"]}
            mention-item={props["mention-item"]}
            mentions={props.mentions}
            onCancel={close}
            onFilesChange={props.onFilesChange}
            onMentionsChange={props.onMentionsChange}
            onReply={onReply}
            onReplyChange={props.onReplyChange}
            participants={participants}
            people={people}
            reply={props.reply}
            size={size}
            user={person}
            users={users}
          />
        ) : null}
      </section>
    </ThreadPortalsContext>
  );
}

export const CommentRow = memo(function CommentRow({ thread, detached = false, site = false, unnumbered = false, preview }: CommentRowProps) {
  const replies = thread.messages.length - 1;
  return (
    <>
      {unnumbered ? null : <span data-slot="comment-list-number">{thread.n ? String(thread.n) : ""}</span>}
      <AvatarStack aria-hidden="true" people={[writerPerson(thread)]} size="sm" />
      <span data-slot="comment-list-body">
        <span data-slot="comment-list-text">{preview !== undefined ? preview : threadPreview(thread)}</span>
        <span data-slot="comment-list-meta">
          <span>{writerName(thread)}</span>
          <RelativeTime at={thread.updatedAt} />
          {replies > 0 ? <span>{`${replies} ${replies === 1 ? "reply" : "replies"}`}</span> : null}
          {thread.status === "resolved" ? <span>Resolved</span> : null}
          {detached ? <span data-slot="comment-list-detached">Detached</span> : null}
          {site && thread.subject.kind === "page" ? <span>{thread.subject.id}</span> : null}
        </span>
      </span>
    </>
  );
});

export type { CommentUser };
