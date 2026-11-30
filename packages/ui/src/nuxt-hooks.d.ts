// `@nuxt/icon` declares this hook, but its types are not in the program. Declare the hook that `nuxt.ts` uses here.
declare module "@nuxt/schema" {
  interface NuxtHooks {
    "icon:clientBundleIcons"(icons: Set<string>): void;
  }
}

export {};
