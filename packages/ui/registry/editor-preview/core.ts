import type { Editor, EditorEvents } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { prefersReducedMotion } from "@vite-hub/ui/motion/core";

export interface SourceBlock {
  node: ProseMirrorNode;
  pos: number;
  path: string;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function sourceBlock(doc: ProseMirrorNode, path: string): SourceBlock | undefined {
  let node = doc;
  let pos = 0;
  const taken: number[] = [];
  for (const index of path.split(".").map(Number)) {
    if (!(index < node.childCount) || !node.child(index).isBlock) break;
    let start = taken.length ? pos + 1 : 0;
    for (let before = 0; before < index; before++) start += node.child(before).nodeSize;
    node = node.child(index);
    pos = start;
    taken.push(index);
  }
  return taken.length ? { node, pos, path: taken.join(".") } : undefined;
}

export function sourcePathAt(doc: ProseMirrorNode, pos: number): string | undefined {
  const $pos = doc.resolve(pos);
  const path = Array.from({ length: $pos.depth }, (_, depth) => $pos.index(depth));
  if (!$pos.parent.isTextblock && $pos.nodeAfter?.isBlock) path.push($pos.index());
  return path.length ? path.join(".") : undefined;
}

export function sourcePathOfText(doc: ProseMirrorNode, text: string): string | undefined {
  const wanted = normalize(text);
  if (!wanted) return undefined;
  const found: (string | undefined)[] = [];
  doc.descendants((node, pos) => {
    if (found.length > 1) return false;
    if (node.isTextblock && normalize(node.textContent) === wanted) found.push(sourcePathAt(doc, pos + 1));
    return !node.isTextblock;
  });
  return found.length === 1 ? found[0] : undefined;
}

export function sourceElement(root: ParentNode, path: string, text?: string): HTMLElement | undefined {
  const exact = root.querySelector<HTMLElement>(`[data-source-path="${path}"]`);
  if (exact) return exact;
  const wanted = text ? normalize(text) : "";
  if (wanted) {
    let matched: HTMLElement | undefined;
    for (const element of root.querySelectorAll<HTMLElement>("[data-source-text]")) {
      if (normalize(element.getAttribute("data-source-text") || element.textContent) !== wanted) continue;
      if (matched) {
        matched = undefined;
        break;
      }
      matched = element;
    }
    if (matched) return matched;
  }
  const parent = path.slice(0, Math.max(0, path.lastIndexOf(".")));
  return parent ? sourceElement(root, parent) : undefined;
}

export function scrollWithin(element: HTMLElement, root: Element | null | undefined): void {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight) {
      const box = parent === parent.ownerDocument.documentElement ? { top: 0, bottom: parent.clientHeight } : parent.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      if (rect.top < box.top) parent.scrollTop += rect.top - box.top - 16;
      else if (rect.bottom > box.bottom) parent.scrollTop += Math.min(rect.top - box.top - 16, rect.bottom - box.bottom + 16);
    }
    if (parent === root) return;
  }
}

export const sourceLinkKey = new PluginKey<string | null>("vitehubSourceLink");

export function sourceLinkPlugin(): Plugin<string | null> {
  return new Plugin<string | null>({
    key: sourceLinkKey,
    state: {
      init: () => null,
      apply: (tr, path) => {
        const next: string | null | undefined = tr.getMeta(sourceLinkKey);
        return next === undefined ? path : next;
      },
    },
    props: {
      decorations(state) {
        const path = sourceLinkKey.getState(state);
        const block = path ? sourceBlock(state.doc, path) : undefined;
        return block ? DecorationSet.create(state.doc, [Decoration.node(block.pos, block.pos + block.node.nodeSize, { "data-source-hovered": "" })]) : DecorationSet.empty;
      },
    },
  });
}

export function markSourceBlock(editor: Editor, path: string | undefined): void {
  const next = path ?? null;
  if (editor.isDestroyed || sourceLinkKey.getState(editor.state) === next) return;
  editor.view.dispatch(editor.state.tr.setMeta(sourceLinkKey, next));
}

