import { isProjectPath } from "./paths.ts";

/** Files by project-relative path. */
export type PlaygroundFiles = Record<string, string>;

/** What a share link holds: the template the files start from, and the files. */
export interface PlaygroundState {
  /** The id of the template. A playground without templates leaves it out, and its files start from nothing. */
  template?: string;
  files: PlaygroundFiles;
}

/** A template that a link can start from. */
export interface PlaygroundTemplate {
  id: string;
  files: PlaygroundFiles;
}

/**
 * The longest share link, in characters. Chat apps and issue trackers cut longer URLs, and a link this long already
 * holds about 60 KB of code. A bigger playground goes out as a zip.
 */
export const playgroundLinkLimit = 16_000;

/** The URL hash key that holds the files, as in `/play#code=…`. */
export const playgroundHashKey = "code";

const inflatedLimit = 2 * 2 ** 20;

interface Payload {
  t?: string;
  f?: PlaygroundFiles;
  d?: string[];
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function deflate(text: string): Promise<Uint8Array> {
  const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<string | undefined> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > inflatedLimit) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Encodes the files as their differences from `base`, the files of the template, compressed for a URL hash.
 * It runs in browsers and in Node, so a build can write playground links too.
 */
export async function encodePlaygroundLink(state: PlaygroundState, base: PlaygroundFiles = {}): Promise<string> {
  const changed = Object.fromEntries(Object.entries(state.files).filter(([path, contents]) => !Object.hasOwn(base, path) || base[path] !== contents));
  const removed = Object.keys(base).filter(path => !Object.hasOwn(state.files, path));
  const payload: Payload = {
    ...state.template !== undefined && { t: state.template },
    ...Object.keys(changed).length > 0 && { f: changed },
    ...removed.length > 0 && { d: removed },
  };
  return toBase64Url(await deflate(JSON.stringify(payload)));
}

function isFiles(value: unknown): value is PlaygroundFiles {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(([path, contents]) => isProjectPath(path) && typeof contents === "string");
}

/** What a share code holds: the template, the files that differ from it, and the paths that it removes. */
export interface PlaygroundDiff {
  template?: string
  files: PlaygroundFiles
  deleted: string[]
}

/**
 * Reads a share code without a template: the id of the template, the changed files, and the deleted paths. Use it to
 * apply a code to files that you fetched yourself. A malformed code or an unsafe path gives `undefined`.
 */
export async function decodePlaygroundDiff(code: string): Promise<PlaygroundDiff | undefined> {
  try {
    const text = await inflate(fromBase64Url(code))
    if (text === undefined) return undefined
    const payload: unknown = JSON.parse(text)
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined
    const { t, f = {}, d = [] }: { t?: unknown; f?: unknown; d?: unknown } = payload
    if ((t !== undefined && typeof t !== "string") || !isFiles(f) || !Array.isArray(d) || !d.every(path => typeof path === "string" && isProjectPath(path))) return undefined
    return { ...t !== undefined && { template: t }, files: f, deleted: d }
  }
  catch {
    return undefined
  }
}

/**
 * Reads a share code back into files. A malformed code, an unsafe path, or a template that is not in `templates` gives
 * `undefined`.
 */
export async function decodePlaygroundLink(code: string, templates: readonly PlaygroundTemplate[] = []): Promise<PlaygroundState | undefined> {
  const diff = await decodePlaygroundDiff(code)
  if (!diff) return undefined
  const template = diff.template === undefined ? undefined : templates.find(candidate => candidate.id === diff.template)
  if (diff.template !== undefined && !template) return undefined
  const files = { ...template?.files, ...diff.files }
  for (const path of diff.deleted) delete files[path]
  return template ? { template: template.id, files } : { files }
}

/** The share code in a URL hash such as `#code=…`, or `undefined`. */
export function readPlaygroundHash(hash: string): string | undefined {
  return new URLSearchParams(hash.replace(/^#/, "")).get(playgroundHashKey) || undefined;
}

/** The link to `path` that opens `code`, such as `/play#code=…`. */
export function playgroundUrl(path: string, code: string): string {
  return `${path}#${playgroundHashKey}=${code}`;
}
