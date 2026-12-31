import type { CommentThread } from "@vite-hub/comments/client";
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, type PropType, provide, ref, type Ref, type SlotsType, type VNode, watch } from "vue";
import type { AvatarStackPerson } from "../components/avatar-stack.ts";
import { AvatarStack } from "../components/avatar-stack.ts";
import { useViteHubUIIcons } from "./config-base.ts";
import type { CommentDraft, CommentsState } from "../headless/comments.ts";
import { morphText } from "../motion/helpers/text.ts";
import { commentThreadPortals, consumedPointerEvents, hasDirtyComposer, pathOf, shakeDirtyComposers, swallowNextClick, useDocumentPointerDown } from "./comment-outside.ts";
import { writerPerson } from "../../registry/comments/person.ts";
import CommentTrigger from "../../registry/comments/CommentTrigger.vue";
import CommentRow from "../../registry/comments/CommentRow.vue";
import { ViteHubIcon } from "../ui-sdk/components.ts";

import { pageIslandStatus } from "./comment-layer-core.ts";
import { commentBackdrops } from "./comment-thread-core.ts";
export type { CommentPageIslandState } from "./comment-layer-core.ts";

/** The scope of the island's `composer` slot. */
export interface CommentPageIslandComposerScope {
  /** The whole-page draft, or `null` until the person types. The slot starts the draft on the first input. */
  draft: CommentDraft | null;
  /** True when the card opened to write a comment, so the box takes the focus. */
  autofocus: boolean;
  /** The box was emptied with Esc. The island closes. */
  onCancel: () => void;
}

/** True when the island shows the thread: a whole-page thread of the state's subject. */
export function isPageIslandThread(state: CommentsState, thread: CommentThread): boolean {
  const subject = state.subject.value;
  return thread.anchor.kind === "page" && thread.subject.kind === subject.kind && thread.subject.id === subject.id;
}

const avatarCount = 3;
const hintText = "Comment on the whole page";

