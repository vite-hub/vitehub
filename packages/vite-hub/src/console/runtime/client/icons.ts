import { addCollection, setCustomIconsLoader } from "@iconify/vue";
import { icons } from "@vite-hub/icons";
import { consolePrimitiveIconBody } from "../primitive-icons";
import lucideIcons from "virtual:vitehub-console-icons";

let routeIconsPromise: Promise<typeof lucideIcons> | undefined;

function loadRouteLucideIcons(): Promise<typeof lucideIcons> {
  return routeIconsPromise ??= import("virtual:vitehub-console-icons/routes").then(module => module.default);
}

/**
 * Agent tools can declare any Lucide icon, and the Console CSP blocks the Iconify API.
 * The entry bundles only the boot-shell icons. Lazy routes load the Console route set on first miss, and any other
 * Lucide name falls back to the full set.
 */
export function deferLucideIcons(): void {
  setCustomIconsLoader(async (names) => {
    const routeIcons = await loadRouteLucideIcons();
    if (names.every(name => Object.hasOwn(routeIcons.icons, name) || (routeIcons.aliases !== undefined && Object.hasOwn(routeIcons.aliases, name)))) {
      return routeIcons;
    }
    return (await import("@iconify-json/lucide/icons.json")).default;
  }, "lucide");
}

export function addConsoleIcons(): void {
  addCollection({ ...icons, icons: { ...icons.icons, comments: { body: consolePrimitiveIconBody("comments") } } });
  addCollection(lucideIcons);
}
