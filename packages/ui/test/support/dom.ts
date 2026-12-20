import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToString } from "@vue/server-renderer";
import { mount } from "@vue/test-utils";
import { onTestFinished, vi } from "vitest";
import { type App, createSSRApp, effectScope, type VNodeChild } from "vue";

export const mountTest = ((...args: Parameters<typeof mount>) => {
  const wrapper = mount(...args);
  let active = true;
  const unmount = wrapper.unmount.bind(wrapper);
  wrapper.unmount = () => {
    if (!active) return;
    active = false;
    unmount();
  };
  onTestFinished(() => {
    wrapper.unmount();
  });
  return wrapper;
}) as typeof mount;

export function useBodyCleanup(): void {
  onTestFinished(() => {
    document.body.replaceChildren();
  });
}

export function fakeTimers(options?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(options);
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

export function stubGlobalValue(name: string, value: unknown): void {
  vi.stubGlobal(name, value);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

export function stubMatchMedia(matches: (query: string) => boolean): void {
  stubGlobalValue("matchMedia", (query: string) => ({
    matches: matches(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

export function stubViewport(width: number): void {
  stubMatchMedia((query) => width >= Number(/([\d.]+)rem/.exec(query)?.[1] ?? 0) * 16);
}

export type ResizeObserverCallback = (entries: { contentRect: { width: number; height: number } }[]) => void;

export function stubResizeObserver(onConstruct?: (callback: ResizeObserverCallback) => void): void {
  stubGlobalValue("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) {
      onConstruct?.(callback);
    }

    observe() {}
    unobserve() {}
    disconnect() {}
  });
}

export function stubClipboard(
  writeText: (text: string) => Promise<void> = vi.fn(async () => {}),
): (text: string) => Promise<void> {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

export function stubAnimationFrames() {
  let queue: FrameRequestCallback[] = [];
  let now = 0;
  let requests = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    requests++;
    queue.push(callback);
    return requests;
  });

  function tick(frames = 1): void {
    for (let index = 0; index < frames; index++) {
      const callbacks = queue;
      queue = [];
      now += 1000 / 60;
      for (const callback of callbacks) callback(now);
    }
  }

  function flush(limit = 2000): number {
    let frames = 0;
    while (queue.length && frames < limit) {
      tick();
      frames++;
    }
    return frames;
  }

  onTestFinished(() => {
    flush();
    vi.unstubAllGlobals();
  });

  return {
    get queue() {
      return queue;
    },
    get requests() {
      return requests;
    },
    tick,
    flush,
  };
}

export function inScope<T>(fn: () => T): { scope: ReturnType<typeof effectScope>; value: T } {
  const scope = effectScope();
  onTestFinished(() => {
    scope.stop();
  });
  return { scope, value: scope.run(fn)! };
}

export function renderSSR(render: () => VNodeChild, setup?: (app: App) => void): Promise<string> {
  const app = createSSRApp({ render });
  setup?.(app);
  return renderToString(app);
}

export function selectInputFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new Event("change"));
}

export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(async () => {
    await rm(dir, { force: true, recursive: true });
  });
  return dir;
}