export function focusSourceBlock(editor: Editor, path: string): void {
  const block = sourceBlock(editor.state.doc, path);
  if (!block) return;
  if (block.node.isLeaf) editor.chain().focus().setNodeSelection(block.pos).scrollIntoView().run();
  else editor.chain().focus(Selection.near(editor.state.doc.resolve(block.pos + 1)).from).scrollIntoView().run();
}

export const sourceLinkCss = `[data-source-hovered]{outline:1px dashed var(--vh-source-link);outline-offset:3px}[data-source-active],[data-source-revealed]{outline:2px solid var(--vh-source-link);outline-offset:3px}`;

export interface EditorPreviewPlace {
  top: string;
  left: string;
}

export interface EditorPreviewEdit extends EditorPreviewPlace {
  path: string | undefined;
}

export interface EditorPreviewHost {
  editor: () => Editor | undefined;
  disconnectEditor: (editor: Editor) => void;
  editorPane: () => HTMLElement | null | undefined;
  previewPane: () => HTMLElement | null | undefined;
  hoveredPath: () => string | undefined;
  activePath: () => string | undefined;
  setHoveredPath: (path: string | undefined) => void;
  setActivePath: (path: string | undefined) => void;
  setEdit: (edit: EditorPreviewEdit | undefined) => void;
  setReveal: (place: EditorPreviewPlace | undefined) => void;
}

export interface EditorPreviewCore {
  connect: () => () => void;
  connectEditor: (editor: Editor) => () => void;
  hoveredChanged: () => void;
  activeChanged: () => void;
  revealInPreview: (path: string) => void;
  focusInEditor: (path: string) => void;
}

