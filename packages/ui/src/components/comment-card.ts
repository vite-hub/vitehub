/*
 * The host owns the slot and the anchor. Without an anchor it also owns the layout.
 * Wrap the card in a Vue Transition to keep a closing thread mounted through its leave animation.
 */
import { defineComponent, h, type PropType, ref, shallowRef, type SlotsType, type VNode, watchPostEffect } from "vue";
import { type CommentCardAnchor, type CommentCardInset, type CommentCardKind, type CommentCardPlacement, closesCommentCard, commentCardStyle, followCommentCard } from "../headless/comment-card.ts";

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
    const placement = shallowRef<CommentCardPlacement>();

    watchPostEffect((cleanup) => {
      const element = root.value;
      const anchor = props.anchor;
      if (!element || !anchor) return;
      cleanup(followCommentCard(element, () => ({ kind: props.kind, anchor, inset: props.inset }), (next) => (placement.value = next)));
    });

    return () => {
      const card = props.anchor ? placement.value : undefined;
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
        style: commentCardStyle(card),
        onKeydown(event: KeyboardEvent) {
          if (closesCommentCard(event)) emit("close");
        },
      }, slots.default?.());
    };
  },
});
