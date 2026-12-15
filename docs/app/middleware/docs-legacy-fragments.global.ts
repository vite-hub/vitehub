import { defineNuxtRouteMiddleware, navigateTo } from "#imports";

export default defineNuxtRouteMiddleware(async (to) => {
  if (!to.hash || to.hash.length <= 1 || !to.path.startsWith("/docs/")) return;

  const fragment = to.hash.slice(1);
  const path = to.path.replace(/\/+$/, "");
  const { docsLegacyFragmentRedirects } = await import("~~/modules/vitehub-docs/legacy-fragments");
  const redirects: Partial<Record<string, Partial<Record<string, string>>>> = docsLegacyFragmentRedirects;
  const target = redirects[path]?.[fragment];

  if (!target) return;

  const [targetPath, targetFragment = fragment] = target.split("#", 2);
  if (targetPath === to.path && targetFragment === fragment) return;

  return navigateTo({ path: targetPath, hash: `#${targetFragment}` }, { replace: true });
});
