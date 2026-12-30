import type { CommentThread, CommentUser } from "@vite-hub/comments/client";
import { displayName } from "../../registry/comments/person.ts";

const chat1Line = "M9.741 15.966c-.842-.226-.996-1.396-.241-1.832c.175-.101.302-.121.5-.134h2c.36.024.68.178.866.5c.132.228.168.504.1.759c-.122.453-.515.711-.966.741h-2Zm0-4c-.842-.226-.996-1.396-.241-1.832c.175-.101.302-.121.5-.134h5c.451.03.844.288.966.741c.176.656-.327 1.217-.966 1.259h-5ZM5.92 21.997C4.253 21.885 3.051 20.684 3 19v-6.5c.017-.987.146-1.962.453-2.903c1.359-4.17 5.432-6.945 9.827-6.565a9.5 9.5 0 0 1 4.634 1.661c5.681 3.984 5.369 12.434-.587 15.99c-1.465.875-3.129 1.288-4.827 1.317H6Zm5.993-16.974c-3.01.233-5.655 2.334-6.565 5.213c-.235.744-.333 1.505-.348 2.283v6.441c.016.389.184.741.542.926c.159.082.321.107.498.114h6.441c1.155-.022 2.274-.252 3.317-.762a7.57 7.57 0 0 0 3.178-2.954c3.055-5.216-1.053-11.724-7.063-11.261";
const chat1Fill = "M13.209 3.026a9.5 9.5 0 0 1 4.464 1.505c6.242 4.059 5.583 13.444-1.168 16.586c-1.264.588-2.616.857-4.005.883H6a3.2 3.2 0 0 1-1.168-.236C3.705 21.288 3.04 20.201 3 19v-6.5c.017-.933.132-1.848.402-2.744c1.279-4.249 5.386-7.056 9.807-6.73M10 14c-.923.053-1.385 1.171-.625 1.78c.184.149.392.207.625.22h2c.383-.022.725-.206.898-.56a1 1 0 0 0 0-.88c-.173-.354-.515-.538-.898-.56Zm0-4c-1.205.069-1.363 1.709-.229 1.974L10 12h5c.46-.026.865-.305.974-.771c.15-.645-.344-1.193-.974-1.229Z";

/** The path of the comment bubble: filled when `active`. */
export function commentIconPath(active: boolean = false): string {
  return active ? chat1Fill : chat1Line;
}

export interface CommentPinLabelInput {
  author?: CommentUser;
  draft: boolean;
  excerpt?: string;
  number?: number;
  status: string;
}

/** The accessible name of a pin: "New comment" for a draft, else its number, author, excerpt and whether it is resolved. */
export function commentPinLabel({ author, draft, excerpt, number, status }: CommentPinLabelInput): string {
  if (draft) return "New comment";
  const by = author ? ` by ${displayName(author)}` : "";
  const text = excerpt ? `: ${excerpt}` : "";
  const shown = number === undefined ? "" : ` ${number}`;
  return `Comment${shown}${by}${text}${status === "resolved" ? ", resolved" : ""}`;
}

/**
 * Tells a pin's owner when the pointer or the keyboard is on it: `hover` when either arrives, `leave` when the last one
 * goes. The pin keeps the two apart, so a blur while the pointer is still over it does not leave.
 */
export function createPinHover(host: { hover: () => void; leave: () => void }) {
  let pointed = false;
  let focused = false;
  return {
    blur() {
      focused = false;
      if (!pointed) host.leave();
    },
    focus() {
      focused = true;
      host.hover();
    },
    pointerenter() {
      pointed = true;
      host.hover();
    },
    pointerleave() {
      pointed = false;
      if (!focused) host.leave();
    },
  };
}

/** The accessible name of the trigger: the open count and the comments that are new since the user last looked. */
export function commentTriggerName({ active, count, unseen }: { active?: boolean; count?: number; unseen?: number }): { fresh: number; name: string } {
  const fresh = (active ? 0 : unseen) ?? 0;
  return {
    fresh,
    name: ["Comments", count && `${count} open`, fresh && `${fresh} new since you last looked`].filter(Boolean).join(", "),
  };
}

export interface CommentSelectionAction {
  name: "comment" | "suggest";
  label: string;
  hint: string;
  key: string;
}

/** The actions of the selection bar: Comment, and Suggest when the bar `suggest`s. */
export function commentSelectionActions(suggest: boolean): CommentSelectionAction[] {
  return [
    { name: "comment", label: "Comment", hint: "Comment on the selected text", key: "C" },
    ...(suggest ? [{ name: "suggest" as const, label: "Suggest", hint: "Suggest new words", key: "E" }] : []),
  ];
}

export const commentScopes = [{ value: "page", label: "This page" }, { value: "site", label: "All pages" }] as const;

export interface CommentFilterItem {
  key: "open" | "resolved" | "mine";
  label: string;
  count?: number;
}

export function commentFilterItems(counts: { open: number; resolved: number }): CommentFilterItem[] {
  return [
    { key: "open", label: "Open", count: counts.open },
    { key: "resolved", label: "Resolved", count: counts.resolved },
    { key: "mine", label: "Mine" },
  ];
}

/** What the list says when it has no row. */
export function commentListEmpty(state: { status: string; threads: number }): string {
  if (state.status === "loading" && state.threads === 0) return "Loading comments.";
  if (state.status === "error") return "The comments could not load.";
  return "No comments here.";
}

export interface CommentListClick {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  button: number;
  preventDefault: () => void;
}

/**
 * A click on a row of the list: a plain click opens the thread, on this page and scrolled to, or goes to the page that
 * holds it once the open composer lets go. A modified click is left to the browser, which opens the link.
 */
export function selectCommentRow(
  comments: {
    subject: { kind: string; id: string };
    open: (thread: CommentThread, options: { scroll: boolean }) => unknown;
    close: () => boolean;
    link: (thread: CommentThread) => string;
  },
  thread: CommentThread,
  event: CommentListClick,
  navigate: ((href: string) => void) | undefined,
): void {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  const here = thread.subject.kind === comments.subject.kind && thread.subject.id === comments.subject.id;
  if (here) comments.open(thread, { scroll: true });
  else if (comments.close()) (navigate ?? ((href: string) => window.location.assign(href)))(comments.link(thread));
}
