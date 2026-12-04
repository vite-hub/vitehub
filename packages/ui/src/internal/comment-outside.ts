import { type InjectionKey, onBeforeUnmount, onMounted, type Ref } from "vue";

export const commentThreadPortals: InjectionKey<Set<Ref<HTMLElement | undefined>>> = Symbol("comment-thread-portals");

export const consumedPointerEvents = new WeakSet<Event>();

export function swallowNextClick(): void {
  const stop = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    cleanup();
  };
  const cleanup = () => {
    document.removeEventListener("click", stop, true);
    document.removeEventListener("pointerdown", cleanup, true);
  };
  document.addEventListener("click", stop, true);
  document.addEventListener("pointerdown", cleanup, true);
}

export function useDocumentPointerDown(handler: (event: Event) => void): void {
  onMounted(() => document.addEventListener("pointerdown", handler, true));
  onBeforeUnmount(() => document.removeEventListener("pointerdown", handler, true));
}

export const shakeEventName = "comments:shake";

const dirtySelector = "[data-slot='comment-composer'][data-dirty='true']";

export function hasDirtyComposer(root: ParentNode = document, skip?: string): boolean {
  return [...root.querySelectorAll(dirtySelector)].some(composer => !skip || !composer.matches(skip));
}

export function shakeDirtyComposers(root: ParentNode = document, escape = false): boolean {
  const dirty = [...root.querySelectorAll(dirtySelector)];
  for (const composer of dirty) composer.dispatchEvent(new CustomEvent(shakeEventName, { detail: { escape } }));
  return dirty.length > 0;
}

export const pathOf = (event: Event): Element[] => event.composedPath().filter((node): node is Element => node instanceof Element);
