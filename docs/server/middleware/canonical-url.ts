import { defineEventHandler, getRequestURL, redirect } from "h3";
import { workerMarkdownTwinRedirects, workerRawMarkdownRedirects } from "../../modules/vitehub-docs/redirects";

const canonicalOrigin = "https://vitehub.dev";
const renamedPages = new Map([
  ["/docs/sandbox/server-api", "/docs/sandbox/tasks"],
  ["/raw/docs/sandbox/server-api.md", "/raw/docs/sandbox/tasks.md"],
]);

export function getCanonicalRedirect(input: { method: string, url: URL }) {
  const barePath = input.url.pathname.length > 1 ? input.url.pathname.replace(/\/+$/, "") : input.url.pathname;
  const rawTarget = workerRawMarkdownRedirects.get(barePath) ?? workerMarkdownTwinRedirects.get(barePath);
  if (input.method !== "GET" && input.method !== "HEAD") {
    return rawTarget === undefined ? undefined : `${rawTarget}${input.url.search}`;
  }

  const isWww = input.url.hostname === "www.vitehub.dev";
  const pathname = rawTarget ?? renamedPages.get(barePath) ?? barePath;
  if (!isWww && pathname === input.url.pathname) return;

  const location = `${pathname || "/"}${input.url.search}`;
  return isWww ? `${canonicalOrigin}${location}` : location;
}

export default defineEventHandler((event) => {
  const location = getCanonicalRedirect({ method: event.method, url: getRequestURL(event) });
  if (location) return redirect(location, 301);
});
