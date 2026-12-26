import { createImageZoom } from "@vite-hub/ui/comments/core";
import type { GalleryImage, ImageZoomView } from "@vite-hub/ui/comments/core";
import { getContext, tick, untrack } from "svelte";
import type { ThreadPortal } from "./portals.ts";
import { threadPortals } from "./portals.ts";

export function useImageZoom(images: () => readonly GalleryImage[], origin: (index: number) => HTMLElement | undefined) {
  const view = $state<ImageZoomView>({ closing: false, current: null, failed: new Map() });
  const refs = $state<{ body?: HTMLElement; picture?: HTMLImageElement }>({});
  const portals = getContext<Set<ThreadPortal> | undefined>(threadPortals);
  const portal: ThreadPortal = () => refs.body;
  portals?.add(portal);
  const core = createImageZoom(view, { images, origin, picture: () => refs.picture, rendered: tick });

  $effect(() => {
    images();
    untrack(core.forget);
  });
  $effect(() => () => {
    core.stop();
    portals?.delete(portal);
  });

  return {
    ...core,
    get current() { return view.current; },
    get closing() { return view.closing; },
    refs,
  };
}

export type ImageZoom = ReturnType<typeof useImageZoom>;
