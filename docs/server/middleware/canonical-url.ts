import { defineEventHandler, getRequestURL, redirect } from "h3";

const canonicalOrigin = "https://vitehub.dev";
const renamedPages = new Map([
  ["/docs/sandbox/server-api", "/docs/sandbox/tasks"],
  ["/raw/docs/sandbox/server-api.md", "/raw/docs/sandbox/tasks.md"],
]);

export function getCanonicalRedirect(input: { method: string, url: URL }) {
  if (input.method !== "GET" && input.method !== "HEAD") return;

  const isWww = input.url.hostname === "www.vitehub.dev";
  const barePath = input.url.pathname.length > 1 ? input.url.pathname.replace(/\/+$/, "") : input.url.pathname;
  const pathname = renamedPages.get(barePath) ?? barePath;
  if (!isWww && pathname === input.url.pathname) return;

  const location = `${pathname || "/"}${input.url.search}`;
  return isWww ? `${canonicalOrigin}${location}` : location;
}

export default defineEventHandler((event) => {
  const location = getCanonicalRedirect({ method: event.method, url: getRequestURL(event) });
  if (location) return redirect(location, 301);
});
