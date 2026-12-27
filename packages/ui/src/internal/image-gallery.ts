import { computed, defineComponent, h, inject, nextTick, onBeforeUnmount, type PropType, reactive, ref, toRef, type VNode, watch } from "vue";
import { RollNumber } from "../components/motion.ts";
import { useViteHubUIIcons } from "./config-base.ts";
import { commentThreadPortals } from "./comment-outside.ts";
import { createImageZoom, type GalleryImage, galleryTileCount as tileCount, type ImageZoomView } from "./image-zoom-core.ts";
import { ViteHubButton, ViteHubModal } from "../ui-sdk/components.ts";

export type { GalleryImage } from "./image-zoom-core.ts";

/**
 * The Vue side of `createImageZoom`: it keeps the state in a reactive record and draws the dialog with `dialog`.
 */
export function useImageZoom(images: () => readonly GalleryImage[], origin: (index: number) => HTMLElement | undefined) {
  const icons = useViteHubUIIcons();
  const view = reactive<ImageZoomView>({ closing: false, current: null, failed: new Map() });
  const body = ref<HTMLElement>();
  const portals = inject(commentThreadPortals, undefined);
  portals?.add(body);
  const picture = ref<HTMLImageElement | null>(null);
  const zoom = createImageZoom(view, { images, origin, picture: () => picture.value, rendered: nextTick });
  const current = toRef(view, "current");
  const closing = toRef(view, "closing");
  const shown = computed(() => (view.current === null ? undefined : images()[view.current]));
  watch(images, zoom.forget);
  const { close, go, isFailed, markFailed, open } = zoom;
  onBeforeUnmount(() => {
    zoom.stop();
    portals?.delete(body);
  });

  function dialog(): VNode {
    const count = images().length;
    const many = count > 1;
    const active = shown.value;
    return h(
      ViteHubModal,
      {
        open: current.value !== null,
        title: active?.name ?? "Image",
        transition: false,
        ui: {
          content: "vh-image-dialog vh-image-gallery",
          overlay: closing.value ? "vh-image-overlay vh-image-overlay--closing" : "vh-image-overlay",
        },
        "onUpdate:open": (value: boolean) => {
          if (!value) void close();
        },
      },
      {
        content: () => h("div", {
          class: "vh-image-gallery__body",
          ref: body,
          onKeydown: zoom.keydown,
        }, [
          h(
            "div",
            { class: "vh-image-dialog__toolbar", "data-closing": closing.value ? "true" : undefined },
            [
              h("span", { class: "vh-image-dialog__name", title: active?.name }, active?.name),
              many
                ? h("span", { class: "vh-image-gallery__count" }, [
                    h(RollNumber, { value: (current.value ?? 0) + 1 }),
                    ` of ${count}`,
                  ])
                : null,
              h(ViteHubButton, {
                "aria-label": "Open original image",
                class: "vh-image-dialog__action",
                color: "neutral",
                external: true,
                icon: icons.value.external,
                rel: "noreferrer",
                target: "_blank",
                to: active?.src,
                variant: "ghost",
              }),
              h(ViteHubButton, {
                "aria-label": "Close image preview",
                class: "vh-image-dialog__action",
                color: "neutral",
                icon: icons.value.close,
                onClick: () => void close(),
                variant: "ghost",
              }),
            ],
          ),
          h(
            "div",
            { class: "vh-image-gallery__stage" },
            [
              many
                ? h(ViteHubButton, {
                    "aria-label": "Previous picture",
                    class: "vh-image-gallery__step vh-image-gallery__step--previous rounded-full",
                    color: "neutral",
                    icon: icons.value.chevronLeft,
                    onClick: () => go(-1),
                    variant: "solid",
                  })
                : null,
              active && isFailed(active)
                ? h("p", { class: "vh-image-dialog__error", role: "status" }, "Image unavailable. The file may have been moved or deleted.")
                : h("img", {
                    alt: active?.name ?? "",
                    class: "vh-image-dialog__image",
                    key: active?.src,
                    onError: () => active && markFailed(active),
                    ref: picture,
                    src: active?.src,
                  }),
              many
                ? h(ViteHubButton, {
                    "aria-label": "Next picture",
                    class: "vh-image-gallery__step vh-image-gallery__step--next rounded-full",
                    color: "neutral",
                    icon: icons.value.chevronRight,
                    onClick: () => go(1),
                    variant: "solid",
                  })
                : null,
            ],
          ),
        ]),
      },
    );
  }

  return { current, dialog, isFailed, markFailed, open };
}

/**
 * The pictures of a comment as a mosaic: one keeps its own shape, two split the width, three put the first beside the
 * other two, and four or more show a grid of four whose last tile says how many more. A click opens the picture full
 * size from its tile with `useImageZoom`; a picture past the fourth opens from the last tile.
 */
export const ImageGallery = defineComponent({
  name: "ImageGallery",
  props: {
    images: { required: true, type: Array as PropType<readonly GalleryImage[]> },
  },
  setup(props) {
    const tiles: HTMLElement[] = [];
    const zoom = useImageZoom(() => props.images, (index) => tiles[Math.min(index, tileCount - 1)]);

    return () => {
      const count = props.images.length;
      const current = zoom.current.value;
      tiles.length = 0;
      return h("div", { "data-count": Math.min(count, tileCount), "data-slot": "comment-reply-images" }, [
        ...props.images.slice(0, tileCount).map((image, index) =>
          h(
            "button",
            {
              "aria-label": `Preview ${image.name}`,
              "data-open": current !== null && Math.min(current, tileCount - 1) === index ? "true" : undefined,
              "data-slot": "comment-reply-image",
              key: image.key,
              onClick: () => zoom.open(index),
              ref: (element: unknown) => {
                if (element instanceof HTMLElement) tiles[index] = element;
              },
              title: image.name,
              type: "button",
            },
            [
              zoom.isFailed(image)
                ? h("span", { class: "vh-image-unavailable" }, "Image unavailable")
                : h("img", {
                    alt: "",
                    loading: "lazy",
                    key: image.src,
                    onError: () => zoom.markFailed(image),
                    src: image.src,
                  }),
              index === tileCount - 1 && count > tileCount
                ? h("span", { "aria-hidden": "true", "data-slot": "comment-reply-image-more" }, `+${count - tileCount + 1}`)
                : null,
            ],
          ),
        ),
        zoom.dialog(),
      ]);
    };
  },
});
