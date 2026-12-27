import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";

import { detachString } from "@vite-hub/internal/strings";
import { ELEMENT_NODE, parse, walkSync } from "ultrahtml";

import { docsErrorDiagnostics } from "./error-diagnostics.ts";
import type { Diagnostic } from "nostics";

/** Pre-parsed ids, links, and base href of one built HTML document. */
export interface DocsLinkDocument {
  ids: Set<string>;
  links: string[];
  base: string | undefined;
}

export interface DocsLinkCheckOptions {
  dir: string;
  siteUrl: string;
  appBase?: string;
  excludeLinks?: Array<string | RegExp>;
  /** Public page paths that are embedded documents rather than standalone pages. */
  excludePages?: Array<string | RegExp>;
  /** Pages whose fragment holds application state rather than an element id. */
  ignoreFragments?: Array<string | RegExp>;
  /** Accept missing output files for known server routes. Built files still have their fragments checked. */
  isRuntimePath?: (pathname: string) => boolean;
  /** Application redirects that the route rules cannot describe, such as legacy host redirects. */
  redirect?: (url: URL) => string | undefined;
  /** Pre-parsed HTML documents keyed by absolute output file path, reused from prerender auditing. */
  parsed?: ReadonlyMap<string, DocsLinkDocument | undefined>;
}

/** `DOCS_LINKS_BROKEN`, with the list of problems in `problems`. */
export function docsLinkError(problems: readonly string[]): Diagnostic & { problems: readonly string[] } {
  return Object.assign(docsErrorDiagnostics.DOCS_LINKS_BROKEN({ problems }), { problems });
}

