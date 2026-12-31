/**
 * What `CommentReply` and `CommentThread` do besides rendering, without a framework: error text, links, attachments,
 * who a message mentions, who the thread knows, whether a sent draft may be cleared, the menu of More actions, the click
 * outside a thread, and the one-task-at-a-time wrapper. The Vue parts and the React and Svelte ports call these, and
 * each keeps its own state.
 */
import { isRecord } from "@vite-hub/internal/object";
import { hasMention, matchMentionNames, type CommentMessage, type CommentThread, type CommentUser } from "@vite-hub/comments/client";
import { displayName } from "../../registry/comments/person.ts";
import type { CommentAttachmentUrl, CommentThreadMenuItem } from "../../registry/comments/types.ts";
import { consumedPointerEvents, pathOf, shakeDirtyComposers, swallowNextClick } from "./comments-core.ts";

const imageExtensions = new Set(["apng", "avif", "bmp", "gif", "heic", "jpeg", "jpg", "png", "svg", "webp"]);

/** The text to show for a failure: the message of an `Error`, from any realm, else a fixed line. */
export function commentErrorReason(error: unknown): string {
  return isRecord(error) && typeof error.message === "string" ? error.message : "That did not work. Try again.";
}

const fileName = (key: string) => key.split(/[/\\]/).at(-1) || key;