/** Show a page composer in comment mode and a count that opens the page threads in view mode. */
export const CommentPageIsland = defineComponent({
  name: "CommentPageIsland",
  props: {
    comments: { required: true, type: Object as PropType<CommentsState> },
    canComment: { required: true, type: Boolean },
  },
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<{ thread: { thread: CommentThread }; composer: CommentPageIslandComposerScope }>,
  setup(props, { slots }) {
    const icons = useViteHubUIIcons();
    const state = props.comments;
    const root = ref<HTMLElement>();
    const trigger = ref<{ focus: (options?: FocusOptions) => void }>();
    const portals = new Set<Ref<HTMLElement | undefined>>();
    provide(commentThreadPortals, portals);

    const threads = computed(() => state.pageThreads.value.filter((thread) => thread.anchor.kind === "page"));
    const openThreads = computed(() => threads.value.filter((thread) => thread.status === "open"));
    const draft = computed(() => (state.draft.value?.anchor.kind === "page" ? state.draft.value : null));
    const opened = computed(() => (state.opened.value && isPageIslandThread(state, state.opened.value) ? state.opened.value : null));
    const mayComment = computed(() => props.canComment && Boolean(state.user.value));
    const commentMode = computed(() => state.active.value && mayComment.value);
    const expanded = ref(false);
    const hidden = computed(() => state.visibility.value === "hidden");
    const listed = computed(() => (hidden.value ? threads.value.filter((thread) => state.isShown(thread.id)) : threads.value));
    const uiRoot = (): Document | ShadowRoot => {
      const node = root.value?.getRootNode();
      return node instanceof ShadowRoot ? node : document;
    };

    const status = computed(() => pageIslandStatus({
      opened: Boolean(opened.value), commentMode: commentMode.value, occupied: Boolean(state.opened.value || (state.draft.value && !draft.value)),
      draft: Boolean(draft.value), expanded: expanded.value, listed: listed.value.length, mayComment: mayComment.value, hidden: hidden.value, count: openThreads.value.length,
    }));

    const label = ref<HTMLElement>();
    const count = computed(() => (hidden.value ? 0 : openThreads.value.length));
    const labelled = computed(() => status.value === "open" && mayComment.value);
    const labelText = computed(() => (labelled.value ? hintText : String(count.value)));
    watch([label, labelText], ([element, text], previous) => {
      if (!element) return;
      if (element === previous?.[0]) morphText(element, text);
      else element.textContent = text;
    }, { flush: "post", immediate: true });
    let loaded = false;
    let appears: boolean | undefined;
    let returnFocus: HTMLElement | undefined;

    watch(hidden, (value) => {
      if (value) expanded.value = false;
    });
    watch(commentMode, (active) => {
      if (!active) {
        const origin = returnFocus;
        returnFocus = undefined;
        if (root.value?.contains(uiRoot().activeElement)) {
          void nextTick(() => {
            if (commentMode.value) return;
            const fallback = root.value?.closest("[data-slot='comment-layer']")?.querySelector<HTMLElement>("[data-slot='comment-toolbar-mode']");
            (origin?.isConnected && origin !== document.body ? origin : fallback)?.focus({ preventScroll: true });
          });
        }
        return;
      }
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      returnFocus = focused instanceof HTMLElement ? focused : undefined;
      expanded.value = false;
      void nextTick(() => {
        if (status.value === "compose") root.value?.querySelector<HTMLTextAreaElement>("[data-slot='comment-page-island-composer'] textarea")?.focus({ preventScroll: true });
      });
    }, { immediate: true, flush: "sync" });
    watch(opened, (thread, previous) => {
      if (thread) {
        expanded.value = true;
        return;
      }
      if (!previous || status.value !== "open") return;
      const focused = uiRoot().activeElement;
      if (focused && root.value?.contains(focused)) return;
      void nextTick(() => root.value?.querySelector<HTMLElement>(`[data-slot='comment-page-island-item'][data-thread-id='${previous.id}']`)?.focus());
    }, { flush: "post" });

    const dirty = () => (root.value ? hasDirtyComposer(root.value) : false) || (draft.value?.body.trim().length ?? 0) > 0;
    const inPortal = (path: Element[]) => [...portals].some((portal) => portal.value && path.includes(portal.value));

    const collapse = (): void => {
      const focused = uiRoot().activeElement;
      const inside = Boolean(focused && root.value?.contains(focused));
      expanded.value = false;
      if (draft.value) state.cancelDraft();
      if (opened.value) state.close();
      if (inside) void nextTick(() => trigger.value?.focus({ preventScroll: true }));
    };
    const tryCollapse = (escape = false): boolean => {
      if (dirty()) {
        if (root.value) shakeDirtyComposers(root.value, escape);
        return false;
      }
      collapse();
      return true;
    };

    useDocumentPointerDown((event) => {
      if (status.value !== "open" || !root.value) return;
      const path = pathOf(event);
      if (path.includes(root.value) || inPortal(path) || path.some((element) => element.matches(commentBackdrops)) || consumedPointerEvents.has(event)) return;
      if (!path.some((element) => element.matches("[data-slot='comment-pin']"))) consumedPointerEvents.add(event);
      if (tryCollapse()) return;
      event.stopPropagation();
      swallowNextClick();
    });
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat || status.value !== "open") return;
      const path = pathOf(event);
      if (inPortal(path) || path.some((element) => element.matches("[data-slot='comment-composer']"))) return;
      event.preventDefault();
      tryCollapse(true);
    };
    onMounted(() => document.addEventListener("keydown", onKeydown, true));
    onBeforeUnmount(() => {
      document.removeEventListener("keydown", onKeydown, true);
    });

    const press = () => {
      if (status.value === "open") {
        tryCollapse();
        return;
      }
      expanded.value = true;
    };

    const people = (): AvatarStackPerson[] => {
      const seen = new Map<string, AvatarStackPerson>();
      for (const thread of openThreads.value) {
        const person = writerPerson(thread);
        if (!seen.has(person.id)) seen.set(person.id, person);
      }
      return [...seen.values()].slice(0, avatarCount);
    };

    const rows = (): VNode =>
      h("ul", { "data-slot": "comment-page-island-items" }, listed.value.map((thread) =>
        h("li", { key: thread.id }, h("button", {
          "data-focus-inset": "",
          "data-slot": "comment-page-island-item",
          "data-status": thread.status,
          "data-thread-id": thread.id,
          onClick: () => {
            expanded.value = true;
            state.open(thread);
          },
          type: "button",
        }, [h(CommentRow, { thread })]))));

    const content = (): Array<VNode | null> => {
      const showing = opened.value;
      if (showing && slots.thread) return slots.thread({ thread: showing });
      return [
        status.value !== "compose" && listed.value.length > 0 ? rows() : null,
        mayComment.value && slots.composer
          ? h("div", { "data-draft": "true", "data-slot": "comment-page-island-composer", key: "composer" }, slots.composer({
              autofocus: Boolean(draft.value),
              draft: draft.value,
              onCancel: status.value === "compose" ? () => state.exit() : collapse,
            }))
          : null,
      ];
    };

    return () => {
      const current = status.value;
      const composing = current === "compose";
      const isOpen = current === "open" || composing;
      const total = count.value;
      const name = labelled.value ? hintText : `${total} ${total === 1 ? "comment" : "comments"} on the whole page`;
      if (current === "none") appears = undefined;
      else appears ??= loaded && !isOpen;
      loaded = state.status.value === "ready" || state.status.value === "error";
      return h("div", {
        "data-slot": "comment-page-island",
        "data-state": current,
        ref: root,
      }, current === "none" ? [] : [h("div", {
        "data-motion-appear": appears ? "" : undefined,
        "data-open": isOpen ? "" : undefined,
        "data-side": "bottom",
        "data-slot": "comment-page-island-card",
      }, [
        composing ? null : h(CommentTrigger, {
          "aria-expanded": String(isOpen),
          "aria-label": labelled.value && total > 0 ? `${name}, ${total} open` : name,
          "data-motion-press": "",
          "data-slot": "comment-page-island-trigger",
          onClick: press,
          ref: trigger,
        }, {
          icon: total > 0
            ? () => h("span", { "data-slot": "comment-page-island-faces" }, h(AvatarStack, { "aria-hidden": "true", max: null, people: people(), size: "sm" }))
            : icons.value.commentPage ? () => h(ViteHubIcon, { "aria-hidden": "true", name: icons.value.commentPage }) : undefined,
          default: () => h("span", { "data-slot": "comment-page-island-label", ref: label }),
        }),
        isOpen ? h("div", { "data-slot": "comment-page-island-content" }, content()) : null,
      ])]);
    };
  },
});
