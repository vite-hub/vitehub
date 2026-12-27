declare module "*.vue" {
  import type { Component } from "vue";

  const component: Component;
  export default component;
}

declare module "@vite-hub/blob/client" {
  export function uploadFiles(route: string, files: File[], options?: { onProgress?: (percent: number) => void }): Promise<{ url?: string }[]>;
}
