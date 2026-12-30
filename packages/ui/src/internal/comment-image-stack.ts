import { computed, defineComponent, h, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, type PropType, reactive, ref } from "vue";
import { type MotionRenderProps, RollNumber } from "../components/motion.ts";
import { useViteHubUIIcons } from "./config-base.ts";
import { type CommentStackImage, createImageStack, type ImageStackView, pictureLabel, stackBounds, stackVariables } from "./comment-image-stack-core.ts";
import { useImageZoom } from "./image-gallery.ts";
import { ViteHubButton } from "../ui-sdk/components.ts";

export type { CommentStackImage } from "./comment-image-stack-core.ts";

/**
 * The pictures of a comment box as one stack of cards beside the text, with their count. Hover or focus fans them out
 * above the box or below it if there is more room there, with a Remove button on each card. A tap fans it out too.
 * With `editable`, a click on a card or on the only picture asks to edit it, and the Remove button is gone from the
 * cards: it sits in the editor, away from what a click aims at.
 *
 * A new picture comes out of `origin`, such as the text for a paste or the attach button for a pick, and the others
 * move to make room (docs/design/motion.md, "Items are added, removed, or reordered"). The fan travels each card from
 * its place in the stack to its place in the fan and back ("Something moves to a new place"). A click on a card opens
 * its picture full size from the card with `useImageZoom`, and the fan stays open until the picture is back.
 */
export const CommentImageStack = defineComponent({
  name: "CommentImageStack",
  props: {
    images: { required: true, type: Array as PropType<readonly CommentStackImage[]> },
    disabled: { default: false, type: Boolean },
    /** A click on a picture asks to edit it. The cards have no Remove button, and `previewImage` and the zoom are off. */
    editable: { default: false, type: Boolean },
    // SAFETY: The click handler passes the image from the card and the name from its model.
    previewImage: { type: Function as PropType<(image: HTMLImageElement, name: string) => void> },
    origin: { type: Function as PropType<() => Element | null | undefined> },
  },
  emits: ["remove", "edit"],
  setup(props, { emit }) {
    const icons = useViteHubUIIcons();
    const root = ref<HTMLElement>();
    const cards = ref<HTMLElement>();
    const view = reactive<ImageStackView>({ bounds: stackBounds(), fanned: false });
    const thumbnails: HTMLElement[] = [];
    const pictures = computed(() => props.images.map(({ key, name, url }) => ({ key, name, src: url })));
    const zoom = useImageZoom(() => pictures.value, (index) => thumbnails[index]);
    const stack = createImageStack(view, {
      cards: () => cards.value,
      count: () => props.images.length,
      origin: () => props.origin?.(),
      root: () => root.value,
      zoomed: () => zoom.current.value !== null,
    });
    let disconnect: (() => void) | undefined;

    onMounted(() => {
      disconnect = stack.connect();
    });
    onBeforeUpdate(stack.beforeUpdate);
    onUpdated(stack.updated);
    onBeforeUnmount(() => disconnect?.());

    return () => {
      const count = props.images.length;
      const label = pictureLabel(count);
      const only = props.editable && count === 1 ? props.images[0] : undefined;
      thumbnails.length = 0;
      return h(
        "div",
        {
          "data-editable": props.editable ? "" : undefined,
          "data-fanned": view.fanned ? "true" : undefined,
          "data-slot": "comment-image-stack",
          onFocusin: stack.on.focusin,
          onFocusout: stack.on.focusout,
          onKeydown: stack.on.keydown,
          onPointerenter: stack.on.pointerenter,
          onPointerleave: stack.on.pointerleave,
          ref: root,
          role: "group",
          "aria-label": `Attached ${label}`,
          style: stackVariables(view, count),
        },
        [
          h("button", {
            "aria-expanded": only ? undefined : String(view.fanned),
            "aria-label": only ? `Edit ${only.name}` : `Show ${label}`,
            "data-slot": "comment-image-stack-toggle",
            onClick: only ? () => emit("edit", only.key) : stack.on.toggle,
            type: "button",
          }),
          h(
            "div",
            { "data-slot": "comment-image-stack-cards", "data-scrollable": view.fanned && view.bounds.scrollable ? "true" : undefined, "data-below": view.bounds.below ? "" : undefined, ref: cards },
            pictures.value.map((image, index) =>
              h(
                "div",
                {
                  "data-key": image.key,
                  "data-slot": "comment-image-stack-card",
                  inert: view.fanned ? undefined : true,
                  key: image.key,
                  style: { "--vh-stack-depth": count - 1 - index },
                },
                [
                  h(
                    "button",
                    {
                      "aria-label": `${props.editable ? "Edit" : "Preview"} ${image.name}`,
                      class: "vh-image-preview vh-image-preview--compact",
                      onClick: () => {
                        if (props.editable) return emit("edit", image.key);
                        const thumbnail = thumbnails[index]?.querySelector("img");
                        if (props.previewImage && thumbnail) props.previewImage(thumbnail, image.name);
                        else zoom.open(index);
                      },
                      ref: (element: unknown) => {
                        if (element instanceof HTMLElement) thumbnails[index] = element;
                      },
                      title: image.name,
                      type: "button",
                    },
                    zoom.isFailed(image)
                      ? h("span", { class: "vh-image-unavailable" }, "Image unavailable")
                      : h("img", { alt: image.name, loading: "lazy", onError: () => zoom.markFailed(image), src: image.src }),
                  ),
                  props.editable
                    ? null
                    : h(ViteHubButton, {
                        "aria-label": `Remove ${image.name}`,
                        color: "neutral",
                        "data-slot": "comment-image-stack-remove",
                        disabled: props.disabled,
                        icon: icons.value.close,
                        onClick: () => emit("remove", image.key),
                        size: "xs",
                        square: true,
                        variant: "ghost",
                      }),
                ],
              ),
            ),
          ),
          count > 1
            ? h(RollNumber, { value: count }, { render: ({ props: number, children }: MotionRenderProps) => h("span", { ...number, "aria-hidden": "true", "data-slot": "comment-image-stack-count" }, [children]) })
            : null,
          props.previewImage || props.editable ? null : zoom.dialog(),
        ],
      );
    };
  },
});
