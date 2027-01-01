import type { AnchorPosition, CommentsClient, CommentSubject, CommentThread, CommentUser } from "@vite-hub/comments/client";
import { commentThreadKey, consumedPointerEvents, createCommentAttachments, createLayerGesture, draftPositionKey, hasDirtyComposer, layerPinAnchor, resolveCommentPinSpots, marginMinWidth, marginPositions, pageIslandStatus, pathOf, pinShape, shakeDirtyComposers, swallowNextClick } from "@vite-hub/ui/comments/core";
import type { CommentBox, CommentComposerSubmit, CommentDraft, createCommentsCore } from "@vite-hub/ui/comments/core";
import { createMotionList, morphText } from "@vite-hub/ui/motion";
import type { AvatarStackPerson } from "../avatar-stack/types.ts";
import { excerpt, writerPerson } from "./person.ts";
import { commentTitle, deliveryAttributes } from "./status.ts";
import type { CommentPanelProps, CommentThreadProps } from "./types.ts";

export interface LayerOptions extends Pick<CommentPanelProps, "accept" | "attachmentUrl" | "can" | "queueFiles" | "readOnly" | "upload"> {
  client?: CommentsClient;
  subject?: CommentSubject;
  user?: CommentUser;
  people?: AvatarStackPerson[];
  hotkey?: string | false;
  canComment?: boolean;
  subjectUrl?: (subject: CommentSubject) => string | undefined;
  navigate?: (href: string) => void;
  placement?: "pin" | "margin";
  size?: "sm" | "md";
}

type LayerState = ReturnType<typeof createCommentsCore>["actions"] & {
  client: CommentsClient;
  subject: CommentSubject;
  user?: CommentUser;
  active: boolean;
  status: string;
  draft: CommentDraft | null;
  opened?: CommentThread;
  openId: string | null;
  hoverId: string | null;
  setHoverId: (id: string | null) => void;
  pageThreads: CommentThread[];
  threads: readonly CommentThread[];
  shown: ReadonlySet<string>;
  leaving: ReadonlySet<string>;
  positions: ReadonlyMap<string, AnchorPosition>;
  visibility: string;
  outbox: { enabled: boolean };
};

export function layerRoot(layer?: HTMLElement | null) {
  const root = layer?.getRootNode();
  return root instanceof ShadowRoot ? root : document;
}

