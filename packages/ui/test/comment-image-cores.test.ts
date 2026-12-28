// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { createImageStack, pictureLabel, stackBounds, stackVariables, type ImageStackView } from "../src/internal/comment-image-stack-core.ts";
import { commentImageCover, createImageZoom, galleryTileCount, type ImageZoomView } from "../src/internal/image-zoom-core.ts";

afterEach(() => {
  vi.useRealTimers();
});

const pictures = ["a", "b", "c"].map((key) => ({ key, name: `${key}.png`, src: `/${key}.png` }));

function zoom(images = pictures) {
  const view: ImageZoomView = { closing: false, current: null, failed: new Map() };
  const focused: number[] = [];
  const origin = (index: number) => ({ focus: () => focused.push(index) }) as unknown as HTMLElement;
  return { core: createImageZoom(view, { images: () => images, origin, picture: () => null, rendered: async () => {} }), focused, view };
}

describe("image zoom core", () => {
  it("shows at most four tiles", () => {
    expect(galleryTileCount).toBe(4);
  });

  it("covers the thumbnail with the picture at its own shape", () => {
    const box = { height: 100, left: 10, top: 20, width: 100 };
    expect(commentImageCover(box, 200, 100)).toEqual({ height: 100, left: -40, top: 20, width: 200 });
    expect(commentImageCover(box, 0, 0)).toBe(box);
  });

  it("opens a picture from its thumbnail and wraps while stepping", () => {
    const { core, focused, view } = zoom();
    core.go(1);
    expect(view.current).toBeNull();
    core.open(1);
    expect(view.current).toBe(1);
    expect(focused).toEqual([1]);
    core.go(1);
    core.go(1);
    expect(view.current).toBe(0);
    core.go(-1);
    expect(view.current).toBe(2);
  });

  it("steps with the arrow keys and ignores other keys", () => {
    const { core, view } = zoom();
    core.open(0);
    const arrow = new KeyboardEvent("keydown", { cancelable: true, key: "ArrowRight" });
    core.keydown(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(view.current).toBe(1);
    const other = new KeyboardEvent("keydown", { cancelable: true, key: "a" });
    core.keydown(other);
    expect(other.defaultPrevented).toBe(false);
    expect(view.current).toBe(1);
  });

  it("does not step through one picture", () => {
    const { core, view } = zoom(pictures.slice(0, 1));
    core.open(0);
    core.go(1);
    expect(view.current).toBe(0);
  });

  it("closes to no picture", async () => {
    const { core, view } = zoom();
    core.open(2);
    await core.close();
    expect(view.current).toBeNull();
    expect(view.closing).toBe(false);
  });

  it("remembers a failed picture only while its URL stays", () => {
    const { core, view } = zoom();
    core.markFailed(pictures[0]!);
    expect(core.isFailed(pictures[0]!)).toBe(true);
    expect(core.isFailed({ ...pictures[0]!, src: "/new.png" })).toBe(false);
    core.markFailed({ key: "gone", name: "gone.png", src: "/gone.png" });
    expect([...view.failed.keys()]).toEqual(["a"]);
  });

  it("forgets a failed picture when its key stays but its URL changes", () => {
    const images = [...pictures];
    const { core, view } = zoom(images);
    core.markFailed(pictures[0]!);
    const before = view.failed;
    core.forget();
    expect(view.failed).toBe(before);
    images[0] = { ...pictures[0]!, src: "/new.png" };
    core.forget();
    expect(view.failed.size).toBe(0);
    expect(core.isFailed(images[0])).toBe(false);
  });
});

describe("image stack core", () => {
  it("labels the pictures and writes the fan variables", () => {
    expect(pictureLabel(1)).toBe("1 picture");
    expect(pictureLabel(3)).toBe("3 pictures");
    const view: ImageStackView = { bounds: { below: false, left: 4, offset: 12, scrollable: false, width: 300 }, fanned: false };
    expect(stackVariables(view, 2)).toEqual({ "--vh-fan-count": "2", "--vh-fan-left": "4px", "--vh-fan-offset": "12px", "--vh-fan-room": "300px" });
  });

  function stack(count = 2, zoomed = false) {
    document.body.innerHTML = `<div data-slot="comment-composer"><div id="root"><div id="cards"></div></div></div>`;
    const view: ImageStackView = { bounds: stackBounds(), fanned: false };
    const core = createImageStack(view, {
      cards: () => document.getElementById("cards"),
      count: () => count,
      origin: () => undefined,
      root: () => document.getElementById("root"),
      zoomed: () => zoomed,
    });
    return { core, view };
  }

  it("fans out on a mouse pointer and closes a moment after it leaves", () => {
    vi.useFakeTimers();
    const { core, view } = stack();
    core.on.pointerenter({ pointerType: "touch" } as PointerEvent);
    expect(view.fanned).toBe(false);
    core.on.pointerenter({ pointerType: "mouse" } as PointerEvent);
    expect(view.fanned).toBe(true);
    core.on.pointerleave({ pointerType: "mouse" } as PointerEvent);
    expect(view.fanned).toBe(true);
    vi.advanceTimersByTime(300);
    expect(view.fanned).toBe(false);
  });

  it("stays shut without pictures and stays open while a picture is open", () => {
    vi.useFakeTimers();
    const empty = stack(0);
    empty.core.on.toggle();
    expect(empty.view.fanned).toBe(false);
    const open = stack(2, true);
    open.core.on.pointerenter({ pointerType: "mouse" } as PointerEvent);
    open.core.on.pointerleave({ pointerType: "mouse" } as PointerEvent);
    vi.advanceTimersByTime(300);
    expect(open.view.fanned).toBe(true);
  });

  it("closes on Escape and puts the focus back on the toggle", () => {
    const { core, view } = stack();
    core.on.toggle();
    expect(view.fanned).toBe(true);
    const escape = new KeyboardEvent("keydown", { cancelable: true, key: "Escape" });
    core.on.keydown(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(view.fanned).toBe(false);
  });
});
