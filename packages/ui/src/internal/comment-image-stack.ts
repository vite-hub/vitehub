import { computed, defineComponent, h, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, type PropType, ref } from "vue";
import { type MotionRenderProps, RollNumber } from "../components/motion.ts";
import { useViteHubUIIcons } from "../config.ts";
import { createMotionList, type MotionList } from "../motion/list.ts";
import { travel } from "../motion/helpers/travel.ts";
import { useImageZoom } from "./image-gallery.ts";
import { ViteHubButton } from "../ui-sdk/components.ts";

/** A picture in a comment box: the key that `remove` gives back, its file name, and its preview URL. */
export interface CommentStackImage {
  key: string;
  name: string;
  url: string;
}

const closeDelay = 250;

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
    const fanned = ref(false);
    const bounds = ref({ left: 0, width: 0, offset: 0, scrollable: false, below: false });
    let observer: ResizeObserver | undefined;
    let list: MotionList | undefined;
    let closer: ReturnType<typeof setTimeout> | undefined;
    let hovered = false;
    let focused = false;
    let refocus = false;
    let fanFrom: Map<HTMLElement, DOMRect> | undefined;
    const thumbnails: HTMLElement[] = [];
    const pictures = computed(() => props.images.map(({ key, name, url }) => ({ key, name, src: url })));
    const zoom = useImageZoom(() => pictures.value, (index) => thumbnails[index]);

    const cardElements = () => [...(cards.value?.children ?? [])].filter((child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute("data-key") && !child.hasAttribute("data-motion-ghost"));
    function measureBounds() {
      const stack = root.value;
      if (!stack) return;
      const box = stack.closest("[data-slot=comment-composer]") ?? stack;
      const rect = box.getBoundingClientRect();
      const left = Math.max(0, rect.left);
      const documentRoot = stack.ownerDocument.documentElement;
      const width = Math.max(0, Math.min(documentRoot.clientWidth, rect.right) - left);
      const stackRect = stack.getBoundingClientRect();
      const x = left - stackRect.left;
      const rem = Number.parseFloat(getComputedStyle(documentRoot).fontSize) || 16;
      const scrollable = width < (props.images.length * 4 + 0.5) * rem;
      const below = rect.top < 4.5 * rem && documentRoot.clientHeight - rect.bottom > rect.top;
      const offset = below ? rect.bottom - stackRect.bottom : stackRect.top - rect.top;
      const previous = bounds.value;
      if (previous.left !== x || previous.width !== width || previous.offset !== offset || previous.scrollable !== scrollable || previous.below !== below) {
        bounds.value = { left: x, width, offset, scrollable, below };
      }
    }
    function setFanned(value: boolean) {
      clearTimeout(closer);
      if (value && props.images.length === 0) value = false;
      if (fanned.value === value) return;
      fanFrom = new Map(cardElements().map((card) => [card, card.getBoundingClientRect()]));
      if (value) measureBounds();
      fanned.value = value;
    }
    const closeSoon = () => {
      clearTimeout(closer);
      closer = setTimeout(() => {
        if (!focused && !hovered && zoom.current.value === null) setFanned(false);
      }, closeDelay);
    };

    onMounted(() => {
      if (cards.value) list = createMotionList(cards.value);
      const box = root.value?.closest("[data-slot=comment-composer]");
      if (box && typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          if (fanned.value) measureBounds();
        });
        observer.observe(box);
      }
    });
    onBeforeUpdate(() => {
      if (!fanFrom) list?.measure();
    });
    onUpdated(() => {
      if (props.images.length === 0 && fanned.value) setFanned(false);
      if (fanned.value) measureBounds();
      const from = fanFrom;
      fanFrom = undefined;
      if (!from) return list?.play({ origin: props.origin?.() ?? undefined });
      for (const [card, box] of from) if (card.isConnected) void travel(card, { from: box });
    });
    onBeforeUnmount(() => {
      clearTimeout(closer);
      observer?.disconnect();
      list?.destroy();
    });

    const label = computed(() => (props.images.length === 1 ? "1 picture" : `${props.images.length} pictures`));

    return () => {
      const count = props.images.length;
      thumbnails.length = 0;
      return h(
        "div",
        {
          "data-editable": props.editable ? "" : undefined,
          "data-fanned": fanned.value ? "true" : undefined,
          "data-slot": "comment-image-stack",
          onFocusin: (event: FocusEvent) => {
            focused = true;
            if (refocus) return;
            if (event.target instanceof Element && event.target.matches(":focus-visible")) setFanned(true);
          },
          onFocusout: (event: FocusEvent) => {
            if (event.relatedTarget instanceof Node && root.value?.contains(event.relatedTarget)) return;
            focused = false;
            closeSoon();
          },
          onKeydown: (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || !fanned.value) return;
            event.preventDefault();
            event.stopPropagation();
            setFanned(false);
            refocus = true;
            root.value?.querySelector<HTMLElement>("[data-slot=comment-image-stack-toggle]")?.focus();
            refocus = false;
          },
          onPointerenter: (event: PointerEvent) => {
            if (event.pointerType !== "mouse") return;
            hovered = true;
            setFanned(true);
          },
          onPointerleave: (event: PointerEvent) => {
            if (event.pointerType !== "mouse") return;
            hovered = false;
            closeSoon();
          },
          ref: root,
          role: "group",
          "aria-label": `Attached ${label.value}`,
          style: { "--vh-fan-offset": `${bounds.value.offset}px`, "--vh-fan-left": `${bounds.value.left}px`, "--vh-fan-room": `${bounds.value.width}px`, "--vh-fan-count": count },
        },
        [
          h("button", {
            "aria-expanded": props.editable && count === 1 ? undefined : String(fanned.value),
            "aria-label": props.editable && count === 1 ? `Edit ${props.images[0]!.name}` : `Show ${label.value}`,
            "data-slot": "comment-image-stack-toggle",
            onClick: () => (props.editable && count === 1 ? emit("edit", props.images[0]!.key) : setFanned(hovered || !fanned.value)),
            type: "button",
          }),
          h(
            "div",
            { "data-slot": "comment-image-stack-cards", "data-scrollable": fanned.value && bounds.value.scrollable ? "true" : undefined, "data-below": bounds.value.below ? "" : undefined, ref: cards },
            pictures.value.map((image, index) =>
              h(
                "div",
                {
                  "data-key": image.key,
                  "data-slot": "comment-image-stack-card",
                  inert: fanned.value ? undefined : true,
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
