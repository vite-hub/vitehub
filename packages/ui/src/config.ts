import type { App, Component, ComputedRef, Directive, InjectionKey, MaybeRefOrGetter, Plugin } from "vue";
import { computed, inject, toValue } from "vue";
import { vRing } from "./components/motion.ts";
import { buttonLinkKey } from "../registry/button/link.ts";
import { iconComponentKey } from "./internal/icon-component.ts";
import { commentIcons } from "./internal/drawn-icon.ts";
import { setMotionPressMode, type MotionPressMode } from "./motion/effects/press.ts";
import { installMotion } from "./motion/install.ts";

export type { MotionPressMode } from "./motion/effects/press.ts";

const lazyRing: Directive<HTMLElement, unknown> = {
  updated(element, binding) {
    if (binding.value && !binding.oldValue) {
      void import("./motion.ts").then(({ ring }) => ring(element));
    }
  },
};

/**
 * The icons that the parts render, by name. The names from `arrowLeft` to `stop` are Nuxt UI's `appConfig.ui.icons`
 * names. The others are ViteHub names, for actions that Nuxt UI has no icon for. In Nuxt, the module reads both from
 * the app config for you. The default icons use Lucide and MingCute.
 */
export interface ViteHubUIIconOptions {
  /** The back button of a comment thread. */
  arrowLeft?: string;
  /** The send button of a prompt. */
  arrowUp?: string;
  /** Resolve on a comment thread. */
  check?: string;
  /** The previous picture of an image preview. */
  chevronLeft?: string;
  /** The next picture of an image preview. */
  chevronRight?: string;
  /** Close a comment thread, an image preview, or remove an attachment. */
  close?: string;
  copy?: string;
  copyCheck?: string;
  /** The spinner of `CopyButton` while its text loads. */
  loading?: string;
  /** Open the original of an image preview. */
  external?: string;
  /** An attachment that is not an image. */
  file?: string;
  /** The attach button of a prompt. */
  plus?: string;
  /** The retry button of a prompt after an error. */
  reload?: string;
  /** The stop button of a prompt while it streams. */
  stop?: string;
  /** `CommentToolbar` takes its mode icon from the `mode-icon` slot. */
  comment?: string;
  /** No part. `CommentToolbar` draws a Lucide icon; its `list-icon` slot replaces it. */
  commentList?: string;
  /** Override the page tab bubble when there are no authors to show. */
  commentPage?: string;
  /** Delete a comment. */
  delete?: string;
  /** Edit a comment. */
  edit?: string;
  /** Reopen a resolved comment thread. */
  reopen?: string;
}

/** What the motion layer moves. */
export interface ViteHubUIMotionOptions {
  /**
   * Which elements squash on a pointer press. `"buttons"`: native buttons under 48px high and at most four times as wide
   * as high. `"opt-in"`: none. `"all"`: buttons, links, tabs, radios, options, menu items, summaries, and checkboxes.
   * In every mode, `data-motion-press` on an element opts it in, `data-motion-press="icon"` squashes only its icon, and
   * `data-motion-press="none"` opts out the element and everything in it. Default: `"buttons"`.
   */
  press?: MotionPressMode;
}

export interface ViteHubUIOptions {
  /**
   * The component that draws an icon, with the icon name in its `name` prop, such as `i-lucide-x`. The default draws the
   * Lucide icons that the parts use and nothing for other names. Pass your own to draw the icons of `icons`.
   */
  iconComponent?: Component;
  /** Router link for buttons with a destination. Defaults to a native anchor. */
  linkComponent?: Component;
  /** Icons by name, such as `{ close: "i-lucide-circle-x" }`. A ref or a getter keeps them reactive. */
  icons?: MaybeRefOrGetter<ViteHubUIIconOptions | undefined>;
  /**
   * The motion layer of `@vite-hub/ui/motion`: press, toggle, select, drag, and appear motion by role. It starts in the
   * browser and stops when the app unmounts. `false` leaves it off, and an object sets what it moves. Default: `true`.
   */
  motion?: boolean | ViteHubUIMotionOptions;
}

const iconsKey: InjectionKey<MaybeRefOrGetter<ViteHubUIIconOptions | undefined>> = Symbol.for("ViteHubUIIcons");
const motionEnabledKey: InjectionKey<boolean> = Symbol.for("ViteHubUIMotionEnabled");

const defaultIcons: Required<ViteHubUIIconOptions> = {
  arrowLeft: commentIcons.arrowLeft,
  arrowUp: commentIcons.arrowUp,
  check: commentIcons.check,
  chevronLeft: "i-lucide-chevron-left",
  chevronRight: "i-lucide-chevron-right",
  close: commentIcons.close,
  copy: "i-lucide-copy",
  copyCheck: "i-lucide-check",
  loading: "i-lucide-loader-circle",
  external: "i-lucide-external-link",
  file: commentIcons.file,
  plus: commentIcons.plus,
  reload: "i-lucide-refresh-cw",
  stop: "i-lucide-square",
  comment: "i-mingcute-chat-1-line",
  commentList: "i-lucide-list",
  commentPage: "",
  delete: commentIcons.delete,
  edit: commentIcons.edit,
  reopen: commentIcons.reopen,
};

export function useViteHubUIMotionEnabled(): boolean {
  return inject(motionEnabledKey, true);
}

/** The icons that the parts render. It reads them on each render, so a reactive app config updates them. */
export function useViteHubUIIcons(): ComputedRef<Required<ViteHubUIIconOptions>> {
  const icons = inject(iconsKey, undefined);
  return computed(() => ({
    ...defaultIcons,
    ...Object.fromEntries(Object.entries(toValue(icons) ?? {}).filter(([, icon]) => icon)),
  }));
}

export function useViteHubUIIconComponent(): Component | undefined {
  return inject(iconComponentKey, undefined);
}

function createUIPlugin(
  options: ViteHubUIOptions,
  ringDirective: Directive<HTMLElement, unknown>,
  startMotion: (app: App, press: MotionPressMode | undefined) => void,
): Plugin {
  return {
    install(app: App) {
      if (options.linkComponent) app.provide(buttonLinkKey, options.linkComponent);
      if (options.iconComponent) app.provide(iconComponentKey, options.iconComponent);
      if (options.icons) app.provide(iconsKey, options.icons);
      const motionEnabled = options.motion !== false;
      app.provide(motionEnabledKey, motionEnabled);
      if (motionEnabled && typeof document !== "undefined") {
        const press = typeof options.motion === "object" ? options.motion.press : undefined;
        startMotion(app, press);
      }
      if (!app.directive("ring")) app.directive("ring", ringDirective);
    },
  };
}

export function createViteHubUI(options: ViteHubUIOptions = {}): Plugin {
  return createUIPlugin(options, vRing, (app, press) => {
    if (press !== undefined) setMotionPressMode(press);
    app.onUnmount(installMotion());
  });
}

/** Use this when motion must stay out of the boot bundle. It does not animate insertions before motion loads. */
export function createViteHubUIWithDeferredMotion(options: ViteHubUIOptions = {}): Plugin {
  return createUIPlugin(options, lazyRing, (app, press) => {
    let stopped = false;
    let uninstall: (() => void) | undefined;
    app.onUnmount(() => {
      stopped = true;
      uninstall?.();
    });
    void import("./motion.ts").then((motion) => {
      if (stopped) return;
      if (press !== undefined) motion.setMotionPressMode(press);
      uninstall = motion.installMotion();
    });
  });
}
