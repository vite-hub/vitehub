import { computed, defineComponent, h, inject, nextTick, onBeforeUnmount, type PropType, ref, type VNode, watch } from "vue";
import { RollNumber } from "../components/motion.ts";
import { useViteHubUIIcons } from "../config.ts";
import { type Travel, type TravelBox, travel } from "../motion/helpers/travel.ts";
import { commentThreadPortals } from "./comment-outside.ts";
import { ViteHubButton, ViteHubModal } from "../ui-sdk/components.ts";

/** A picture of a message: its key, its name, and its URL. */
export interface GalleryImage {
  key: string;
  name: string;
  src: string;
}

const tileCount = 4;

function cover(box: DOMRect, width: number, height: number): TravelBox {
  if (!width || !height || !box.width || !box.height) return box;
  const scale = Math.max(box.width / width, box.height / height);
  const w = width * scale;
  const h = height * scale;
  return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
}

/**
 * Opens the pictures of a comment full size, each travelling from the thumbnail that `origin` gives for its index, and
 * steps through them with the arrow keys and buttons. Closing sends the picture back to its thumbnail
 * (docs/design/motion.md, "Something moves to a new place: a picture that zooms"). `dialog` renders the preview.
 */
export function useImageZoom(images: () => readonly GalleryImage[], origin: (index: number) => HTMLElement | undefined) {
  const icons = useViteHubUIIcons();
  const current = ref<number | null>(null);
  const closing = ref(false);
  const failed = ref(new Map<string, string>());
  const body = ref<HTMLElement>();
  const portals = inject(commentThreadPortals, undefined);
  portals?.add(body);
  const picture = ref<HTMLImageElement | null>(null);
  let flight: Travel | undefined;

  const shown = computed(() => (current.value === null ? undefined : images()[current.value]));
  watch(images, (list) => {
    failed.value = new Map(list.filter(({ key, src }) => failed.value.get(key) === src).map(({ key, src }) => [key, src]));
  });
  const isFailed = ({ key, src }: GalleryImage) => failed.value.get(key) === src;
  const markFailed = ({ key, src }: GalleryImage) => {
    if (images().some((image) => image.key === key && image.src === src)) failed.value.set(key, src);
  };

  async function flyIn(index: number) {
    await nextTick();
    const image = picture.value;
    const thumbnail = origin(index);
    if (!image || !thumbnail || current.value !== index) return;
    if (!image.complete) await new Promise((resolve) => image.addEventListener("load", resolve, { once: true }));
    if (current.value !== index || !image.isConnected) return;
    flight = travel(image, { from: cover(thumbnail.getBoundingClientRect(), image.offsetWidth, image.offsetHeight) });
  }
  function open(index: number) {
    flight?.stop();
    origin(index)?.focus({ preventScroll: true });
    closing.value = false;
    current.value = index;
    void flyIn(index);
  }
  async function close() {
    if (current.value === null || closing.value) return;
    const image = picture.value;
    const thumbnail = origin(current.value);
    closing.value = true;
    if (image && thumbnail && image.complete && image.naturalWidth) {
      flight = travel(image, { to: cover(thumbnail.getBoundingClientRect(), image.offsetWidth, image.offsetHeight) });
      await flight.done;
    }
    flight?.stop();
    if (!closing.value) return;
    closing.value = false;
    current.value = null;
  }
  function go(step: number) {
    const count = images().length;
    if (current.value === null || closing.value || count < 2) return;
    flight?.stop();
    current.value = (current.value + step + count) % count;
  }
  onBeforeUnmount(() => {
    flight?.stop();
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
          onKeydown: (event: KeyboardEvent) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            go(event.key === "ArrowLeft" ? -1 : 1);
          },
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
