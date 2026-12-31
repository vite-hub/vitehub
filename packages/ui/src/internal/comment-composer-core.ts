/**
 * The comment box without a framework: the attached files, the mention menu, the keys, the paste that sends, the
 * shake, and the rule of what a send holds. `CommentComposer` is its Vue binding.
 *
 * The core keeps no observable state. It reads and writes one plain record, `host.view`, that the framework observes
 * deeply: Vue gives refs behind `proxyRefs()`. The props come in through getters of the host, and a change goes out
 * through its callbacks. `host.settled()` resolves when the framework has written the last change to the page.
 *
 * `connect()` adds the listeners and the size observer once the box is on the page. It returns the cleanup and can
 * run again. The cleanup revokes the preview URLs, so the framework reads `partOf()` again after a new `connect()`.
 * The functions under `sync` are the reactions to a change of a host getter: `content` to the text or the list of
 * files, `files` to the list with a copy of it before and after, `lines` to the shown text, the layout or the size once
 * the page has it, and `busy` to the busy state. They do nothing while the core is not connected. The functions under
 * `on` are the listeners of the root element.
 */
import { matchMentionNames, type CommentUser } from "@vite-hub/comments/client";
import type { FileUIPart } from "ai";
import { commentPasteBody, commentPasteText } from "../headless/comment-card.ts";
import { shake as shakeBox } from "../motion/helpers/shake.ts";
import { mentionName, mentionQuery, rankPeople, splitMentions } from "./comment-mentions.ts";
import { consumedPointerEvents, pathOf, shakeEventName, swallowNextClick } from "./comments-core.ts";
import { matchesAccept } from "./prompt-files.ts";

export type CommentComposerVariant = "comment" | "reply" | "edit";

/** What `submit` sends: the text, the ids of the people mentioned in it, and the attached files. */
export interface CommentComposerSubmit {
  body: string;
  mentions: string[];
  mentionNames?: Record<string, string>;
  files: File[];
}

/** The open mention menu: where its `@` starts, the text before the caret, and the people it lists. */
export interface CommentMentionMenu {
  start: number;
  before: string;
  items: CommentUser[];
  index: number;
  query: string;
  failed: boolean;
}

export interface CommentComposerView {
  menu: CommentMentionMenu | null;
  /** Why the last send did nothing. */
  hint: string | undefined;
  /** Escape was pressed once on a box with content. A second press discards it. */
  escaped: boolean;
  shaking: "shake" | "flash" | null;
  dragging: boolean;
  /** The text of a one-line box takes more than one line. */
  multiline: boolean;
  /** The pasted text that is being sent as a reply. The field shows nothing meanwhile. */
  pastedReply: string | undefined;
  /** The files when the parent keeps no list. */
  localFiles: File[];
}

export interface CommentComposerHost {
  view: CommentComposerView;
  /** The prefix of the ids of the mention list and its options. */
  menuId: string;
  /** The names chosen in the menu, by id. */
  picked: Map<string, string>;
  value: () => string;
  mentions: () => string[];
  files: () => File[] | undefined;
  busy: () => boolean;
  variant: () => CommentComposerVariant;
  layout: () => "box" | "row";
  attachments: () => boolean;
  allowEmpty: () => boolean | undefined;
  accept: () => string | undefined;
  participants: () => string[];
  bubbleEscape: () => boolean;
  guard: () => boolean;
  root: () => HTMLElement | null;
  search: () => ((query: string) => Promise<CommentUser[]>) | undefined;
  self: () => string | undefined;
  personOf: (id: string) => CommentUser | undefined;
  setValue: (value: string) => void;
  setMentions: (ids: string[]) => void;
  setFiles: (files: File[]) => void;
  submit: (payload: CommentComposerSubmit) => void;
  cancel: () => void;
  settled: () => Promise<void>;
}

const emptyLineQuery = /^\S{2,}$/u;

export const commentComposerPlaceholders: Record<CommentComposerVariant, string> = {
  comment: "Add a comment",
  edit: "Edit your comment",
  reply: "Reply",
};

export const commentComposerSendLabels: Record<CommentComposerVariant, string> = {
  comment: "Comment",
  edit: "Save",
  reply: "Reply",
};

export const commentComposerLabels: Record<CommentComposerVariant, string> = {
  comment: "Comment",
  edit: "Edit comment",
  reply: "Reply",
};

