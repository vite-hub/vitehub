import { getContext, setContext } from "svelte";

const key = Symbol("RelativeNow");

export function setRelativeNow(now: () => number): void {
  setContext(key, now);
}

export function getRelativeNow(): (() => number) | undefined {
  return getContext<(() => number) | undefined>(key);
}
