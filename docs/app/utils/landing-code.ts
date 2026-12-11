import { plainLines } from "./highlight-plain";

export const landingCodePath = "/api/_docs/landing-code.json";

export async function useLandingCode() {
  if (import.meta.server) prerenderRoutes([landingCodePath]);
  const { data } = await useAsyncData("landing-code", () => $fetch<Record<string, string[]>>(landingCodePath));
  return (path: string, code: readonly string[]) => data.value?.[path] ?? plainLines(code.join("\n"));
}