function matcher(patterns: Array<string | RegExp> | undefined): (value: string) => boolean {
  const paths = new Set<string>();
  const tests: Array<(value: string) => boolean> = [];
  for (const pattern of patterns ?? []) {
    if (typeof pattern !== "string")
      tests.push((value) => {
        pattern.lastIndex = 0;
        return pattern.test(value);
      });
    else {
      paths.add(pattern);
      if (/[*?[\]{}(]/.test(pattern)) tests.push((value) => posix.matchesGlob(value, pattern));
    }
  }
  return (value) => paths.has(value) || tests.some((test) => test(value));
}

export function docsLinkExclusion(patterns: DocsLinkCheckOptions["excludeLinks"]): (url: URL, href: string) => boolean {
  const excluded = matcher(patterns);
  return (url: URL, href: string) => excluded(href) || excluded(url.pathname) || excluded(url.pathname + url.hash);
}

/**
 * The output file that answers `pathname`. A path with a trailing slash matches only `<path>/index.html`: hosts such
 * as Cloudflare redirect `/guide/` to `/guide` when the output has `guide.html`.
 */
export function docsOutputFile(dir: string, base = "/"): (pathname: string) => string | undefined {
  const root = resolve(dir);
  const appBase = `/${base.replace(/^\/+|\/+$/g, "")}`.replace(/\/$/, "");
  return (pathname: string) => {
    if (appBase && pathname !== appBase && !pathname.startsWith(`${appBase}/`)) return;
    let path: string;
    try {
      path = decodeURIComponent(pathname.slice(appBase.length));
    } catch {
      return;
    }
    return (path.endsWith("/") ? [`${path}index.html`] : [path, `${path}.html`, `${path}/index.html`])
      .map((candidate) =>
        resolve(root, `.${candidate.startsWith("/") ? candidate : `/${candidate}`}`),
      )
      .find(
        (file) => file.startsWith(`${root}${sep}`) && existsSync(file) && statSync(file).isFile(),
      );
  };
}

/** Check built HTML against the files and fragment ids in the same output, without fetching remote URLs. */
export function checkDocsLinks(options: DocsLinkCheckOptions): { pages: number } {
  const root = resolve(options.dir);
  if (!existsSync(root)) throw docsErrorDiagnostics.DOCS_OUTPUT_MISSING({ root });
  const origin = new URL(options.siteUrl).origin;
  const appBase = `/${(options.appBase ?? "/").replace(/^\/+|\/+$/g, "")}`.replace(/\/$/, "");
  const excludedPage = matcher(options.excludePages);
  const excludedLink = docsLinkExclusion(options.excludeLinks);
  const ignoredFragment = matcher(options.ignoreFragments);
  const idsCache = new Map<string, Set<string>>();
  const parseDocument = (file: string, includeLinks: boolean): DocsLinkDocument => {
    const pre = options.parsed?.get(file);
    if (pre) {
      idsCache.set(file, pre.ids);
      return pre;
    }
    const ids = new Set<string>();
    const links: string[] = [];
    let base: string | undefined;
    walkSync(parse(readFileSync(file, "utf8")), (node) => {
      if (node.type !== ELEMENT_NODE) return;
      for (const key of ["id", "name"])
        if (node.attributes[key]) ids.add(detachString(decode(node.attributes[key])));
      if (!includeLinks) return;
      if (node.name === "base" && node.attributes.href && !base)
        base = decode(node.attributes.href);
      if (node.name !== "base" && node.attributes.href)
        links.push(decode(node.attributes.href));
      if (
        /^(audio|embed|iframe|img|input|script|source|track|video)$/.test(node.name) &&
        node.attributes.src
      )
        links.push(decode(node.attributes.src));
    });
    idsCache.set(file, ids);
    return { ids, links, base };
  };
  const idsOf = (file: string) => idsCache.get(file) ?? options.parsed?.get(file)?.ids ?? parseDocument(file, false).ids;
  const outputFile = docsOutputFile(root, appBase);
  const targets = new Map<string, string | null>();
  function fileOf(path: string) {
    const known = targets.get(path);
    if (known !== undefined) return known;
    const target = outputFile(path) ?? null;
    targets.set(path, target);
    return target;
  }
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) => join(entry.parentPath, entry.name));
  const problems = new Set<string>();
  const pendingFragments: Array<{ path: string; target: string; pathname: string; hash: string; id: string }> = [];
  let pages = 0;
  for (const file of files) {
    const path = `${appBase}/${relative(root, file).replaceAll("\\", "/")}`
      .replace(/\/index\.html$/, "/")
      .replace(/\.html$/, "");
    if (excludedPage(path)) continue;
    pages++;
    const page = parseDocument(file, true);
    const pageUrl = new URL(path, origin);
    let base = pageUrl;
    if (page.base) {
      try {
        base = new URL(page.base, pageUrl);
      } catch {
        problems.add(`${path} has an invalid base URL: ${page.base}`);
      }
    }
    for (const link of page.links) {
      let url: URL;
      try {
        url = new URL(link, base);
      } catch {
        problems.add(`${path} has an invalid URL: ${link}`);
        continue;
      }
      if (url.origin !== origin || excludedLink(url, link)) continue;
      const redirect = options.redirect?.(url);
      if (redirect) {
        problems.add(`${path} links to ${url.pathname}${url.hash}, which redirects to ${redirect}`);
        continue;
      }
      const target = fileOf(url.pathname);
      if (!target) {
        if (options.isRuntimePath?.(url.pathname)) continue;
        const page = url.pathname.replace(/\/+$/, "");
        if (page !== url.pathname && fileOf(page))
          problems.add(`${path} links to ${url.pathname}, but the page is ${page}, without the trailing slash`);
        else problems.add(`${path} links to ${url.pathname}, which has no page or file`);
        continue;
      }
      if (
        url.hash.length <= 1 ||
        !target.endsWith(".html") ||
        ignoredFragment(url.pathname)
      )
        continue;
      let id: string;
      try {
        id = decodeURIComponent(url.hash.slice(1));
      } catch {
        problems.add(`${path} has an invalid fragment: ${link}`);
        continue;
      }
      const knownIds = idsCache.get(target);
      if (knownIds) {
        if (!knownIds.has(id))
          problems.add(
            `${path} links to ${url.pathname}${url.hash}, but that page has no element with id "${id}"`,
          );
      } else {
        pendingFragments.push({
          path,
          target,
          pathname: detachString(url.pathname),
          hash: detachString(url.hash),
          id: detachString(id),
        });
      }
    }
  }
  for (const fragment of pendingFragments) {
    if (!idsOf(fragment.target).has(fragment.id))
      problems.add(
        `${fragment.path} links to ${fragment.pathname}${fragment.hash}, but that page has no element with id "${fragment.id}"`,
      );
  }
  if (problems.size) throw docsLinkError([...problems].sort());
  return { pages };
}

function decode(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: "\u00a0",
  };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, code: string) => {
    if (!code.startsWith("#")) return named[code.toLowerCase()] ?? entity;
    const value =
      code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "\ufffd";
  });
}
