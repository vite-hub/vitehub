import type { Component, InjectionKey } from "vue";

/** The component that `createViteHubUI({ iconComponent })` gives the parts to draw their icons. */
export const iconComponentKey: InjectionKey<Component> = Symbol.for("ViteHubUIIconComponent");