export function createLayerView(host: {
  state: () => LayerState;
  props: () => LayerOptions;
  root: () => HTMLElement | null | undefined;
  portals: () => Iterable<HTMLElement | null | undefined>;
  update: () => void;
}) {
  const { state, props, root, update } = host;
  const find = (slot: string) => root()?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
  const island = () => find("comment-page-island");
  const focus = () => layerRoot(root()).activeElement;
  let drawing: CommentBox | null = null;
  const gesture = createLayerGesture((...args) => state().startDraft(...args), box => { drawing = box; update(); });
  const uploads = createCommentAttachments({
    outboxEnabled: () => state().outbox.enabled,
    queueFiles: () => props().queueFiles ?? false,
    supportsAttachments: () => state().client.transport.supportsAttachments,
    upload: () => props().upload,
  });
  let uploading: CommentDraft | undefined;
  const pageDraft = (files?: File[]) => {
    if (state().draft?.anchor.kind !== "page") state().startDraft("page", { files });
    const draft = state().draft;
    return draft?.anchor.kind === "page" ? draft : null;
  };
  function composer(given: CommentDraft | null, page: boolean) {
    const user = state().user;
    return {
      accept: props().accept, attachments: uploads.enabled(), autofocus: !page || Boolean(given),
      busy: Boolean(given && (given.busy || uploading === given)), error: given?.error, guard: !page,
      mentions: given?.mentions ?? [], value: given?.body ?? "", files: given?.files ?? [],
      user, people: user ? [user] : [], users: state().users, size: props().size ?? "sm",
      onCancel() {
        if (!page) state().cancelDraft();
        else if (pageView().status === "compose") state().exit();
        else collapse();
      },
      onValueChange(value: string) {
        const draft = given ?? (value ? pageDraft() : null);
        if (draft) draft.body = value;
      },
      onMentionsChange(ids: string[]) {
        const draft = given ?? (ids.length ? pageDraft() : null);
        if (draft) draft.mentions = ids;
      },
      onFilesChange(files: File[]) {
        if (given) given.files = files;
        else if (files.length) pageDraft(files);
      },
      async onSubmit(submit: CommentComposerSubmit) {
        if (props().readOnly) return;
        const draft = given ?? pageDraft(submit.files);
        if (!draft || draft.busy || uploading === draft || state().draft !== draft) return;
        draft.error = undefined;
        draft.mentions = submit.mentions;
        draft.mentionNames = submit.mentionNames;
        const queued = uploads.queued(submit.files);
        if (queued) {
          draft.attachments = [];
          await state().send({ files: queued });
          return;
        }
        uploading = draft;
        update();
        const { body, mentions, files } = draft;
        try {
          const prepared = await uploads.prepare(submit.files);
          if (props().readOnly || state().draft !== draft || draft.body !== body || draft.mentions !== mentions || draft.files !== files) return;
          draft.attachments = prepared.attachments;
          await state().send({ files: prepared.files });
        } catch (error) {
          draft.error = error && typeof error === "object" && "message" in error ? String(error.message) : "The files could not be uploaded. Try again.";
        } finally {
          if (uploading === draft) uploading = undefined;
          update();
        }
      },
    };
  }
  function threadProps(thread: CommentThread, page = false): CommentThreadProps & { onClose: () => void } {
    const { accept, attachmentUrl, can, readOnly, size = "sm" } = props();
    const id = thread.id;
    return {
      accept, attachmentUrl, attachments: uploads.enabled(), can, readOnly, size, thread, user: state().user,
      detached: state().positions.get(id)?.detached === true,
      ...(page ? { dismissible: false, navigation: "back" } : {}),
      onClose: () => state().close(),
      onDelete: message => state().remove(id, message),
      onEdit: (message, body, mentions, mentionNames) => state().edit(id, message, body, mentions, mentionNames),
      onReopen: () => state().reopen(id),
      onReply: async (body, mentions, list, mentionNames) => {
        const { attachments, files } = await uploads.prepare(list);
        if (props().readOnly) throw new DOMException("Comments are read-only.", "AbortError");
        return state().reply(id, body, mentions, attachments, files, mentionNames);
      },
      onResolve: async () => { await state().resolve(id); state().close(); },
    };
  }

  let expanded = false;
  let loaded = false;
  let appears: boolean | undefined;
  function pageView() {
    const s = state();
    const threads = s.pageThreads.filter(t => t.anchor.kind === "page");
    const open = threads.filter(t => t.status === "open");
    const hidden = s.visibility === "hidden";
    const listed = hidden ? threads.filter(t => s.shown.has(t.id)) : threads;
    const mayComment = props().canComment !== false && !props().readOnly && Boolean(s.user);
    const commentMode = s.active && mayComment;
    const draft = s.draft?.anchor.kind === "page" ? s.draft : null;
    const opened = s.opened?.anchor.kind === "page" && s.opened.subject.kind === s.subject.kind && s.opened.subject.id === s.subject.id ? s.opened : undefined;
    const count = hidden ? 0 : open.length;
    const status = pageIslandStatus({ opened: Boolean(opened), commentMode, occupied: Boolean(s.opened || (s.draft && !draft)), draft: Boolean(draft), expanded, listed: listed.length, mayComment, hidden, count });
    const isOpen = status === "open" || status === "compose";
    const labelled = status === "open" && mayComment;
    const label = labelled ? "Comment on the whole page" : String(count);
    const name = labelled ? label + (count ? `, ${count} open` : "") : `${count} ${count === 1 ? "comment" : "comments"} on the whole page`;
    const people = new Map<string, AvatarStackPerson>();
    for (const t of open) {
      const person = writerPerson(t);
      if (!people.has(person.id)) people.set(person.id, person);
    }
    return { status, isOpen, opened, commentMode, draft, hidden, listed, mayComment, label, name, count, people: [...people.values()].slice(0, 3), appear: appears ?? (loaded && !isOpen) };
  }
  function collapse(escape = false) {
    const node = island();
    const page = pageView();
    if (node && (hasDirtyComposer(node) || page.draft?.body.trim())) {
      shakeDirtyComposers(node, escape);
      return false;
    }
    const inside = node?.contains(focus());
    expanded = false;
    if (page.draft) state().cancelDraft();
    if (page.opened) state().close();
    update();
    if (inside) queueMicrotask(() => find("comment-page-island-trigger")?.focus({ preventScroll: true }));
    return true;
  }
  function press() {
    if (pageView().status === "open") collapse();
    else { expanded = true; update(); }
  }
  function outside(event: Event) {
    const node = island();
    if (!node || pageView().status !== "open" || consumedPointerEvents.has(event)) return;
    const path = pathOf(event);
    for (const portal of host.portals()) if (portal && path.includes(portal)) return;
    if (event instanceof KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat || path.some(el => el.matches("[data-slot='comment-composer']"))) return;
      event.preventDefault();
      collapse(true);
    } else if (!path.includes(node)) {
      if (!path.some(el => el.matches("[data-slot='comment-pin']"))) consumedPointerEvents.add(event);
      if (!collapse()) { event.stopPropagation(); swallowNextClick(); }
    }
  }

  const heights = new Map<string, number>();
  let wide = false;
  let restoring = false;
  function view() {
    const s = state();
    const page = pageView();
    const margin = wide && props().placement === "margin";
    const drawn = s.threads.filter(t => s.shown.has(t.id) || s.leaving.has(t.id));
    const spots = resolveCommentPinSpots(drawn, s.positions, typeof window === "undefined" ? 0 : window.innerHeight);
    const draft = !props().readOnly && s.draft?.anchor.kind !== "page" ? s.draft : null;
    const pos = s.positions.get(draftPositionKey);
    const point = draft && pos && !pos.detached ? pos : draft?.point;
    const column = margin ? marginPositions(drawn, s.shown, s.openId, spots, heights, point?.y) : undefined;
    const opened = page.opened ? undefined : s.opened;
    const position = opened && s.positions.get(opened.id);
    const anchor = opened && position && !position.detached && !position.clipped && opened.anchor.kind !== "page" ? spots.get(opened.id) ?? position : undefined;
    const inColumn = (id: string) => {
      const top = column?.at.get(id);
      return top === undefined ? undefined : { "data-margin": "true", "data-margin-key": id, "data-slot": "comment-layer-popover", style: { top: `${top}px` } };
    };
    const leave = (id: string) => { if (state().hoverId === id) state().setHoverId(null); };
    const pins = drawn.flatMap(thread => {
      const spot = spots.get(thread.id);
      if (!spot) return [];
      const active = s.openId === thread.id;
      const leaving = !s.shown.has(thread.id);
      const preview = !margin && !s.draft && !active && !leaving && s.hoverId === thread.id;
      const pin = {
        active, author: thread.author, "data-shape": pinShape(thread.anchor.kind), "data-thread-id": thread.id,
        ...deliveryAttributes(thread.delivery), excerpt: excerpt(thread.messages[0]?.body ?? ""), number: thread.n || undefined, status: thread.status,
        onHover() { if (!active && !restoring && !state().draft) state().setHoverId(thread.id); },
        onLeave: () => leave(thread.id),
        onSelect: () => active ? state().close() : state().open(thread),
      };
      return [{ key: commentThreadKey(thread), thread, spot, leaving, pin, preview: preview ? layerPinAnchor(root, spot, thread.id) : undefined }];
    });
    const cards = column?.entries.flatMap(({ thread, active }, index) => !thread || active ? [] : [{
      thread, top: `${column.tops[index]}px`, label: `${commentTitle(thread)}: ${excerpt(thread.messages[0]?.body ?? "")}`,
      enter() { if (!state().draft) state().setHoverId(thread.id); },
      leave: () => leave(thread.id),
    }]);
    const openedColumn = opened && anchor && inColumn(opened.id);
    return {
      active: s.active && !props().readOnly, page, pins, drawing, cards, opened, openedColumn, floating: !anchor,
      threadAnchor: anchor && opened && !openedColumn ? layerPinAnchor(root, anchor, opened.id) : undefined,
      draft, point, draftColumn: inColumn(draftPositionKey), draftAnchor: point && !column ? layerPinAnchor(root, point) : undefined,
    };
  }
  let previous: ReturnType<typeof view> | undefined;
  let previousLabel: HTMLElement | null | undefined;
  let origin: HTMLElement | undefined;
  let islandFocused = false;
  let motion: ReturnType<typeof createMotionList> | undefined;
  let observer: ResizeObserver | undefined;
  let measured = new Set<HTMLElement>();
  function sync(next: ReturnType<typeof view>) {
    const before = previous;
    previous = next;
    const { page, opened } = next;
    const label = find("comment-page-island-label");
    if (label && label !== previousLabel) label.textContent = page.label;
    else if (label && page.label !== before?.page.label) morphText(label, page.label);
    previousLabel = label;
    appears = page.status === "none" ? undefined : page.appear;
    loaded = state().status === "ready" || state().status === "error";
    if (page.opened) expanded = true;
    if ((page.hidden && !before?.page.hidden) || (page.commentMode && !before?.page.commentMode)) expanded = false;
    const focused = focus();
    if (page.commentMode && !before?.page.commentMode) {
      origin = focused instanceof HTMLElement && focused !== document.body ? focused : undefined;
      if (page.status === "compose") find("comment-page-island-composer")?.querySelector("textarea")?.focus({ preventScroll: true });
    } else if (!page.commentMode && before?.page.commentMode && islandFocused && (!focused || focused === document.body)) {
      (origin?.isConnected ? origin : find("comment-toolbar-mode"))?.focus({ preventScroll: true });
    }
    const current = opened ?? page.opened;
    const last = before?.opened ?? before?.page.opened;
    if (current && (!last || commentThreadKey(current) !== commentThreadKey(last))) {
      root()?.querySelector<HTMLElement>("[data-slot='comment-thread']:not([data-preview])")?.focus();
    } else if (!current && last && (!focused || focused === document.body)) {
      restoring = true;
      const slot = before?.page.opened ? "comment-page-island-item" : "comment-pin";
      const target = root()?.querySelector<HTMLElement>(`[data-slot="${slot}"][data-thread-id="${CSS.escape(last.id)}"]`);
      (target ?? find("comment-toolbar-mode"))?.focus();
      restoring = false;
    }
    const cards = new Set(root()?.querySelectorAll<HTMLElement>("[data-margin-key]"));
    for (const card of measured) if (!cards.has(card)) observer?.unobserve(card);
    for (const card of cards) if (!measured.has(card)) observer?.observe(card);
    measured = cards;
    motion?.play();
    motion?.measure();
  }

  function connect() {
    const element = root()!;
    motion = createMotionList(element, { items: node => [...node.querySelectorAll<HTMLElement>("[data-margin-key]")], movesOnly: true });
    observer = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const key = target.getAttribute("data-margin-key");
        const height = Math.round(target.getBoundingClientRect().height);
        if (key && height && heights.get(key) !== height) {
          heights.set(key, height);
          update();
        }
      }
    });
    const resize = () => {
      const next = window.innerWidth >= marginMinWidth;
      if (next !== wide) { wide = next; update(); }
    };
    const trackFocus = () => { islandFocused = Boolean(island()?.contains(focus())); };
    element.addEventListener("focusin", trackFocus);
    resize();
    window.addEventListener("resize", resize);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", outside, true);
    return () => {
      observer?.disconnect();
      element.removeEventListener("focusin", trackFocus);
      measured.clear();
      motion?.destroy();
      window.removeEventListener("resize", resize);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", outside, true);
    };
  }
  return { view, sync, connect, gesture, composer, threadProps, press };
}
