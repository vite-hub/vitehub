"use client";

import {
  commentIcons,
  createImageStack,
  createImageZoom,
  galleryTileCount as tileCount,
  pictureLabel,
  stackBounds,
  stackVariables,
} from "@vite-hub/ui/comments/core";
import type { CommentStackImage, GalleryImage, ImageStack, ImageStackView, ImageZoomView } from "@vite-hub/ui/comments/core";
import { Component, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { RollNumber } from "../../motion/react/index.ts";
import { Button, Modal } from "./parts.tsx";
import { observe, useChange, useRerender } from "./state.ts";

export type { CommentStackImage, GalleryImage };

export type ThreadPortals = Set<RefObject<HTMLElement | null>>;

export const ThreadPortalsContext = createContext<ThreadPortals | undefined>(undefined);

function useImageZoom(images: readonly GalleryImage[], origin: (index: number) => HTMLElement | undefined) {
  const rerender = useRerender();
  const portals = useContext(ThreadPortalsContext);
  const body = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const waiting = useRef<Array<() => void>>([]);
  const latest = useRef({ images, origin });
  latest.current = { images, origin };
  const [machine] = useState(() => {
    const view = observe<ImageZoomView>({ closing: false, current: null, failed: new Map() }, rerender);
    const core = createImageZoom(view, {
      images: () => latest.current.images,
      origin: (index) => latest.current.origin(index),
      picture: () => picture.current,
      rendered: () => new Promise<void>((resolve) => {
        waiting.current.push(resolve);
        rerender();
      }),
    });
    return { core, view };
  });
  const { core, view } = machine;

  useLayoutEffect(() => {
    for (const resolve of waiting.current.splice(0)) resolve();
  });
  useChange([images], core.forget);
  useEffect(() => {
    portals?.add(body);
    return () => {
      core.stop();
      portals?.delete(body);
    };
  }, [core, portals]);

  const current = view.current;
  const closing = view.closing;
  const active = current === null ? undefined : images[current];
  const many = images.length > 1;

  const dialog = (
    <Modal
      content="vh-image-dialog vh-image-gallery"
      onClose={() => void core.close()}
      open={current !== null}
      overlay={closing ? "vh-image-overlay vh-image-overlay--closing" : "vh-image-overlay"}
      title={active?.name ?? "Image"}
    >
      <div className="vh-image-gallery__body" onKeyDown={(event) => core.keydown(event.nativeEvent)} ref={body}>
        <div className="vh-image-dialog__toolbar" data-closing={closing ? "true" : undefined}>
          <span className="vh-image-dialog__name" title={active?.name}>{active?.name}</span>
          {many ? <span className="vh-image-gallery__count"><RollNumber value={(current ?? 0) + 1} />{` of ${images.length}`}</span> : null}
          <Button aria-label="Open original image" className="vh-image-dialog__action" color="neutral" external icon="i-lucide-external-link" rel="noreferrer" target="_blank" to={active?.src} variant="ghost" />
          <Button aria-label="Close image preview" className="vh-image-dialog__action" color="neutral" icon={commentIcons.close} onClick={() => void core.close()} variant="ghost" />
        </div>
        <div className="vh-image-gallery__stage">
          {many ? <Button aria-label="Previous picture" className="vh-image-gallery__step vh-image-gallery__step--previous rounded-full" color="neutral" icon="i-lucide-chevron-left" onClick={() => core.go(-1)} variant="solid" /> : null}
          {active && core.isFailed(active) ? (
            <p className="vh-image-dialog__error" role="status">Image unavailable. The file may have been moved or deleted.</p>
          ) : (
            <img alt={active?.name ?? ""} className="vh-image-dialog__image" key={active?.src} onError={() => active && core.markFailed(active)} ref={picture} src={active?.src} />
          )}
          {many ? <Button aria-label="Next picture" className="vh-image-gallery__step vh-image-gallery__step--next rounded-full" color="neutral" icon="i-lucide-chevron-right" onClick={() => core.go(1)} variant="solid" /> : null}
        </div>
      </div>
    </Modal>
  );

  return { current, dialog, isFailed: core.isFailed, markFailed: core.markFailed, open: core.open };
}

export interface ImageGalleryProps {
  images: readonly GalleryImage[];
}

export function ImageGallery({ images }: ImageGalleryProps) {
  const tiles = useRef<HTMLElement[]>([]);
  const zoom = useImageZoom(images, (index) => tiles.current[Math.min(index, tileCount - 1)]);
  const count = images.length;
  const current = zoom.current;
  tiles.current.length = Math.min(count, tileCount);
  return (
    <div data-count={Math.min(count, tileCount)} data-slot="comment-reply-images">
      {images.slice(0, tileCount).map((image, index) => (
        <button
          aria-label={`Preview ${image.name}`}
          data-open={current !== null && Math.min(current, tileCount - 1) === index ? "true" : undefined}
          data-slot="comment-reply-image"
          key={image.key}
          onClick={() => zoom.open(index)}
          ref={(element) => {
            if (element) tiles.current[index] = element;
          }}
          title={image.name}
          type="button"
        >
          {zoom.isFailed(image) ? <span className="vh-image-unavailable">Image unavailable</span> : <img alt="" key={image.src} loading="lazy" onError={() => zoom.markFailed(image)} src={image.src} />}
          {index === tileCount - 1 && count > tileCount ? <span aria-hidden="true" data-slot="comment-reply-image-more">{`+${count - tileCount + 1}`}</span> : null}
        </button>
      ))}
      {zoom.dialog}
    </div>
  );
}

class StackFrame extends Component<{ stack: ImageStack; children: ReactNode }> {
  override getSnapshotBeforeUpdate() {
    this.props.stack.beforeUpdate();
    return null;
  }

  override componentDidUpdate() {
    this.props.stack.updated();
  }

  override render() {
    return this.props.children;
  }
}

export interface CommentImageStackProps {
  images: readonly CommentStackImage[];
  disabled?: boolean;
  origin?: () => Element | null | undefined;
  previewImage?: (image: HTMLImageElement, name: string) => void;
  onRemove?: (key: string) => void;
}

export function CommentImageStack({ images, disabled = false, origin, previewImage, onRemove }: CommentImageStackProps) {
  const rerender = useRerender();
  const root = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const thumbnails = useRef<HTMLElement[]>([]);
  const pictures = useMemo(() => images.map(({ key, name, url }) => ({ key, name, src: url })), [images]);
  const zoom = useImageZoom(pictures, (index) => thumbnails.current[index]);
  const latest = useRef({ count: images.length, origin, zoomed: zoom.current !== null });
  latest.current = { count: images.length, origin, zoomed: zoom.current !== null };
  const [machine] = useState(() => {
    const view = observe<ImageStackView>({ bounds: stackBounds(), fanned: false }, rerender);
    const stack = createImageStack(view, {
      cards: () => cards.current,
      count: () => latest.current.count,
      origin: () => latest.current.origin?.(),
      root: () => root.current,
      zoomed: () => latest.current.zoomed,
    });
    return { stack, view };
  });
  const { stack, view } = machine;
  useEffect(() => stack.connect(), [stack]);

  const count = images.length;
  const label = pictureLabel(count);
  thumbnails.current.length = count;
  return (
    <StackFrame stack={stack}>
      <div
        aria-label={`Attached ${label}`}
        data-fanned={view.fanned ? "true" : undefined}
        data-slot="comment-image-stack"
        onBlur={(event) => stack.on.focusout(event.nativeEvent)}
        onFocus={(event) => stack.on.focusin(event.nativeEvent)}
        onKeyDown={(event) => stack.on.keydown(event.nativeEvent)}
        onPointerEnter={(event) => stack.on.pointerenter(event.nativeEvent)}
        onPointerLeave={(event) => stack.on.pointerleave(event.nativeEvent)}
        ref={root}
        role="group"
        // SAFETY: CSSProperties has no index for custom properties, so the record needs the type.
        style={stackVariables(view, count) as CSSProperties}
      >
        <button aria-expanded={view.fanned} aria-label={`Show ${label}`} data-slot="comment-image-stack-toggle" onClick={stack.on.toggle} type="button" />
        <div data-below={view.bounds.below ? "" : undefined} data-scrollable={view.fanned && view.bounds.scrollable ? "true" : undefined} data-slot="comment-image-stack-cards" ref={cards}>
          {pictures.map((image, index) => (
            <div
              data-key={image.key}
              data-slot="comment-image-stack-card"
              inert={!view.fanned}
              key={image.key}
              // SAFETY: CSSProperties has no index for custom properties, so the literal needs the type.
              style={{ "--vh-stack-depth": count - 1 - index } as CSSProperties}
            >
              <button
                aria-label={`Preview ${image.name}`}
                className="vh-image-preview vh-image-preview--compact"
                onClick={() => {
                  const thumbnail = thumbnails.current[index]?.querySelector("img");
                  if (previewImage && thumbnail) previewImage(thumbnail, image.name);
                  else zoom.open(index);
                }}
                ref={(element) => {
                  if (element) thumbnails.current[index] = element;
                }}
                title={image.name}
                type="button"
              >
                {zoom.isFailed(image) ? <span className="vh-image-unavailable">Image unavailable</span> : <img alt={image.name} loading="lazy" onError={() => zoom.markFailed(image)} src={image.src} />}
              </button>
              <Button aria-label={`Remove ${image.name}`} color="neutral" data-slot="comment-image-stack-remove" disabled={disabled} icon={commentIcons.close} onClick={() => onRemove?.(image.key)} size="xs" square variant="ghost" />
            </div>
          ))}
        </div>
        {count > 1 ? <RollNumber render={({ props, children }) => <span {...props} aria-hidden="true" data-slot="comment-image-stack-count">{children}</span>} value={count} /> : null}
        {previewImage ? null : zoom.dialog}
      </div>
    </StackFrame>
  );
}