export function createEditorPreview(host: EditorPreviewHost): EditorPreviewCore {
  let activeTarget: HTMLElement | undefined;
  let activeTargetPath: string | undefined;
  let originPath: string | undefined;
  let origin: "editor" | "preview" | undefined;
  let lastEdit: EditorPreviewEdit | undefined;
  let editTarget: HTMLElement | undefined;
  let editPath: string | undefined;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  let revealed: ReturnType<typeof setTimeout> | undefined;
  let refreshFrame = 0;
  let marksFrame = 0;
  let revealFrame = 0;
  const marked: Record<"active" | "hovered" | "revealed", HTMLElement | undefined> = { active: undefined, hovered: undefined, revealed: undefined };
  const instrumented = new Map<HTMLElement, () => void>();

  const editButton = () => host.previewPane()?.querySelector<HTMLElement>("[data-slot=\"editor-preview-edit\"]") ?? undefined;
  const frameRoots = (): HTMLElement[] => {
    const pane = host.previewPane();
    if (!pane) return [];
    const frames = pane.getElementsByTagName("iframe");
    if (!frames.length) return [];
    const list: HTMLElement[] = [];
    for (const frame of frames) {
      const root = frame.contentDocument?.documentElement;
      if (root) list.push(root);
    }
    return list;
  };
  const roots = () => {
    const pane = host.previewPane();
    if (!pane) return [];
    const frames = frameRoots();
    return frames.length ? [pane, ...frames] : [pane];
  };

  function cancelFrame(handle: number): 0 {
    if (handle) cancelAnimationFrame(handle);
    return 0;
  }

  function scheduleRefresh() {
    if (refreshFrame) return;
    marksFrame = cancelFrame(marksFrame);
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      refresh();
    });
  }

  function scheduleApplyMarks() {
    if (marksFrame || refreshFrame) return;
    marksFrame = requestAnimationFrame(() => {
      marksFrame = 0;
      applyMarks();
    });
  }

  function schedulePlaceReveal() {
    if (revealFrame) return;
    revealFrame = requestAnimationFrame(() => {
      revealFrame = 0;
      placeReveal();
    });
  }

  function markEditor() {
    const editor = host.editor();
    if (editor) markSourceBlock(editor, origin === "editor" && originPath === host.hoveredPath() ? undefined : host.hoveredPath());
  }

  function hover(path: string | undefined, from: "editor" | "preview") {
    originPath = path;
    origin = path || (from === "preview" && editTarget) ? from : undefined;
    host.setHoveredPath(path);
    markEditor();
  }

  function syncActive() {
    const editor = host.editor();
    host.setActivePath(editor && host.editorPane()?.contains(document.activeElement) ? sourcePathAt(editor.state.doc, editor.state.selection.from) : undefined);
  }

  function target(path: string | undefined): HTMLElement | undefined {
    if (!path) return undefined;
    const editor = host.editor();
    const block = editor ? sourceBlock(editor.state.doc, path) : undefined;
    const text = block?.node.isTextblock ? block.node.textContent : undefined;
    for (const root of roots()) {
      const element = sourceElement(root, path, text);
      if (element) return element;
    }
  }

  function mark(name: "active" | "hovered" | "revealed", element: HTMLElement | undefined) {
    const previous = marked[name];
    if (previous && previous !== element) previous.removeAttribute(`data-source-${name}`);
    marked[name] = element;
    if (element && !element.hasAttribute(`data-source-${name}`)) element.setAttribute(`data-source-${name}`, "");
  }

  function applyMarks() {
    marksFrame = cancelFrame(marksFrame);
    const pane = host.previewPane();
    const frames = frameRoots();
    const color = pane && frames.length ? getComputedStyle(pane).getPropertyValue("--vh-source-link") : "";
    for (const root of frames) root.style.setProperty("--vh-source-link", color);
    mark("hovered", target(host.hoveredPath()));
    const path = host.activePath();
    const active = target(path);
    mark("active", active);
    if (active && (active !== activeTarget || path !== activeTargetPath)) scrollWithin(active, pane);
    activeTarget = active;
    activeTargetPath = path;
  }

  function place(pane: HTMLElement, element: HTMLElement): EditorPreviewPlace {
    const paneRect = pane.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const frame = element.ownerDocument.defaultView?.frameElement;
    const outer = frame instanceof HTMLElement ? frame.getBoundingClientRect() : undefined;
    const scale = outer && frame instanceof HTMLElement && frame.offsetWidth ? outer.width / frame.offsetWidth : 1;
    const top = (outer ? outer.top + rect.top * scale : rect.top) - paneRect.top + pane.scrollTop;
    const right = (outer ? outer.left + rect.right * scale : rect.right) - paneRect.left;
    return { top: `${Math.max(top, pane.scrollTop)}px`, left: `${right}px` };
  }

  function placeEdit() {
    const pane = host.previewPane();
    const next = editTarget?.isConnected && pane ? { path: editPath, ...place(pane, editTarget) } : undefined;
    if (lastEdit?.path === next?.path && lastEdit?.top === next?.top && lastEdit?.left === next?.left) return;
    lastEdit = next;
    host.setEdit(next);
  }

  function pathOf(element: HTMLElement) {
    const editor = host.editor();
    return element.dataset.sourcePath ?? (editor ? sourcePathOfText(editor.state.doc, element.dataset.sourceText || element.textContent) : undefined);
  }

  function hoverPreview(element?: HTMLElement) {
    clearTimeout(leaving);
    if (element) {
      editTarget = element;
      editPath = pathOf(element);
      hover(editPath, "preview");
      placeEdit();
      return;
    }
    leaving = setTimeout(() => {
      const button = editButton();
      if (button && button === document.activeElement) return;
      if (origin === "preview" && host.hoveredPath() === editPath) hover(undefined, "preview");
      editTarget = undefined;
      editPath = undefined;
      placeEdit();
    }, 150);
  }

  function listen<Type extends keyof HTMLElementEventMap>(target: HTMLElement, type: Type, listener: (event: HTMLElementEventMap[Type]) => void, capture = false) {
    target.addEventListener(type, listener, capture);
    return () => target.removeEventListener(type, listener, capture);
  }

  function instrument(root: HTMLElement): () => void {
    const view = root.ownerDocument.defaultView;
    const linked = (node: EventTarget | null) => (view && node instanceof view.Element ? node.closest<HTMLElement>("[data-source-path], [data-source-text]") ?? undefined : undefined);
    const over = (event: Event) => {
      if (event.target instanceof Node && editButton()?.contains(event.target)) clearTimeout(leaving);
      else hoverPreview(linked(event.target));
    };
    const leave = () => hoverPreview();
    const keydown = (event: KeyboardEvent) => {
      const element = linked(event.target);
      const path = event.key === "Enter" && element === event.target && !element.matches("a[href], button, input, select, textarea") ? pathOf(element) : undefined;
      if (!path) return;
      event.preventDefault();
      focusInEditor(path);
    };
    const scroller = root === root.ownerDocument.documentElement ? root.ownerDocument : root;
    scroller.addEventListener("scroll", placeEdit, true);
    const removals = [
      listen(root, "load", () => {
        activeTarget = undefined;
        refresh();
      }, true),
      listen(root, "pointerover", over),
      listen(root, "focusin", over),
      listen(root, "pointerleave", leave),
      listen(root, "focusout", leave),
      listen(root, "keydown", keydown),
    ];
    return () => {
      scroller.removeEventListener("scroll", placeEdit, true);
      for (const remove of removals) remove();
    };
  }

  const observed = { childList: true, subtree: true, characterData: true, attributeFilter: ["data-source-path", "data-source-text"] };

  function isContentMutation(record: MutationRecord): boolean {
    if (record.type !== "childList") return true;
    for (const node of record.addedNodes) {
      if (!(node instanceof HTMLElement && node.dataset.slot === "editor-preview-edit")) return true;
    }
    for (const node of record.removedNodes) {
      if (!(node instanceof HTMLElement && node.dataset.slot === "editor-preview-edit")) return true;
    }
    return false;
  }

  function onPreviewMutation(records: MutationRecord[]) {
    if (records.some(isContentMutation)) activeTarget = undefined;
    scheduleRefresh();
  }

  function instrumentFrames() {
    const frames = frameRoots();
    for (const [root, remove] of instrumented) {
      if (root !== host.previewPane() && !frames.includes(root)) {
        remove();
        instrumented.delete(root);
      }
    }
    for (const root of frames) {
      if (instrumented.has(root)) continue;
      const style = Object.assign(root.ownerDocument.createElement("style"), { textContent: sourceLinkCss });
      root.append(style);
      const remove = instrument(root);
      const observer = new MutationObserver(onPreviewMutation);
      observer.observe(root, observed);
      instrumented.set(root, () => {
        observer.disconnect();
        remove();
        style.remove();
      });
    }
  }

  function refresh() {
    refreshFrame = cancelFrame(refreshFrame);
    instrumentFrames();
    const element = editTarget;
    if (element && (!roots().some(root => root.contains(element)) || !element.matches("[data-source-path], [data-source-text]"))) {
      clearTimeout(leaving);
      if (origin === "preview" && host.hoveredPath() === editPath) hover(undefined, "preview");
      editTarget = undefined;
      editPath = undefined;
      placeEdit();
    } else if (element) {
      const path = pathOf(element);
      if (path !== editPath) {
        if (origin === "preview" && host.hoveredPath() === editPath) hover(path, "preview");
        editPath = path;
      }
      placeEdit();
    }
    applyMarks();
  }

  function onEditorOver(event: PointerEvent) {
    const editor = host.editor();
    if (!editor || editor.isDestroyed) return;
    const view = editor.view;
    if (view && event.target instanceof Node && event.target !== view.dom && view.dom.contains(event.target)) hover(sourcePathAt(view.state.doc, view.posAtDOM(event.target, 0)), "editor");
  }

  function onEditorFocusOut(event: FocusEvent) {
    if (!(event.relatedTarget instanceof Node && host.editorPane()?.contains(event.relatedTarget))) host.setActivePath(undefined);
  }

  function connect() {
    const removals: (() => void)[] = [];
    const editorPane = host.editorPane();
    if (editorPane) {
      removals.push(
        listen(editorPane, "focusin", (event) => {
          const editor = host.editor();
          if (editor && !editor.isDestroyed && event.target instanceof Node && editor.view.dom.contains(event.target)) syncActive();
        }),
        listen(editorPane, "focusout", onEditorFocusOut),
        listen(editorPane, "pointerleave", () => hover(undefined, "editor")),
        listen(editorPane, "pointerover", onEditorOver),
      );
    }
    const pane = host.previewPane();
    let observer: MutationObserver | undefined;
    if (pane) {
      instrumented.set(pane, instrument(pane));
      observer = new MutationObserver(onPreviewMutation);
      observer.observe(pane, observed);
      refresh();
    }
    return () => {
      refreshFrame = cancelFrame(refreshFrame);
      marksFrame = cancelFrame(marksFrame);
      revealFrame = cancelFrame(revealFrame);
      observer?.disconnect();
      for (const remove of removals) remove();
      for (const remove of instrumented.values()) remove();
      instrumented.clear();
      marked.active = undefined;
      marked.hovered = undefined;
      marked.revealed = undefined;
      activeTarget = undefined;
      activeTargetPath = undefined;
      clearTimeout(leaving);
      clearTimeout(revealed);
    };
  }

  function connectEditor(editor: Editor) {
    const onDestroy = () => host.disconnectEditor(editor);
    if (editor.isDestroyed) {
      onDestroy();
      return () => undefined;
    }
    let selection = editor.state.selection;
    const onTransaction = ({ transaction }: EditorEvents["transaction"]) => {
      const moved = !selection.eq(editor.state.selection);
      selection = editor.state.selection;
      if (transaction.before === editor.state.doc) {
        if (moved) syncActive();
        return;
      }
      if (editor.view.hasFocus()) {
        const path = sourcePathAt(editor.state.doc, editor.state.selection.from);
        if (path !== host.activePath()) host.setActivePath(path);
      }
      if (host.activePath()) schedulePlaceReveal();
      if (editTarget?.hasAttribute("data-source-text")) scheduleRefresh();
      else if (host.activePath() || host.hoveredPath()) scheduleApplyMarks();
    };
    const layout = new ResizeObserver(schedulePlaceReveal);
    layout.observe(editor.view.dom);
    editor.registerPlugin(sourceLinkPlugin());
    editor.on("destroy", onDestroy);
    editor.on("transaction", onTransaction);
    if (editTarget?.hasAttribute("data-source-text")) refresh();
    markEditor();
    return () => {
      revealFrame = cancelFrame(revealFrame);
      layout.disconnect();
      editor.off("destroy", onDestroy);
      editor.off("transaction", onTransaction);
      if (!editor.isDestroyed) editor.unregisterPlugin(sourceLinkKey);
    };
  }

  function hoveredChanged() {
    markEditor();
    applyMarks();
  }

  function activeChanged() {
    applyMarks();
    placeReveal();
  }

  function placeReveal() {
    revealFrame = cancelFrame(revealFrame);
    const path = host.activePath();
    const editor = host.editor();
    const block = editor && path ? sourceBlock(editor.state.doc, path) : undefined;
    const dom = block && editor && !editor.isDestroyed && editor.view.nodeDOM(block.pos);
    const editorPane = host.editorPane();
    host.setReveal(dom instanceof HTMLElement && editorPane ? place(editorPane, dom) : undefined);
  }

  function revealInPreview(path: string) {
    const element = target(path);
    if (!element) return;
    element.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    mark("revealed", element);
    clearTimeout(revealed);
    revealed = setTimeout(() => mark("revealed", undefined), 1500);
  }

  function focusInEditor(path: string) {
    const editor = host.editor();
    if (editor) focusSourceBlock(editor, path);
  }

  return { connect, connectEditor, hoveredChanged, activeChanged, revealInPreview, focusInEditor };
}
