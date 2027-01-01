/*
 * The comment panel without a framework: which rows show, how they group, the empty text, the source chips,
 * where the focus goes back after a thread closes, and the send flow of the page composer.
 * Each framework keeps the draft, busy and failure values itself and gives them to `createCommentPanelSend` as a host.
 * A send that starts after `reset()` makes the results of earlier sends stale; stale results change nothing.
 */
import type { CommentStatus, CommentSubject, CommentThread } from "@vite-hub/comments/client";
import type { CommentComposerSubmit } from "./comment-composer-core.ts";
import type { CommentAttachments } from "./comment-attachments-core.ts";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";

export function missingCommentPanelState() {
  return uiErrorDiagnostics.UI_R0002({
    message: "CommentPanel needs a comments state: put it inside CommentLayer, pass `comments`, or pass a `subject`.",
  });
}

export interface CommentPanelGroup {
  label: string | undefined;
  threads: CommentThread[];
}

const sameSubject = (a: CommentSubject, b: CommentSubject) => a.kind === b.kind && a.id === b.id;

/** The threads of the panel: those of the subject, or all of them on a site scope, with the chosen status. The pinned thread always stays. */
export function commentPanelRows(threads: readonly CommentThread[], { scope, subject, status, pinned }: { scope: string; subject: CommentSubject; status: CommentStatus; pinned?: string }): CommentThread[] {
  return threads.filter((thread) => (scope === "site" || sameSubject(thread.subject, subject)) && (thread.status === status || thread.id === pinned));
}

/** Rows in the order of their groups. The unnamed group comes first. */
export function commentPanelGroups(rows: readonly CommentThread[], group?: (thread: CommentThread) => string | undefined): CommentPanelGroup[] {
  const byLabel = new Map<string | undefined, CommentPanelGroup>();
  for (const thread of rows) {
    const label = group?.(thread);
    let entry = byLabel.get(label);
    if (!entry) {
      entry = { label, threads: [] };
      byLabel.set(label, entry);
    }
    entry.threads.push(thread);
  }
  const ungrouped = byLabel.get(undefined);
  if (!ungrouped) return [...byLabel.values()];
  byLabel.delete(undefined);
  return [ungrouped, ...byLabel.values()];
}

export function commentPanelEmpty({ loading, failed, status }: { loading: boolean; failed: boolean; status: CommentStatus }): string {
  if (loading) return "Loading comments.";
  if (failed) return "The comments could not load.";
  return status === "open" ? "No open comments." : "No resolved comments.";
}

/** The source ids that stay on after a click on one chip. */
export function toggledCommentSources(sources: readonly { id: string }[] | undefined, active: readonly string[], id: string): string[] {
  return (sources ?? []).map((source) => source.id).filter((item) => (item === id) !== active.includes(item));
}

export const isCommentPanelArrow = (key: string) => ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key);

/** The position of a thread's row in the list, or -1. */
export function commentPanelRowIndex(root: Element | null, id: string | undefined): number {
  return [...(root?.querySelectorAll<HTMLElement>("[data-slot='comment-panel-items'] > li") ?? [])].findIndex((item) => item.dataset.threadId === id);
}

/** The element that takes the focus after a thread closes: its row, the row now at its place, or the checked filter. */
export function commentPanelFocusTarget(root: Element | null, id: string | undefined, at: number): HTMLElement | undefined {
  const rows = [...(root?.querySelectorAll<HTMLElement>("[data-slot='comment-panel-item']") ?? [])];
  return rows.find((row) => row.dataset.threadId === id)
    ?? rows[Math.min(Math.max(at, 0), rows.length - 1)]
    ?? root?.querySelector<HTMLElement>("[data-slot='comment-panel-filters'] [role='radio'][aria-checked='true']")
    ?? undefined;
}

export interface CommentPanelDraft {
  body: string;
  mentions: string[];
  files: File[];
}

export interface CommentPanelSendHost {
  draft: () => CommentPanelDraft;
  setDraft: (draft: CommentPanelDraft) => void;
  busy: () => boolean;
  setBusy: (busy: boolean) => void;
  setFailure: (failure: string | undefined) => void;
  attachments: Pick<CommentAttachments, "prepare" | "queued">;
  create: (input: { body: string; mentions: string[]; mentionNames?: Record<string, string>; files: File[]; attachments?: string[] }) => Promise<unknown>;
}

const emptyDraft = (): CommentPanelDraft => ({ body: "", files: [], mentions: [] });

function reason(error: unknown): string {
  return error !== null && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "The comment could not be sent. Try again.";
}

export function createCommentPanelSend(host: CommentPanelSendHost) {
  let sending = 0;
  return {
    reset() {
      sending++;
      host.setDraft(emptyDraft());
      host.setFailure(undefined);
      host.setBusy(false);
    },
    async send(submit: CommentComposerSubmit) {
      if (host.busy()) return;
      const run = ++sending;
      host.setFailure(undefined);
      const submitted = host.draft();
      const queuedFiles = host.attachments.queued(submit.files);
      if (queuedFiles) {
        host.setDraft(emptyDraft());
        try {
          await host.create({ files: queuedFiles, body: submit.body, mentions: submit.mentions, ...(submit.mentionNames ? { mentionNames: submit.mentionNames } : {}) });
        } catch (cause) {
          if (run !== sending) return;
          host.setFailure(reason(cause));
          const now = host.draft();
          if (!now.body && !now.files.length) host.setDraft(submitted);
        }
        return;
      }
      host.setBusy(true);
      try {
        const attached = await host.attachments.prepare(submit.files);
        if (run !== sending) return;
        await host.create({ ...attached, body: submit.body, mentions: submit.mentions, ...(submit.mentionNames ? { mentionNames: submit.mentionNames } : {}) });
        const now = host.draft();
        if (run === sending && now.body === submitted.body && now.files === submitted.files && now.mentions === submitted.mentions) host.setDraft(emptyDraft());
      } catch (cause) {
        if (run === sending) host.setFailure(reason(cause));
      } finally {
        if (run === sending) host.setBusy(false);
      }
    },
  };
}
