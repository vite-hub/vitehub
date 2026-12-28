import { type Travel, type TravelBox, travel } from "../motion/helpers/travel.ts";

/** A picture of a message: its key, its name, and its URL. */
export interface GalleryImage {
  key: string;
  name: string;
  src: string;
}

/** The mosaic shows at most this many tiles. A picture past the last tile opens from the last tile. */
export const galleryTileCount = 4;

/** The full picture at the scale of its cropped thumbnail. Use this box at both ends of a zoom. */
export function commentImageCover(box: TravelBox, width: number, height: number): TravelBox {
  if (!width || !height || !box.width || !box.height) return box;
  const scale = Math.max(box.width / width, box.height / height);
  const w = width * scale;
  const h = height * scale;
  return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
}

/** The record that the zoom writes. The framework observes it. `failed` maps a key to the URL that did not load; the zoom replaces it on each change. */
export interface ImageZoomView {
  current: number | null;
  closing: boolean;
  failed: ReadonlyMap<string, string>;
}

export interface ImageZoomHost {
  images: () => readonly GalleryImage[];
  /** The thumbnail that a picture opens from and returns to. */
  origin: (index: number) => HTMLElement | undefined;
  /** The full-size picture of the open dialog. */
  picture: () => HTMLImageElement | null | undefined;
  /** Resolves once the framework has drawn the state it just changed. */
  rendered: () => Promise<void>;
}

/**
 * Opens the pictures of a comment full size, each travelling from the thumbnail that `origin` gives for its index, and
 * steps through them with the arrow keys and buttons. Closing sends the picture back to its thumbnail
 * (docs/design/motion.md, "Something moves to a new place: a picture that zooms"). The framework draws the dialog.
 */
export function createImageZoom(view: ImageZoomView, host: ImageZoomHost) {
  let flight: Travel | undefined;

  const isFailed = ({ key, src }: GalleryImage) => view.failed.get(key) === src;

  function markFailed({ key, src }: GalleryImage) {
    if (host.images().some((image) => image.key === key && image.src === src)) view.failed = new Map(view.failed).set(key, src);
  }

  function forget() {
    const kept = new Map(host.images().filter(isFailed).map(({ key, src }) => [key, src]));
    if (kept.size !== view.failed.size) view.failed = kept;
  }

  async function flyIn(index: number) {
    await host.rendered();
    const image = host.picture();
    const thumbnail = host.origin(index);
    if (!image || !thumbnail || view.current !== index) return;
    if (!image.complete) await new Promise((resolve) => image.addEventListener("load", resolve, { once: true }));
    if (view.current !== index || !image.isConnected) return;
    flight = travel(image, { from: commentImageCover(thumbnail.getBoundingClientRect(), image.offsetWidth, image.offsetHeight) });
  }

  function open(index: number) {
    flight?.stop();
    host.origin(index)?.focus({ preventScroll: true });
    view.closing = false;
    view.current = index;
    void flyIn(index);
  }

  async function close() {
    if (view.current === null || view.closing) return;
    const image = host.picture();
    const thumbnail = host.origin(view.current);
    view.closing = true;
    if (image && thumbnail && image.complete && image.naturalWidth) {
      flight = travel(image, { to: commentImageCover(thumbnail.getBoundingClientRect(), image.offsetWidth, image.offsetHeight) });
      await flight.done;
    }
    flight?.stop();
    if (!view.closing) return;
    view.closing = false;
    view.current = null;
  }

  function go(step: number) {
    const count = host.images().length;
    if (view.current === null || view.closing || count < 2) return;
    flight?.stop();
    view.current = (view.current + step + count) % count;
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    go(event.key === "ArrowLeft" ? -1 : 1);
  }

  return { close, forget, go, isFailed, keydown, markFailed, open, stop: () => flight?.stop() };
}

export type ImageZoom = ReturnType<typeof createImageZoom>;
