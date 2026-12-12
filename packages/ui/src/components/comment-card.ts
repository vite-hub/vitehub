/*
 * The host owns the slot and the anchor. Without an anchor it also owns the layout.
 * Wrap the card in a Vue Transition to keep a closing thread mounted through its leave animation.
 */
import { defineComponent, h, type PropType, ref, shallowRef, type SlotsType, type VNode, watchPostEffect } from "vue";
import { type CommentCardAnchor, type CommentCardInset, type CommentCardKind, placeCommentCard } from "../headless/comment-card.ts";

export interface CommentCardProps {
  kind: CommentCardKind;
  anchor?: CommentCardAnchor | null;
  inset?: CommentCardInset;
  label?: string;
}

export interface CommentCardEmits {
  close: [];
}

export interface CommentCardSlots {
  default?: () => VNode[];
}

export const CommentCard = defineComponent({
  name: "CommentCard",
  props: {
    // SAFETY: Vue checks String at runtime and the kind selects one of two card layouts.
    kind: { required: true, type: String as PropType<CommentCardKind> },
    // SAFETY: Vue checks the anchor object and the host supplies its viewport rectangle.
    anchor: Object as PropType<CommentCardAnchor | null>,
    // SAFETY: The optional margins map each viewport edge to a pixel count.
    inset: Object as PropType<CommentCardInset>,
    label: String,
  },
  emits: { close: () => true },
  // SAFETY: Vue uses Object as the marker for the default content slot.
  slots: Object as SlotsType<CommentCardSlots>,
  setup(props, { emit, slots }) {
    const root = ref<HTMLElement>();
    const placement = shallowRef<ReturnType<typeof placeCommentCard>>();

    watchPostEffect((cleanup) => {
      const element = root.value;
      const anchor = props.anchor;
      if (!element || !anchor) return;
      const place = () => {
        placement.value = placeCommentCard({
          kind: props.kind,
          anchor,
          inset: props.inset,
          size: { width: 0, height: element.offsetHeight },
          viewport: { width: window.innerWidth, height: window.innerHeight },
        });
      };
      place();
      const observer = new ResizeObserver(place);
      observer.observe(element, { box: "border-box" });
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
      cleanup(() => {
        observer.disconnect();
        window.removeEventListener("scroll", place, true);
        window.removeEventListener("resize", place);
      });
    });

    return () => {
      const card = props.anchor && placement.value;
      const thread = props.kind === "thread";
      return h("section", {
        "aria-label": props.label ?? (thread ? "Comment thread" : "New comment"),
        "data-slot": "comment-card",
        "data-kind": props.kind,
        "data-corner": card?.corner ?? "none",
        "data-positioned": card ? "" : undefined,
        "data-docked": !props.anchor || props.anchor.rail ? "" : undefined,
        ref: root,
        role: thread ? "dialog" : undefined,
        style: card ? {
          "--vh-card-available-height": `${card.maxHeight}px`,
          position: "fixed",
          left: `${card.left}px`,
          top: `${card.top}px`,
          width: `${card.width}px`,
          transformOrigin: card.origin,
        } : undefined,
        onKeydown(event: KeyboardEvent) {
          if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) emit("close");
        },
      }, slots.default?.());
    };
  },
});
