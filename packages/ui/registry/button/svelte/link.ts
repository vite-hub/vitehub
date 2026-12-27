import { getContext, setContext } from "svelte";
import type { Component, Snippet } from "svelte";

export type ButtonLink = Component<{ to: string; external?: boolean; children?: Snippet }>;

const key = Symbol("ViteHubButtonLink");

export function setButtonLink(link: ButtonLink): void {
  setContext(key, link);
}

export function getButtonLink(): ButtonLink | undefined {
  return getContext(key);
}
