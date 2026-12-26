import { defineNuxtLink, defineNuxtPlugin, useAppConfig, useRuntimeConfig, useState } from "#app";
import { provideRelativeNow } from "../headless/relative-time.ts";
import { createViteHubUIWithDeferredMotion, type ViteHubUIIconOptions, type ViteHubUIOptions } from "../internal/config-base.ts";
import { nuxtIconComponent } from "../internal/nuxt-icon.ts";
import { startRelativeClock } from "../internal/relative-now.ts";

const viteHubUIPlugin: unknown = defineNuxtPlugin((nuxtApp) => {
  const options = useRuntimeConfig().public.viteHubUI as ViteHubUIOptions | undefined;
  const appConfig = useAppConfig();
  const icons = () => ({ ...iconsIn(appConfig, "ui"), ...iconsIn(appConfig, "viteHubUI") });
  nuxtApp.vueApp.use(createViteHubUIWithDeferredMotion({ ...options, iconComponent: nuxtIconComponent(nuxtApp.vueApp), icons, linkComponent: defineNuxtLink({}) }));
  const now = useState("vite-hub-ui:now", () => Date.now());
  provideRelativeNow(now, nuxtApp.vueApp);
  if (import.meta.client) nuxtApp.hooks.hookOnce("app:suspense:resolve", () => void startRelativeClock(now));
});

function iconsIn(appConfig: object, key: string): ViteHubUIIconOptions | undefined {
  const config: unknown = Reflect.get(appConfig, key);
  if (typeof config !== "object" || config === null || !("icons" in config)) return undefined;
  const icons: unknown = config.icons;
  return typeof icons === "object" && icons !== null ? icons : undefined;
}

export default viteHubUIPlugin;
