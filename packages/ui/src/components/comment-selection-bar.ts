import { cloneVNode, defineComponent, h, onErrorCaptured, type PropType, ref, type SlotsType } from "vue";
import SelectionBar from "../../registry/comments/CommentSelectionBar.vue";
import type { CommentSelectionBarSide, CommentSelectionBarSlots } from "../../registry/comments/types.ts";
import { useUIComponent } from "../internal/nuxt-ui.ts";

const SelectionHint = defineComponent({
  props: {
    hint: { required: true, type: String },
    shortcut: { required: true, type: String },
    side: { required: true, type: String as PropType<CommentSelectionBarSide> },
  },
  setup(props, { slots }) {
    const Tooltip = useUIComponent("UTooltip");
    const failed = ref(false);
    let mounted = false;
    onErrorCaptured(() => {
      if (mounted || failed.value) return;
      failed.value = true;
      return false;
    });
    return () => {
      const title = `${props.hint} (${props.shortcut})`;
      if (failed.value) return slots.default?.().map(node => cloneVNode(node, { title }));
      return h(Tooltip, {
        content: { side: props.side, sideOffset: 8 },
        onVnodeMounted: () => (mounted = true),
        text: title,
      }, {
        content: () => [props.hint, h("kbd", { "data-slot": "comment-selection-bar-kbd" }, props.shortcut)],
        default: slots.default,
      });
    };
  },
});

export const CommentSelectionBar = defineComponent({
  name: "CommentSelectionBar",
  props: {
    side: { default: "top", type: String as PropType<CommentSelectionBarSide> },
    suggest: { default: false, type: Boolean },
  },
  emits: { comment: () => true, suggest: () => true },
  slots: Object as SlotsType<CommentSelectionBarSlots>,
  setup(props, { emit, slots }) {
    return () => h(SelectionBar, {
      ...props,
      "data-slot": "comment-selection-bar",
      tooltip: SelectionHint,
      onComment: () => emit("comment"),
      onSuggest: () => emit("suggest"),
    }, slots);
  },
});