/** `value` when it is a URL with one of the `protocols`, such as `["https:"]`, else `undefined`. A relative URL counts as `https:`. */
export function commentLinkHref(value: string | undefined, protocols: readonly string[]): string | undefined {
  if (!value) return undefined;
  try {
    return protocols.includes(new URL(value, "https://vitehub.invalid").protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The "via" line of a message that an agent wrote: its text, and the link when the message is not `compact` and the agent has an http(s) URL. */
export function commentVia({ actor }: CommentMessage, compact: boolean): { text: string; href: string | undefined } | undefined {
  if (!actor?.via) return undefined;
  return { href: compact ? undefined : commentLinkHref(actor.url, ["http:", "https:"]), text: `via ${actor.via}` };
}

export interface CommentAttachmentImage {
  key: string;
  name: string;
  src: string;
}

export interface CommentAttachmentFile {
  /** The link, when the attachment has an http(s) or blob URL. */
  href: string | undefined;
  key: string;
  name: string;
}

/** The attachments of a message: the pictures that can open full size, and the rest as files, with a link when they have one. */
export function commentAttachmentItems(message: CommentMessage, url: CommentAttachmentUrl | undefined): { images: CommentAttachmentImage[]; files: CommentAttachmentFile[] } {
  const items = message.attachments.map((key) => {
    const found = url?.(key);
    const link = typeof found === "string" ? { url: found } : found;
    const name = link?.name || fileName(key);
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
    const href = commentLinkHref(link?.url, ["http:", "https:", "blob:"]);
    const image = href !== undefined && (link?.type ? link.type.startsWith("image/") : extension === undefined || imageExtensions.has(extension));
    return { href, image, key, name };
  });
  return {
    images: items.flatMap((item) => (item.image && item.href ? [{ key: item.key, name: item.name, src: item.href }] : [])),
    files: items.filter((item) => !item.image).map(({ href, key, name }) => ({ href, key, name })),
  };
}

export interface CommentMentionedName {
  id: string;
  name: string;
}

/**
 * The people that a message mentions, with the name to show for each. `known` lists the people that the reader knows,
 * and a later entry replaces an earlier one with the same id. Without a stored name, it is the one that the text holds.
 */
export function commentMentionedNames(message: CommentMessage, known: readonly CommentUser[]): CommentMentionedName[] {
  if (message.mentions.length === 0) return [];
  const byId = new Map<string, CommentUser>();
  for (const person of known) byId.set(person.id, person);
  const matched = matchMentionNames(message.body, message.mentions.map((id) => {
    const person = byId.get(id);
    return { id, names: [message.mentionNames?.[id], person && displayName(person), person?.username] };
  }));
  return message.mentions.flatMap((id) => {
    const person = byId.get(id);
    const name = message.mentionNames?.[id] ?? matched.get(id) ?? (person ? displayName(person) : undefined);
    return name ? [{ id, name }] : [];
  });
}

/**
 * The ids that an edit of `message` saves. A body that did not change keeps the mentions of the message. A changed one
 * keeps the mentions whose `@name` is still in the text, and adds the ones that the composer picked.
 */
export function commentSavedMentions(message: CommentMessage, submit: { body: string; mentions: readonly string[]; mentionNames?: Record<string, string> }, names: readonly CommentMentionedName[]): string[] {
  if (submit.body === message.body && !submit.mentionNames) return [...new Set([...message.mentions, ...submit.mentions])];
  const labels = new Map(Object.entries(submit.mentionNames ?? {}));
  const added = [...labels].filter(([id]) => !message.mentions.includes(id));
  for (const { id, name } of names) {
    if (!submit.mentions.includes(id) && added.some(([, label]) => hasMention(`@${name}`, label))) continue;
    if (!labels.has(id)) labels.set(id, name);
  }
  const kept = matchMentionNames(submit.body, Array.from(labels, ([id, name]) => ({ id, names: [name] })));
  return [...new Set([...kept.keys(), ...submit.mentions.filter((id) => !labels.has(id))])];
}

/** The people of a thread, once each: the `extra` people, the authors, and the signed-in user. */
export function commentThreadPeople(thread: CommentThread, extra: readonly CommentUser[], user: CommentUser | undefined): CommentUser[] {
  const seen = new Map<string, CommentUser>();
  for (const person of [...extra, thread.author, ...thread.messages.map((message) => message.author), ...(user ? [user] : [])]) seen.set(person.id, person);
  return [...seen.values()];
}

/** The ids of the people who wrote in the thread. The mention menu lists them first. */
export const commentThreadParticipants = (thread: CommentThread): string[] => [...new Set([thread.author.id, ...thread.messages.map((message) => message.author.id)])];

/** The draft of a reply box as it was when Send was pressed. */
export interface CommentReplyDraft {
  reply: string;
  mentions: readonly string[];
  files: readonly File[];
}

export interface CommentReplySnapshot extends CommentReplyDraft {
  mentionIds: string[];
  fileList: File[];
}

/** Keeps the draft at the moment of a send, to tell afterwards whether the reader changed it. */
export const commentReplySnapshot = (draft: CommentReplyDraft): CommentReplySnapshot => ({ ...draft, fileList: [...draft.files], mentionIds: [...draft.mentions] });

/** Whether the draft is still the one that was sent, so the box may be cleared. A new text, list, or entry in a list says the reader went on writing. */
export function commentReplyUnchanged(snapshot: CommentReplySnapshot, current: CommentReplyDraft): boolean {
  return (
    current.reply === snapshot.reply &&
    current.mentions === snapshot.mentions &&
    current.files === snapshot.files &&
    snapshot.mentions.length === snapshot.mentionIds.length &&
    snapshot.mentionIds.every((id, index) => id === snapshot.mentions[index]) &&
    snapshot.files.length === snapshot.fileList.length &&
    snapshot.fileList.every((file, index) => file === snapshot.files[index])
  );
}

/**
 * The groups of the More actions menu: the host's items, with Copy link first when `onCopyLink` is set, and Delete
 * thread in a group of its own when `deletable`.
 */
export function commentThreadMenu(options: {
  menu: readonly CommentThreadMenuItem[] | undefined;
  onCopyLink: (() => void | Promise<void>) | undefined;
  deletable: boolean;
  deleteIcon: string;
  askToDelete: () => void;
}): CommentThreadMenuItem[][] {
  const actions = (options.menu ?? []).map((item) => ({ ...item, onSelect: () => item.onSelect() }));
  const { onCopyLink } = options;
  if (onCopyLink) actions.unshift({ icon: "i-lucide-link", label: "Copy link", onSelect: () => onCopyLink() });
  const items = actions.length ? [actions] : [];
  if (options.deletable) items.push([{ icon: options.deleteIcon, label: "Delete thread", onSelect: options.askToDelete }]);
  return items;
}

export const commentBackdrops = ".vh-comment-backdrop, .vh-comment-image-editor-overlay";
const outsideIgnored = `[data-slot='comment-pin'], .vh-comment-menu, ${commentBackdrops}`;

/**
 * A pointer press anywhere on the document, while a thread is open. A press inside the thread, inside one of its
 * `portals`, or on a pin, menu or backdrop does nothing. Any other press closes the thread, or shakes the composers
 * with unsent text and holds the click instead. Returns the function that stops listening, and can start again.
 */
export function watchThreadOutsidePress(host: {
  root: () => HTMLElement | null | undefined;
  portals: () => Iterable<HTMLElement | undefined>;
  enabled: () => boolean;
  close: () => void;
}): () => void {
  const handler = (event: Event) => {
    const root = host.root();
    const path = pathOf(event);
    if (!host.enabled() || !root || path.includes(root)) return;
    for (const portal of host.portals()) if (portal && path.includes(portal)) return;
    if (path.some((element) => element.matches(outsideIgnored)) || consumedPointerEvents.has(event)) return;
    consumedPointerEvents.add(event);
    const where = root.getRootNode();
    if (shakeDirtyComposers(where instanceof ShadowRoot ? where : document)) {
      event.stopPropagation();
      swallowNextClick();
    } else host.close();
  };
  document.addEventListener("pointerdown", handler, true);
  return () => document.removeEventListener("pointerdown", handler, true);
}

/** The record that a task writes. The framework observes it. */
export interface CommentTaskView {
  busy: boolean;
  error: string | undefined;
}

/**
 * Runs one task at a time. While it runs `view.busy` is `true` and a second call returns `false` at once. A failure
 * sets `view.error` to its reason and returns `false`; a task that finishes returns `true`. `onSuccess` runs before
 * `busy` ends.
 */
export function createCommentTask(view: CommentTaskView) {
  return async (task: () => Promise<unknown> | void, onSuccess?: () => void): Promise<boolean> => {
    if (view.busy) return false;
    view.busy = true;
    view.error = undefined;
    try {
      await task();
      onSuccess?.();
      return true;
    } catch (cause) {
      view.error = commentErrorReason(cause);
      return false;
    } finally {
      view.busy = false;
    }
  };
}

/** Runs a task that several may run at once. A failure sets `view.error`. */
export async function runCommentAction(view: { error: string | undefined }, task: (() => Promise<unknown> | void) | undefined): Promise<void> {
  view.error = undefined;
  try {
    await task?.();
  } catch (cause) {
    view.error = commentErrorReason(cause);
  }
}
