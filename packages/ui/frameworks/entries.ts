export type FrameworkName = "vue" | "react" | "svelte";

export interface FrameworkEntry {
  render: (example: string) => Promise<string>;
  mount: (example: string, target: HTMLElement, hydrate: boolean) => Promise<() => void>;
}

export function componentName(example: string): string {
  return `${example.split("-").map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join("")}Example`;
}

export const entries: Record<FrameworkName, () => Promise<FrameworkEntry>> = {
  vue: async () => (await import("./entry-vue.ts")).entry,
  react: async () => (await import("./entry-react.tsx")).entry,
  svelte: async () => (await import("./entry-svelte.ts")).entry,
};
