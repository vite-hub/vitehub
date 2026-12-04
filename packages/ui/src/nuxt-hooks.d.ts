declare module "@nuxt/schema" {
  interface NuxtHooks {
    "icon:clientBundleIcons"(icons: Set<string>): void;
  }
}

export {};