/** The files of a paste that the box takes. A paste with text only gives its pictures, so the text is still pasted. */
export const pastedFiles = (clipboard: DataTransfer): File[] => {
  const hasText = clipboard.getData("text/plain").length > 0;
  return Array.from(clipboard.files).filter((file) => file.type.startsWith("image/") || !hasText);
};

const mirroredStyles = ["font-family", "font-size", "font-weight", "letter-spacing", "line-height", "padding-block-end", "padding-block-start", "padding-inline-end", "padding-inline-start"];
const escapeWindow = 2000;
const revokeDelay = 1000;

export function createCommentComposerCore(host: CommentComposerHost) {
  const { view, picked } = host;
  let connected = false;
  let shakeId = 0;
  let shakeTimer: ReturnType<typeof setTimeout> | undefined;
  let escapeTimer: ReturnType<typeof setTimeout> | undefined;
  let lookup = 0;
  let mentionCaret: number | undefined;
  let dismissed: number | undefined;
  let buttonsWidth = 0;
  let origin: Element | null | undefined;
  const selected = new Map<string, CommentUser>();
  let mirror: HTMLElement | undefined;
  let parts = new WeakMap<File, FileUIPart>();
  const urls = new Set<string>();
  const revokers = new Set<ReturnType<typeof setTimeout>>();

  const files = () => host.files() ?? view.localFiles;
  const attachmentsOn = () => host.attachments() && host.variant() !== "edit";
  const hasContent = () => host.value().trim().length > 0 || files().length > 0;
  const shownValue = () => (host.busy() && view.pastedReply === host.value() ? "" : host.value());
  const textarea = () => host.root()?.querySelector<HTMLTextAreaElement>("[data-slot=prompt-input-textarea]") ?? null;
  const attachButton = () => host.root()?.querySelector<HTMLButtonElement>("[data-slot=prompt-input-attach]");
  const focus = (options?: FocusOptions) => textarea()?.focus(options);
  const optionId = (index: number) => `${host.menuId}-option-${index}`;
  const takeOrigin = () => {
    const from = origin;
    origin = undefined;
    return from;
  };

  function setEscaped(value: boolean) {
    if (view.escaped === value) return;
    view.escaped = value;
    clearTimeout(escapeTimer);
    if (value) escapeTimer = setTimeout(() => (view.escaped = false), escapeWindow);
  }

  const partOf = (file: File): FileUIPart => {
    let part = parts.get(file);
    if (!part) {
      part = { filename: file.name, mediaType: file.type || "application/octet-stream", type: "file", url: URL.createObjectURL(file) };
      parts.set(file, part);
      urls.add(part.url);
    }
    return part;
  };
  function revokeAfterExit(removed: FileUIPart[]) {
    const revoker = setTimeout(() => {
      revokers.delete(revoker);
      for (const part of removed) {
        if (urls.delete(part.url)) URL.revokeObjectURL(part.url);
      }
    }, revokeDelay);
    revokers.add(revoker);
  }
  function setFiles(next: File[]) {
    if (host.busy()) return;
    view.localFiles = next;
    view.hint = undefined;
    host.setFiles(next);
  }
  function addFiles(list: Iterable<File>): File[] {
    if (!attachmentsOn()) return [];
    const accepted = Array.from(list).filter((file) => matchesAccept(file, host.accept()));
    if (accepted.length > 0) setFiles([...files(), ...accepted]);
    return accepted;
  }
  function keepParts(kept: readonly FileUIPart[]) {
    const byPart = new Map(files().map((file) => [partOf(file), file] as const));
    setFiles(kept.flatMap((part) => byPart.get(part) ?? []));
  }

  async function setMultiline(next: boolean) {
    if (view.multiline === next) return;
    const previous = attachButton();
    view.multiline = next;
    if (!previous || !previous.matches(":focus")) return;
    await host.settled();
    const { activeElement, body } = previous.ownerDocument;
    if (!previous.isConnected && (activeElement === body || activeElement === previous)) attachButton()?.focus({ preventScroll: true });
  }
  function measureLines() {
    const field = textarea();
    const group = field?.closest<HTMLElement>("[data-slot=prompt-input-group]");
    if (host.layout() !== "row" || !field || !group || !shownValue()) {
      void setMultiline(false);
      return;
    }
    const style = getComputedStyle(field);
    const line = Number.parseFloat(style.lineHeight);
    if (!(line > 0)) return;
    if (view.multiline) {
      field.style.boxSizing = "border-box";
      field.style.maxWidth = `${group.clientWidth - buttonsWidth}px`;
    } else buttonsWidth = group.clientWidth - field.offsetWidth;
    const text = field.scrollHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
    field.style.removeProperty("box-sizing");
    field.style.removeProperty("max-width");
    void setMultiline(text > line * 1.5);
  }

  function matchedNames(body: string) {
    return matchMentionNames(body, host.mentions().map((id) => {
      const person = host.personOf(id);
      const chosen = picked.get(id);
      return { id, names: chosen ? [chosen] : [person && (person.name ?? person.id), person?.username] };
    }));
  }

  /** Colors the mentions of the field. A textarea has one color, so its text is drawn over it while it holds a mention. */
  function paintMentions() {
    const field = textarea();
    const people = field ? Array.from(matchedNames(field.value), ([id, name]) => ({ id, name })) : [];
    const pieces = field ? splitMentions(field.value, people) : [];
    if (!field || !pieces.some((piece) => typeof piece !== "string")) {
      mirror?.remove();
      return;
    }
    if (!mirror) {
      mirror = document.createElement("div");
      mirror.dataset.slot = "comment-composer-mirror";
      mirror.ariaHidden = "true";
    }
    if (!mirror.isConnected) field.closest("[data-slot=comment-composer-box]")?.append(mirror);
    let at = 0;
    mirror.replaceChildren(...pieces.map((piece) => {
      const length = typeof piece === "string" ? piece.length : piece.name.length + 1;
      const text = field.value.slice(at, at + length);
      at += length;
      if (typeof piece === "string") return text;
      const name = document.createElement("span");
      name.dataset.slot = "comment-composer-mirror-mention";
      name.textContent = text;
      return name;
    }), "\u200b");
    const style = getComputedStyle(field);
    for (const property of mirroredStyles) mirror.style.setProperty(property, style.getPropertyValue(property));
    mirror.style.width = `${field.clientWidth}px`;
    mirror.style.height = `${field.clientHeight}px`;
    mirror.scrollTop = field.scrollTop;
  }

  async function shake() {
    const id = ++shakeId;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    view.shaking = null;
    await host.settled();
    if (id !== shakeId) return;
    const box = host.root();
    void box?.offsetWidth;
    view.shaking = reduced ? "flash" : "shake";
    if (!reduced && box) shakeBox(box);
    clearTimeout(shakeTimer);
    shakeTimer = setTimeout(() => (view.shaking = null), 450);
    focus();
  }
  const onShake = (event: Event) => {
    if (event instanceof CustomEvent && event.detail?.escape === true) setEscaped(true);
    void shake();
  };
  function pointerDown(event: Event) {
    const box = host.root();
    if (!host.guard() || !box || pathOf(event).includes(box)) return;
    consumedPointerEvents.add(event);
    if (hasContent()) {
      event.stopPropagation();
      swallowNextClick();
      void shake();
    } else host.cancel();
  }

  /** Writes the menu and tells the field what it lists, as a combobox does. */
  function setMenu(next: CommentMentionMenu | null) {
    if (next === null && view.menu === null) return;
    view.menu = next;
    describeMenu();
    if (next) void host.settled().then(raiseMenu);
  }
  function raiseMenu() {
    const menu = host.root()?.querySelector<HTMLElement>("[data-slot=comment-composer-mentions]");
    if (menu?.showPopover && !menu.matches(":popover-open")) menu.showPopover();
  }
  function describeMenu() {
    const field = textarea();
    if (!field) return;
    const open = view.menu;
    field.setAttribute("role", "combobox");
    field.setAttribute("aria-autocomplete", "list");
    const listed = open !== null && open.items.length > 0;
    field.setAttribute("aria-expanded", String(listed));
    if (listed) {
      field.setAttribute("aria-controls", `${host.menuId}-list`);
      field.setAttribute("aria-activedescendant", optionId(open.index));
    } else {
      field.removeAttribute("aria-controls");
      field.removeAttribute("aria-activedescendant");
    }
  }

  function checkSelection() {
    const field = textarea();
    if (!field || (field.selectionStart === mentionCaret && field.selectionEnd === mentionCaret)) return;
    lookup++;
    mentionCaret = undefined;
    setMenu(null);
  }

  function choose(person: CommentUser) {
    checkSelection();
    const field = textarea();
    const current = view.menu;
    if (!field || !current) return;
    if (field.selectionStart !== field.selectionEnd || field.value.slice(0, field.selectionStart) !== current.before) {
      setMenu(null);
      return;
    }
    const caret = field.selectionStart;
    let before = host.value().slice(0, current.start);
    let after = host.value().slice(caret).replace(/^ /u, "");
    const taken = Array.from(matchedNames(before + " " + after), ([id, name]) => ({ id, name }));
    const name = taken.find((item) => item.id === person.id)?.name ?? mentionName(person, [...current.items, ...taken]);
    const conflict = taken.find((item) => item.id !== person.id && item.name.toLowerCase() === name.toLowerCase());
    if (conflict) {
      const earlier = selected.get(conflict.id) ?? host.personOf(conflict.id);
      const replacement = earlier?.username;
      if (!replacement || taken.some((item) => item.name.toLowerCase() === replacement.toLowerCase())) {
        view.hint = "These mentions have the same name. Select one recipient.";
        setMenu(null);
        return;
      }
      const rewrite = (text: string) => {
        let offset = 0;
        return splitMentions(text, taken).map((part) => {
          const start = offset;
          offset += typeof part === "string" ? part.length : part.name.length + 1;
          return typeof part !== "string" && part.id === conflict.id ? `@${replacement}` : text.slice(start, offset);
        }).join("");
      };
      before = rewrite(before);
      after = rewrite(after);
      picked.set(conflict.id, replacement);
      if (earlier) selected.set(conflict.id, earlier);
    }
    const insert = `@${name} `;
    const next = before + insert + after;
    selected.set(person.id, person);
    picked.set(person.id, name);
    host.setValue(next);
    const remaining = taken.map((item) => item.id);
    if (!remaining.includes(person.id)) remaining.push(person.id);
    host.setMentions(remaining);
    const position = before.length + insert.length;
    setMenu(null);
    void host.settled().then(() => {
      field.setSelectionRange(position, position);
      field.focus();
    });
  }

  async function findPeople(field: HTMLTextAreaElement) {
    const run = ++lookup;
    mentionCaret = field.selectionStart;
    const find = host.search();
    const before = field.value.slice(0, field.selectionStart);
    const found = field.selectionStart === field.selectionEnd ? mentionQuery(field.value, field.selectionStart) : undefined;
    if (found?.start !== dismissed) dismissed = undefined;
    if (!find || !found || found.start === dismissed) {
      setMenu(null);
      return;
    }
    let results: CommentUser[] = [];
    let failed = false;
    try {
      results = await find(found.query);
    } catch (error) {
      failed = true;
      console.warn("[vitehub] The comment box could not load people to mention:", error);
    }
    const items = rankPeople(results, found.query, { exclude: host.self(), participants: host.participants() });
    checkSelection();
    if (run !== lookup || found.start === dismissed) return;
    const sameToken = field.selectionStart === field.selectionEnd && field.value.slice(0, field.selectionStart) === before;
    const show = items.length > 0 || failed || !found.query || emptyLineQuery.test(found.query);
    setMenu(sameToken && show ? { before, failed, index: 0, items, query: found.query, start: found.start } : null);
  }

  function retryLookup() {
    const field = textarea();
    if (!field) return;
    setMenu(null);
    field.focus();
    void findPeople(field);
  }

  function paste(event: ClipboardEvent) {
    const field = textarea();
    const data = event.clipboardData;
    if (!field || field !== event.target || !data || event.defaultPrevented || host.busy() || host.variant() === "edit") return;
    const pasted = commentPasteBody(data);
    const form = field.form;
    if (!pasted || !form) return;
    const text = commentPasteText(field, pasted);
    if (text === field.value) return;
    event.preventDefault();
    host.setValue(text);
    void host.settled().then(() => {
      if (!form.isConnected || field.value !== text) return;
      if (host.variant() === "reply") view.pastedReply = text;
      form.requestSubmit();
      void host.settled().then(() => {
        if (!host.busy()) view.pastedReply = undefined;
      });
    });
  }

  function submit(payload: { text: string }, attachments = files()) {
    if (host.busy()) return;
    const sent = [...attachments];
    if (!payload.text && (sent.length === 0 || !(host.allowEmpty() ?? host.variant() === "reply"))) {
      if (sent.length > 0) view.hint = "Write a comment to send with the files.";
      return;
    }
    const names = matchedNames(payload.text);
    const mentions = host.mentions().filter((id) => names.has(id));
    const changes = [...names].filter(([id]) => selected.has(id));
    const labels = changes.length && (host.variant() === "edit" || changes.some(([id]) => selected.get(id)?.username)) ? { mentionNames: Object.fromEntries(changes) } : {};
    host.submit({ body: payload.text, files: sent, mentions, ...labels });
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.target instanceof Element && event.target.closest("[data-slot=comment-image-stack][data-fanned]")) return;
    const open = view.menu;
    const listed = open !== null && open.items.length > 0;
    if (listed && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      open.index = (open.index + step + open.items.length) % open.items.length;
      describeMenu();
      return;
    }
    if (listed && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      choose(open.items[open.index]!);
      return;
    }
    if (event.key !== "Escape" || (!open && host.bubbleEscape())) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (open) {
      lookup++;
      dismissed = open.start;
      setMenu(null);
    } else if (hasContent() && !view.escaped) {
      setEscaped(true);
      void shake();
    } else void discard();
  }

  async function discard() {
    if (host.busy()) return;
    setEscaped(false);
    if (hasContent()) {
      host.setValue("");
      host.setMentions([]);
      setFiles([]);
      await host.settled();
    }
    host.cancel();
  }

  const hasFiles = (event: DragEvent) => attachmentsOn() && (event.dataTransfer?.types.includes("Files") ?? false);

  function drawLines() {
    measureLines();
    paintMentions();
  }
  const followScroll = (event: Event) => {
    if (mirror && event.target instanceof HTMLTextAreaElement) mirror.scrollTop = event.target.scrollTop;
  };

  function connect(): () => void {
    const box = host.root();
    const lines = typeof ResizeObserver === "function" ? new ResizeObserver(() => drawLines()) : undefined;
    const group = textarea()?.closest("[data-slot=prompt-input-group]");
    box?.addEventListener(shakeEventName, onShake);
    document.addEventListener("pointerdown", pointerDown, true);
    box?.addEventListener("scroll", followScroll, true);
    if (group) lines?.observe(group);
    connected = true;
    drawLines();
    return () => {
      connected = false;
      lookup++;
      dismissed = undefined;
      mentionCaret = undefined;
      setMenu(null);
      lines?.disconnect();
      box?.removeEventListener(shakeEventName, onShake);
      box?.removeEventListener("scroll", followScroll, true);
      mirror?.remove();
      document.removeEventListener("pointerdown", pointerDown, true);
      shakeId++;
      clearTimeout(shakeTimer);
      view.shaking = null;
      setEscaped(false);
      for (const revoker of revokers) clearTimeout(revoker);
      revokers.clear();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      parts = new WeakMap();
    };
  }

  return {
    addFiles,
    attachmentsOn,
    choose,
    connect,
    files,
    focus,
    hasContent,
    keepParts,
    on: {
      changeCapture(event: Event) {
        if (event.target instanceof HTMLInputElement && event.target.type === "file") {
          origin = host.root()?.querySelector("[data-slot=prompt-input-attach]");
        }
      },
      dragleave(event: DragEvent) {
        if (!(event.relatedTarget instanceof Node) || !host.root()?.contains(event.relatedTarget)) view.dragging = false;
      },
      dragover(event: DragEvent) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        view.dragging = true;
      },
      drop(event: DragEvent) {
        view.dragging = false;
        if (!hasFiles(event)) return;
        event.preventDefault();
        origin = host.root()?.querySelector("[data-slot=prompt-input-group]");
        addFiles(event.dataTransfer?.files ?? []);
        focus();
      },
      inputCapture(event: Event) {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        paintMentions();
        void findPeople(event.target);
      },
      keydownCapture: keydown,
      paste,
      pasteCapture(event: ClipboardEvent) {
        if (!attachmentsOn() || !event.clipboardData) return;
        origin = textarea();
        if (pastedFiles(event.clipboardData).some((file) => matchesAccept(file, host.accept()))) event.preventDefault();
      },
      select: checkSelection,
    },
    optionId,
    partOf,
    retryLookup,
    setFiles,
    shake,
    shownValue,
    submit,
    sync: {
      busy() {
        if (connected && !host.busy()) view.pastedReply = undefined;
      },
      content() {
        if (connected) setEscaped(false);
      },
      files(next: File[], previous: File[]) {
        if (!connected) return;
        const removed: FileUIPart[] = [];
        for (const file of previous) {
          const part = parts.get(file);
          if (part && !next.includes(file)) {
            parts.delete(file);
            removed.push(part);
          }
        }
        if (removed.length > 0) revokeAfterExit(removed);
      },
      lines() {
        if (connected) drawLines();
      },
    },
    takeOrigin,
  };
}

export type CommentComposerCore = ReturnType<typeof createCommentComposerCore>;
