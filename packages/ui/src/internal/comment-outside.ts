import { type InjectionKey, onBeforeUnmount, onMounted, type Ref } from "vue";

export { consumedPointerEvents, hasDirtyComposer, pathOf, shakeDirtyComposers, shakeEventName, swallowNextClick } from "./comments-core.ts";

export const commentThreadPortals: InjectionKey<Set<Ref<HTMLElement | undefined>>> = Symbol("comment-thread-portals");

export function useDocumentPointerDown(handler: (event: Event) => void): void {
  onMounted(() => document.addEventListener("pointerdown", handler, true));
  onBeforeUnmount(() => document.removeEventListener("pointerdown", handler, true));
}
